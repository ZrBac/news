#!/usr/bin/env python3
"""Small, bounded public-listing watch. No login, captcha bypass or agent contact.

Prices are observations of source pages, never verified inventory or transactions.
Successful sources replace their own slice; failures retain their last good slice.
"""
import argparse
import concurrent.futures
import datetime as dt
from html.parser import HTMLParser
import json
import math
import os
from pathlib import Path
import re
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from site_config import site_url

MAX_PAGE = 2_500_000
ROOT = Path(__file__).resolve().parents[1]
REVISION = 'west-hangzhou-20261220'
BEIJING = dt.timezone(dt.timedelta(hours=8))
MAX_SNAPSHOT = 3_000_000
MAX_ITEMS = 1000
MAX_MISSING = 120


def candidate_fits(item):
    """Only publish known areas of at least 110 square metres and 3+ rooms."""
    if not isinstance(item, dict):
        return False
    areas, layout = item.get('areas'), item.get('layout')
    if (not isinstance(areas, list) or len(areas) != 2
            or any(type(a) not in (int, float) or not math.isfinite(a) for a in areas)
            or not 110 <= areas[0] <= areas[1] or not isinstance(layout, str)):
        return False
    numerals = dict(zip('零〇一二两三四五六七八九十', (0, 0, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10)))
    layout = re.sub(r'[零〇一二两三四五六七八九十]+', lambda m: str(numerals.get(m[0], 0)), layout)
    groups = re.findall(r'(\d+(?:\.\d+)?(?:\s*[-–—~/、至到]\s*\d+(?:\.\d+)?)*)\s*(?:室|居)', layout)
    rooms = [float(n) for group in groups for n in re.findall(r'\d+(?:\.\d+)?', group)]
    return bool(rooms) and all(n.is_integer() and n >= 3 for n in rooms)


def clean_address(value):
    if not isinstance(value, str):
        return ''
    value = re.sub(r'[\[【(（]\s*(?:undefined|null|nan)\s*[\]】)）]', '', value, flags=re.I).strip()
    return '' if value.lower() in ('undefined', 'null', 'nan') else value


def observation_day(value):
    try:
        timestamp = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if timestamp.tzinfo:
            return timestamp.astimezone(BEIJING).date().isoformat()
    except (AttributeError, TypeError, ValueError):
        pass
    return ''


def target_listing(row, group):
    """Mirror HomeBook.watchTarget. Missing floors/baths remain unconfirmed."""
    if not candidate_fits(row) or row.get('mixedUse') or re.search(r'(?:^|\D)[01一]卫', row['layout']):
        return False
    text = re.sub(r'[\s·（）()【】]', '', row.get('name', '') + row.get('title', ''))
    if re.search('联排|别墅|叠墅|跃层|复式|排屋|商住两用', text):
        return False
    floors = row.get('buildingFloors')
    if not isinstance(floors, int) or not 0 < floors < 100:
        match = re.search(r'(?:总(?:楼高|高|层数|共)|共)\s*[:：]?\s*(\d{1,2})\s*层|(?:低|中|高|\d+)楼?层?\s*[／/]\s*(\d{1,2})\s*层', row.get('title', ''))
        floors = int(match[1] or match[2]) if match else None
    if floors and (floors > 19 or (group.get('floors') and floors not in group['floors'])):
        return False
    if group.get('garden') and ('高层' in text or (not floors and '洋房' not in text)):
        return False
    rooms = re.search(r'(\d+)\s*(?:室|居)', row['layout'])
    return bool(rooms and any(t['areas'][0] <= row['areas'][0] <= row['areas'][1] <= t['areas'][1]
                              and int(rooms[1]) in t['rooms'] for t in group['targets']))


def listing_trends(previous, snapshot, checked, targeted=False, backup=False):
    """One sample per successful community check day. Never extend a stale sample."""
    today = checked.astimezone(BEIJING).date()
    start = (today - dt.timedelta(days=29)).isoformat()
    watch = json.loads((ROOT / 'news/home-watchlist.json').read_text())
    rules = {g['id']: g for g in watch['communities']}
    groups = {key: {} for key in rules}
    # Keep only bounded numeric observations. No per-user data or arbitrary fields.
    for key, days in (previous.items() if isinstance(previous, dict) else []):
        if key not in groups or not isinstance(days, list):
            continue
        for row in days[-30:]:
            if not isinstance(row, list) or len(row) != 4:
                continue
            day, prices, added, drops = row
            if (not isinstance(day, str) or not re.fullmatch(r'\d{4}-\d\d-\d\d', day)
                    or not start <= day <= today.isoformat() or not isinstance(prices, list)
                    or not 0 < len(prices) <= 30
                    or not all(type(x) in (int, float) and 0 < x < 100000 for x in prices)
                    or not all(type(x) is int and 0 <= x <= len(prices) for x in (added, drops))):
                continue
            groups[key][day] = row

    sources = {s['id']: s for s in snapshot['sources'] if s.get('ok') and not s.get('partial')}
    for key, days in groups.items():
        source = sources.get(('resale-iw-' if backup else 'resale-watch-') + key)
        if not source:
            continue
        day = observation_day(source.get('checkedAt'))
        if not start <= day <= today.isoformat():
            continue
        rows = [r for r in snapshot['items'] if r.get('source') == source['id']
                and r.get('checkedAt') == source.get('checkedAt') and not r.get('missing') and not r.get('stale')
                and r.get('priceBasis') == 'listing' and type(r.get('total')) in (int, float)
                and 0 < r['total'] < 100000]
        if targeted:
            rows = [r for r in rows if target_listing(r, rules[key])]
        if not 0 < len(rows) <= 30:
            days.pop(day, None)
            continue
        def dropped(row):
            for event in row['history']:
                price = event['changes'].get('total', {})
                if (observation_day(event['at']) == day and
                        all(type(price.get(k)) in (int, float) for k in ('from', 'to'))
                        and 0 < price['to'] < price['from']):
                    return True
            return False
        days[day] = [day, sorted(r['total'] for r in rows),
                     sum(observation_day(r.get('firstSeen')) == day for r in rows),
                     sum(dropped(r) for r in rows)]
    return {key: sorted(days.values()) for key, days in groups.items() if days}


