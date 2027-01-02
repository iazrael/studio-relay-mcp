from argparse import Namespace
import json
import os
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest

import release
import videokit


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_workspace_cli_and_watermarks_follow_episode_not_server_root(self):
        tool = Path(videokit.__file__).parent
        science, travel = self.root/'science', self.root/'travel'
        ep = travel/'第01期-京都'
        for ws in (science, travel):
            ws.mkdir()
            (ws/'AGENTS.md').write_text('从本区开始')
            (ws/'workspace.json').write_text(json.dumps(dict(schemaVersion=1, id=ws.name, name=ws.name,
                defaults=dict(style=ws.name, exportPreset='enhanced'), watermarkConfig='profiles.json')))
            (ws/'profiles.json').write_text(json.dumps({ws.name:dict(name=ws.name, id='@ID')}))
        env = dict(os.environ, STUDIO_WORKBENCH_WORKSPACES_ROOT=str(self.root))
        def cli(script, *args, check=True):
            return subprocess.run([sys.executable, '-B', str(tool/script), *map(str, args)], env=env,
                cwd=science, capture_output=True, text=True, check=check)
        cli('release.py','init',ep)
        plan = ep/'制作/production.json'
        self.assertEqual(json.loads(plan.read_text())['episode'], 'travel_ep01')
        project = json.loads((ep/'制作/project.json').read_text())
        self.assertEqual((project['size'], project['exportPreset']), (72, 'enhanced'))
        plan.write_text('{"episode":"ep01","steps":[]}')
        cli('release.py','init',ep)
        self.assertEqual(json.loads(plan.read_text())['episode'], 'ep01')  # preserve historic IDs
        self.assertNotEqual(cli('release.py','init',travel/'第01期-奈良',check=False).returncode,0)
        film = ep/'制作'/'film.mp4'
        videokit.run(videokit.FF, '-v', 'error', '-f', 'lavfi', '-i', 'color=s=180x320:d=1',
                     '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', film)
        preview, videos = ep/'发布'/'preview', ep/'发布'/'videos'
        cli('videokit.py','watermark',film,preview,'--all','--seed','4','--preview')
        cli('videokit.py','watermark',film,videos,'--all','--seed','4')
        ack = release.check_watermarks(film,preview,videos,None,base=ep)
        self.assertEqual(set(ack['platforms']), {'travel'})
        (travel/'workspace.json').write_text('{"schemaVersion":1,"id":"travel","name":"旅行"}')
        self.assertIn('未配置水印', cli('videokit.py','watermark',film,ep/'absent','--all',check=False).stderr)
        cli('videokit.py','watermark',film,ep/'override','--all','--preview','--config',travel/'profiles.json')
        self.assertTrue((ep/'override/travel.jpg').is_file())
        (travel/'profiles.json').write_text(json.dumps(dict(travel=dict(logo='../science/logo.png',id='@ID'))))
        refused = cli('videokit.py','watermark',film,ep/'wrong-logo','--all','--config',travel/'profiles.json',check=False)
        self.assertIn('品牌图超出本工作区',refused.stderr)

    def test_caption_width(self):
        text = '英国医生就在临床上发现了一个诡异现象'
        p = dict(shots=[dict(start=0, end=3)], captions=[dict(start=0, end=3, text=text)],
                 keywords=['诡异现象'])
        videokit.subtitles(p, self.root)
        ass = (self.root/'film.ass').read_text()
        self.assertIn(r'\N', ass)
        self.assertIn(text, (self.root/'film.srt').read_text())
        self.assertIn(r'\fs103', ass)

    def test_long_caption(self):
        item = dict(start=0, end=4, text='手指浸泡在水里会发生变化，'*3)
        p = dict(shots=[dict(start=0, end=4)], captions=[item])
        videokit.subtitles(p, self.root)
        self.assertGreater((self.root/'film.ass').read_text().count('Dialogue:'), 1)
        item['end'] = .4
        with self.assertRaisesRegex(ValueError, '拆分'):
            videokit.subtitles(p, self.root)

    def test_split_before_shot_boundaries(self):
        text = '手指浸泡在水里会发生变化，'*3
        p = dict(shots=[dict(start=0, end=4), dict(start=4, end=8, subtitle_y=1200)],
                 captions=[dict(start=0, end=8, text=text)])
        events = videokit.subtitles(p, self.root)
        self.assertEqual(events[-1][3], 1200)
        shown = [event[4] for i, event in enumerate(events) if not i or events[i-1][4] != event[4]]
        self.assertEqual(''.join(shown).replace(r'\N', ''), text)
        self.assertEqual(events[0][1], 0)
        self.assertEqual(events[-1][2], 8)

    def test_overlapping_overlay(self):
        item = dict(start=0, end=2, text='字幕')
        p = dict(shots=[dict(start=0, end=2)], captions=[item], overlays=[dict(item, y=1615)])
        with self.assertRaisesRegex(ValueError, '重叠'):
            videokit.subtitles(p, self.root)

    def test_records(self):
        with self.assertRaisesRegex(ValueError, '缺少'):
            release.records(self.root)
        release.records(self.root, create=True)
        with self.assertRaisesRegex(ValueError, '缺少内容'):
            release.records(self.root)
        for name in release.RECORDS:
            file = self.root/name
            file.write_text(file.read_text().replace('待填写', '本次使用本地素材，已核对任务记录'))
        release.records(self.root, create=True)
        self.assertEqual(len(release.records(self.root)), 2)

    def test_missing_exports(self):
        config = self.root/'profiles.json'
        config.write_text(json.dumps(dict(wechat=dict(name='Brand', id='ID'))))
        with self.assertRaisesRegex(ValueError, '缺少水印'):
            release.check_watermarks(self.root/'film.mp4', self.root/'preview', self.root/'videos', config)

    def test_platform_delivery_and_incremental_merge(self):
        config = self.root/'profiles.json'
        profiles = {key: dict(name='Brand', id='ID') for key in ('one', 'two')}
        config.write_text(json.dumps(profiles))
        film = self.root/'film.mp4'
        videokit.run(videokit.FF, '-v', 'error', '-f', 'lavfi', '-i', 'color=s=180x320:d=1',
                     '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', film)
        preview_dir, videos_dir = self.root/'preview', self.root/'videos'
        for preview, out in [(True, preview_dir), (False, videos_dir)]:
            videokit.watermark(Namespace(path=film, config=config, all=True,
                                         seed=5, output=out, preview=preview))
        result = release.check_watermarks(film, preview_dir, videos_dir, config, base=self.root)
        self.assertEqual(result['platforms']['one'], result['platforms']['two'])
        # Add a third platform via real preview -> seed-three.txt -> videos flow
        profiles['three'] = dict(name='Other', id='@other')
        config.write_text(json.dumps(profiles))
        videokit.watermark(Namespace(path=film, config=config, all=False, platform='three',
                                     seed=None, output=preview_dir, preview=True, merge=True))
        merged_seed = int((preview_dir/'seed-three.txt').read_text())
        videokit.watermark(Namespace(path=film, config=config, all=False, platform='three',
                                     seed=merged_seed, output=videos_dir, preview=False, merge=True))
        merged = release.check_watermarks(film, preview_dir, videos_dir, config, base=self.root)
        self.assertEqual(merged['platforms']['three'], 'videos/three.mp4')
        self.assertEqual(merged['platform_seeds'], {'three': merged_seed})
        # Merge guardrails: --all conflict, preview/videos mixup, duplicate platform, duplicate alias
        with self.assertRaisesRegex(ValueError, '--merge'):
            videokit.watermark(Namespace(path=film, config=config, all=True, platform=None,
                                         seed=10, output=videos_dir, preview=False, merge=True))
        with self.assertRaisesRegex(ValueError, '混用'):
            videokit.watermark(Namespace(path=film, config=config, all=False, platform='three',
                                         seed=10, output=preview_dir, preview=False, merge=True))
        with self.assertRaisesRegex(ValueError, '已存在'):
            videokit.watermark(Namespace(path=film, config=config, all=False, platform='three',
                                         seed=10, output=videos_dir, preview=False, merge=True))
        with self.assertRaisesRegex(ValueError, '已存在'):
            videokit.watermark(Namespace(path=film, config=config, all=False, platform='two',
                                         seed=10, output=videos_dir, preview=False, merge=True))
        # Tampered incremental seed file must fail check_watermarks
        (preview_dir/'seed-three.txt').write_text('999999\n', encoding='utf8')
        with self.assertRaisesRegex(ValueError, '种子文件'):
            release.check_watermarks(film, preview_dir, videos_dir, config, base=self.root)
        (preview_dir/'seed-three.txt').write_text(f'{merged_seed}\n', encoding='utf8')
        # Orphan file left in watermarks.json not matching current config must fail
        wm_copy = json.loads((videos_dir/'watermarks.json').read_text(encoding='utf8'))
        wm_copy['files']['ghost.mp4'] = '0'*64
        (videos_dir/'watermarks.json').write_text(json.dumps(wm_copy), encoding='utf8')
        with self.assertRaisesRegex(ValueError, '产物列表'):
            release.check_watermarks(film, preview_dir, videos_dir, config, base=self.root)
        del wm_copy['files']['ghost.mp4']
        (videos_dir/'watermarks.json').write_text(json.dumps(wm_copy), encoding='utf8')
        video = self.root/merged['platforms']['one']
        video.write_bytes(film.read_bytes())
        with self.assertRaisesRegex(ValueError, '指纹'):
            release.check_watermarks(film, preview_dir, videos_dir, config, base=self.root)

    def test_review_shot_coverage(self):
        points = [0, 8.68, 17.9, 28.58, 40.28, 48.78, 57.16, 64.72, 68.78, 78.86, 84.9, 88.26]
        shots = [dict(id=str(i), start=a, end=b) for i, (a, b) in enumerate(zip(points, points[1:]))]
        frames = videokit.review_frames(shots, 60)
        self.assertEqual(len(frames), 16)
        self.assertTrue(any(64.72 <= sample['frame']/60 < 68.78 for sample in frames))
        self.assertEqual({s['id'] for s in shots}, {sample['id'] for sample in frames})
        many = [dict(id=str(i), start=i, end=i+1) for i in range(21)]
        self.assertEqual(len(videokit.review_frames(many, 24)), 21)

    def test_review_rejects_missing_frames_and_paginates(self):
        film = self.root/'film.mp4'
        videokit.run(videokit.FF, '-v', 'error', '-f', 'lavfi', '-i', 'color=s=180x320:d=1:r=24',
                     '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', film)
        shots = [dict(id=str(i), start=i/24, end=(i+1)/24) for i in range(21)]
        videokit.validate(film, self.root, shots)
        self.assertTrue((self.root/'review-2.jpg').is_file())
        bad = self.root/'bad'
        bad.mkdir()
        with self.assertRaisesRegex(ValueError, '抽帧不完整'):
            videokit.validate(film, bad, [dict(id='long', start=0, end=2)])

    def test_declarative_overlay_cards_layout_and_collision(self):
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
        from overlay_cards import card_layout_bounds
        shots = [dict(start=0, end=6)]
        captions = [dict(start=0, end=5, text='底部口播字幕正常显示')]
        overlays = [
            dict(start=0.2, end=2.5, y=210, card=dict(
                kind='stat_compare', theme='light',
                items=[
                    dict(label='东行顺风', value='约 12', unit='小时', accent='mint'),
                    dict(label='西行逆风', value='约 14', unit='小时', accent='warm'),
                ],
                note='跨洋航线典型空中耗时示意'
            )),
            dict(start=2.6, end=4.5, y=215, card=dict(
                kind='badge', theme='dark', accent='warm',
                title='对流层顶 9–12 km · 西风急流',
                subtitle='常见风速约 130–250+ km/h',
                highlights=['西风急流']
            )),
            dict(start=4.6, end=5.8, card=dict(
                kind='corner_note', theme='light', accent='cool',
                text='物理类比示意'
            )),
        ]
        p = dict(shots=shots, captions=captions, overlays=overlays, size=62, target_lufs=-14)
        layout = videokit.subtitles(p, self.root)
        card_entries = [row for row in layout if row[4] == '[card]']
        self.assertEqual(len(card_entries), 3)
        cn = card_layout_bounds(overlays[2], 6)
        self.assertGreaterEqual(cn['bounds'][0], 36)
        self.assertLess(cn['bounds'][1], 540)
        plain_b = card_layout_bounds(dict(start=0.2, end=1.2, card=dict(kind='badge', theme='dark', title='无高亮等大胶囊')), 6)
        pop_b = card_layout_bounds(dict(start=0.2, end=1.2, card=dict(
            kind='badge', theme='dark', title='西飞：逆风 + 绕远路',
            highlights=[dict(text='逆风', accent='cool'), dict(text='绕远路', accent='warm')]
        )), 6)
        float_a = card_layout_bounds(dict(start=0.2, end=1.2, card=dict(
            kind='pop_text', title='南北温差 + 地转偏向力',
            highlights=[dict(text='南北温差', accent='warm'), dict(text='地转偏向力', accent='cool')]
        )), 6)
        self.assertGreater(pop_b['bounds'][3] - pop_b['bounds'][2], plain_b['bounds'][3] - plain_b['bounds'][2] + 12)
        self.assertGreater(float_a['bounds'][3] - float_a['bounds'][2], 50)
        colliding = dict(p, overlays=[dict(start=0.5, end=2.0, y=1540, card=dict(
            kind='badge', theme='light', title='故意压在底部字幕上'
        ))])
        with self.assertRaisesRegex(ValueError, '重叠'):
            videokit.subtitles(colliding, self.root)
        conflict = dict(p, overlays=[dict(start=0.5, end=2.0, text='文字', card=dict(
            kind='corner_note', text='角标'
        ))])
        with self.assertRaisesRegex(ValueError, '须且仅能指定'):
            videokit.subtitles(conflict, self.root)

    def test_align_lead_in_and_pause_warnings(self):
        script = '买机票见过\n\n地球自转吗'
        words = {'segments': [{'words': [
            {'word': '买机票', 'start': 0.1, 'end': 0.8},
            {'word': '见过', 'start': 0.9, 'end': 1.5},
            {'word': '地球', 'start': 3.1, 'end': 3.6},
            {'word': '自转吗', 'start': 3.7, 'end': 4.4},
        ]}]}
        default_res = videokit.align(script, words, 5.0)
        self.assertEqual(default_res['shots'][1]['start'], 3.1)
        self.assertEqual(default_res['captions'][0]['end'], 3.1)
        self.assertEqual(len(default_res['pause_warnings']), 1)
        self.assertAlmostEqual(default_res['pause_warnings'][0]['gap'], 1.6, places=2)

        jcut_res = videokit.align(script, words, 5.0, lead_in=0.18)
        self.assertAlmostEqual(jcut_res['shots'][1]['start'], 2.92, places=2)
        self.assertAlmostEqual(jcut_res['shots'][0]['end'], 2.92, places=2)
        self.assertAlmostEqual(jcut_res['captions'][0]['end'], 1.62, places=2)

    def test_sfx_synth_determinism_and_animated_cards(self):
        import sfx_synth
        from overlay_cards import card_layout_bounds, render_card_image
        p1 = self.root / 'pop1.wav'
        p2 = self.root / 'pop2.wav'
        m1 = sfx_synth.write_sfx_wav('pop', p1)
        m2 = sfx_synth.write_sfx_wav('pop', p2)
        self.assertEqual(m1['sha256'], m2['sha256'])
        self.assertGreater(m1['duration'], 0.10)
        lib = sfx_synth.export_library(self.root / 'sfx_lib')
        self.assertEqual(len(lib['presets']), 10)
        self.assertTrue((self.root / 'sfx_lib' / 'README.md').is_file())

        pc_card = dict(
            kind='progress_compare', theme='dark', anim_seconds=0.6,
            items=[
                dict(label='东行去程', value='12', unit='h', accent='mint', ratio=0.6),
                dict(label='西行返程', value='14', unit='h', accent='warm', ratio=0.95),
            ],
            note='进度对比'
        )
        im_early, _ = render_card_image(pc_card, progress=0.05)
        im_late, _ = render_card_image(pc_card, progress=1.0)
        self.assertEqual(im_early.size, im_late.size)
        self.assertNotEqual(im_early.tobytes(), im_late.tobytes())

        nr_ov = dict(start=0.2, end=2.0, card=dict(
            kind='number_roll', theme='light', accent='warm',
            label='地球自转线速度', from_value=0, value=1450, unit='km/h', anim_seconds=0.7
        ))
        nr_info = card_layout_bounds(nr_ov, 3.0)
        self.assertTrue(nr_info['animated'])
