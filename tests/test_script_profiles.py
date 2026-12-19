import sys
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from script_profiles import profile_router


class ProfileTests(unittest.TestCase):
    def test_workspace_reopen_and_concurrent_edits(self):
        path = '/api/desktop-script-profiles'
        settings = dict(ip_name='示例 IP', industry='教育', audience='讲师', strengths='备课',
                        bio='', prefix_prompt='用短句', variant_prompts=['', '', ''],
                        mode='plan', duration=90, structure='solution', model='example')
        with tempfile.TemporaryDirectory() as folder:
            def open_workspace():
                app = FastAPI()
                app.include_router(profile_router(Path(folder)))
                return TestClient(app)

            with open_workspace() as first:
                a = first.post(path, json={'settings': settings}).json()
                first.post(path, json={'settings': {**settings, 'ip_name': '另一个 IP'}}).raise_for_status()
                self.assertEqual(first.post(path, json={'settings': {**settings, 'topic': '本轮选题'}}).status_code, 422)
            with open_workspace() as reopened:
                rows = reopened.get(path).json()
                self.assertEqual(len(rows), 2)
                self.assertIn(a, rows)
                changed = {'settings': {**settings, 'prefix_prompt': '用具体场景开头'}}
                self.assertEqual(reopened.post(path, json=changed).status_code, 409)
                changed['expected_revision'] = a['revision']
                self.assertNotEqual(reopened.post(path, json=changed).json()['revision'], a['revision'])
                self.assertEqual(reopened.post(path, json=changed).status_code, 409)

    def test_old_spoken_editor_preserves_article_preferences(self):
        spoken = dict(ip_name='测试', industry='教育', audience='教师', strengths='', bio='',
                      prefix_prompt='用短句', variant_prompts=['', '', ''], mode='plan',
                      duration=60, structure='news_analysis', model='example')
        article = dict(mode='topic', article_length=800, prefix_prompt='分段展开',
                       structure='news_analysis', model='example', trend_mode=False)
        path = '/api/desktop-script-profiles'
        with tempfile.TemporaryDirectory() as folder:
            app = FastAPI()
            app.include_router(profile_router(Path(folder)))
            with TestClient(app) as client:
                initial = client.post(path, json={'settings': {**spoken, 'article_writing': article}})
                initial.raise_for_status()
                result = client.post(path, json={'expected_revision': initial.json()['revision'],
                                                 'settings': {**spoken, 'duration': 90}})
                result.raise_for_status()
                self.assertEqual(result.json()['settings']['article_writing'], article)

    def test_article_to_spoken_profile(self):
        with tempfile.TemporaryDirectory() as folder:
            app = FastAPI()
            app.include_router(profile_router(Path(folder)))
            settings = dict(ip_name='科技号', industry='科技', audience='', strengths='', bio='',
                            prefix_prompt='', variant_prompts=['','',''], mode='article_to_spoken',
                            duration=330, structure='tech', model='example')
            with TestClient(app) as client:
                saved = client.post('/api/desktop-script-profiles', json={'settings': settings})
                saved.raise_for_status()
                self.assertEqual(saved.json()['settings']['mode'], 'article_to_spoken')
                self.assertEqual(saved.json()['settings']['duration'], 330)
