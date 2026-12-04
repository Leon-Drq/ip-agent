import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from topic_sources import collect_sources


class SourceTests(unittest.TestCase):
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
