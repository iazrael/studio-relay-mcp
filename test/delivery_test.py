from argparse import Namespace
import json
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
            release.check_watermarks(self.root, config)

    def test_platform_delivery(self):
        config = self.root/'profiles.json'
        config.write_text(json.dumps({key: dict(name='Brand', id='ID') for key in ('one', 'two')}))
        film = self.root/'film.mp4'
        videokit.run(videokit.FF, '-v', 'error', '-f', 'lavfi', '-i', 'color=s=180x320:d=1',
                     '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', film)
        for preview, name in [(True, 'watermark-preview'), (False, 'watermarks')]:
            videokit.watermark(Namespace(path=film, config=config, all=True,
                                                        seed=5, output=self.root/name, preview=preview))
        result = release.check_watermarks(self.root, config)
        self.assertEqual(result['platforms']['one'], result['platforms']['two'])
        video = self.root/result['platforms']['one']
        video.write_bytes(film.read_bytes())
        with self.assertRaisesRegex(ValueError, '指纹'):
            release.check_watermarks(self.root, config)
