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
            copy.write_text(copy.read_text().replace('## 正文', '## 缺失'))
            with self.assertRaisesRegex(ValueError, '视频介绍'):
                release.check_copy(copy)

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
            with patch.object(videokit, 'probe', return_value=probe), patch.object(videokit, 'run') as run, \
                 contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                videokit.watermark(args)
            return [call.args[-1] for call in run.call_args_list]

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
