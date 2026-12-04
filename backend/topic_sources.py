"""Recent references from selected feeds and optional searches by topic or industry."""
import re
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from time import monotonic
from typing import Literal
from urllib.parse import urlsplit
from urllib.request import getproxies
from xml.etree import ElementTree as ET

import httpx


SourceKey = Literal['aihot', 'x', 'youtube', 'hn']
NAMES = {'aihot': 'AIHOT 精选', 'x': 'X 帖子', 'youtube': 'YouTube 科技频道', 'hn': 'Hacker News'}
CHANNELS = ('UCbfYPyITQ-7l4upoX8nvctg', 'UCP7jMXSY2xbc3KCAE0MHQ-A', 'UCsBjURrPoezykLs9EqgamOA')
ATOM = '{http://www.w3.org/2005/Atom}'
_cache = {}
_aihot_etag = ''
_aihot_retry_at = 0


def web_url(value):
    try:
        parts = urlsplit(value or '')
        if parts.scheme in ('https', 'http') and parts.hostname and not parts.username and not parts.password:
            return value
    except ValueError:
        pass
    return ''


def entry(title, url, date, outlet, summary='', canonical=''):
    return {'title': (title or '').strip()[:280], 'url': web_url(url), 'date': date,
            'outlet': outlet[:120], 'summary': (summary or '').strip()[:600], 'canonical': web_url(canonical)}


def fetch_entries(client, key, now, use_cache):
    if key == 'aihot':
        global _aihot_etag, _aihot_retry_at
        if use_cache and monotonic() < _aihot_retry_at:
            raise RuntimeError('AIHOT 正在限流，请稍后重试或取消该来源。')
        headers = {'User-Agent':'aihot-api/2.0.0'}
        if use_cache and _aihot_etag and key in _cache:
            headers['If-None-Match'] = _aihot_etag
        response = client.get('https://aihot.news/api/v1/items',
                              params={'mode':'selected', 'window':'7d', 'by':'published', 'limit':30},
                              headers=headers)
        if response.status_code == 304 and 'If-None-Match' in headers:
            yield from _cache[key][1]
            return
        if response.status_code == 429 and use_cache:
            delay = response.headers.get('Retry-After', '')
            _aihot_retry_at = monotonic() + (int(delay) if delay.isdecimal() else 3600)
            raise RuntimeError('AIHOT 正在限流，请稍后重试或取消该来源。')
        response.raise_for_status()
        for item in response.json()['items']:
            yield entry(item['title'], item['links']['original'], item['publishedAt'], item['source']['name'],
                        item.get('summary'), item['links']['aihot'])
        if use_cache:
            _aihot_etag = response.headers.get('ETag','')
    elif key == 'youtube':
        for channel in CHANNELS:
            response = client.get('https://www.youtube.com/feeds/videos.xml', params={'channel_id':channel})
            response.raise_for_status()
            for video in ET.fromstring(response.content).findall(ATOM+'entry'):
                video_id = video.findtext('{http://www.youtube.com/xml/schemas/2015}videoId', '')
                if re.fullmatch(r'[\w-]{11}', video_id):
                    yield entry(video.findtext(ATOM+'title'), 'https://www.youtube.com/watch?v='+video_id,
                                video.findtext(ATOM+'published'), video.findtext(ATOM+'author/'+ATOM+'name','YouTube'),
                                video.findtext('.//{http://search.yahoo.com/mrss/}description',''))
    else:
        cutoff = int((now-timedelta(days=7)).timestamp())
        params = {'tags':'story', 'numericFilters':f'created_at_i>{cutoff}', 'hitsPerPage':50}
        if key == 'x':
            params.update(query='x.com', restrictSearchableAttributes='url')
        response = client.get('https://hn.algolia.com/api/v1/search', params=params)
        response.raise_for_status()
        for hit in response.json()['hits']:
            url = web_url(hit.get('url'))
            if not url:
                continue
            parts = urlsplit(url)
            date = hit['created_at']
            outlet = parts.hostname
            if key == 'x':
                post = re.fullmatch(r'/([\w]+)/(?:(?:status|article)/)([0-9]{15,20})/?', parts.path)
                if parts.hostname not in ('x.com', 'www.x.com') or not post:
                    continue
                date = datetime.fromtimestamp(((int(post[2]) >> 22)+1288834974657)/1000, timezone.utc).isoformat()
                outlet = '@'+post[1]
            yield entry(hit['title'], url, date, outlet, canonical='https://news.ycombinator.com/item?id='+hit['objectID'])


