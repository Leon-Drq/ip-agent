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