def public_snapshot(value):
    """Allow only public listing fields; never carry notebook data into Pages."""
    if (not isinstance(value, dict) or value.get('schema') != 1
            or not isinstance(value.get('items'), list) or len(value['items']) > MAX_ITEMS
            or not isinstance(value.get('sources'), list) or len(value['sources']) > 80):
        raise ValueError('Invalid candidate snapshot')
    checked = dt.datetime.fromisoformat(value['updatedAt'].replace('Z', '+00:00'))
    if checked.tzinfo is None:
        raise ValueError('Candidate timestamp must include timezone')
    result = {k: value[k] for k in ('schema', 'updatedAt', 'scheduleRevision', 'coverage', 'notice') if k in value}
    fields = ('id', 'kind', 'name', 'district', 'region', 'address', 'url', 'unitPrice', 'total',
              'priceBasis', 'firstTotal', 'areas', 'layout', 'status', 'source', 'sourcePage', 'mixedUse',
              'title', 'orientation', 'buildingFloors', 'fitment', 'floorBand', 'detailAt', 'detailAttempt', 'opening', 'delivery', 'checkedAt', 'firstSeen', 'reappearedAt', 'missing', 'stale')
    result['items'] = []
    for item in value['items']:
        if not candidate_fits(item):
            continue
        if (not isinstance(item.get('id'), str) or not isinstance(item.get('name'), str)
                or not isinstance(item.get('source'), str) or item.get('kind') not in ('new', 'resale')
                or not re.fullmatch(r'https://(?:hz\.newhouse\.fang\.com/loupan/\d+\.htm|m\.fang\.com/esf/hz/\d+_\d+\.html|hz\.5i5j\.com/ershoufang/\d+\.html|wap\.5i5j\.com/hz/loupan/\d+\.html|m\.99hdf\.com/ershoufang/hz-\d+\.html)', item.get('url', ''))):
            raise ValueError('Invalid public listing')
        row = {k: item[k] for k in fields if k in item}
        row['address'] = clean_address(row.get('address'))
        row['history'] = [
            {'at': event['at'], 'changes': {k: {p: change.get(p) for p in ('from', 'to')}
             for k, change in event.get('changes', {}).items()
             if k in ('unitPrice', 'total', 'status', 'opening', 'delivery')}}
            for event in item.get('history', [])[-30:]]
        if isinstance(item.get('crossCheck'), dict):
            row['crossCheck'] = {k: item['crossCheck'][k] for k in ('status', 'url', 'checkedAt', 'stale') if k in item['crossCheck']}
        result['items'].append(row)
    result['sources'] = []
    for source in value['sources']:
        row = {k: source[k] for k in ('id', 'name', 'url', 'attemptedAt', 'ok', 'checkedAt', 'count', 'partial', 'error') if k in source}
        row['pages'] = [{k: page[k] for k in ('url', 'ok', 'count', 'errorType', 'httpStatus', 'checkedAt', 'project', 'region') if k in page}
                        for page in source.get('pages', [])[:3]]
        result['sources'].append(row)
    trends = listing_trends(value.get('watchTrends'), result, checked)
    if trends:
        result['watchTrends'] = trends
    for field, backup in [('targetTrends', False), ('iwTargetTrends', True)]:
        samples = listing_trends(value.get(field), result, checked, targeted=True, backup=backup)
        if samples:
            result[field] = samples
    return result


def refresh_due(previous, now):
    if previous.get('scheduleRevision') != REVISION:
        return True
    try:
        last = dt.datetime.fromisoformat(previous['updatedAt'].replace('Z', '+00:00'))
        if last.tzinfo is None or last > now:
            return True
    except (KeyError, TypeError, ValueError):
        return True
    local = now.astimezone(BEIJING)
    slot = local.replace(hour=9, minute=0, second=0, microsecond=0)
    if local.hour < 9:
        slot -= dt.timedelta(days=1)
    if last < slot:
        return True
    # Retry a completely failed check at most hourly, without erasing its data.
    return not any(s.get('ok') or s.get('partial') for s in previous.get('sources', [])) and now - last >= dt.timedelta(hours=1)


def read_previous(path, previous_url=None, seed=None):
    candidates = []
    for local in (path, seed):
        try:
            if local and Path(local).is_file():
                candidates.append(public_snapshot(json.loads(Path(local).read_text())))
        except (OSError, KeyError, TypeError, ValueError):
            pass
    if previous_url:
        # Public snapshots only. No access to the retired private notebook API.
        if previous_url != site_url('/data/home-candidates.json'):
            raise ValueError('Expected the public Pages candidate snapshot')
        try:
            with urllib.request.urlopen(urllib.request.Request(previous_url, headers={'Cache-Control': 'no-cache'}), timeout=20) as response:
                raw = response.read(MAX_SNAPSHOT + 1)
            if len(raw) > MAX_SNAPSHOT:
                raise ValueError('Oversized candidate snapshot')
            candidates.append(public_snapshot(json.loads(raw)))
        except (OSError, KeyError, TypeError, ValueError):
            print('Previous public snapshot unavailable; retaining the local seed.')
    if not candidates:
        return {}
    return max(candidates, key=lambda value: dt.datetime.fromisoformat(value['updatedAt'].replace('Z', '+00:00')))


class Node:
    def __init__(self, tag='', attrs=None):
        self.tag, self.attrs, self.children = tag, dict(attrs or []), []

    def all(self, tag=None, cls=None):
        for child in self.children:
            if isinstance(child, Node):
                if (tag is None or child.tag == tag) and (cls is None or cls in child.attrs.get('class', '').split()):
                    yield child
                yield from child.all(tag, cls)

    def first(self, tag=None, cls=None):
        return next(self.all(tag, cls), Node())

    def text(self):
        return ' '.join(''.join(c.text() if isinstance(c, Node) else c for c in self.children).split())


