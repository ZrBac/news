"""Check the local reader graph and report freshness separately from deploy time."""
import argparse
import hashlib
import json
import os
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
import time
from urllib.parse import urlsplit
from urllib.request import urlopen

from news_schedule import BEIJING, collection_gap, parse
from site_config import site_url


def packet(root, path):
    match = re.fullmatch(r'/data/(?:archive/)?(?:[a-z-]+\.)?([a-f0-9]{16})\.json', path)
    if not match:
        raise ValueError('Invalid publication path')
    body = (root / path[1:]).read_bytes()
    if hashlib.sha256(body).hexdigest()[:16] != match[1]:
        raise ValueError('Published file checksum mismatch: ' + path)
    return json.loads(body)


def check_reader(root, status, reader):
    sections = status['sections']
    required = {'housing', 'exchange', 'tonight', 'weekend', 'library', 'tech', 'models', 'gaming'}
    if (sections != reader['sections'] or not required.issubset(sections)
            or status['updatedAt'] != reader['updatedAt'] or not reader['articles']):
        raise ValueError('Missing or inconsistent reader data')
    parts = {name: packet(root, path) for name, path in sections.items()}
    if reader.get('sourceQuality', {}).get('path'):
        packet(root, reader['sourceQuality']['path'])
    archive = reader['archive']
    total = len(reader['articles']) + sum(len(packet(root, path)['articles']) for path in archive['pages'])
    lookup = packet(root, archive['lookup'])
    if total != archive['total'] or len(lookup['rows']) != total or lookup['pages'] != [s['path'] for s in archive['shards']]:
        raise ValueError('Archive counts or shard links do not match')
    for path in set(lookup['pages'] + list(archive['indexes'].values()) + [s['path'] for s in archive['periods']]):
        packet(root, path)
    return parts


def health(now, status, parts, homes):
    notes, warnings = [], []
    trip = parts['weekend'].get('editorial', {}).get('trip') or {}
    rates = parts['exchange'].get('exchangeRates') or {}
    prices = parts['housing'].get('housingPrices') or {}
    for label, stamp in [('新闻', status.get('newsCheckedAt')), ('周末推荐', status.get('outingsCheckedAt')),
                         ('周末天气', (trip.get('weather') or {}).get('updatedAt')),
                         ('房源', homes.get('updatedAt')), ('房价', prices.get('checkedAt')),
                         ('汇率', rates.get('lastSuccessAt'))]:
        checked = parse(stamp)
        notes.append(label + ' ' + (checked.astimezone(BEIJING).strftime('%m-%d %H:%M') if checked else '暂无时间'))
        if not checked or (collection_gap(checked, now) if label == '新闻' else now - checked > timedelta(hours=27)):
            warnings.append(label + '尚未读到近期成功记录')
    if trip.get('status') != 'ok' or not (trip.get('picks') or trip.get('alternatives')):
        warnings.append('周末推荐待更新或缺少可用候选')
    if not prices.get('records'):
        warnings.append('房价样本为空')
    for code, rate in [('USD', rates)] + [(k, (rates.get('currencies') or {}).get(k) or {}) for k in ('JPY', 'THB')]:
        if rate.get('status') != 'ok' or not rate.get('points'):
            warnings.append(code + ' 未获取到有效报价')
    counts = {}
    for source in homes['sources']:
        host = urlsplit(source['url']).hostname
        skipped = any(p.get('errorType') in ('HostSkipped', 'RecoveryPaused') for p in source.get('pages', []))
        key = '成功' if source.get('ok') else '部分' if source.get('partial') else '跳过' if skipped else '失败'
        counts.setdefault(host, Counter())[key] += 1
    for host, totals in counts.items():
        line = host + ' ' + '，'.join(f'{key} {num}' for key, num in totals.items())
        notes.append(line)
        if not totals['成功']:
            warnings.append(host + ' 本轮没有完整更新的房源列表')
    return notes, warnings


def live_matches(status):
    # Pages and the CDN can briefly disagree. A delayed probe is sufficient,
    # and does not need to download the reader, articles or personal records.
    for delay in (0, 20):
        if delay:
            time.sleep(delay)
        try:
            with urlopen(site_url('/data/status.json?check=' + str(time.time_ns())), timeout=8) as response:
                current = json.loads(response.read(32768))
            if current == status:
                return True
        except (OSError, ValueError):
            pass
    return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=Path('_site'))
    parser.add_argument('--live', action='store_true')
    args = parser.parse_args()
    data = args.root / 'data'
    status = json.loads((data / 'status.json').read_bytes())
    if os.getenv('SITE_COMMIT') and status.get('siteRevision') != os.environ['SITE_COMMIT']:
        raise ValueError('Incorrect publication revision')
    if args.live:
        ok = live_matches(status)
        notes, warnings = (['线上版本和各栏目索引均已核对'], []) if ok else ([], ['发布后尚未读到同版状态文件，请核对缓存和部署'])
    else:
        reader = json.loads((data / 'reader.json').read_bytes())
        parts = check_reader(args.root, status, reader)
        homes = json.loads((data / 'home-candidates.json').read_bytes())
        notes, warnings = health(datetime.now(timezone.utc), status, parts, homes)
        notes.insert(0, f"新闻 {reader['archive']['total']} 条，首批 {(data / 'reader.json').stat().st_size / 1024:.0f} KiB")
        unavailable = [s for s in reader['sources'] if s.get('status') == 'unavailable' and not s.get('deferred')]
        if unavailable:
            notes.append(f'新闻来源暂不可用 {len(unavailable)} 个，其中限流 {sum(s.get("failureKind") == "limited" for s in unavailable)} 个')
    for line in notes:
        print(line)
    for warning in warnings:
        print('::warning::' + warning)
    if os.getenv('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as output:
            print('### ' + ('线上确认' if args.live else '栏目检查（北京时间）'), file=output)
            for line in notes + ['⚠ ' + w for w in warnings]:
                print('- ' + line, file=output)


if __name__ == '__main__':
    main()
