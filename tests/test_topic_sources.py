import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from topic_sources import collect_sources, collect_trends


class SourceTests(unittest.TestCase):
    def test_weekly_search_fallback_dates_and_relevance(self):
        now = datetime(2026, 12, 4, tzinfo=timezone.utc)
        queries = []
        def transport(request):
            query = request.url.params['q']
            queries.append(query)
            items = ''
            if query.startswith('人工智能'):
                for date, title in [('03 Dec','人工智能最新研究'),('25 Nov','人工智能旧闻'),('03 Dec','天气预报')]:
                    items += f'<item><title>{title}</title><pubDate>{date} 2026 01:00:00 GMT</pubDate><link>https://example.org/1</link><source>报社</source></item>'
            return httpx.Response(200,text='<rss><channel>'+items+'</channel></rss>')
        rows, notice = collect_trends('特定方向','人工智能分享',[],transport=httpx.MockTransport(transport),now=now)
        self.assertEqual(queries,['特定方向 when:7d','人工智能 when:7d'])
        self.assertEqual([row['title'] for row in rows],['人工智能最新研究'])
        self.assertEqual(notice,'')

    def test_x_post_date_is_not_hn_share_date(self):
        now = datetime(2026, 12, 4, tzinfo=timezone.utc)
        def hit(days, domain='x.com'):
            posted = now - timedelta(days=days)
            post_id = (int(posted.timestamp()*1000)-1288834974657) << 22
            return {'objectID':'456', 'created_at':now.isoformat(), 'title':'分享', 'url':f'https://{domain}/person/status/{post_id}'}
        hits = [hit(8), hit(2,'example.org'), hit(1), hit(1)]
        def transport(request):
            self.assertEqual(request.url.host, 'hn.algolia.com')
            return httpx.Response(200, json={'hits':hits})
        rows = collect_sources(['x'], transport=httpx.MockTransport(transport), now=now)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['date'], (now-timedelta(days=1)).isoformat())
        self.assertEqual(rows[0]['url'], hits[-1]['url'])

    def test_undated_or_empty_results_are_not_news(self):
        item = {'title':'待考证', 'publishedAt':None, 'links':{'original':'https://example.org/', 'aihot':'https://aihot.news/items/1'},
                'source':{'name':'示例'}}
        with self.assertRaisesRegex(RuntimeError,'近七天没有'):
            collect_sources(['aihot'], transport=httpx.MockTransport(lambda r: httpx.Response(200,json={'items':[item]})))