class Tree(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root = Node()
        self.stack = [self.root]
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        if tag == 'li' and self.stack[-1].tag == 'li':
            self.stack.pop()
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in ('area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'):
            self.stack.append(node)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def stamp():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')


def positive(value):
    try:
        number = float(value)
        return number if 0 < number < 100_000_000 else None
    except (ValueError, TypeError):
        return None


def area_range(text):
    match = re.search(r'(\d+(?:\.\d+)?)(?:\s*[-–—~]\s*(\d+(?:\.\d+)?))?\s*(?:㎡|平米|平方米)', text)
    if not match:
        return []
    low, high = float(match[1]), float(match[2] or match[1])
    return [low, high] if 20 <= low <= high <= 2000 else []


def jsonld(tree):
    for node in tree.all('script'):
        if node.attrs.get('type') == 'application/ld+json':
            try:
                value = json.loads(node.text())
                if isinstance(value, dict):
                    yield value
            except (ValueError, TypeError):
                continue


def parse_new(source, config):
    tree = Tree(source).root
    if '杭州' not in tree.first('title').text() or config['district'] not in tree.first('title').text():
        raise ValueError('Source city or page type changed')
    listing = next((x for x in jsonld(tree) if x.get('@type') == 'ItemList'), None)
    if not listing:
        raise ValueError('Listing schema missing')
    cards = {n.attrs['id'][3:]: n for n in tree.all('li') if n.attrs.get('id', '').startswith('lp_')}
    result = []
    for entry in listing.get('itemListElement', []):
        item = entry.get('item', {})
        match = re.fullmatch(r'https://hz\.newhouse\.fang\.com/loupan/(\d+)\.htm', item.get('url', ''))
        if not match or match[1] not in cards:
            continue
        card = cards[match[1]]
        tags = card.first(cls='fangyuan')
        property_types = ' '.join(a.text() for a in tags.all('a'))
        # Do not mix office, serviced-apartment or villa offers into family flats.
        if '普通住宅' not in property_types or any(x in property_types for x in ('别墅', '写字楼')):
            continue
        status = tags.first('span').text() or '待核实'
        offer = item.get('offers') or {}
        price, unit = positive(offer.get('price')), offer.get('unitText')
        unit_price = price if unit == 'per平方米' else None
        total = round(price / 10000, 2) if price and unit == 'per套' else None
        match_total = re.search(r'(\d+(?:\.\d+)?)\s*万元/套', card.first(cls='zj_price').text())
        if total is None and match_total:
            total = positive(match_total[1])
        address = clean_address(card.first(cls='address').first('a').attrs.get('title', ''))
        description = item.get('description', '')
        areas = area_range(card.first(cls='house_type').text()) or area_range(description)
        district = config['district']
        region = description.split()[1] if len(description.split()) > 1 else ''
        if '居' in region or '㎡' in region or region == district:
            region = ''
        result.append(dict(id='new-' + match[1], kind='new', name=item['name'].strip(), district=district,
                           region=region, address=address, url=item['url'], unitPrice=unit_price, total=total,
                           priceBasis='project' if total else 'average', areas=areas,
                           layout=card.first(cls='house_type').text(), status=status, source=config['id'],
                           mixedUse=any(x in property_types for x in ('公寓', '商业', '商住'))))
    if not cards:
        raise ValueError('Listing cards missing')
    return result


def parse_resale(source, config):
    tree = Tree(source).root
    if '杭州' not in tree.first('title').text():
        raise ValueError('Source city changed')
    section = next((x for x in tree.all('section') if x.attrs.get('id') == 'wapquanwangso_A03_03'), None)
    if not section:
        raise ValueError('Resale section missing')
    result = []
    for anchor in section.all('a'):
        path = anchor.attrs.get('href', '')
        match = re.fullmatch(r'/esf/hz/(\d+_\d+)\.html', path)
        if not match:
            continue
        title = anchor.first('h3').text()
        # A search page can recommend unrelated communities. Keep explicit name matches only.
        if not any(alias in title for alias in config['aliases']):
            continue
        price = positive(anchor.first(cls='price').first('em').text())
        area = area_range(anchor.first(cls='txt').first('p').text())
        if not price or not area:
            continue
        layout = re.search(r'\d室\d厅(?:\d卫)?', anchor.text())
        result.append(dict(id='resale-' + match[1], kind='resale', name=config['name'], district=config['district'],
                           region=config['region'], address='', title=title, url='https://m.fang.com' + path,
                           unitPrice=None, total=price, priceBasis='listing', areas=area,
                           layout=layout[0] if layout else '', status='平台挂牌', source=config['id']))
    return result


def community_matches(name, title, config):
    """Only trust a phase in the title when the listing names its parent project."""
    name, title = (re.sub(r'[\s·（）()【】]', '', value) for value in (name, title))
    if any(alias in name or alias in title for alias in config.get('excludeAliases', [])):
        return False
    aliases = config['aliases']
    if any(alias in name for alias in aliases):
        return True
    return bool(config.get('parent') and config['parent'] in name and any(
        alias in title and not re.search(r'(?:近|旁|对面|隔壁|毗邻)' + re.escape(alias), title)
        for alias in aliases))


def parse_resale_list(source, config):
    """Read the residential list, not nearby recommendations or search snippets."""
    tree = Tree(source).root
    fields = {n.attrs.get('data-id'): n.attrs.get('value', '') for n in tree.all('input')}
    focused = config.get('parser') == 'community'
    expected = ({'keyword': config['keyword'], 'area': ','.join(map(str, config['scanAreas'])), 'purpose': '住宅', 'pageType': 'esfindex2022'}
                if focused else {'district': config['districtId'], 'comarea': config['regionId'],
                'price': '300^350', 'purpose': '住宅', 'tags': '3', 'pageType': 'esfindex2022'})
    if '杭州' not in tree.first('title').text() or any(fields.get(k) != v for k, v in expected.items()):
        raise ValueError('Residential list filters or city changed')
    section = next((n for n in tree.all('ul') if n.attrs.get('id') == 'content'), None)
    if section is None:
        raise ValueError('Residential list missing')
    cards = list(section.all('li', cls='listhouse'))
    if not cards and fields.get('total') != '0':
        raise ValueError('Residential cards missing')
    result = []
    for card in cards[:30]:
        anchor = card.first('a', cls='listtype')
        url = urllib.parse.urljoin('https://m.fang.com', anchor.attrs.get('href', ''))
        match = re.fullmatch(r'https://m\.fang\.com/esf/hz/(\d+_\d+)\.html', url)
        detail = anchor.first(cls='txt')
        values = [n.text() for n in detail.first('p').all('span')]
        price = positive(detail.first(cls='price').first('em').text())
        areas = area_range(values[0]) if values else []
        if not match or len(values) != 4 or not areas or not price:
            continue
        if not focused and not 300 <= price <= 350:
            continue
        title = detail.first('h3').text()
        if focused and (not config['scanAreas'][0] <= areas[0] <= areas[1] <= config['scanAreas'][1]
                        or not community_matches(values[3], title, config)):
            continue
        layout = re.fullmatch(r'\d室\d厅(?:\d卫)?', values[1])
        if not layout or not values[3]:
            continue
        layout_text = layout[0]
        baths = re.search(r'([1-9两双一二])卫', title)
        if '卫' not in layout_text and baths:
            layout_text += {'两': '2', '双': '2', '一': '1', '二': '2'}.get(baths[1], baths[1]) + '卫'
        # Some platforms combine east/west phases under one project name. Only
        # explicit matches in the card can establish the watched community.
        result.append(dict(id='resale-' + match[1], kind='resale', name=values[3], district=config['district'],
                           region=config['region'], address='', title=title, url=url,
                           unitPrice=None, total=price, priceBasis='listing', areas=areas, layout=layout_text,
                           orientation=values[2], status='平台挂牌', source=config['id']))
    return result


def parse_detail(source, item):
    tree = Tree(source).root
    for data in jsonld(tree):
        if data.get('@type') == 'Product':
            props = {x.get('name'): x.get('value') for x in data.get('additionalProperty', []) if isinstance(x, dict)}
            # Opening/delivery dates are platform statements, not independently verified.
            for name, key in [('开盘时间', 'opening'), ('交房时间', 'delivery')]:
                if re.fullmatch(r'\d{4}-\d{2}-\d{2}', str(props.get(name, ''))):
                    item[key] = props[name]
    return item


def fetch(url, *, recovery=False):
    request = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; PersonalHomeWatch/1.0)', 'Accept': 'text/html'})
    attempts = 1 if recovery or urllib.parse.urlsplit(url).hostname.endswith('5i5j.com') else 2
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(request, timeout=10 if recovery else 18) as response:
                raw = response.read(MAX_PAGE + 1)
                if len(raw) > MAX_PAGE:
                    raise ValueError('Source exceeds size limit')
                # Chinese mobile sources may omit their encoding in the HTTP header.
                meta = re.search(br'charset=["\s]*([\w-]+)', raw[:3000], re.I)
                encoding = response.headers.get_content_charset() or (meta[1].decode('ascii') if meta else 'utf-8')
                return raw.decode(encoding, errors='replace')
        except urllib.error.HTTPError as error:
            # Never retry an access denial, rate limit or challenge.
            if attempt + 1 == attempts or error.code not in (500, 502, 503, 504):
                raise
        except (TimeoutError, urllib.error.URLError):
            if attempt + 1 == attempts:
                raise


