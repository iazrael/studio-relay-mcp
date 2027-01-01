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

    def _make_staged_episode(self, root):
        ep = root/'第04期-测试选题'
        release.init_episode(ep)
        (ep/'策划稿.md').write_text('# 策划稿\n', encoding='utf8')
        work = ep/'制作'
        (work/'assets'/'s1.mp4').write_bytes(b'x')
        render = work/'renders'/'final-1'
        render.mkdir(parents=True)
        (render/'edit.json').write_text(json.dumps(dict(
            preset='standard',
            project=dict(target_lufs=-14, shots=[dict(id='s1', start=0, end=1, source='assets/s1.mp4')]),
            inputs=[dict(sha256=release.sha256_file(work/'assets'/'s1.mp4'))])))
        (render/'film.mp4').write_bytes(b'm')
        (render/'film.ass').write_bytes(b'a')
        (render/'film.srt').write_bytes(b's')
        release.stage_master(ep, render)
        return ep, render

    def test_planning_layout(self):
        with tempfile.TemporaryDirectory() as d:
            ep = Path(d)/'第08期-新策划'
            release.init_episode(ep)
            self.assertTrue((ep/'策划'/'提示词').is_dir())
            self.assertFalse(release.doctor(ep, stage='draft')['ok'])
            plan = ep/'策划'/'策划案.md'
            plan.write_text('# 方案 A', encoding='utf8')
            release.init_episode(ep)
            self.assertEqual(plan.read_text(encoding='utf8'), '# 方案 A')
            self.assertTrue(release.doctor(ep, stage='draft')['ok'])
            (ep/'策划稿.md').write_text('# 旧稿', encoding='utf8')
            self.assertFalse(release.doctor(ep, stage='draft')['ok'])

    def test_init_rejects_external_planning_link(self):
        with tempfile.TemporaryDirectory() as d:
            ep = Path(d)/'第08期-外链'
            ep.mkdir()
            (ep/'策划').symlink_to(Path(d), target_is_directory=True)
            with self.assertRaisesRegex(ValueError, '策划'):
                release.init_episode(ep)
            self.assertFalse((Path(d)/'提示词').exists())

    def test_legacy_planning_layout(self):
        with tempfile.TemporaryDirectory() as d:
            ep = Path(d)/'第07期-旧策划'
            ep.mkdir()
            (ep/'策划稿.md').write_text('# 旧稿', encoding='utf8')
            release.init_episode(ep)
            self.assertFalse((ep/'策划').exists())
            self.assertTrue(release.doctor(ep, stage='draft')['ok'])

    def test_init_stage_and_doctor(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            with self.assertRaisesRegex(ValueError, '两位补零'):
                release.init_episode(root/'第4期-缺补零')
            ep, render = self._make_staged_episode(root)
            self.assertTrue((ep/'制作'/'制作记录.md').is_file())
            self.assertTrue((ep/'复盘分析.md').is_file())
            self.assertTrue((ep/'发布'/'发布记录.md').is_file())
            self.assertTrue((ep/'发布'/'母版'/'source.json').is_file())
            # Refuses to silently overwrite staged master
            with self.assertRaisesRegex(ValueError, '已存在'):
                release.stage_master(ep, render)
            # Rejects render outside 制作/renders/
            bad_render = ep/'制作'/'final-9'
            bad_render.mkdir()
            with self.assertRaisesRegex(ValueError, '制作/renders'):
                release.stage_master(ep, bad_render)
            # doctor catches loose render, forbidden script, plan-*.json, external symlink, and stray root entry
            (ep/'制作'/'project.json').write_text('{}', encoding='utf8')
            (ep/'制作'/'production.json').write_text(json.dumps(dict(episode='ep99')), encoding='utf8')
            (ep/'制作'/'probe.mjs').write_text('console.log(1)', encoding='utf8')
            (ep/'制作'/'plan-test.json').write_text('{}', encoding='utf8')
            ext_file = root/'outside.py'
            ext_file.write_text('print(1)', encoding='utf8')
            (ep/'制作'/'ext_link.py').symlink_to(ext_file)
            (ep/'双平台-1').mkdir()
            report = release.doctor(ep, stage='auto')
            self.assertEqual(report['stage'], 'producing')
            self.assertFalse(report['ok'])
            joined = '\n'.join(report['errors'])
            self.assertIn('双平台-1', joined)
            self.assertIn('probe.mjs', joined)
            self.assertIn('plan-test.json', joined)
            self.assertIn('软链接', joined)
            self.assertIn('final-9', joined)
            self.assertTrue(any('ep99' in w for w in report['warnings']))
            # Clean up violations and check doctor passes producing stage
            (ep/'制作'/'probe.mjs').unlink()
            (ep/'制作'/'plan-test.json').unlink()
            (ep/'制作'/'ext_link.py').unlink()
            (ep/'双平台-1').rmdir()
            bad_render.rmdir()
            # Forbidden scripts inside 归档/ are ignored
            (ep/'归档').mkdir()
            (ep/'归档'/'old.mjs').write_text('// archived', encoding='utf8')
            report_ok = release.doctor(ep, stage='producing')
            self.assertTrue(report_ok['ok'], report_ok['errors'])

    def test_audit_landscape_rules(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            ep, render = self._make_staged_episode(root)
            pub = ep/'发布'
            args = SimpleNamespace(episode=ep, render=None, config=None, card=root/'card.png', require_landscape=False)
            with patch.object(release, 'preflight'), \
                 patch.object(release, 'check_copy', return_value=dict(cover='封面.jpg', landscape_cover=None)), \
                 patch.object(release, 'records', return_value={'制作/制作记录.md': 'h1', '复盘分析.md': 'h2'}), \
                 patch.object(release, 'check_watermarks', return_value=dict(platforms=dict(bilibili='发布/平台版/videos/bilibili.mp4'))):
                with self.assertRaisesRegex(ValueError, '横屏封面'):
                    release.audit(args)
                self.assertFalse((pub/'验收').exists())
            # Passing case: bilibili + landscape cover records relative paths and sha256 in 交付清单.json
            release.Image.new('RGB', (1080, 1920)).save(pub/'封面.jpg')
            release.Image.new('RGB', (1920, 1080)).save(pub/'封面-横屏.jpg')
            release.Image.new('RGB', (180, 320)).save(root/'card.png')
            (pub/'发布文案.md').write_text('x', encoding='utf8')
            def fake_subtitles(_, tmp):
                (tmp/'film.ass').write_bytes(b'a')
                (tmp/'film.srt').write_bytes(b's')
                return []
            master_sha = release.sha256_file(pub/'母版'/'film.mp4')
            report = dict(width=1080, height=1920, fps='30/1', sha256=master_sha, review=[], video=1.0, loudness='-14.0', peak='-2.0')
            with patch.object(release, 'preflight'), \
                 patch.object(release, 'check_copy', return_value=dict(cover='封面.jpg', landscape_cover='封面-横屏.jpg')), \
                 patch.object(release, 'records', return_value={'制作/制作记录.md': release.sha256_file(ep/'制作'/'制作记录.md'),
                                                                '复盘分析.md': release.sha256_file(ep/'复盘分析.md')}), \
                 patch.object(release, 'check_watermarks', return_value=dict(platforms=dict(bilibili='发布/平台版/videos/bilibili.mp4'), files={})), \
                 patch.object(release, 'subtitles', side_effect=fake_subtitles), \
                 patch.object(release, 'validate', return_value=report), \
                 patch.object(release.subprocess, 'check_output', return_value=b'\x00'*(180*320*3)):
                release.audit(args)
                # Duplicate audit without archiving old 验收/ must fail
                with self.assertRaisesRegex(ValueError, '发布/验收 已存在'):
                    release.audit(args)
                manifest = json.loads((pub/'验收'/'交付清单.json').read_text(encoding='utf8'))
                self.assertEqual(manifest['master'], '发布/母版/film.mp4')
                self.assertEqual(manifest['source_render'], '制作/renders/final-1')
                self.assertEqual(manifest['copy_path'], '发布/发布文案.md')
                self.assertEqual(manifest['cover_path'], '发布/封面.jpg')
                self.assertEqual(manifest['cover'], release.sha256_file(pub/'封面.jpg'))
                self.assertEqual(manifest['landscape_cover_path'], '发布/封面-横屏.jpg')
                self.assertEqual(manifest['landscape_cover'], release.sha256_file(pub/'封面-横屏.jpg'))
                (ep/'制作'/'project.json').write_text('{}', encoding='utf8')
                self.assertTrue(release.doctor(ep, stage='auto')['ok'])
                # Appending post-publish notes to 复盘分析.md warns without blocking ready stage
                (ep/'复盘分析.md').write_text('# 复盘\n新增发布复盘\n', encoding='utf8')
                after_retro = release.doctor(ep, stage='ready')
                self.assertTrue(after_retro['ok'], after_retro['errors'])
                self.assertTrue(any('复盘分析.md' in w for w in after_retro['warnings']))
                # Empty sha256 or path traversal in manifest/source.json must be rejected
                bad_manifest = dict(manifest, sha256='')
                (pub/'验收'/'交付清单.json').write_text(json.dumps(bad_manifest), encoding='utf8')
                self.assertFalse(release.doctor(ep, stage='ready')['ok'])
                (pub/'验收'/'交付清单.json').write_text(json.dumps(manifest), encoding='utf8')
                orig_source = (pub/'母版'/'source.json').read_text(encoding='utf8')
                for bad_src in (dict(source_render='', files=json.loads(orig_source)['files']),
                                dict(source_render='../../..', files=json.loads(orig_source)['files']),
                                dict(source_render='制作/renders/final-1', files={'../../策划稿.md': release.sha256_file(ep/'策划稿.md')}),
                                []):
                    (pub/'母版'/'source.json').write_text(json.dumps(bad_src), encoding='utf8')
                    res = release.doctor(ep, stage='ready')
                    self.assertFalse(res['ok'], f'should reject {bad_src!r}')
                (pub/'母版'/'source.json').write_text(orig_source, encoding='utf8')
                # Removing source.json must fail ready stage
                (pub/'母版'/'source.json').unlink()
                self.assertFalse(release.doctor(ep, stage='ready')['ok'])
                (pub/'母版'/'source.json').write_text(orig_source, encoding='utf8')
                # Tampering with staged master triggers doctor error
                (pub/'母版'/'film.mp4').write_bytes(b'tampered')
                self.assertFalse(release.doctor(ep, stage='ready')['ok'])

    def test_quantized_rate(self):
        shot = dict(id='last', start=84.9, end=88.26, source_in=.5, source_out=7.2, flow=dict(duration_seconds=8))
        project = dict(target_lufs=-14, shots=[shot])
        with self.assertRaisesRegex(ValueError, 'last.*24'):
            release.preflight(project)
        release.preflight(project, dict(preset='enhanced', inputs=[dict(video=8)]))
        shot['source_out'] = 7
        release.preflight(project)
        self.assertAlmostEqual(videokit.shot_timing(shot, 24, 8)[-1], 1.95)

    def test_out_point_rounding(self):
        tail = 95/60
        shot = dict(id='tail', start=0, end=tail, source_in=0, source_out=1.62)
        self.assertEqual(videokit.shot_timing(shot, 60, tail)[1], tail)
        shot['source_out'] = tail+3/24
        self.assertEqual(videokit.shot_timing(shot, 24, tail)[1], tail)
        shot['source_out'] = 1.75
        with self.assertRaisesRegex(ValueError, 'tail 源出点 1.75 超过源长 1.583 秒，最多可用 1.583 秒'):
            videokit.shot_timing(shot, 24, tail)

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
            ep, render = self._make_staged_episode(root)
            args = SimpleNamespace(episode=ep, render=None, config=None, card=root/'card.png', require_landscape=False)
            with patch.object(release, 'preflight'), patch.object(release, 'check_copy'), patch.object(release, 'validate') as validate:
                validate.return_value = dict(width=1080, height=1920, fps='30')
                for receipt in ([], dict(sha256=None), dict(sha256='bad'), dict(sha256=42)):
                    (render/'report.json').write_text(json.dumps(receipt))
                    with self.assertRaisesRegex(ValueError, 'report.json'):
                        release.audit(args)
                    self.assertFalse((ep/'发布'/'验收').exists())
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

    def test_frames_contact_sheet_and_platform_copy_rules(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            work = root / '第12期-测试联系表' / '制作'
            (work / 'assets').mkdir(parents=True)
            release.Image.new('RGB', (540, 960), '#203048').save(work / 'assets' / 'ep12-draw-C01-a01.jpg')
            release.Image.new('RGB', (540, 960), '#304860').save(work / 'assets' / 'ep12-draw-I01-a01.jpg')
            release.Image.new('RGB', (540, 960), '#507890').save(work / 'assets' / 'ep12-draw-I01_end-a01.jpg')
            c_sha = release.sha256_file(work / 'assets' / 'ep12-draw-C01-a01.jpg')
            s_sha = release.sha256_file(work / 'assets' / 'ep12-draw-I01-a01.jpg')
            e_sha = release.sha256_file(work / 'assets' / 'ep12-draw-I01_end-a01.jpg')
            plan = dict(
                episode='ep12',
                steps=[
                    dict(tool='draw', shot='C01', role='card', approved_sha256=c_sha, args=dict(prompt='card')),
                    dict(tool='draw', shot='I01', role='scene', approved_sha256=s_sha, args=dict(prompt='start')),
                    dict(tool='draw', shot='I01_end', role='scene', approved_sha256=e_sha, args=dict(prompt='end')),
                ],
                videos=[dict(shot='V01', start_frame='I01', end_frame='I01_end', attempt=1)],
            )
            plan_file = work / 'production.json'
            plan_file.write_text(json.dumps(plan), encoding='utf8')
            rep = release.frames_contact_sheet(plan_file)
            self.assertTrue(Path(rep['contact_sheet']).is_file())
            self.assertEqual(rep['videos'][0]['mode'], 'dual_lock')
            self.assertGreater(rep['videos'][0]['pair_delta'], 5.0)

            # Platform copy constraints: xiaohongshu <=20 chars title & <=10 tags, youtube requires landscape
            pub = root / 'pub'
            pub.mkdir()
            release.Image.new('RGB', (1080, 1920)).save(pub / '封面.jpg')
            release.Image.new('RGB', (1920, 1080)).save(pub / '封面-横屏.jpg')
            long_copy = pub / '发布文案.md'
            long_copy.write_text(
                '封面图：`封面.jpg`\n横屏封面：`封面-横屏.jpg`\n## 封面大字\n两行标题\n不超十二字\n'
                '## 标题\n这是一个明显超过小红书二十字上限的超长测试视频标题\n## 视频介绍\n正文\n'
                '## 话题标签\n#一 #二 #三\n## 置顶评论\n评论\n',
                encoding='utf8'
            )
            with self.assertRaisesRegex(ValueError, '小红书标题须不超过 20 字'):
                release.check_copy(long_copy, platforms=['xiaohongshu'])
            ok_text = long_copy.read_text(encoding='utf8').replace(
                '这是一个明显超过小红书二十字上限的超长测试视频标题', '十九字以内的合规短标题测试通过'
            )
            long_copy.write_text(ok_text, encoding='utf8')
            res = release.check_copy(long_copy, platforms=['xiaohongshu', 'youtube'])
            self.assertEqual(res['landscape_cover'], '封面-横屏.jpg')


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


class CoverHelperTest(unittest.TestCase):
    def test_cover_force_and_auto_font(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            img = root/'base.jpg'
            release.Image.new('RGB', (1080, 1920), '#204060').save(img)
            out = root/'preview'
            explicit = root/'custom.ttf'
            self.assertEqual(release.resolve_cover_font(explicit), explicit)
            with patch.object(release, 'COVER_FONT_CANDIDATES', (root/'missing.ttc',)):
                with self.assertRaisesRegex(ValueError, '未找到默认中文字体'):
                    release.resolve_cover_font(Path('auto'))
            font = release.resolve_cover_font(Path('auto'))
            self.assertTrue(font.is_file())
            args = SimpleNamespace(image=img, font=Path('auto'), out=out,
                                   lines=['戴着金属手套', '真的打不出响指'],
                                   ratio='9:16', y=1180, force=False)
            release.cover(args)
            self.assertTrue((out/'封面.jpg').is_file())
            with self.assertRaises(FileExistsError):
                release.cover(args)
            args.force = True
            args.y = 1100
            release.cover(args)
            self.assertTrue((out/'裁切-1080.jpg').is_file())


class StillAndHoldTest(unittest.TestCase):
    def test_preflight_still_and_hold_end(self):
        project = dict(
            target_lufs=-14,
            shots=[
                dict(id='s1', source='assets/a.png', end_source='assets/b.png',
                     dissolve_at=2.0, dissolve_duration=0.5,
                     motion=dict(zoom_start=1.0, zoom_end=1.04), start=0, end=5.0),
                dict(id='s2', source='assets/c.jpg',
                     motion=dict(zoom_start=1.05, zoom_end=1.0), start=5.0, end=10.0),
                dict(id='s3', source='assets/v.mp4', start=10.0, end=16.8,
                     source_in=0, source_out=5.7, hold_end=1.1,
                     flow=dict(duration_seconds=8, prompt='smiling')),
            ],
        )
        release.preflight(project)
        bad_motion = dict(target_lufs=-14, shots=[
            dict(id='s1', source='assets/a.png', motion=dict(zoom_start=0.8), start=0, end=3.0),
        ])
        with self.assertRaisesRegex(ValueError, '范围'):
            release.preflight(bad_motion)
        bad_hold = dict(target_lufs=-14, shots=[
            dict(id='s1', source='assets/v.mp4', start=0, end=2.0, hold_end=1.9,
                 flow=dict(duration_seconds=8, prompt='hold')),
        ])
        with self.assertRaisesRegex(ValueError, '尾帧定格过长'):
            release.preflight(bad_hold)
        bad_null_end = dict(target_lufs=-14, shots=[
            dict(id='s1', source='assets/a.png', end_source=None, start=0, end=2.0),
        ])
        with self.assertRaisesRegex(ValueError, 'end_source'):
            release.preflight(bad_null_end)

    def test_unexpected_review_filters_only_declared_still_freezes(self):
        shots = [
            dict(id='s1', source='assets/v1.mp4', start=0.0, end=6.0),
            dict(id='s2', source='assets/h03a.jpg', end_source='assets/h03b.jpg', start=6.0, end=13.0),
            dict(id='s3', source='assets/v2.mp4', start=13.0, end=20.0, hold_end=1.1),
        ]
        # 已声明静帧区间内的 freeze_start/freeze_end 允许放行
        ok_flags = ['lavfi.freezedetect.freeze_start: 6.1', 'lavfi.freezedetect.freeze_end: 12.9']
        self.assertEqual(release._unexpected_review(ok_flags, shots, 20.0), [])
        # 跨出静帧进入动态视频的停帧必须拦截
        spill_flags = ['lavfi.freezedetect.freeze_start: 10.0', 'lavfi.freezedetect.freeze_end: 15.0']
        self.assertTrue(release._unexpected_review(spill_flags, shots, 20.0))
        # 动态视频内部停帧必须拦截
        dyn_flags = ['lavfi.freezedetect.freeze_start: 1.0', 'lavfi.freezedetect.freeze_end: 3.5']
        self.assertTrue(release._unexpected_review(dyn_flags, shots, 20.0))
        # 黑屏和静音始终拦截
        self.assertTrue(release._unexpected_review(['black_start:7.0'], shots, 20.0))
        self.assertTrue(release._unexpected_review(['silence_start: 8.0'], shots, 20.0))
        # EOF 未闭合 freeze_start：落在尾端 hold_end 区间放行，提前进入动态段拦截
        self.assertEqual(release._unexpected_review(['lavfi.freezedetect.freeze_start: 18.95'], shots, 20.0), [])
        self.assertTrue(release._unexpected_review(['lavfi.freezedetect.freeze_start: 15.0'], shots, 20.0))


if __name__ == '__main__':
    unittest.main()
