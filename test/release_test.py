import tempfile
import unittest
from pathlib import Path

import release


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

    def test_preflight(self):
        project = dict(target_lufs=-14, shots=[dict(id='one', flow=dict(prompt='晴天'))])
        release.preflight(project)
        project['shots'][0]['flow']['prompt'] = '🐘'
        with self.assertRaisesRegex(ValueError, 'one'):
            release.preflight(project)
        del project['target_lufs']
        with self.assertRaisesRegex(ValueError, 'target_lufs'):
            release.preflight(project)


if __name__ == '__main__':
    unittest.main()