def collect_sources(keys, *, transport=None, now=None):
    now = now or datetime.now(timezone.utc)
    proxies = getproxies() if transport is None else {}
    result = []
    with httpx.Client(transport=transport, proxy=proxies.get('https') or proxies.get('all'), trust_env=False,
                      timeout=httpx.Timeout(14, connect=6)) as client:
        for key in dict.fromkeys(keys):
            expiry, rows = _cache.get(key, (0, [])) if transport is None else (0, [])
            try:
                if monotonic() >= expiry:
                    rows = list(fetch_entries(client, key, now, transport is None))
                    if transport is None:
                        _cache[key] = (monotonic()+600, rows)
                chosen = []
                seen = set()
                for row in rows:
                    if not row['date'] or not row['url'] or not row['title'] or row['url'] in seen:
                        continue
                    when = datetime.fromisoformat(row['date'].replace('Z','+00:00'))
                    if when.tzinfo and now-timedelta(days=7) <= when <= now:
                        chosen.append(dict(row, platform=key, date=when.isoformat()))
                        seen.add(row['url'])
                if key == 'youtube':
                    chosen.sort(key=lambda item: item['date'], reverse=True)
            except (httpx.HTTPError, ValueError, TypeError, KeyError, ET.ParseError) as exc:
                raise RuntimeError(f'{NAMES[key]} 暂时无法读取，请稍后重试或取消该来源。') from exc
            if not chosen:
                raise RuntimeError(f'{NAMES[key]} 近七天没有可核实的线索，请取消该来源或换一个。')
            result.extend(chosen[:12])
    return result


def news_query(text):
    text = re.sub(r'^(?:请|帮我|查找|搜索|找一下|找一些|找找|关注)+', '', text.strip())
    text = re.sub(r'(?:过去|最近|近)(?:一周|[七7]天)(?:发生)?的?', '', text)
    return re.sub(r'(?:内容分享|分享|科普)$', '', text).strip(' ，。？！')[:160]


def title_matches(query, title):
    title = title.casefold()
    words = re.findall(r'[a-z0-9]+|[\u3400-\u9fff]+', query.casefold())
    for word in words:
        if word.isascii():
            if re.search(r'(?<![a-z0-9])'+re.escape(word)+r'(?![a-z0-9])', title):
                return True
        elif word in title or any(word[i:i+2] in title for i in range(len(word)-1)):
            return True
    return not words


def weekly_news(client, query, now):
    response = client.get('https://news.google.com/rss/search', params={
        'q': query+' when:7d', 'hl':'zh-CN', 'gl':'CN', 'ceid':'CN:zh-Hans'})
    response.raise_for_status()
    channel = ET.fromstring(response.content).find('channel')
    if channel is None:
        raise ValueError('Invalid news feed')
    stories = []
    seen = set()
    for item in channel.findall('item'):
        try:
            published = parsedate_to_datetime(item.findtext('pubDate',''))
        except (ValueError, TypeError, OverflowError):
            continue
        if not published.tzinfo or not now-timedelta(days=7) <= published <= now:
            continue
        outlet = item.findtext('source') or 'Google 新闻'
        title = (item.findtext('title') or '').removesuffix(' - '+outlet).strip()
        row = entry(title, item.findtext('link'), published.isoformat(), outlet)
        if row['url'] and title and title not in seen and title_matches(query, title):
            stories.append(dict(row, platform='news'))
            seen.add(title)
            if len(stories) == 12:
                break
    return stories


def collect_trends(topic, industry, extra_sources, *, transport=None, now=None):
    now = now or datetime.now(timezone.utc)
    proxies = getproxies() if transport is None else {}
    notices = []
    stories = []
    searched = False
    # Only the topic/direction or industry is used as a public search query.
    with httpx.Client(transport=transport, proxy=proxies.get('https') or proxies.get('all'),
                      trust_env=False, timeout=httpx.Timeout(14, connect=6)) as client:
        try:
            for query in dict.fromkeys((news_query(topic), news_query(industry))):
                if not query:
                    continue
                stories = weekly_news(client, query, now)
                searched = True
                if stories:
                    break
        except (httpx.HTTPError, ValueError, ET.ParseError):
            notices.append('相关新闻搜索暂时不可用。')
    for key in extra_sources:
        try:
            stories.extend(collect_sources([key], transport=transport, now=now))
        except RuntimeError as exc:
            notices.append(str(exc))
    if not stories and not searched:
        raise RuntimeError('未能检索到本周线索。' + ''.join(notices))
    if not stories:
        notices.append('本周未检索到匹配线索，本轮按 IP 资料策划。')
    return stories, ' '.join(notices)
