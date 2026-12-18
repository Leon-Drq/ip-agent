import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from script_service import OpenRouterWriter, ScriptInput, narrative_brief
from word_check import WordSettings, defaults


def custom(**kwargs):
    return dict({'id': 'douyin-demo', 'platform': 'douyin', 'category': '示例',
                 'level': 'high', 'terms': ['示例承诺', '神级玩法'], 'advice': '按实际情况写。'}, **kwargs)


class WordCheckTests(unittest.TestCase):
    def test_settings(self):
        words = WordSettings(platform='douyin', overrides=[custom()])
        self.assertTrue(words.matches_opening('这是示例⭐承诺'))
        self.assertTrue(words.matches_opening('最后十二件'))
        self.assertTrue(words.matches_opening('最后３件'))
        self.assertTrue(words.matches_opening('１ ３ ８ ０ ０ ０ ０ ０ ０ ０ ０'))
        self.assertFalse(words.matches_opening('包上岸'))
        self.assertTrue(WordSettings(platform='xiaohongshu').matches_opening('包上岸'))
        self.assertFalse(WordSettings(platform='xiaohongshu', overrides=[custom()]).matches_opening('示例承诺'))
        self.assertFalse(WordSettings(overrides=[custom(enabled=False)]).matches_opening('示例承诺'))
        rule = defaults()['douyin-super'].model_dump()
        rule['enabled'] = False
        self.assertFalse(WordSettings(platform='douyin', overrides=[rule]).matches_opening('无可替代'))
        self.assertTrue(WordSettings(overrides=[rule]).matches_opening('无可替代'))
        self.assertTrue(defaults()['douyin-super'].enabled)

    def test_limits(self):
        for args in [dict(platform='unknown'), dict(overrides=[custom(), custom()]),
                     dict(overrides=[custom(id='xiaohongshu-1')]), dict(overrides=[custom(terms=['{数}'])]),
                     dict(overrides=[custom(terms=['{手机}x'])]), dict(overrides=[custom(terms=['x'*49])])]:
            with self.assertRaises(ValidationError):
                WordSettings(**args)

    def test_source_hook(self):
        for sentence,pinned in [('全网第-一的发布会！', False), ('一个示例承诺！', False), ('笔记也能离线搜了！', True), ('第一步要怎么做？', True)]:
            v = ScriptInput(request_id='a'*32, mode='article_to_spoken',
                            reference=sentence+'\n这次发布会分享了新的笔记功能，离线时可以搜索本地资料。'*6,
                            word_check={'overrides': [custom()]})
            self.assertEqual(bool(narrative_brief(v, {'reference': v.reference})), pinned)

    def test_real_model_request_uses_selected_rules(self):
        result = {'title': '笔记', 'titles': ['一', '二', '三'], 'hooks': ['甲', '乙', '丙'],
                  'script': '笔记软件最近推出了离线搜索功能，出门前先下载需要的内容。', 'notes': []}
        with tempfile.TemporaryDirectory() as folder:
            writer = OpenRouterWriter(Path(folder))
            with patch.object(writer, 'key', return_value='fixture'), patch.object(writer, 'request') as request:
                for kind in ('spoken', 'article'):
                    for mode in ('topic', 'plan'):
                        output = {'ideas': [{'topic': f'问题{i}', 'angle': '解释原理'} for i in range(10)]} if mode=='plan' else result
                        request.return_value = {'choices': [{'message': {'content': json.dumps(output)}}], 'usage': {}}
                        values = ScriptInput(request_id='a'*32, topic='笔记', mode=mode, content_kind=kind,
                                             word_check={'platform': 'douyin', 'overrides': [custom()]})
                        writer.generate(values)
                        messages = request.call_args.args[-1]['messages']
                        self.assertIn('发布前检查', messages[0]['content'])
                        self.assertNotIn('示例承诺', messages[0]['content'])
                        brief = json.loads(messages[-1]['content'])
                        self.assertEqual(brief['发布自查']['平台'], '抖音')
                        self.assertIn('示例承诺', str(brief['发布自查']))
                        self.assertNotIn('包上岸', str(brief['发布自查']))
                        self.assertNotIn('word_check', brief)
                self.assertEqual(request.call_count, 4)


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        from script_service import ScriptService
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.writer = OpenRouterWriter(Path(self.temp.name) / 'private')
        self.service = ScriptService(Path(self.temp.name) / 'scripts', writer=self.writer, start=False)
        self.writer.key = lambda: 'fixture'
        self.writer.models = lambda: [{'id': ScriptInput.model_fields['model'].default}]
        self.delivered = {
            'title': '笔记更新', 'titles': ['笔记更新', '在哪里可以用', '离线查资料'],
            'hooks': ['笔记也能离线搜了！', '断网怎么办？', '出门前多做这一步。'],
            'script': '笔记也能离线搜了！\n\n目前仅支持下载过的本地内容，出门前先检查资料。', 'notes': []}
        self.calls = []

    def run_task(self, original, replacement=None, **options):
        def reply(method, path, key, payload):
            self.calls.append(payload)
            body = original if len(self.calls) == 1 else replacement
            return {'choices': [{'message': {'content': json.dumps(body)}}], 'usage': {'cost': 0.005, 'total_tokens': 100}}
        self.writer.request = reply
        options.setdefault('word_check', {'auto_repair': True})
        options.setdefault('topic', '测试主题')
        row = self.service.create(ScriptInput(request_id='e'*32, **options))
        self.service.process(row['id'])
        return self.service.get(row['id'])

    def test_clear_copy_does_not_pay_for_reference_or_editor_notes(self):
        row = self.run_task(dict(self.delivered, notes=['请勿使用全网第一']), reference='七天美白。加💬Ｖ。')
        self.assertEqual(row['status'], 'completed', row.get('error'))
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(row['usage']['cost'], 0.005)

    def test_repair_three_drafts_in_one_request_and_only_flagged_fields(self):
        drafts = [dict(self.delivered, script=x+self.delivered['script']) for x in 'ABC']
        drafts[0]['titles'] = ['全网第一', '完整保留', '其他标题']
        drafts[1]['hooks'] = ['包上岸', '备用开头', '另一个开头']
        drafts[2]['script'] += '\n\n加💬Ｖ'
        response = {'revisions': [{'id': 2, 'text': '欢迎讨论。'}, {'id': 0, 'text': '选择建议'},
                                  {'id': 1, 'text': '先看看课程安排。'}]}
        row = self.run_task({'drafts': drafts}, response, variant_count=3)
        self.assertEqual(row['status'], 'completed', row.get('error'))
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(row['usage'], {'cost': 0.01, 'total_tokens': 200, 'repair_calls': 1})
        self.assertEqual(row['titles'], ['选择建议', '完整保留', '其他标题'])
        self.assertEqual(row['drafts'][1]['hooks'][0], '先看看课程安排。')
        self.assertEqual(row['drafts'][2]['script'], 'C'+self.delivered['script']+'\n\n欢迎讨论。')
        sent = json.loads(self.calls[1]['messages'][1]['content'])
        self.assertEqual([p['原句'] for p in sent['片段']], ['全网第一', '包上岸', '加💬Ｖ'])

    def test_repair_bound_and_no_unsafe_output(self):
        row = self.run_task(dict(self.delivered, title='最-便宜'),
                            {'revisions': [{'id': 0, 'text': '最后３件'}]}, content_kind='article')
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['script'], '')
        self.assertNotIn('最后３件', json.dumps(row, ensure_ascii=False))
        self.assertIn('未交付', row['error'])
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(row['usage']['cost'], 0.01)

    def test_review_and_custom_rules_also_block_with_repair_off(self):
        row = self.run_task(dict(self.delivered, title='示例承诺'),
                            word_check={'overrides': [custom(level='review')], 'auto_repair': False})
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(len(self.calls), 1)
        self.assertIn('示例', row['error'])

    def test_idea_plan_and_batch_output(self):
        plan = {'ideas': [{'topic': f'问题{i}', 'angle': '正常切口'} for i in range(10)]}
        plan['ideas'][4]['angle'] = '手慢无'
        row = self.run_task(plan, {'revisions': [{'id': 0, 'text': '说明使用条件'}]}, mode='plan')
        self.assertEqual(row['status'], 'choosing')
        self.assertEqual(row['ideas'][4]['angle'], '说明使用条件')
        from script_service import WriteTopics
        settings = ScriptInput(**{**row['request'], 'word_check': {'auto_repair': False}})
        self.service.queue_topics(row['id'], WriteTopics(revision=row['revision'], settings=settings, indices=[4]))
        self.writer.request = lambda *args: {'choices': [{'message': {'content': json.dumps(
            dict(self.delivered, script='包上岸。'+self.delivered['script']))}}]}
        self.service.process(row['id'])
        failed = self.service.get(row['id'])
        self.assertEqual(failed['status'], 'choosing')
        self.assertFalse(failed.get('drafts'))
        self.assertIn('未交付', failed['error'])

    def test_article_ending_and_evidence(self):
        original = dict(title='软件更新', titles=['甲', '乙', '丙'], hooks=['更新了吗？', '你用过吗？', '能下载吗？'],
                        perspective=dict(category='工具产品', source='原文案例', source_quote='支持离线搜索',
                                         after_paragraph=0, judgment='离线内容需要事先下载才能查到。',
                                         practice='可以在出门前先下载需要的资料。'),
                        paragraphs=[{'source_index': 2, 'text': '软件的新版支持离线搜索，内容需要提前下载。'}],
                        ending='联系QQ。', notes=[])
        row = self.run_task(original, {'revisions': [{'id': 0, 'text': '你想查什么资料？'}]},
                            mode='article_to_spoken', reference='支持离线搜索！\n软件发布了新功能，支持离线搜索。')
        self.assertEqual(row['status'], 'completed', row.get('error'))
        self.assertTrue(row['script'].endswith('你想查什么资料？'))
        self.assertEqual(row['perspective']['source'], '原文案例')
        self.assertIn('事先下载', row['script'])

    def test_unknown_or_missing_patch_fails_closed(self):
        row = self.run_task(dict(self.delivered, title='全网第一'), {'revisions': [{'id': 99, 'text': '推荐'}]})
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['script'], '')
        self.assertEqual(len(self.calls), 2)

    def test_cancellation_prevents_correction(self):
        row = self.service.create(ScriptInput(request_id='d'*32, topic='笔记', word_check={'auto_repair': True}))
        def cancel(*args):
            self.calls.append(True)
            self.service.update(row['id'], status='cancelled')
            return {'choices': [{'message': {'content': json.dumps(dict(self.delivered, title='全网第一'))}}]}
        self.writer.request = cancel
        self.service.process(row['id'])
        self.assertEqual(self.service.get(row['id'])['status'], 'cancelled')
        self.assertEqual(len(self.calls), 1)

    def test_scanner_handles_variants_and_neutral_context(self):
        settings = WordSettings()
        for phrase in ['七天瘦十斤', '醉便宜', '包📝上岸', '１ ３８-００００-００００', 'ＶＸ', '１０万人推荐',
                       '全网第-一', '最后３件', '１００％有效', '加💬Ｖ', '数字人', '私我']:
            self.assertTrue(settings.findings(phrase), phrase)
        for phrase in ['最近第一步，第一次，最后讲一个案例。', '第一，听听他的说法。', '你最想试哪一个？', 'AVX指令集']:
            self.assertFalse(settings.findings(phrase), phrase)
        self.assertTrue(WordSettings(overrides=[custom(terms=['最'])]).findings('最近的新闻'))
        for rule in defaults().values():
            single = WordSettings(platform=rule.platform, overrides=[rule])
            for term in rule.terms:
                self.assertTrue(single.findings(term.replace('{数}', '三').replace('{手机}', '13800000000')), term)
