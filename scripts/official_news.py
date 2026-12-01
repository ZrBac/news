"""Read the dated entries published by the official news lists."""
import json
import re
from datetime import date, timedelta
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

from collect_housing_prices import Document


class DatedList(HTMLParser):
    """The statistics and railway lists both publish a title and date in each li."""
    def __init__(self):
        super().__init__()
        self.rows = []
        self.link = None
        self.text = []

    def handle_starttag(self, tag, attrs):
        if tag == 'li':
            self.link, self.text = None, []
        elif tag == 'a' and not self.link:
            attrs = dict(attrs)
            if attrs.get('title') and attrs.get('href'):
                self.link = (attrs['title'], attrs['href'])

    def handle_data(self, data):
        if self.link:
            self.text.append(data)

    def handle_endtag(self, tag):
        if tag == 'li' and self.link:
            # The date printed next to the headline can differ from the URL date.
            stamp = re.search(r'\(?\s*(\d{4}-\d{2}-\d{2})\s*\)?\s*$', ''.join(self.text))
            if stamp:
                self.rows.append((*self.link, stamp[1]))
            self.link = None


def official_url(base, href, path):
    url = urljoin(base, href)
    parts = urlsplit(url)
    if parts.scheme == 'https' and parts.netloc == urlsplit(base).netloc and re.fullmatch(path, parts.path):
        return url
    return ''


def date_rows(source, body, get):
    base = source['url']
    kind = source['format']
    if kind == 'gov-policy':
        rows = json.loads(body)
        if not isinstance(rows, list):
            raise ValueError('Missing policy documents')
        return [(row.get('TITLE'), official_url(base, row.get('URL') or '', r'/zhengce/(?:[^/]+/)*content_\d+\.htm'),
                 row.get('DOCRELPUBTIME')) for row in rows[:120] if isinstance(row, dict)]

    if kind == 'deepseek-news':
        # The navigation link always points to the latest announcement. Its sidebar
        # lists individual permalinks and dates, including multiple updates per year.
        path = r'/zh-cn/news/news\d{4,8}/'
        latest = next((official_url(base, href, path) for href, label in Document(body).links
                       if label == '新闻' and official_url(base, href, path)), '')
        if not latest:
            raise ValueError('Missing DeepSeek news index')
        rows = []
        for href, label in Document(get(latest).decode('utf-8')).links:
            stamp = re.fullmatch(r'(.+?)\s+(20\d{2}/\d{2}/\d{2})', label)
            if stamp:
                rows.append((stamp[1], official_url(base, href, path), stamp[2].replace('/', '-')))
        return rows

    if kind == 'stepfun-news':
        # The public board ships its dated cards as static data in the page's
        # versioned module. Read only the JSON string literals, without executing it.
        src = re.search(r'<script\b[^>]*\bsrc="([^"]*/assets/index-[\w-]+\.js)"', body)
        module = official_url(base, src[1], r'/assets/index-[\w-]+\.js') if src else ''
        if not module:
            raise ValueError('Missing StepFun news board')
        cards = re.finditer(r'\{slug:"([a-z0-9-]+)",date:"(\d{4}-\d{2}-\d{2})",'
                            r'(?:dateLabel:"[^"]*",)?title:("(?:[^"\\]|\\.)*")', get(module).decode('utf-8'))
        return [(json.loads(m[3]), urljoin(base, '/news/' + m[1]), m[2]) for m in cards]

    parser = DatedList()
    parser.feed(body)
    path = (r'/sj/zxfb/\d{6}/t\d{8}_\d+\.html' if kind == 'nbs-data' else
            r'/mormhweb/zxdt/\d{6}/t\d{8}_\d+\.html')
    return [(title, official_url(base, href, path), day) for title, href, day in parser.rows]


def collect_rows(source, data, today, get):
    rows = date_rows(source, data.decode('utf-8-sig'), get)
    found = {}
    recognized = False
    for title, url, stamp in rows:
        if not title or not url or not isinstance(stamp, str):
            continue
        try:
            published = date.fromisoformat(stamp)
        except ValueError:
            continue
        recognized = True
        if today - timedelta(days=30) <= published <= today:
            found.setdefault(url, (title, url, stamp))
    if not recognized:
        raise ValueError('No recognized dated entries in official source')
    return list(found.values())


def railway_terms(body):
    text = Document(body.decode('utf-8')).text
    effective = re.search(r'本公告自20\d{2}年\d{1,2}月\d{1,2}日起(?:施行|实施|执行)', text)
    terms = re.search(r'购票人通过铁路12306[^。；]{4,85}?开具电子发票(?:（铁路电子客票）)?(?=[；。])', text)
    return '。'.join(m[0] for m in (effective, terms) if m) + '。' if effective or terms else ''
