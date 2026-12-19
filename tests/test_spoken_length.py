import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

from script_service import OpenRouterWriter, ScriptInput


class SpokenLengthTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.writer = OpenRouterWriter(folder.name)

    def test_durations(self):
        status = self.writer.status()
        self.assertEqual(status['spoken_rate'], 400)
        self.assertEqual({k: v['target'] for k, v in status['spoken_lengths'].items()},
                         {30: 200, 60: 400, 90: 600, 180: 1200, 330: 2200})
        self.assertEqual(status['spoken_lengths'][330], dict(min=2000, target=2200, max=3000))
        with self.assertRaises(ValueError):
            ScriptInput(request_id='a'*32, topic='本次更新', duration=999)

    def generate(self, body, **options):
        values = ScriptInput(request_id='a'*32, topic='本次更新', **options)
        response = {'choices': [{'message': {'content': json.dumps(body)}}]}
        with patch.object(self.writer, 'key', return_value='fixture'), \
                patch.object(self.writer, 'request', return_value=response) as call:
            result, _ = self.writer.generate(values)
        call.assert_called_once()
        payload = call.call_args.args[-1]
        return result, json.loads(payload['messages'][-1]['content']), payload['max_tokens']

    @staticmethod
    def draft(label, size):
        return dict(title=label, titles=['甲', '乙', '丙'], hooks=['怎么用？', '去哪看？', '谁能用？'],
                    script=(label+'看看更新的内容。'*size)[:size], notes=[])

    def test_long_comparison_keeps_each_body(self):
        drafts = [self.draft(label, size) for label, size in zip('ABC', (2000, 2200, 3000))]
        result, brief, budget = self.generate(dict(drafts=drafts), variant_count=3, duration=330)
        self.assertEqual(result['drafts'], drafts)
        self.assertIn('2000–3000 字', brief['每稿节奏'])
        self.assertIn('2200 字', brief['每稿节奏'])
        self.assertGreater(budget, 16000)

    def test_long_article_conversion_assembles_all_paragraphs(self):
        drafts = []
        for label in 'ABC':
            draft = self.draft(label, 0)
            del draft['script']
            draft.update(paragraphs=[dict(source_index=1, text=label+'展开具体的使用场景。'*10)
                                     for _ in range(21)],
                         perspective=dict(category='工具产品', source='应用建议', source_quote='',
                                          after_paragraph=0, judgment='开放范围决定了这个功能对谁有用。',
                                          practice='可以先在设置中查找这个入口。'),
                         ending='你会怎么用这个功能？')
            drafts.append(draft)
        result, brief, _ = self.generate(dict(drafts=drafts), mode='article_to_spoken',
                                         reference='这次的更新只向部分用户开放。', duration=330, variant_count=3)
        self.assertIn('1430 字讲解原文', brief['每稿节奏'])
        self.assertIn('550 字讲判断与应用', brief['每稿节奏'])
        for draft in result['drafts']:
            self.assertEqual(draft['script'].count('展开具体的使用场景。'), 210)
            self.assertTrue(2000 <= len(''.join(draft['script'].split())) <= 3000)

    def test_spoken_rewrite_and_article_have_separate_targets(self):
        body = self.draft('更新', 1200)
        _, brief, budget = self.generate(body, duration=180, mode='rewrite', reference='版本更新说明')
        self.assertIn('1200 字', brief['每稿节奏'])
        self.assertIn('400 字', brief['每稿节奏'])
        self.assertGreater(budget, 6000)
        _, article, budget = self.generate(body, content_kind='article', article_length=1500)
        self.assertNotIn('每稿节奏', article)
        self.assertEqual(article['article_length'], 1500)
        self.assertEqual(budget, 6000)