# Independently verified public community pages. The platform calls 宝嘉誉府
# “誉府”. Never use that short name alone to match a cross-platform result.
IW_RESALE = {
    'zijundongyuan': ('100000000002357', '紫郡东苑'),
    'baojiayufu': ('100000000013625', '誉府'),
    'luyingxuan': ('100000000042495', '金地自在城鹭影轩'),
    'feicuicheng4': ('100000000032954', '翡翠城四期'),
    'lanheyunfu': ('100000001700752', '岚荷芸府'),
    'weilaihai': ('100000000021250', '融创金成未来海'),
    'xixigongguan': ('100000000048275', '远洋西溪公馆'),
}


def parse_iw_resale(html, cfg):
    root = Tree(html).root
    code, label = IW_RESALE[cfg['community']]
    title = root.first('title').text()
    if label + '二手房' not in title or '杭州' not in title or '我爱我家' not in title:
        raise ValueError('Unexpected community')
    results = []
    parsed = 0
    for card in root.all(cls='listCon'):
        link = card.first(cls='listTit').first('a')
        unit = re.fullmatch(r'/ershoufang/(\d{6,14})\.html', link.attrs.get('href', ''))
        place = card.first(cls='listX')
        address = next((a for a in place.all('a') if a.attrs.get('href') == '/xiaoqu/' + code + '.html'), None)
        if not unit or not address or address.text() != label:
            continue
        parts = [s.strip() for s in place.first('p').text().split('·')]
        price = re.fullmatch(r'(\d+(?:\.\d+)?)\s*万', card.first(cls='redC').text())
        if len(parts) < 4 or not re.fullmatch(r'\d室\d厅(?:\d卫)?', parts[0]) or not price:
            continue
        areas = area_range(parts[1])
        if not areas or not positive(price[1]):
            continue
        parsed += 1
        if cfg['scanAreas'][0] <= areas[0] <= areas[1] <= cfg['scanAreas'][1]:
            row = dict(id='iw-resale-' + unit[1], kind='resale', name=cfg['display'], district=cfg['district'],
                       region=cfg['region'], source=cfg['id'], title=link.text()[:120], areas=areas,
                       orientation=parts[2], layout=parts[0], total=float(price[1]), priceBasis='listing',
                       status='平台挂牌', url='https://hz.5i5j.com' + link.attrs['href'])
            floor = re.search(r'(低|中|高)?楼?层?[/／](\d{1,2})层', parts[3])
            if floor:
                row.update(buildingFloors=int(floor[2]), floorBand=floor[1] or '')
            if candidate_fits(row):
                results.append(row)
        if parsed >= 30:
            break
    if not parsed:
        raise ValueError('No verified public resale cards')
    return results


# These community pages show a short preview, not the full inventory. The
# platform's own phase name and neighbourhood must both match the verified URL.
XF_RESALE = {
    'zijundongyuan': ('6854812058282623240', '协安紫郡(东苑)', '三墩'),
    'luyingxuan': ('6581009724156674312', '金地自在城(鹭影轩)', '三墩'),
    'weilaihai': ('6584040420479598851', '融创金成未来海', '闲林'),
    'xixigongguan': ('6782472838872826125', '远洋西溪公馆', '未来科技城'),
}


def parse_xf_preview(html, cfg):
    tree = Tree(html).root
    _, name, region = XF_RESALE[cfg['community']]
    title = tree.first('title').text()
    keywords = next((m.attrs.get('content', '').split(',') for m in tree.all('meta')
                     if m.attrs.get('name') == 'keywords'), [])
    if (not title.startswith(name + ',') or '幸福里' not in title
            or cfg['district'] + region + name not in keywords):
        raise ValueError('Unexpected preview community')
    rows, parsed = [], 0
    for card in list(tree.all('a', 'type-old-house'))[:5]:
        link = re.fullmatch(r'/ershoufang/hz-(\d+)\.html', card.attrs.get('href', ''))
        layout = re.fullmatch(r'(\d室\d厅(?:\d卫)?)\s+' + re.escape(name), card.first('h2').text())
        info = card.first('h3').text().split('/')
        price = re.fullmatch(r'(\d+(?:\.\d+)?)万', card.first(cls='ttfe-f-house-card-info-price-total').text())
        if (not link or not layout or not price or not positive(price[1]) or len(info) != 4
                or info[-1] != region or not re.fullmatch(r'\d+(?:\.\d+)?平', info[0])):
            continue
        parsed += 1
        area = float(info[0][:-1])
        if cfg['scanAreas'][0] <= area <= cfg['scanAreas'][1]:
            rows.append(dict(id='xf-resale-' + link[1], kind='resale', name=cfg['display'],
                             district=cfg['district'], region=region, source=cfg['id'], areas=[area, area],
                             orientation=info[1], layout=layout[1], total=float(price[1]), priceBasis='listing',
                             url='https://m.99hdf.com' + link[0], status='小区页展示挂牌'))
    if not parsed:
        raise ValueError('No verified preview cards')
    return rows


