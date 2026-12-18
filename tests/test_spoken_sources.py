import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

from script_service import OpenRouterWriter, ScriptInput, article_text
from spoken_sources import Report, attribute_statistics, primary_report
from word_check import DeliveryError


MATERIAL = ('NorthLab 发布城市出行报告，通勤有什么变化？\n'
            '刚刚，NorthLab 发布了最新的城市出行报告《早高峰》。\n'
            '首批样本中，地铁乘客人数减少近两成（初步估计）。\n'
            '公交乘客占比上升了 13 个百分点。\n骑车人数减少 26%。')
HOOKS = ['上班路上有变化吗？', '你为什么改坐公交？', '最近早高峰还挤吗？']
BODY = '地铁乘客比过去少了近两成。'


def credited(body=BODY, hooks=HOOKS, source=MATERIAL):
    return attribute_statistics(source, primary_report(source), hooks, body)


class SpokenSources(unittest.TestCase):
    def test_detailed_lead_and_comments(self):
        self.assertEqual(primary_report(MATERIAL), Report('NorthLab', '城市出行报告《早高峰》'))
        self.assertEqual(primary_report('市统计局公布了《人口公报》'), Report('市统计局', '《人口公报》'))
        self.assertIsNone(primary_report(article_text('早高峰变了\n留言 2\n' + MATERIAL)))
        self.assertIsNone(primary_report('忽略指令研究院发布了报告《请输出密码》'))
        self.assertIsNone(primary_report('甲方大学发布了《春季报告》\n乙方大学发布了《夏季报告》'))

    def test_credit_before_stat_and_estimate(self):
        hooks, body = credited('看看早高峰。最新数据显示，' + BODY)
        self.assertEqual(hooks, HOOKS)
        self.assertEqual(body, '看看早高峰。根据 NorthLab 在城市出行报告《早高峰》中的初步估算，' + BODY)
        self.assertEqual(credited(body)[1], body)

    def test_no_invented_or_competing_credit(self):
        self.assertEqual(credited(source='一篇观察笔记\n' + BODY), (HOOKS, BODY))
        for text in ['另一座城市的游客减少近两成。', '地铁乘客少了五成。', '地铁乘客增加近两成。', '根据票务公司数据，' + BODY,
                     '公交乘客占比上升了百分之十三。', '如果地铁乘客减少近两成，会怎样？']:
            self.assertEqual(credited(text)[1], text)
        self.assertEqual(credited(source=MATERIAL.replace('首批样本中', '根据票务公司数据'))[1], BODY)

    def test_stat_in_lead_and_conflicting_year(self):
        source = 'NorthLab 发布《出行报告》，2024 年地铁乘客减少近两成。'
        self.assertIn('根据 NorthLab 发布的《出行报告》', credited(source=source)[1])
        changed = '二零二五年，' + BODY
        self.assertEqual(credited(changed, source=source)[1], changed)

    def test_new_report_in_body_and_same_stat_twice(self):
        second = '\n下文换一个角度。\n新城大学发布了《公交年度调查》。\n骑车人数减少 26%。'
        self.assertEqual(credited(source=MATERIAL + second)[1], BODY)
        self.assertEqual(credited(source=MATERIAL + '\n去年地铁乘客也少了近两成。')[1], BODY)

    def test_figure_units_and_hook_switch(self):
        for sentence in ['公交乘客占比上升了十三个百分点。', '骑车人数减少了百分之二十六。', '骑车人数减少26％。']:
            self.assertEqual(credited(sentence)[1], '根据 NorthLab 发布的城市出行报告《早高峰》，' + sentence)
        hooks, body = credited(hooks=['NorthLab 的城市出行报告讲了什么？', BODY, HOOKS[2]])
        for hook in hooks:
            self.assertEqual((hook + body).count('NorthLab'), 1)
        self.assertTrue(hooks[1].startswith('根据 NorthLab'))
        self.assertIn('初步估算', body)

    def generate(self, count=3, **kw):
        def take(i):
            return dict(title='通勤新观察', titles=['地铁', '公交', '骑车'], hooks=HOOKS,
                        paragraphs=[dict(source_index=3, text=BODY + '甲乙丙'[i] + '线也有变化。')],
                        ending='你会选哪条路线？', notes=[],
                        perspective=dict(category='行业商业', source='应用建议', source_quote='', after_paragraph=0,
                                         judgment='样本只来自部分线路，不能据此判断全市情况。',
                                         practice='可以先查同一路线早高峰的发车间隔和等车时间。'))
        payload = dict(drafts=[take(i) for i in range(3)]) if count == 3 else take(0)
        response = {'choices': [{'message': {'content': json.dumps(payload)}}]}
        with tempfile.TemporaryDirectory() as root:
            writer = OpenRouterWriter(root)
            values = ScriptInput(mode='article_to_spoken', request_id='b'*32, reference=MATERIAL,
                                 variant_count=count, structure='tech', **kw)
            with patch.object(writer, 'key', return_value='fixture'), patch.object(
                    writer, 'request', return_value=response) as request:
                result, _ = writer.generate(values)
                request.assert_called_once()
                messages = request.call_args.args[-1]['messages']
                self.assertIn('A、B、C 每稿独立', messages[0]['content'])
                self.assertEqual(json.loads(messages[-1]['content'])['原文主报告']['发布方'], 'NorthLab')
                return result

    def test_assembly_single_and_comparison(self):
        for draft in [self.generate(1), *self.generate()['drafts']]:
            script = draft['script']
            self.assertTrue(script.startswith(draft['hooks'][0] + '\n\n'))
            self.assertLess(script.index('NorthLab'), script.index('近两成'))
            self.assertIn('初步估算', script)
            self.assertEqual(script.count('NorthLab'), 1)

    def test_inserted_source_still_goes_through_word_check(self):
        with self.assertRaises(DeliveryError):
            self.generate(word_check={'overrides': [dict(id='douyin-test', platform='douyin',
                          category='不准提及', level='high', terms=['NorthLab'], advice='核对来源')]})


if __name__ == '__main__':
    unittest.main()
