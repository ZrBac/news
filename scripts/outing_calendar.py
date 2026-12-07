"""Read dated sessions from Hangzhou Library's official monthly programme."""
import hashlib
import re
from datetime import datetime
from urllib.parse import urljoin, urlsplit

import collect_news as news

INDEX = 'https://www.zjhzlib.cn/hdyghz/index.htm'
MONTH = re.compile(r'杭州图书馆\s*(\d{4})年\s*(\d{1,2})月活动一览')
DATE = re.compile(r'^(\d{1,2})月\s*(\d{1,2})日\s*(?:[（(](?:周|星期)[一二三四五六日天][)）])?\s*([0-2]?\d[:：][0-5]\d)')
CHILD = re.compile(r'亲子|少儿|儿童|青少年|成长体验营|绘本故事|小学生|小朋友|幼儿')
CLOSED = re.compile(r'已取消|取消举办|延期|暂停|名额已满|报名已满|报名已截止')


def monthly_sessions(page, url, days, now):
    heading = re.search(r'<title[^>]*>(.*?)</title>', page, re.I | re.S)
    month = MONTH.search(news.plain(heading[1])) if heading else None
    publication = re.search(r'时间[：:]\s*(\d{4}-\d{2}-\d{2})', news.plain(page))
    if not month or not publication:
        return []
    published = datetime.fromisoformat(publication[1]).replace(tzinfo=news.BEIJING)
    if published > now:
        return []
    sessions = []
    for table in re.findall(r'<table\b[^>]*>(.*?)</table>', page, re.I | re.S):
        header = False
        section = ''
        for row in re.findall(r'<tr\b[^>]*>(.*?)</tr>', table, re.I | re.S):
            cells = [news.plain(c) for c in re.findall(r'<t[dh]\b[^>]*>(.*?)</t[dh]>', row, re.I | re.S)]
            if cells == ['活动名称', '时间', '活动地点', '参与方式']:
                header = True
                continue
            if len(cells) == 1:
                section = cells[0]
            if not header or len(cells) != 4:
                continue
            name, when, venue, booking = cells
            match = DATE.match(when)
            if not match or int(match[1]) != int(month[2]) or not venue or not booking:
                continue
            day = f'{month[1]}-{int(match[1]):02d}-{int(match[2]):02d}'
            if day not in days or int(match[3].replace('：', ':').split(':')[0]) > 23:
                continue
            if (CHILD.search(section + name + venue + booking) or CLOSED.search(' '.join(cells))
                    or news.LOCAL_EXCLUDED.search(name) or news.LOCAL_NOISE.search(name)
                    or re.search(r'线上|直播|云端', venue)):
                continue
            # Use the room actually listed in this row. A library-hosted outdoor
            # event does not inherit an indoor label from its organizer.
            indoor = bool(re.search(r'室|教室|厅|阅览区|读者交流区|报告厅', venue)) and not re.search(r'室外|户外|露天', venue)
            booking = re.split(r'咨询电话', booking)[0].strip()
            sessions.append({'id': 'hzlib-' + hashlib.sha256((day + name + venue).encode()).hexdigest()[:16],
                'title': name, 'url': url, 'sourceName': '杭州图书馆月历', 'sourceStatus': 'verified',
                'publishedAt': news.iso(published), 'verifiedAt': news.iso(now), 'excerpt': when + '，' + venue,
                'facts': [{'kind': 'date', 'text': when}, {'kind': 'booking', 'text': booking}],
                'outing': {'eventName': name, 'start': day, 'end': day, 'type': 'culture', 'venue': venue,
                           'novelty': f'{when}，{venue}。{booking}。', 'setting': 'indoor' if indoor else 'unknown',
                           'settingEvidence': venue, 'sessionTime': match[3].replace('：', ':').zfill(5)}})
    return sessions


def fetch_weekend(start, end, now, get=news.fetch):
    days = {str(d) for d in (start, end) if d >= now.astimezone(news.BEIJING).date()}
    months = {d[:7] for d in days}
    index = get(INDEX).decode('utf-8')
    pages = {}
    for attrs, label in re.findall(r'<a\b([^>]+)>(.*?)</a>', index, re.I | re.S):
        match = MONTH.search(attrs + ' ' + news.plain(label))
        href = re.search(r'''href\s*=\s*["']([^"']+)["']''', attrs, re.I)
        if not match or not href:
            continue
        url = urljoin(INDEX, href[1])
        period = f'{match[1]}-{int(match[2]):02d}'
        if period in months and urlsplit(url).netloc == 'www.zjhzlib.cn' and re.fullmatch(r'/hdyghz/\d+\.htm', urlsplit(url).path):
            pages.setdefault(period, url)
    return [item for url in pages.values() for item in monthly_sessions(get(url).decode('utf-8'), url, days, now)]