def sources():
    result = [dict(id='new-' + slug, name=f'房天下 · {district}新房', district=district, kind='new',
                   url=f'https://hz.newhouse.fang.com/house/s/{slug}/', maxPages=3)
              for slug, district in [('xihu', '西湖'), ('yuhang', '余杭'), ('shangcheng', '上城')]]
    for slug, district, area in [('xihu','西湖',3971), ('yuhang','余杭',3965), ('shangcheng','上城',3964)]:
        result.append(dict(id='iw-' + slug, name=f'我爱我家 · {district}新房', district=district,
                           kind='new', parser='iw', url=f'https://wap.5i5j.com/hz/loupan/a{area}/'))
    for key, name, aliases, district, region in [
        ('xixiyuecheng', '西溪悦城', ['西溪悦城'], '余杭', '西溪'),
    ]:
        result.append(dict(id='resale-' + key, name=name, aliases=aliases, district=district, region=region,
                           kind='resale', url='https://m.fang.com/quanwangso/hz/search.html?q=' + urllib.parse.quote(aliases[0])))
    # IDs and the URL template come from the public mobile list's own filter controls.
    for key, district, district_id, region, region_id in [
        ('sandun', '西湖', '151', '三墩', '2349'),
        ('jiangcun', '西湖', '151', '蒋村', '2350'),
        ('liuxia', '西湖', '151', '留下', '5138'),
        ('xixi', '西湖', '151', '西溪', '2347'),
        ('future', '余杭', '155', '未来科技城', '16132'),
        ('xianlin', '余杭', '155', '闲林', '2918'),
        ('cangqian', '余杭', '155', '仓前', '21948'),
        ('liangzhu', '余杭', '155', '良渚', '1270'),
        ('gouzhuang', '余杭', '155', '勾庄', '16134'),
        ('shangcheng', '上城', '149', '', ''),
    ]:
        path = district_id + ('_b' + region_id if region_id else '')
        result.append(dict(id='resale-area-' + key, name=f'房天下 · {region or district} 300–350 万住宅',
                           district=district, region=region, districtId=district_id, regionId=region_id,
                           kind='resale', parser='list', url=f'https://m.fang.com/esf/hz_{path}/m300,350c3/'))
    # Read each named community's area-filtered residential list, rather than
    # the five search previews dominated by small flats. No price cap here:
    # estimates must never replace observed asking prices or hide comparisons.
    watch = json.loads((ROOT / 'news/home-watchlist.json').read_text())
    for community in watch['communities']:
        scan = [math.floor(min(t['areas'][0] for t in community['targets'])),
                math.ceil(max(t['areas'][1] for t in community['targets']))]
        area_filter = ','.join(map(str, scan))
        result.append(dict(id='resale-watch-' + community['id'],
                           name='房天下 · ' + community['name'] + f' {scan[0]}–{scan[1]}㎡',
                           scanAreas=scan,
                           parent=community.get('parent'), keyword=community['keyword'],
                           aliases=community['aliases'], district=community['district'], region=community.get('region', ''),
                           excludeAliases=community.get('excludeAliases', []),
                           kind='resale', parser='community',
                           url=f'https://m.fang.com/esf/hz/a{area_filter}/?keyword=' + urllib.parse.quote(community['keyword'])))
        if community['id'] in IW_RESALE:
            code, _ = IW_RESALE[community['id']]
            result.append(dict(id='resale-iw-' + community['id'], community=community['id'],
                               name='我爱我家 · ' + community['name'], display=community['name'],
                               kind='resale', parser='iw-resale', district=community['district'],
                               region=community.get('region', ''), scanAreas=scan,
                               url='https://hz.5i5j.com/ershoufang/' + code + '/'))
        if community['id'] in XF_RESALE:
            code, _, region = XF_RESALE[community['id']]
            result.append(dict(id='resale-xf-' + community['id'], community=community['id'],
                               name='幸福里 · ' + community['name'], display=community['name'],
                               kind='resale', parser='xf-preview', district=community['district'],
                               region=region, scanAreas=scan, url=f'https://m.99hdf.com/xiaoqu/hz-{code}.html'))
    return result


# The district list supplies property type and location. Only a single, named
# floor plan may supply its own size and quoted total. Never mix these quotes
# into the price history of a different platform or another floor plan.
IW_PROJECT = re.compile(r'https://wap\.5i5j\.com/hz/loupan/(\d+)\.html')


def iw_projects(html, config):
    tree = Tree(html).root
    district = config['district']
    listing = tree.first(cls='loupanlist_box')
    cards = list(listing.all(cls='lplist_con'))
    if '杭州' + district + '新楼盘' not in tree.first('title').text() or not cards:
        raise ValueError('Unexpected district list')
    projects = {}
    for card in cards:
        link = card.first('h2').first('a')
        url = urllib.parse.urljoin(config['url'], link.attrs.get('href', ''))
        location = card.first(cls='weizhi').text().split('/')
        areas = area_range(card.first(cls='mianji').text())
        if (not IW_PROJECT.fullmatch(url) or location[:2] != ['普通住宅', district]
                or card.first(cls='shou_type_tag').text() != '在售' or not link.text()
                or not areas or areas[1] < 110):
            continue
        projects[url] = dict(minimum=areas[0], url=url, project=link.text(), region=location[2] if len(location)>2 else '')
    # Prefer projects whose entire advertised range qualifies.
    return sorted(projects.values(), key=lambda p: p["minimum"] < 110)[:2]


