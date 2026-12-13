import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import release
import videokit


class ReleaseTest(unittest.TestCase):
    def test_copy(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            copy = root/'发布文案.md'
            copy.write_text('封面图：`封面.png`\n## 标题\n云\n## 正文\n介绍\n#科普\n## 置顶评论\n补充')
            with self.assertRaisesRegex(ValueError, '封面文件'):
                release.check_copy(copy)
            release.Image.new('RGB', (1080, 1920)).save(root/'封面.png')
            release.check_copy(copy)
            with self.assertRaisesRegex(ValueError, '横屏封面'):
                release.check_copy(copy, require_landscape=True)
            copy.write_text(copy.read_text().replace('封面图：`封面.png`',
                                                     '封面图：`封面.png`\n横屏封面：`封面-横屏.jpg`（B站与公众号）'))
            with self.assertRaisesRegex(ValueError, '横屏封面文件'):
                release.check_copy(copy)
            for bad_size in ((1080, 1920), (1600, 900), (1920, 1200)):
                release.Image.new('RGB', bad_size).save(root/'封面-横屏.jpg')
                with self.assertRaisesRegex(ValueError, '1920×1080'):
                    release.check_copy(copy)
            release.Image.new('RGB', (1920, 1080)).save(root/'封面-横屏.jpg')
            covers = release.check_copy(copy, require_landscape=True)
            self.assertEqual(covers['landscape_cover'], '封面-横屏.jpg')
            bad_line = root/'bad_copy.md'
            bad_line.write_text(copy.read_text().replace('`封面-横屏.jpg`（B站与公众号）', ''))
            with self.assertRaisesRegex(ValueError, '横屏封面文件'):
                release.check_copy(bad_line)
            copy.write_text(copy.read_text().replace('## 正文', '## 缺失'))
            with self.assertRaisesRegex(ValueError, '视频介绍'):
                release.check_copy(copy)

    def test_landscape_cover(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            tall = root/'tall.png'
            square = root/'square.png'
            wide = root/'wide.png'
            release.Image.new('RGB', (1080, 1920), 'navy').save(tall)
            release.Image.new('RGB', (1080, 1080), 'navy').save(square)
            release.Image.new('RGB', (1600, 900), 'navy').save(wide)
            default = release.ImageFont.load_default(size=120)
            with patch.object(release.ImageFont, 'truetype', return_value=default):
                with self.assertRaisesRegex(ValueError, '画幅'):
                    release.cover(SimpleNamespace(image=wide, font=Path('f.ttf'), out=root/'bad0',
                                                  lines=['Hello'], ratio='4:3', y=None))
                for src in (tall, square):
                    with self.assertRaisesRegex(ValueError, '横图'):
                        release.cover(SimpleNamespace(image=src, font=Path('f.ttf'), out=root/'bad1',
                                                      lines=['Hello', 'World'], ratio='16:9', y=None))
                for bad_y in (99, 821):
                    with self.assertRaisesRegex(ValueError, '100..820'):
                        release.cover(SimpleNamespace(image=wide, font=Path('f.ttf'), out=root/'bad2',
                                                      lines=['Hello', 'World'], ratio='16:9', y=bad_y))
                out = root/'nested'/'ok'
                release.cover(SimpleNamespace(image=wide, font=Path('f.ttf'), out=out,
                                              lines=['Hello', 'World'], ratio='16:9', y=None))
                with release.Image.open(out/'封面-横屏.jpg') as img:
                    self.assertEqual(img.size, (1920, 1080))
                with release.Image.open(out/'缩略图-横屏.jpg') as img:
                    self.assertEqual(img.size, (480, 270))
                with release.Image.open(out/'裁切-4x3.jpg') as img:
                    self.assertEqual(img.size, (1440, 1080))
                vout = root/'vertical'
                release.cover(SimpleNamespace(image=tall, font=Path('f.ttf'), out=vout,
                                              lines=['Hello'], ratio='9:16'))
                with release.Image.open(vout/'封面.jpg') as img:
                    self.assertEqual(img.size, (1080, 1920))

    def test_audit_landscape_rules(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            render = root/'render'
            render.mkdir()
            (render/'edit.json').write_text(json.dumps(dict(
                preset='standard', project=dict(target_lufs=-14, shots=[dict(id='s1', start=0, end=1, source='s1.mp4')]),
                inputs=[dict(sha256='deadbeef')])))
            args = SimpleNamespace(render=render, out=root/'out', copy=root/'发布文案.md',
                                   project_root=root, config=None, card=root/'card.png', require_landscape=False)
            with patch.object(release, 'preflight'), \
                 patch.object(release, 'check_copy', return_value=dict(cover='封面.jpg', landscape_cover=None)), \
                 patch.object(release, 'sha256_file', return_value='deadbeef'), \
                 patch.object(release, 'records', return_value={}), \
                 patch.object(release, 'check_watermarks', return_value=dict(platforms=dict(bilibili='watermarks/bilibili.mp4'))):
                (root/'s1.mp4').write_bytes(b'x')
                with self.assertRaisesRegex(ValueError, '横屏封面'):
                    release.audit(args)
                self.assertFalse(args.out.exists())
            # Passing case: bilibili + landscape cover records landscape_cover sha256 in 交付清单.json
            release.Image.new('RGB', (1920, 1080)).save(root/'封面-横屏.jpg')
            release.Image.new('RGB', (180, 320)).save(root/'card.png')
            (root/'发布文案.md').write_text('x')
            (render/'film.mp4').write_bytes(b'm')
            (render/'film.ass').write_bytes(b'a')
            (render/'film.srt').write_bytes(b's')
            def fake_subtitles(_, tmp):
                (tmp/'film.ass').write_bytes(b'a')
                (tmp/'film.srt').write_bytes(b's')
                return []
            report = dict(width=1080, height=1920, fps='30/1', sha256='0'*64, review=[], video=1.0, loudness='-14.0', peak='-2.0')
            with patch.object(release, 'preflight'), \
                 patch.object(release, 'check_copy', return_value=dict(cover='封面.jpg', landscape_cover='封面-横屏.jpg')), \
                 patch.object(release, 'records', return_value={}), \
                 patch.object(release, 'check_watermarks', return_value=dict(platforms=dict(bilibili='watermarks/bilibili.mp4'))), \
                 patch.object(release, 'subtitles', side_effect=fake_subtitles), \
                 patch.object(release, 'validate', return_value=report), \
                 patch.object(release.subprocess, 'check_output', return_value=b'\x00'*(180*320*3)):
                (render/'edit.json').write_text(json.dumps(dict(
                    preset='standard', project=dict(target_lufs=-14, shots=[dict(id='s1', start=0, end=1, source='s1.mp4')]),
                    inputs=[dict(sha256=release.sha256_file(root/'s1.mp4'))])))
                release.audit(args)
                manifest = json.loads((args.out/'交付清单.json').read_text(encoding='utf8'))
                self.assertEqual(manifest['landscape_cover'], release.sha256_file(root/'封面-横屏.jpg'))

    def test_quantized_rate(self):
        shot = dict(id='last', start=84.9, end=88.26, source_in=.5, source_out=7.2, flow=dict(duration_seconds=8))
        project = dict(target_lufs=-14, shots=[shot])
        with self.assertRaisesRegex(ValueError, 'last.*24'):
            release.preflight(project)
        release.preflight(project, dict(preset='enhanced', inputs=[dict(video=8)]))
        shot['source_out'] = 7
        release.preflight(project)
        self.assertAlmostEqual(videokit.shot_timing(shot, 24, 8)[-1], 1.95)

    def test_voice_budget(self):
        videokit.check_voice(63, 60)
        with self.assertRaisesRegex(ValueError, '配音'):
            videokit.check_voice(88.26, 60)

    def test_preflight(self):
        project = dict(target_lufs=-14, shots=[dict(id='one', flow=dict(prompt='晴天'))])
        release.preflight(project)
        project['shots'][0]['flow']['prompt'] = '🐘'
        with self.assertRaisesRegex(ValueError, 'one'):
            release.preflight(project)
        del project['target_lufs']
        with self.assertRaisesRegex(ValueError, 'target_lufs'):
            release.preflight(project)


    def test_bad_receipt_creates_no_output(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            args = SimpleNamespace(render=root, out=root/'out', copy=None)
            (root/'edit.json').write_text(json.dumps(dict(preset='standard', project=dict(shots=[]), inputs=[])))
            with patch.object(release, 'preflight'), patch.object(release, 'check_copy'), patch.object(release, 'validate') as validate:
                validate.return_value = dict(width=1080, height=1920, fps='30')
                for receipt in ([], dict(sha256=None), dict(sha256='bad'), dict(sha256=42)):
                    (root/'report.json').write_text(json.dumps(receipt))
                    with self.assertRaisesRegex(ValueError, 'report.json'):
                        release.audit(args)
                    self.assertFalse(args.out.exists())
                validate.assert_not_called()

    def test_render_shape_and_identity(self):
        edit = dict(preset='standard')
        original = dict(sha256='original')
        report = dict(width=1080, height=1920, fps='30000/1000', sha256='original')
        self.assertTrue(release.verify_render(edit, original, report))
        self.assertFalse(release.verify_render(edit, {}, report))
        with self.assertRaisesRegex(ValueError, '指纹不一致'):
            release.verify_render(edit, original, dict(report, sha256='replaced'))
        with self.assertRaisesRegex(ValueError, '尺寸或帧率'):
            release.verify_render(edit, original, dict(report, fps='24/1'))


class WatermarkTest(unittest.TestCase):
    def batch(self, profiles, logos=()):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            for name in logos:
                (root/name).touch()
            config = root/'watermarks.json'
            config.write_text(json.dumps(profiles), encoding='utf8')
            args = SimpleNamespace(path=root/'film.mp4', config=config, all=True,
                                   platform=None, seed=42, output=root/'out', preview=False)
            probe = dict(video=2, width=1080, height=1920)
            with patch.object(videokit, 'probe', return_value=probe), \
                 contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                _, _, _, plans, _ = videokit.watermark_plan(args)
            return [key+'.mp4' for key in plans]

    def test_same_id_does_not_merge_different_text_or_opacity(self):
        base = dict(id='same', name='Brand', moving_opacity=.2)
        self.assertEqual(self.batch(dict(a=base, b=dict(base, name='Other'),
                                         c=dict(base, moving_opacity=.6), d=base)),
                         ['a.mp4', 'b.mp4', 'c.mp4'])

    def test_same_id_does_not_merge_different_logos_or_positions(self):
        base = dict(id='same', logo='a.png')
        self.assertEqual(self.batch(dict(a=base, b=dict(base, logo='b.png'),
                                         c=dict(base, logo_position='bottom-left'),
                                         d=dict(base, brand_opacity=.9), e=base),
                                    logos=('a.png', 'b.png')),
                         ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4'])


if __name__ == '__main__':
    unittest.main()
