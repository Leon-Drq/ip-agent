import json
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

from script_service import (NarrativeTake, OpenRouterWriter, RoundupTake, ScriptInput, ScriptResult,
                            ScriptService, TopicDraft)
from word_check import DeliveryError, WordSettings

EXACT = '甲' * 14 + 'AI 2🚀！'
LONG = EXACT + '吗'
COPY = dict(title='地铁客流有变化', titles=['通勤新变化', '为何换公交', '早高峰观察'],
            hooks=['通勤时间变了吗？', '你坐哪条线？', '早高峰还有座位吗？'],
            script='在工作日的早高峰观察客流，可以选同一条线路的相同时段。', notes=[])


class TitleLimitTests(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.writer = OpenRouterWriter(Path(home.name) / 'writer')
        self.writer.key = lambda: 'fixture'
        self.writer.models = lambda: [{'id': ScriptInput.model_fields['model'].default}]
        self.service = ScriptService(Path(home.name) / 'scripts', writer=self.writer, start=False)
        self.calls = []
        self.outputs = []

        def reply(method, path, key, payload):
            self.calls.append(payload)
            return {'choices': [{'message': {'content': json.dumps(self.outputs.pop(0))}}], 'usage': {'cost': .01}}

        self.writer.request = reply
        app = FastAPI()
        app.include_router(self.service.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def generate(self, *outputs, repair=True, **kwargs):
        self.outputs.extend(outputs)
        request = ScriptInput(request_id='e' * 32, topic='通勤变化', word_check={'auto_repair': repair}, **kwargs)
        sid = self.service.create(request)['id']
        self.path = '/api/scripts/' + sid
        self.service.process(sid)
        return self.service.get(sid)

    def test_provider_schema_and_boundary(self):
        for schema in [ScriptResult, TopicDraft, NarrativeTake, RoundupTake]:
            fields = schema.model_json_schema()['properties']
            self.assertEqual(fields['title']['maxLength'], 20)
            self.assertEqual(fields['titles']['items']['maxLength'], 20)
        self.assertEqual(len(EXACT), 20)
        ready = self.generate(dict(COPY, title=EXACT, titles=[EXACT, '甲', '乙'], hooks=[LONG, '乙', '丙']))
        self.assertEqual(ready['status'], 'completed', ready['error'])
        self.assertIn('不超过 20 个字', self.calls[0]['messages'][0]['content'])
        self.assertEqual(ready['title'], EXACT)
        self.assertEqual(ready['hooks'][0], LONG)
        self.assertEqual(len(self.calls), 1)

    def test_batch_title_and_word_repair_does_not_touch_body_or_hooks(self):
        drafts = [dict(COPY, script=letter+COPY['script']) for letter in 'ABC']
        drafts[0].update(title=LONG, hooks=[LONG, '甲', '乙'])
        drafts[1].update(titles=[LONG, '乙', '全网第一'])
        drafts[2].update(title='另一个' + LONG, script='丙'+LONG)
        corrections = [{'id': i, 'text': t} for i, t in enumerate(['地铁变化', '乘车指南', '通勤方式'])]
        row = self.generate({'drafts': drafts}, {'revisions': corrections}, variant_count=3)
        self.assertEqual(row['status'], 'completed', row['error'])
        self.assertEqual(row['title'], '地铁变化')
        self.assertEqual(row['drafts'][1]['titles'], ['地铁变化', '乙', '乘车指南'])
        self.assertEqual(row['drafts'][2]['title'], '通勤方式')
        self.assertEqual(row['hooks'][0], LONG)
        self.assertEqual(row['drafts'][2]['script'], '丙'+LONG)
        self.assertEqual(len(self.calls), 2)
        batch = json.loads(self.calls[1]['messages'][1]['content'])['片段']
        self.assertEqual([p['标题字数上限'] for p in batch], [20, 20, 20])
        self.assertEqual(row['usage'], {'cost': .02, 'repair_calls': 1})

    def test_invalid_repair_stays_blocked(self):
        row = self.generate(dict(COPY, title='全网第一'), {'revisions': [{'id': 0, 'text': LONG}]},
                            content_kind='article')
        self.assertEqual(row['status'], 'failed')
        self.assertIn('20 个字', row['error'])
        self.assertEqual(row['script'], '')
        self.assertEqual(len(self.calls), 2)
        with self.assertRaises(DeliveryError):
            WordSettings().require_clean({'drafts': [COPY, dict(COPY, titles=['甲', LONG, '丙'])]}, {})

    def test_repair_off_no_charge_for_retry(self):
        row = self.generate(dict(COPY, titles=['甲', '乙', LONG]), repair=False)
        self.assertEqual(row['status'], 'failed')
        self.assertIn('20 个字', row['error'])
        self.assertEqual(len(self.calls), 1)

    def test_edit_save_and_export(self):
        row = self.generate(COPY, content_kind='article')
        changes = dict(revision=row['revision'], script=row['script'], title=LONG)
        response = self.client.put(self.path, json=changes)
        self.assertEqual(response.status_code, 400)
        self.assertIn('20 个字', response.json()['detail'])
        self.assertEqual(self.service.get(row['id'])['revision'], row['revision'])
        changes['title'] = ' '+EXACT+' '
        self.assertEqual(self.client.put(self.path, json=changes).status_code, 200)
        self.assertEqual(self.client.get(self.path+'/export').text, EXACT + '\n\n' + row['script'] + '\n')

    def test_legacy_can_switch_without_overwriting(self):
        row = self.generate(COPY)
        old = dict(COPY, title=LONG)
        self.service.update(row['id'], **old, drafts=[old, COPY], selected_index=0)
        self.assertEqual(self.client.get(self.path+'/export').status_code, 400)
        changes = dict(revision=row['revision'], script=old['script'], title=LONG, select_index=1)
        self.assertEqual(self.client.put(self.path, json=dict(changes, script='有修改')).status_code, 400)
        saved = self.client.put(self.path, json=changes).json()
        self.assertEqual(saved['title'], COPY['title'])
        self.assertEqual(saved['drafts'][0], old)


if __name__ == '__main__':
    unittest.main()
