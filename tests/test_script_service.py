import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

from script_service import DEFAULT_MODEL, OpenRouterWriter, ScriptService, roundup_headings


KEY = 'sk-or-' + 'test-fixture-not-a-real-credential'
RESULT = {'title': '产品做出来了，为什么没人买？',
          'titles': ['产品做出来了，为什么没人买？', '先找需求，再写代码', '你的产品解决了谁的问题'],
          'hooks': ['你可能把做出来，误当成了有人需要。', '产品上线以后，真正的考验才开始。', '先别急着换模型，先找一个愿意用的人。'],
          'script': '你可能把做出来，误当成了有人需要。先找到一个有具体问题的人，观察他现在怎么解决，再做一个能让他省时间的小功能。有人愿意持续使用，再往下加。',
          'notes': []}


def perspective(**changes):
    fields = dict(category='工具产品', source='应用建议', source_quote='', after_paragraph=0,
                  judgment='我会先看开放范围，内测效果很难代表所有人的体验。',
                  practice='可以先用自己的账号打开设置，看看有没有这个入口。')
    return {**fields, **changes}


class ScriptTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.calls = []
        self.failure = None
        self.content = json.dumps(RESULT, ensure_ascii=False)
        def transport(request):
            self.calls.append(request)
            if request.url.path.endswith('/key'):
                return httpx.Response(200, json={'data': {'label': 'test'}})
            if request.url.path.endswith('/models'):
                return httpx.Response(200, json={'data': [
                    {'id': DEFAULT_MODEL, 'name': 'Google: Gemini 3.1 Pro Preview',
                     'architecture': {'output_modalities': ['text']}, 'supported_parameters': ['structured_outputs']},
                    {'id': 'google/gemini-image', 'architecture': {'output_modalities': ['text', 'image']},
                     'supported_parameters': ['structured_outputs']},
                    {'id': 'other/provider', 'architecture': {'output_modalities': ['text']},
                     'supported_parameters': ['structured_outputs']} ]})
            if self.failure:
                return httpx.Response(self.failure, json={'error': {'message': KEY}})
            return httpx.Response(200, json={'choices': [{'message': {'content': self.content}, 'finish_reason': 'stop'}],
                                           'usage': {'prompt_tokens': 500, 'completion_tokens': 200, 'total_tokens': 700, 'cost': 0.003}})
        def protect(data, decrypt=False):
            return data[len(b'encrypted:'):][::-1] if decrypt else b'encrypted:' + data[::-1]
        self.writer = OpenRouterWriter(Path(self.temp.name) / 'private', transport=httpx.MockTransport(transport), protect_fn=protect)
        self.env = patch.dict('os.environ', {'OPENROUTER_API_KEY': KEY})
        self.env.start()
        self.service = ScriptService(Path(self.temp.name) / 'drafts', writer=self.writer, start=False)
        app = FastAPI()
        app.include_router(self.service.router)
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.env.stop()
        self.temp.cleanup()

    def create(self, **changes):
        values = {'request_id': 'a' * 32, 'topic': '为什么 AI 产品没人买单', **changes}
        return self.client.post('/api/scripts', json=values)

    def completed(self):
        row = self.create().json()
        self.service.process(row['id'])
        return self.client.get('/api/scripts/' + row['id']).json()

    def test_spoken_perspective_uses_the_right_material(self):
        source = '一份观察报告\n小组拿旧数据做了复查。\n结果只覆盖一个样本。\n暂无评论\n我试用了三个月。'
        experience = '我把两版摘要对照，发现新版漏了时间范围。'
        take = dict(title='观察', titles=['甲', '乙', '丙'], hooks=['一份新报告。', '再看一下。', '结论可靠吗？'],
                    paragraphs=[dict(source_index=2, text='小组做了一次复查。'),
                                dict(source_index=3, text='这里只观察了一个样本。')],
                    ending='你会检查哪一点？', notes=[])
        for i, (mode, quote, practice) in enumerate([
            ('本人经历', '新版漏了时间范围', '我把两版摘要对照，发现新版漏了时间范围。'),
            ('原文案例', '小组拿旧数据做了复查', '原文中小组拿旧数据做了复查，可以对比两次差异。'),
            ('应用建议', '', '下次可以先看报告的样本范围，再决定结论能否推广。')
        ]):
            opinion = perspective(category='科研进展', source=mode, source_quote=quote, practice=practice,
                                  judgment='单一样本的结果只够让人继续追问，推广还需要更多证据。', after_paragraph=1)
            self.content = json.dumps(dict(take, perspective=opinion))
            row = self.create(mode='article_to_spoken', reference=source, request_id=str(i)*32,
                              experience=experience if i == 0 else '', duration=30).json()
            self.service.process(row['id'])
            result = self.service.get(row['id'])
            self.assertEqual(result['status'], 'completed', result.get('error'))
            self.assertEqual(result['perspective'], {'category': '科研进展', 'source': mode})
            self.assertEqual(result['script'].split('\n\n')[2:4], [opinion['judgment'], practice])
            self.assertTrue(result['script'].endswith(take['ending']))
            messages = json.loads(self.calls[i].content)['messages']
            self.assertEqual(json.loads(messages[-1]['content'])['experience'], experience if i == 0 else '')
            self.assertIn('独立验证', messages[0]['content'])
            self.assertNotIn('我试用了三个月', messages[-1]['content'])
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.create(experience='无关资料').status_code, 422)
        self.assertEqual(self.create(mode='article_to_spoken', reference=source, experience='例'*2001).status_code, 422)

    def test_article_rejects_unsupported_or_missing_perspective(self):
        for i, detail in enumerate([
            perspective(source='本人经历', source_quote='作者用了七天'),
            perspective(source='原文案例', source_quote='留言者使用三个月'),
            perspective(practice='我亲自试过三个月，确实解决了问题。'),
            perspective(practice='我拿这项功能试了三天，也碰到了相同的问题。'),
            perspective(practice=perspective()['judgment']),
            perspective(judgment=''),
            perspective(practice=''),
            None,
        ]):
            take = dict(title='文章', titles=['甲', '乙', '丙'], hooks=['甲', '乙', '丙'],
                        paragraphs=[dict(source_index=1, text='这是文章正文中的一条真实信息。')],
                        ending='还有什么问题？', notes=[])
            if detail is not None:
                take['perspective'] = detail
            self.content = json.dumps(take)
            row = self.create(mode='article_to_spoken', request_id=str(i)*32,
                              reference='作者用了七天。\n暂无评论\n留言者使用三个月').json()
            self.service.process(row['id'])
            self.assertEqual(self.service.get(row['id'])['status'], 'failed')
        self.assertEqual(len(self.calls), 8)

    def test_numbered_article(self):
        source = '10 个实用玩法\n' + '\n'.join(f'玩法 {i}：测试案例 {i}\n示例详情' for i in range(1, 11))
        drafts = [{'title': name, 'titles': ['甲', '乙', '丙'],
                   'hooks': ['尤其是第六个，听一遍就能找到位置？', '先听一段声音。', '手上没键盘怎么办？'],
                   'perspective': perspective(category='清单盘点'),
                   'items': [{'index': i, 'text': f'玩法 {i}：{name}举例{i}。'} for i in range(10, 0, -1)],
                   'ending': '你最想试哪一个？', 'notes': []} for name in ['盘点', '场景', '反差']]
        self.content = json.dumps({'subject': '测试 AI', 'familiar_use': '用它抄笔记', 'drafts': drafts})
        row = self.create(topic='', mode='article_to_spoken', reference=source, duration=180,
                          variant_count=3, structure='tech').json()
        self.service.process(row['id'])
        result = self.service.get(row['id'])
        self.assertEqual(result['status'], 'completed', result.get('error'))
        self.assertEqual(result['roundup_count'], 10)
        a, b, c = result['drafts']
        self.assertTrue(a['script'].startswith('盘点 测试 AI 的 10 个神级玩法！尤其是第六个'))
        self.assertTrue(c['script'].startswith('你还在用它抄笔记？看看别人已经拿 测试 AI 干什么了。这 10 个玩法'))
        for draft in (a, b, c):
            lines = draft['script'].split('\n\n')
            self.assertEqual(len(lines), 14)
            self.assertEqual(lines[11:13], [perspective()['judgment'], perspective()['practice']])
            self.assertEqual(draft['perspective']['category'], '清单盘点')
            self.assertEqual(lines[0], draft['hooks'][0])
            self.assertEqual(lines[1], '第一，'+draft['title']+'举例1。')
            self.assertEqual(lines[10], '第十，'+draft['title']+'举例10。')
        request = json.loads(self.calls[0].content)
        self.assertEqual(request['response_format']['json_schema']['name'], 'article_roundup')
        self.assertEqual(len(json.loads(request['messages'][-1]['content'])['盘点条目']), 10)
        self.assertNotIn('长清单选', request['messages'][0]['content'])
        self.assertEqual(len(self.calls), 1)

        # A duplicate number with the right item count must still fail.
        drafts[2]['items'][0]['index'] = 1
        self.content = json.dumps({'subject': '测试 AI', 'familiar_use': '用它抄笔记', 'drafts': drafts})
        other = self.create(request_id='b'*32, mode='article_to_spoken', reference=source, duration=180,
                            variant_count=3, structure='tech').json()
        self.service.process(other['id'])
        self.assertEqual(self.service.get(other['id'])['status'], 'failed')
        self.assertEqual(self.service.get(row['id']), result)

    def test_numbered_headings_require_a_sequence(self):
        self.assertEqual(roundup_headings('这 10 个玩法真有用\n只有一段话'), [])
        self.assertEqual(roundup_headings('玩法一：照相\n玩法三：绘图'), [])
        self.assertEqual(roundup_headings('玩法 1：绘图\n玩法 1：照相'), [])
        self.assertEqual(len(roundup_headings('一、拍照\n二、剪视频\n三、加字幕')), 3)
        self.assertEqual(len(roundup_headings('1. 拍照\n2. 剪视频')), 2)
        self.assertEqual(roundup_headings('1.2 倍\n2.4 倍'), [])

    def test_article_flow_pins_title_and_lead_and_ignores_comments(self):
        source = ('刚刚，星图上线夜间模式！还有更多更新\n\n小报报道\n图片\n黑夜里也能看清星座了！\n'
                  '这次变化有多大？\n打开软件就能用。\n只向内测用户开放。\n暂无评论\n留言 2\n'
                  '玩法 1：无关闲聊\n玩法 2：无关传言')
        drafts = [dict(title=name, titles=['甲', '乙', '丙'], hooks=['其他角度？', '可以用了吗？', '哪里可以看？'],
                       perspective=perspective(), paragraphs=[dict(source_index=6, text='只向内测用户开放。'),
                                   dict(source_index=5, text=name + '，打开软件就看得到。')],
                       ending='那你最想看哪颗星？', notes=[]) for name in ['星图', '夜景', '星空']]
        drafts[1]['paragraphs'][1]['text'] = '黑夜里也能看清星座了！夜景亮度调低了。'
        self.content = json.dumps({'drafts': drafts})
        row = self.create(mode='article_to_spoken', reference=source, topic='', audience='职场新人',
                          variant_count=3, structure='tech', prefix_prompt='前五秒要直戳痛点').json()
        self.service.process(row['id'])
        result = self.service.get(row['id'])
        self.assertEqual(result['status'], 'completed', result.get('error'))
        self.assertTrue(result['article_flow'])
        self.assertNotIn('roundup_count', result)
        self.assertEqual(result['request']['reference'], source)
        a, b, c = result['drafts']
        self.assertTrue(a['script'].startswith('星图上线夜间模式！\n\n星图，打开软件就看得到。\n\n只向内测用户开放。'))
        self.assertEqual(b['hooks'][0], '黑夜里也能看清星座了！')
        self.assertEqual(b['script'].count(b['hooks'][0]), 1)
        self.assertTrue(c['script'].startswith('其他角度？'))
        payload = json.loads(self.calls[0].content)
        brief = json.loads(payload['messages'][-1]['content'])
        self.assertEqual(brief['固定开场'], {'A': a['hooks'][0], 'B': b['hooks'][0]})
        self.assertNotIn('无关传言', str(brief))
        self.assertNotIn('打散原文', payload['messages'][0]['content'])
        self.assertEqual(len(self.calls), 1)

    def test_article_flow_ambiguous_lead_and_custom_instructions(self):
        for i, (source, prompt) in enumerate([
            ('标题只有一行。这里直接接正文。', ''),
            ('第一颗卫星升空了！\n作者：测试\n看这张照片吧！', '第一句用我给的原话'),
            ('刚刚，发布3个功能！\n图片\n我们只试了一个。', '数字全部换成汉字'),
        ]):
            self.content = json.dumps(dict(title='一篇', titles=['甲', '乙', '丙'],
                                           hooks=['从原文开始。', '另一种开头。', '继续说。'],
                                           perspective=perspective(), paragraphs=[dict(source_index=1, text='这是用来测试短文章的正文。')],
                                           ending='还有更多细节。', notes=[]))
            row = self.create(mode='article_to_spoken', topic='', request_id=str(i)*32, reference=source,
                              prefix_prompt=prompt).json()
            self.service.process(row['id'])
            result = self.service.get(row['id'])
            self.assertEqual(result['status'], 'completed', result.get('error'))
            self.assertEqual(result['hooks'][0], '从原文开始。')
            payload = json.loads(self.calls[-1].content)
            self.assertEqual(json.loads(payload['messages'][-1]['content'])['固定开场'], {})

    def test_article_flow_preserves_uncertainty_and_obeys_custom_hooks(self):
        source = '刚刚，望远镜看到了外星城市！一项有待验证的猜想\n作者：测试\n研究人员提出新解释！\n补充观测尚未完成。'
        takes = [dict(title=name, titles=['甲', '乙', '丙'], hooks=['另一个开头？', '证据呢？', '要等多久？'],
                      perspective=perspective(), paragraphs=[dict(source_index=3, text=name + '，这项猜想还有待验证。')],
                      ending='等进一步的观测。', notes=[]) for name in ['遥远星球', '记者', '观测']]
        self.content = json.dumps({'drafts': takes})
        row = self.create(mode='article_to_spoken', variant_count=3, reference=source, topic='',
                          variant_prompts=['', '用另一句开头', '']).json()
        self.service.process(row['id'])
        result = self.service.get(row['id'])
        self.assertEqual(result['status'], 'completed', result.get('error'))
        self.assertEqual(result['drafts'][0]['hooks'][0], '望远镜看到了外星城市？')
        self.assertEqual(result['drafts'][1]['hooks'][0], '另一个开头？')
        takes[0]['paragraphs'][0]['source_index'] = 20
        self.content = json.dumps({'drafts': takes})
        row = self.create(request_id='b'*32, mode='article_to_spoken', variant_count=3, reference=source).json()
        self.service.process(row['id'])
        self.assertEqual(self.service.get(row['id'])['status'], 'failed')

    def test_article_to_spoken_three_routes(self):
        source = '原文标题\n' + '只向测试用户开放。' * 1600
        drafts = [{'title': label, 'titles': ['标题一','标题二','标题三'],
                   'hooks': [f'{label}，公开了？', f'{label}，谁能用？', f'{label}，得等多久？'],
                   'perspective': perspective(), 'paragraphs': [dict(source_index=2, text=f'{label}这次更新，只有拿到邀请的人能打开。')],
                   'ending': '先看你的账号有没有收到邀请。', 'notes': ['确认测试范围。']}
                  for label in ['第一版','第二版','第三版']]
        self.assertTrue(self.client.get('/api/scripts/capabilities').json()['article_to_spoken'])
        self.content = json.dumps({'drafts': drafts})
        response = self.create(topic='', mode='article_to_spoken', reference=source, duration=180,
                               variant_count=3, structure='tech', industry='AI',
                               prefix_prompt='自然一点', variant_prompts=['短句','','加一个问题'])
        response.raise_for_status()
        sid = response.json()['id']
        with patch('script_service.collect_trends') as search:
            self.service.process(sid)
            search.assert_not_called()
        row = self.service.get(sid)
        self.assertEqual(row['status'], 'completed', row.get('error'))
        self.assertEqual(len(self.calls), 1)
        payload = json.loads(self.calls[0].content)
        messages = payload['messages']
        self.assertIn('科技博主解说', messages[0]['content'])
        self.assertIn('C 主线追问', messages[0]['content'])
        self.assertNotIn(source, messages[0]['content'])
        self.assertIn('短句', messages[1]['content'])
        brief = json.loads(messages[-1]['content'])
        self.assertEqual(brief['reference'], ['1 原文标题', '2 ' + source.split('\n')[1]])
        self.assertIn('540–720', brief['每稿节奏'])
        self.assertEqual(brief['IP 资料']['行业'], 'AI')
        for item, original in zip(row['drafts'], drafts):
            self.assertEqual(item['script'], '\n\n'.join([original['hooks'][0],original['paragraphs'][0]['text'],
                                                           perspective()['judgment'], perspective()['practice'],
                                                           original['ending']]))
            self.assertNotIn('body', item)
        self.assertEqual(self.client.get('/api/scripts?kind=article').json(), [])
        text = row['script'].replace(row['hooks'][0], row['hooks'][2])
        saved = self.client.put('/api/scripts/'+sid, json=dict(revision=row['revision'], title=row['title'],
                                                             script=text, select_index=1)).json()
        self.assertEqual(saved['drafts'][0]['script'], text)
        self.assertEqual(saved['script'], row['drafts'][1]['script'])
        self.assertEqual(saved['request']['reference'], source)

    def test_article_to_spoken_input_boundaries(self):
        for params in [dict(reference=' '), dict(reference='https://mp.weixin.qq.com/s/example'),
                       dict(reference='例'*30001), dict(reference='文章内容', content_kind='article')]:
            self.assertEqual(self.create(mode='article_to_spoken', **params).status_code, 422)
        self.assertEqual(self.create(mode='rewrite', reference='例'*12001).status_code, 422)
        self.assertEqual(self.create(mode='topic', content_kind='article', structure='tech').status_code, 422)
        self.assertFalse(self.calls)

    def test_article_to_spoken_rejects_missing_ending_and_repeated_middle(self):
        take = dict(title='示例', titles=['甲','乙','丙'], hooks=['甲','乙','丙'],
                    perspective=perspective(), paragraphs=[dict(source_index=1, text='这个功能只有内测用户才看得到。')], ending='先确认账号。', notes=[])
        for i, drafts in enumerate([[take]*3, [take,take,{**take, 'ending':''}]]):
            self.content = json.dumps({'drafts':drafts})
            row = self.create(request_id=str(i)*32, mode='article_to_spoken', reference='测试正文', variant_count=3).json()
            self.service.process(row['id'])
            self.assertEqual(self.service.get(row['id'])['status'], 'failed')
        self.assertEqual(len(self.calls), 2)

    def test_news_analysis_plans_and_rewrites_in_both_formats(self):
        article = '报道摘录：工具开始提供离线模式，目前仅开放给测试用户。'
        ideas = [{'topic': f'待查问题{i}', 'angle': f'切口{i}'} for i in range(10)]
        cases = [('spoken', 'plan'), ('spoken', 'rewrite'), ('article', 'plan'), ('article', 'rewrite')]
        for index, (kind, mode) in enumerate(cases):
            with self.subTest(kind=kind, mode=mode), patch('script_service.collect_trends') as search:
                compare = kind == 'spoken' and mode == 'rewrite'
                output = RESULT
                if mode == 'plan':
                    output = {'ideas': ideas}
                elif compare:
                    output = {'drafts': [{**RESULT, 'script': opening + article} for opening in RESULT['hooks']]}
                self.content = json.dumps(output)
                response = self.create(request_id=str(index)*32, content_kind=kind, mode=mode,
                                       structure='news_analysis', reference=article, variant_count=3 if compare else 1)
                response.raise_for_status()
                sid = response.json()['id']
                self.service.process(sid)
                self.assertEqual(self.service.get(sid)['status'], 'choosing' if mode == 'plan' else 'completed')
                messages = json.loads(self.calls[-1].content)['messages']
                brief = json.loads(messages[-1]['content'])
                self.assertEqual((brief['structure'], brief['reference']), ('新闻解读', article))
                expected = '值得查证的问题' if mode == 'plan' else '区分报道事实'
                self.assertIn(expected, messages[0]['content'])
                search.assert_not_called()

    def test_article_plan_drafts_and_separate_history(self):
        legacy = self.create().json()
        old_request = legacy['request'].copy()
        old_request.pop('content_kind')
        old_request.pop('article_length')
        self.service.update(legacy['id'], request=old_request)
        self.content = json.dumps({'ideas': [{'topic': f'问题{i}', 'angle': f'角度{i}'} for i in range(10)]})
        row = self.create(request_id='b'*32, content_kind='article', mode='plan',
                          article_length=2500, structure='explain', prefix_prompt='面向入门读者').json()
        sid = row['id']
        self.service.process(sid)
        planned = self.service.get(sid)
        self.assertEqual(planned['status'], 'choosing')
        self.assertIn('微信公众号选题', json.loads(self.calls[-1].content)['messages'][0]['content'])
        action = {'revision': planned['revision'], 'indices': [2, 7]}
        path = '/api/scripts/' + sid
        wrong = {**row['request'], 'content_kind': 'spoken'}
        self.assertEqual(self.client.post(path+'/write', json={**action, 'settings': wrong}).status_code, 400)
        self.assertEqual(self.client.post(path+'/write', json=action).status_code, 200)
        self.content = json.dumps(RESULT)
        self.service.process(sid)
        final = self.client.get(path).json()
        self.assertEqual([d['idea_index'] for d in final['drafts']], [2, 7])
        payload = json.loads(self.calls[-1].content)
        self.assertEqual(payload['response_format']['json_schema']['name'], 'wechat_article')
        self.assertIn('微信公众号编辑', payload['messages'][0]['content'])
        brief = json.loads(payload['messages'][-1]['content'])
        self.assertEqual((brief['article_length'], brief['structure'], brief['topic']), (2500, '科普解读', '问题7'))
        self.assertNotIn('duration', brief)
        self.assertEqual([r['id'] for r in self.client.get('/api/scripts').json()], [legacy['id']])
        self.assertEqual([r['id'] for r in self.client.get('/api/scripts?kind=article').json()], [sid])
        self.assertEqual(len(self.client.get('/api/scripts?kind=all').json()), 2)
        edit = {'revision': final['revision'], 'title':'新标题', 'script':'编辑后的第一段。\n\n第二段。'}
        self.assertEqual(self.client.put(path, json=edit).status_code, 200)
        self.assertEqual(self.client.get(path+'/export').text, edit['title']+'\n\n'+edit['script']+'\n')

    def test_invalid_inputs_and_missing_credentials_do_not_submit(self):
        self.assertEqual(self.create(topic='   ').status_code, 422)
        self.assertEqual(self.create(mode='rewrite', reference='').status_code, 422)
        self.assertEqual(self.create(duration=999).status_code, 422)
        with patch.object(self.writer, 'key', return_value=''):
            self.assertEqual(self.create().status_code, 503)
        self.assertFalse(self.calls)
        self.assertFalse(self.service.records)

    def test_real_provider_contract_and_complete_draft(self):
        row = self.completed()
        self.assertEqual(row['status'], 'completed')
        self.assertEqual(row['script'], RESULT['script'])
        request = self.calls[-1]
        self.assertEqual(request.url.host, 'openrouter.ai')
        self.assertEqual(request.headers['authorization'], 'Bearer ' + KEY)
        payload = json.loads(request.content)
        self.assertEqual(payload['model'], DEFAULT_MODEL)
        self.assertEqual(payload['response_format']['type'], 'json_schema')
        self.assertIn('不虚构个人经历', payload['messages'][0]['content'])
        self.assertEqual(row['usage']['cost'], 0.003)
        self.assertNotIn(KEY, json.dumps(row))

    def test_duplicate_submission_is_charged_only_once_and_conflicts_reject(self):
        first = self.create().json()
        self.assertEqual(self.create().json()['id'], first['id'])
        self.assertEqual(self.service.pending.qsize(), 1)
        self.assertEqual(self.create(topic='不同的主题').status_code, 409)
        self.service.process(first['id'])
        self.service.process(first['id'])
        self.assertEqual(len(self.calls), 1)

    def test_save_export_reload_and_stale_revision(self):
        row = self.completed()
        path = '/api/scripts/' + row['id']
        changes = {'revision': row['revision'], 'title': '修改后的标题', 'script': '这是手动修改并保存的正文。'}
        saved = self.client.put(path, json=changes)
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(self.client.put(path, json=changes).status_code, 409)
        output = self.client.get(path + '/export')
        self.assertIn(changes['script'], output.text)
        self.assertIn('attachment;', output.headers['content-disposition'])
        restored = ScriptService(self.service.root, writer=self.writer, start=False)
        self.assertEqual(restored.get(row['id'])['script'], changes['script'])
        listing = self.client.get('/api/scripts').json()[0]
        self.assertNotIn('script', listing)
        self.assertNotIn('request', listing)

    def test_provider_errors_are_actionable_and_do_not_leak_key_or_retry(self):
        self.failure = 402
        row = self.completed()
        self.assertEqual(row['status'], 'failed')
        self.assertIn('额度不足', row['error'])
        self.assertNotIn(KEY, json.dumps(row))
        self.assertEqual(len(self.calls), 1)

    def test_compare_prompts_select_edit_export_and_reopen(self):
        drafts = [{**RESULT, 'title': f'{label} 的标题', 'script': label + RESULT['script'],
                   'notes': [label]} for label in 'ABC']
        self.content = json.dumps({'drafts': drafts}, ensure_ascii=False)
        row = self.create(variant_count=3, prefix_prompt='像和朋友聊天', variant_prompts=['提问', '', '给建议']).json()
        self.service.process(row['id'])
        path = '/api/scripts/' + row['id']
        ready = self.client.get(path).json()
        self.assertEqual((ready['status'], ready['drafts'], ready['selected_index']), ('completed', drafts, 0))
        self.assertEqual(len(self.calls), 1)
        messages = json.loads(self.calls[0].content)['messages']
        self.assertIn('像和朋友聊天', messages[1]['content'])
        self.assertIn('仅用于文案 C', messages[1]['content'])
        self.assertIn('提问', messages[1]['content'])
        self.assertNotIn('仅用于文案 B', messages[1]['content'])
        self.assertIn('为什么 AI 产品没人买单', messages[-1]['content'])
        changes = {'revision': ready['revision'], 'title': '编辑的 A 稿', 'script': '已编辑的正文', 'select_index': 2}
        saved = self.client.put(path, json=changes).json()
        self.assertEqual(saved['selected_index'], 2)
        self.assertEqual(saved['notes'], ['C'])
        self.assertEqual(saved['drafts'][0]['script'], changes['script'])
        self.assertEqual(self.client.put(path, json=changes).status_code, 409)
        self.assertEqual(saved['script'], drafts[2]['script'])
        self.assertIn(saved['script'], self.client.get(path + '/export').text)
        self.assertNotIn('drafts', self.client.get('/api/scripts').json()[0])
        reopened = ScriptService(self.service.root, writer=self.writer, start=False).get(row['id'])
        self.assertEqual(reopened, saved)

    def test_missing_or_repeated_drafts_fail_without_resubmitting(self):
        for index, count in enumerate((1, 3)):
            self.content = json.dumps({'drafts': [RESULT] * count})
            row = self.create(request_id=str(index)*32, variant_count=3).json()
            self.service.process(row['id'])
            self.assertEqual(self.service.get(row['id'])['status'], 'failed')
        self.assertEqual(len(self.calls), 2)

    def test_profile_only_generates_three_topics_and_restores_profile(self):
        profile = dict(ip_name='大薇姐', industry='企业服务', audience='小企业主',
                       strengths='解释术语', bio='分享开公司时常见的问题')
        topics = ['怎样选择注册地？', '第一年如何安排预算？', '办理之前准备哪些资料？']
        self.content = json.dumps({'drafts': [{**RESULT, 'topic': topic, 'script': topic + RESULT['script']}
                                              for topic in topics]})
        row = self.create(mode='profile', topic='', variant_count=3, **profile).json()
        self.service.process(row['id'])
        ready = self.service.get(row['id'])
        self.assertEqual([d['topic'] for d in ready['drafts']], topics)
        payload = json.loads(self.calls[0].content)
        brief = json.loads(payload['messages'][-1]['content'])
        self.assertEqual(brief['audience'], profile['audience'])
        self.assertEqual(set(brief['IP 资料'].values()), set(profile.values()) - {profile['audience']})
        saved = self.client.put('/api/scripts/' + row['id'], json={'select_index': 2, 'revision': ready['revision'],
                                'title': ready['title'], 'script': ready['script']}).json()
        self.assertEqual(saved['topic'], topics[2])
        for key, value in profile.items():
            self.assertEqual(saved['request'][key], value)

    def test_profile_validation_and_duplicate_topic_detection(self):
        self.assertEqual(self.create(mode='profile', variant_count=3, topic='').status_code, 422)
        self.assertEqual(self.create(mode='profile', industry='教育', variant_count=1).status_code, 422)
        self.content = json.dumps({'drafts': [{**RESULT, 'topic': '同一个问题？', 'script': label + RESULT['script']}
                                              for label in 'ABC']})
        row = self.create(mode='profile', variant_count=3, industry='教育', topic='').json()
        self.service.process(row['id'])
        self.assertIn('重复选题', self.service.get(row['id'])['error'])

    def test_single_draft_record_from_previous_release(self):
        row = self.completed()
        legacy = row['request'].copy()
        for name in ('variant_count', 'variant_prompts', 'prefix_prompt', 'ip_name', 'industry', 'strengths', 'bio'):
            del legacy[name]
        self.service.update(row['id'], request=legacy)
        self.assertEqual(self.create().json()['id'], row['id'])
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(json.loads(self.calls[0].content)['messages']), 2)

    def topic_plan(self, request_id='a'*32):
        ideas = [{'topic': f'怎样处理第 {i+1} 个问题？', 'angle': f'第 {i+1} 个具体切口'} for i in range(10)]
        self.content = json.dumps({'ideas': ideas}, ensure_ascii=False)
        row = self.create(request_id=request_id, mode='plan', topic='', ip_name='示例讲师').json()
        self.service.process(row['id'])
        planned = self.service.get(row['id'])
        self.assertEqual(planned['status'], 'choosing')
        self.assertEqual(planned['script'], '')
        self.assertEqual(planned['ideas'], ideas)
        return planned

    def test_one_several_or_all_write_exactly_selected_topics(self):
        for rid, selected in [('a', [6]), ('b', [0, 4, 9]), ('c', list(range(10)))]:
            row = self.topic_plan(rid*32)
            path = '/api/scripts/' + row['id']
            self.assertEqual(json.loads(self.calls[-1].content)['response_format']['json_schema']['name'], 'topic_plan')
            before = len(self.calls)
            action = {'indices': selected, 'revision': row['revision']}
            self.assertEqual(self.client.post(path+'/write', json=action).status_code, 200)
            self.assertEqual(self.client.post(path+'/write', json=action).status_code, 409)
            self.content = json.dumps(RESULT)
            self.service.process(row['id'])
            saved = self.service.get(row['id'])
            self.assertEqual(saved['status'], 'completed')
            self.assertEqual([draft['idea_index'] for draft in saved['drafts']], selected)
            self.assertEqual(len(self.calls)-before, len(selected))
            for call, idx in zip(self.calls[before:], selected):
                payload = json.loads(call.content)
                brief = json.loads(payload['messages'][-1]['content'])
                self.assertEqual(brief['topic'], row['ideas'][idx]['topic'])
                self.assertEqual(brief['选中的内容切口'], row['ideas'][idx]['angle'])
            self.assertEqual(self.client.post(path+'/write',json={**action,'revision':saved['revision']}).status_code,400)
            self.assertEqual(self.client.put(path,json={'revision':saved['revision'],'title':'已编辑','script':'已保存正文',
                                                       'select_index':len(selected)-1}).json()['topic'], row['ideas'][selected[-1]]['topic'])

    def test_recent_sources_follow_selected_idea_into_script(self):
        source = dict(platform='youtube', title='一项新研究', url='https://www.youtube.com/watch?v=test',
                      date='2026-12-01T00:00:00+00:00', outlet='频道', summary='新的对照实验', canonical='')
        second = {**source, 'title':'另一条研究线索'}
        ideas = [dict(topic=f'问题{i}',angle=f'切口{i}',source_id=1+i%2) for i in range(10)]
        row = self.create(mode='plan', topic_sources=['youtube']).json()
        self.content = json.dumps({'ideas':ideas})
        with patch('script_service.collect_sources',return_value=[source,second]) as fetch:
            self.service.process(row['id'])
            plan = self.service.get(row['id'])
            self.assertEqual(plan['ideas'][1]['source'], second)
            self.client.post('/api/scripts/'+row['id']+'/write',json={'revision':plan['revision'],'indices':[1]}).raise_for_status()
            self.content = json.dumps(RESULT)
            self.service.process(row['id'])
            self.assertEqual(self.service.get(row['id'])['status'], 'completed')
            fetch.assert_called_once_with(['youtube'])
        message = json.loads(self.calls[-1].content)['messages'][-1]
        self.assertEqual(json.loads(message['content'])['此选题的原始线索'],second)

    def test_failed_source_request_stops_before_model(self):
        row = self.create(mode='plan',topic_sources=['x']).json()
        with patch('script_service.collect_sources',side_effect=RuntimeError('X 暂时无法读取')):
            self.service.process(row['id'])
        self.assertEqual(self.service.get(row['id'])['status'],'failed')
        self.assertFalse(self.calls)

    def test_optional_weekly_trends_without_extra_feeds(self):
        source = {'platform':'news','title':'本周新进展','url':'https://example.org/report'}
        ideas = [dict(topic=f'问题{i}',angle='切口',source_id=1 if i==0 else 0) for i in range(10)]
        self.content = json.dumps({'ideas':ideas})
        row = self.create(mode='plan',trend_mode=True,industry='科技').json()
        with patch('script_service.collect_trends',return_value=([source],'')) as search:
            self.service.process(row['id'])
        search.assert_called_once_with(row['request']['topic'],'科技',[])
        saved = self.service.get(row['id'])
        self.assertEqual(saved['ideas'][0]['source'],source)
        self.assertNotIn('source',saved['ideas'][1])

    def test_explicit_evergreen_skips_all_search(self):
        self.content = json.dumps({'ideas':[dict(topic=f'问题{i}',angle='常规切口') for i in range(10)]})
        row = self.create(mode='plan',trend_mode=False,topic_sources=['x']).json()
        with patch('script_service.collect_trends') as news, patch('script_service.collect_sources') as feeds:
            self.service.process(row['id'])
        news.assert_not_called()
        feeds.assert_not_called()
        self.assertEqual(self.service.get(row['id'])['status'],'choosing')

    def test_partial_stop_resume_and_prevent_invalid_selections(self):
        row = self.topic_plan()
        path = '/api/scripts/' + row['id']
        for invalid in ([], [10], [-1], [1, 1]):
            self.assertIn(self.client.post(path+'/write',json={'indices':invalid,'revision':row['revision']}).status_code,
                          [400, 422])
        self.client.post(path+'/write',json={'indices':[1, 7, 9],'revision':row['revision']}).raise_for_status()
        second = row['ideas'][7]['topic']
        def stop_on_second(values, angle, focus):
            if values.topic == second:
                self.client.post(path+'/cancel')
            return dict(RESULT), {}
        with patch.object(self.writer,'generate',side_effect=stop_on_second):
            self.service.process(row['id'])
        partial = self.service.get(row['id'])
        self.assertEqual([d['idea_index'] for d in partial['drafts']], [1])
        self.assertEqual(partial['status'], 'completed')
        self.assertEqual(ScriptService(self.service.root,writer=self.writer,start=False).get(row['id']), partial)
        self.client.post(path+'/write',json={'indices':[7,9],'revision':partial['revision']}).raise_for_status()
        self.content = json.dumps(RESULT)
        self.service.process(row['id'])
        self.assertEqual([d['idea_index'] for d in self.service.get(row['id'])['drafts']], [1,7,9])

    def test_invalid_model_json_is_not_presented_as_success(self):
        self.content = 'not valid JSON ' + KEY
        row = self.completed()
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['script'], '')
        self.assertNotIn(KEY, json.dumps(row))

    def test_cancel_before_and_during_generation_preserves_cancelled_state(self):
        first = self.create().json()
        self.client.post('/api/scripts/' + first['id'] + '/cancel')
        self.service.process(first['id'])
        self.assertFalse(self.calls)
        second = self.create(request_id='b' * 32).json()
        def cancel_during_request(values):
            self.client.post('/api/scripts/' + second['id'] + '/cancel')
            return RESULT, {}
        with patch.object(self.writer, 'generate', side_effect=cancel_during_request):
            self.service.process(second['id'])
        self.assertEqual(self.service.get(second['id'])['status'], 'cancelled')
        self.assertEqual(self.service.get(second['id'])['script'], '')

    def test_restart_marks_unfinished_drafts_without_resubmitting(self):
        row = self.create().json()
        self.service.update(row['id'], status='running')
        restored = ScriptService(self.service.root, writer=self.writer, start=False)
        self.assertEqual(restored.get(row['id'])['status'], 'failed')
        self.assertEqual(restored.pending.qsize(), 0)
        self.assertFalse(self.calls)

    def test_connection_keeps_secret_out_of_files_and_responses(self):
        result = self.client.post('/api/scripts/connection', json={'api_key': KEY})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()['configured'])
        self.assertNotIn(KEY, result.text)
        self.assertNotIn(KEY.encode(), self.writer.secret.read_bytes())
        self.assertEqual(self.writer.key(), KEY)
        self.assertEqual([m['id'] for m in self.writer.models()], [DEFAULT_MODEL])
        self.assertTrue(all(r.method == 'GET' for r in self.calls))

    def test_active_queue_is_bounded_and_unknown_models_reject(self):
        self.assertEqual(self.create(model='other/provider').status_code, 400)
        for c in 'abc':
            self.assertEqual(self.create(request_id=c*32).status_code, 200)
        self.assertEqual(self.create(request_id='d'*32).status_code, 429)
        self.assertFalse(self.calls)


if __name__ == '__main__':
    unittest.main()