def iw_plans(html, config, project):
    tree = Tree(html).root
    name, url = project['project'], project['url']
    match = IW_PROJECT.fullmatch(url)
    title = tree.first('title').text()
    if (not match or '杭州我爱我家新房' not in title or name not in title
            or tree.first('h1', 'loupan_tit').text() != name):
        raise ValueError('Unexpected project')
    fields = {c.first(cls='info_left').text():c.first(cls='info_right').text()
              for c in tree.all(cls='info_item')}
    address = fields.get('楼盘地址', '')
    if re.search(r'(西湖|上城|余杭)区', address) and config['district']+'区' not in address:
        raise ValueError('District mismatch')
    cards = list(tree.first(cls='huxing_box').all('a', 'hx_con'))
    if not cards:
        raise ValueError('No published floor plans')
    rows = []
    for card in cards:
        plan = re.fullmatch(r'/hz/loupan/huxingxiangqing_new_(\d+)\.html', card.attrs.get('href',''))
        layout = card.first(cls='tit').text()
        area = re.match(r'建面\s*(\d+(?:\.\d+)?)\s*(?:平|㎡)',card.first(cls='hx_mj_cx').text())
        price = re.fullmatch(r'(\d+(?:\.\d+)?)\s*万/套',card.first(cls='hx_price').text())
        if not (plan and area and re.fullmatch(r'[3-9]室\d厅[1-9]卫', layout)
                and card.first(cls='shou_type_tag').text() == '在售'):
            continue
        size = float(area[1])
        if not 110 <= size <= 2000:
            continue
        rows.append(dict(id=f'new-iw-{match[1]}-{plan[1]}', kind='new', name=name,
                         district=config['district'], region=project['region'], address=address,
                         url=url, sourcePage=url, source=config['id'], priceBasis='plan',
                         unitPrice=None, total=positive(price[1]) if price else None,
                         layout=layout, areas=[size,size], status='在售'))
    return rows


def page_error(exc):
    result = {'errorType': type(exc).__name__}
    if isinstance(exc, urllib.error.HTTPError):
        result['httpStatus'] = exc.code
    return result


def read_iw(config, loader):
    prior = config.get('resume', [])
    if prior and prior[0].get('ok') and prior[0]['url'] == config['url']:
        pages, projects = [dict(prior[0], reused=True)], prior[1:]
    else:
        try:
            projects = iw_projects(loader(config['url']), config)
        except Exception as exc:
            return config, [], [dict(url=config['url'], ok=False, **page_error(exc))]
        pages = [dict(url=config['url'], ok=True, count=0)]
    rows = {}
    for project in projects:
        if project.get('ok'):
            pages.append(dict(project, reused=True))
            continue
        page = {key:project.get(key,'') for key in ('url','project','region')}
        try:
            if not IW_PROJECT.fullmatch(page['url']):
                raise ValueError('Unexpected detail link')
            found = iw_plans(loader(page['url']), config, page)
            rows.update((x['id'],x) for x in found)
            page.update(ok=True, count=len(found))
        except Exception as exc:
            page.update(ok=False, **page_error(exc))
        pages.append(page)
    return config, list(rows.values()), pages


def read_source(config, loader):
    """Bound pagination and retain page-level success for partial-failure recovery."""
    if config.get('parser') == 'iw':
        return read_iw(config, loader)
    url = config['url']
    pages, found = [], {}
    # Resume the verified prefix only. Never fetch a URL supplied by the snapshot.
    for part in config.get('resume', []):
        if not part.get('ok') or part.get('url') != url:
            break
        pages.append(dict(part, reused=True))
        url = config['url'] + f'b9{len(pages) + 1}/'
    parser = parse_new if config['kind'] == 'new' else (parse_resale_list if config.get('parser') in ('list', 'community') else parse_resale)
    if config.get('parser') == 'iw-resale':
        parser = parse_iw_resale
    if config.get('parser') == 'xf-preview':
        parser = parse_xf_preview
    for page in range(len(pages) + 1, config.get('maxPages', 1) + 1):
        try:
            source = loader(url)
            rows = parser(source, config)
            for item in rows:
                found[item['id']] = dict(item, sourcePage=url)
            pages.append({'url': url, 'ok': True, 'count': len(rows)})
        except Exception as error:
            pages.append({'url': url, 'ok': False, **page_error(error)})
            break
        if config['kind'] != 'new':
            break
        # Follow only an actual next-page link under this fixed district URL.
        expected = config['url'] + f'b9{page + 1}/'
        links = [urllib.parse.urljoin(url, a.attrs.get('href', '')) for a in Tree(source).root.all('a')
                 if a.text() == '下一页']
        if expected not in links:
            break
        url = expected
    return config, list(found.values()), pages


def observe(item, old, checked):
    item = dict(item)
    item['checkedAt'] = checked
    item['firstSeen'] = old.get('firstSeen', checked)
    # A source outage alone is never evidence that a home left the list.
    if old.get('missing') or old.get('reappearedAt'):
        item['reappearedAt'] = checked if old.get('missing') else old['reappearedAt']
    history = list(old.get('history', []))
    if item.get('priceBasis') == 'listing':
        initial = next((h['changes']['total']['from'] for h in history if h.get('changes', {}).get('total')), None)
        item['firstTotal'] = old.get('firstTotal') or initial or old.get('total') or item['total']
    fields = ('unitPrice', 'total', 'status', 'opening', 'delivery')
    changes = {key: {'from': old.get(key), 'to': item.get(key)} for key in fields
               if old and old.get(key) != item.get(key) and (key not in ('opening', 'delivery') or key in item)}
    if changes:
        history.append({'at': checked, 'changes': changes})
    item['history'] = history[-30:]
    return item


def resale_facts(html, item):
    """Read only the advertised unit, never the similar properties below it."""
    def prop(name):
        match = re.search(r'\bpageConfig\.' + name + r"""\s*=\s*['"]?([^;'"\r\n]+)""", html)
        return match[1].strip() if match else ''
    key = 'groupid' if item['id'].startswith('resale-8_') else 'houseid'
    if (prop(key) != item['id'].split('_')[-1] or prop('district') != item['district']
            or prop('purpose') != '住宅' or positive(prop('buildingarea')) != item['areas'][0]
            or positive(prop('totalprice')) != item['total']):
        return {}
    header = re.search(r'<ul[^>]*\bfy-info-list\b[^>]*>(.*?)</ul>', html, re.S)
    if not header:
        return {}
    layout = re.search(r'(\d室\d厅[1-9]卫)\s*户型', Tree(header[1]).root.text())
    if layout and not layout[1].startswith(item['layout'][:4]):
        return {}
    facts = {}
    if prop('fitment') in ('精装','精装修','简装','简装修','豪华装修','毛坯','中装修','中等装修','豪装'):
        facts['fitment'] = prop('fitment')
    if layout:
        facts['layout'] = layout[1]
    if re.fullmatch(r'[1-9]\d?', prop('totalfloor')):
        facts['buildingFloors'] = int(prop('totalfloor'))
    if re.fullmatch(r'(?:低|中|高)楼?层|\d{1,2}层', prop('floor')):
        facts['floorBand'] = prop('floor')
    area = re.search(r'<span[^>]*>\s*小区\s*</span>\s*<p[^>]*>[^<]*[（(]' +
                     re.escape(item['district']) + r'-([\u4e00-\u9fff]{2,12})[）)]', html)
    if area:
        facts['region'] = area[1]
    return facts


def enrich(items, loader, limit=18):
    watch = json.loads((ROOT / 'news/home-watchlist.json').read_text())
    groups = {'resale-watch-' + c['id']: c for c in watch['communities']}
    def priority(x):
        c = groups[x['source']]
        target = any(t['areas'][0] <= x['areas'][0] <= t['areas'][1] and
                     int(x['layout'][0]) in t['rooms'] for t in c['targets'])
        return (not target, c['tier'] != 'primary', x['total'] > watch['defaultBudget'],
                x.get('detailAttempt', ''), c.get('order', 100), x['total'])
    cutoff = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=14)).isoformat()
    pending = sorted((x for x in items if x['source'] in groups and not x.get('stale') and
                      not x.get('missing') and x.get('detailAt', '') < cutoff and
                      re.fullmatch(r'https://m\.fang\.com/esf/hz/\d+_\d+\.html', x['url'])), key=priority)
    for item in pending[:limit]:
        item['detailAttempt'] = stamp()
        try:
            info = resale_facts(loader(item['url']), item)
            if info:
                item.update(info, detailAt=stamp())
        except (OSError, ValueError):
            # A host outage must not invalidate a successful list or create a retry storm.
            break


class HostSkipped(ConnectionError):
    """Paused after connection failures, no request sent."""


class HostRestricted(ConnectionError):
    """No further reads after an explicit access denial or rate limit."""


class RecoveryPaused(TimeoutError):
    """Time reserved for a supplemental run is over. Preserve completed pages."""


def bounded_loader(loader, *, recovery=False):
    """Skip the rest of an unreachable host after three failed page loads."""
    failures = {}
    restricted = set()
    lock = threading.Lock()
    next_read = {}
    # Recovery shares a publication with the news editor. Stop issuing requests
    # after four minutes and let collect() return all successful observations.
    deadline = time.monotonic() + 240 if recovery else None

    def load(url):
        host = urllib.parse.urlsplit(url).hostname
        with lock:
            if host in restricted:
                raise HostRestricted()
            if failures.get(host, 0) >= 3:
                raise HostSkipped('Host temporarily unavailable')
            when = time.monotonic()
            delay = max(0, next_read.get(host, 0) - when) if loader is fetch else 0
            if deadline is not None and when + delay >= deadline:
                raise RecoveryPaused()
            next_read[host] = when + delay + (1.5 if host == 'hz.5i5j.com' else 0.6)
        if delay:
            time.sleep(delay)
            with lock:
                if host in restricted:
                    raise HostRestricted()
                if failures.get(host, 0) >= 3:
                    raise HostSkipped('Host temporarily unavailable')
        try:
            html = fetch(url, recovery=True) if recovery and loader is fetch else loader(url)
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403, 429):
                with lock:
                    restricted.add(host)
            raise
        except (TimeoutError, urllib.error.URLError, ConnectionError):
            with lock:
                failures[host] = failures.get(host, 0) + 1
            raise
        with lock:
            failures[host] = 0
        return html
    return load


def retained_candidates(items, checked):
    """Keep current results first, interrupted sources second, absences last."""
    cutoff = (dt.datetime.fromisoformat(checked) - dt.timedelta(days=7)).isoformat()
    current, stale, missing = [], [], []
    for item in items:
        if not candidate_fits(item):
            continue
        if item.get('missing'):
            if item['checkedAt'] >= cutoff:
                missing.append(item)
        elif item.get('stale'):
            stale.append(item)
        else:
            current.append(item)
    current.sort(key=lambda x: not x['source'].startswith(('resale-watch-', 'resale-iw-', 'resale-xf-')))
    for values in (stale, missing):
        values.sort(key=lambda x: x['checkedAt'], reverse=True)
    return (current + stale + missing[:MAX_MISSING])[:MAX_ITEMS]


def retry_configs(configs, prior):
    """Only the configured, failed sources. Respect host-wide refusals for this round."""
    denied = {urllib.parse.urlsplit(s['url']).hostname for s in prior.values()
              if any(page.get('httpStatus') in (401, 403, 429) or page.get('errorType') == 'HostRestricted'
                     or (page.get('errorType') == 'HTTPError' and not page.get('httpStatus'))
                     for page in s.get('pages', []))}
    by_host = {}
    for cfg in configs:
        source = prior.get(cfg['id'])
        host = urllib.parse.urlsplit(cfg['url']).hostname
        if source and not source.get('ok') and host not in denied:
            by_host.setdefault(host, []).append(dict(cfg, resume=source.get('pages', [])))
    return [group[i] for i in range(len(configs)) for group in by_host.values() if i < len(group)]


def collect(previous=None, loader=fetch, failed_only=False, *, replay=None, observed_at=None):
    loader = bounded_loader(loader, recovery=failed_only)
    previous = previous or {}
    old_items = {x['id']: x for x in previous.get('items', [])}
    old_sources = {x['id']: x for x in previous.get('sources', [])}
    checked = observed_at or stamp()
    fresh, checks, outcomes = {}, [], {}
    reused = set()

    configs = sorted(sources(), key=lambda s: not s['id'].startswith('resale-watch-'))
    if failed_only:
        configs = retry_configs(configs, old_sources)
        if replay is not None:
            configs = [cfg for cfg in configs if cfg['id'] in replay]
        retrying = {cfg['id'] for cfg in configs}
        for key, prior in old_sources.items():
            if key not in retrying and key != 'yunyao-check':
                checks.append(prior)
                outcomes[key] = None

    def read(cfg):
        if replay is None:
            return read_source(cfg, loader)
        return cfg, *replay[cfg['id']]

    with concurrent.futures.ThreadPoolExecutor(max_workers=1 if failed_only else 2) as pool:
        for config, found, pages in pool.map(read, configs):
            success = all(p['ok'] for p in pages)
            old_check = old_sources.get(config['id'], {})
            old_pages = {p['url']: p for p in old_check.get('pages', [])}
            carried = 0
            for page in pages:
                if page.pop('reused', False):
                    reused.add((config['id'], page['url']))
                    carried += page.get('count', 0)
                    continue
                page['checkedAt'] = checked if page['ok'] else old_pages.get(page['url'], {}).get('checkedAt')
            check = {'id': config['id'], 'name': config['name'], 'url': config['url'], 'attemptedAt': checked,
                     'ok': success, 'checkedAt': checked if success else old_check.get('checkedAt'),
                     'count': carried + len(found), 'pages': pages}
            if not success:
                check['partial'] = any(p['ok'] for p in pages)
                check['error'] = '部分页面未更新，保留其上次结果' if check['partial'] else '本次读取失败，保留上次结果'
            # Deduplicate across pages and overlapping sources before marking absences.
            for item in found:
                prior = old_items.get(item['id'], {})
                if (failed_only and not prior.get('stale') and not prior.get('missing') and
                        (old_sources.get(prior.get('source'), {}).get('ok') or
                         (prior.get('source'), prior.get('sourcePage')) in reused)):
                    continue
                if item['id'] in fresh:
                    if not fresh[item['id']].get('region'):
                        fresh[item['id']]['region'] = item.get('region', '')
                    continue
                old = old_items.get(item['id'], {})
                if (old.get('detailAt') and old.get('areas') == item.get('areas') and
                        old.get('name') == item['name'] and old.get('total') == item.get('total') and
                        old.get('layout', '').startswith(item['layout'])):
                    for key in ('buildingFloors', 'fitment', 'floorBand', 'layout', 'detailAt', 'region'):
                        if old.get(key):
                            item[key] = old[key]
                if old.get('detailAttempt'):
                    item['detailAttempt'] = old['detailAttempt']
                fresh[item['id']] = observe(item, old, checked)
            outcomes[config['id']] = (config, pages, success)
            checks.append(check)

    items = list(fresh.values())
    retained = []
    for item in old_items.values():
        if item['id'] in fresh:
            continue
        if failed_only and (item['source'] not in retrying or
                ((item['source'], item.get('sourcePage')) in reused and not item.get('stale'))):
            retained.append(item)
            continue
        outcome = outcomes.get(item['source'])
        # Retiring a watch must not leave its rows marked stale forever.
        if not outcome and item['source'].startswith('resale-'):
            continue
        read_ok = bool(outcome and outcome[2])
        # An unseen row may have moved onto a failed page. Never infer absence
        # from an incomplete source scan or refresh the old observation date.
        row = dict(item)
        if read_ok:
            row.pop('stale', None)
            row['missing'] = True
        else:
            row['stale'] = True
        retained.append(row)
    items.extend(sorted(retained, key=lambda x: x.get('checkedAt', ''), reverse=True))

    # A second platform marks 云耀住宅售罄; keep conflicting availability visible.
    yunyao = next((x for x in items if x['id'] == 'new-2010201182'), None)
    if replay is not None:
        if 'yunyao-check' in old_sources:
            checks.append(old_sources['yunyao-check'])
        if yunyao and old_items.get(yunyao['id'], {}).get('crossCheck'):
            yunyao['crossCheck'] = old_items[yunyao['id']]['crossCheck']
    elif yunyao and failed_only and old_sources.get('yunyao-check', {}).get('ok'):
        checks.append(old_sources['yunyao-check'])
        if old_items.get(yunyao['id'], {}).get('crossCheck'):
            yunyao['crossCheck'] = old_items[yunyao['id']]['crossCheck']
    elif yunyao:
        url = 'https://hz.cdgoufangtong.com/building/13053?category=hot'
        check = {'id': 'yunyao-check', 'name': '购房通 · 云耀状态核对', 'url': url, 'attemptedAt': checked, 'ok': False}
        try:
            tree = Tree(loader(url)).root
            tags = tree.first(cls='tags').text()
            if '云耀之城' not in tree.first('h1').text() or not tags:
                raise ValueError('Project page changed')
            check.update(ok=True, checkedAt=checked)
            yunyao['crossCheck'] = {'status': '住宅售罄' if '住宅售罄' in tags else tags, 'url': url, 'checkedAt': checked}
        except Exception:
            old = old_items.get(yunyao['id'], {}).get('crossCheck')
            if old:
                yunyao['crossCheck'] = dict(old, stale=True)
            check['error'] = '本次状态核对失败'
        checks.append(check)
    items = retained_candidates(items, checked)
    if not failed_only:
        enrich(items, loader)
    return {'schema': 1, 'scheduleRevision': REVISION, 'updatedAt': checked, 'sources': checks, 'items': items,
            **{k: previous.get(k, {}) for k in ('watchTrends', 'targetTrends', 'iwTargetTrends')},
            'coverage': '房天下按目标面积每天各查住宅列表前 30 条。我爱我家另查 7 个小区公开列表前 30 套，幸福里补充 4 个小区各前 5 条展示挂牌，仅供参考，不计入趋势。按平台独立记录，采集时不限总价。另查西湖、余杭、上城新房各最多 3 页，我爱我家每区另核对最多 2 个在售普通住宅楼盘的公开户型。另查部分板块 300–350 万住宅及西溪悦城。按平台编号去重，最多 1000 条。未再出现的旧记录最多保留 7 天、共 120 条。不代表完整在售清单。',
            'notice': '每天北京时间 09:12 开始检查。页面报价不等于成交价或可售承诺，税费、车位和装修另核实。'}


def write_atomic(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.candidates-')
    try:
        with os.fdopen(fd, 'w') as out:
            json.dump(value, out, ensure_ascii=False, separators=(',', ':'))
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'news/data/home-candidates.json')
    parser.add_argument('--previous-url')
    parser.add_argument('--seed', type=Path, default=ROOT / 'news/home-candidates.json')
    parser.add_argument('--force', action='store_true')
    parser.add_argument('--failed-only', action='store_true')
    args = parser.parse_args()
    path = Path(args.output)
    previous = read_previous(path, args.previous_url, args.seed)
    if previous and not args.force and not refresh_due(previous, dt.datetime.now(dt.timezone.utc)):
        write_atomic(path, previous)
        print(json.dumps({'items': len(previous['items']), 'collection': 'not-due', 'checkedAt': previous['updatedAt']}))
        return
    result = public_snapshot(collect(previous, failed_only=args.failed_only))
    write_atomic(path, result)
    watches = [s for s in result['sources'] if s['id'].startswith('resale-watch-')]
    if any(not s['ok'] for s in watches):
        print(f"::warning::Community checks succeeded for {sum(s['ok'] for s in watches)}/{len(watches)}. Prior observations keep their dates.")
    print(json.dumps({'items': len(result['items']), 'successfulSources': sum(s['ok'] for s in result['sources'])}))
    # A source outage must not prevent other news sections from publishing.
    if not any(s['ok'] or s.get('partial') for s in result['sources']):
        print('::warning::All listing sources failed; previous observations are retained with their original dates.')


if __name__ == '__main__':
    main()
