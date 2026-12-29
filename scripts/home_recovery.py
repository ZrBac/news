"""Optional, bounded, one-way repair of interrupted morning listing checks."""
import argparse
from datetime import datetime
from ipaddress import IPv4Address
import json
import os
import re
from pathlib import Path
import subprocess
import urllib.request
from urllib.parse import urlsplit

import collect_home_candidates as homes
from site_config import https_origin, site_url

PATH = '/api/news-home-recovery.json'
NETWORK = {'URLError', 'TimeoutError', 'ConnectionError', 'ConnectionResetError',
           'RemoteDisconnected', 'HostSkipped', 'IncompleteRead', 'RecoveryPaused'}


def read_json(url, timeout):
    with urllib.request.urlopen(url, timeout=timeout) as response:
        if response.url != url:
            raise ValueError('Unexpected redirect')
        raw = response.read(homes.MAX_SNAPSHOT + 1)
        if len(raw) > homes.MAX_SNAPSHOT:
            raise ValueError('Oversized response')
        return json.loads(raw)


def time_of(value):
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if not result.tzinfo:
        raise ValueError('Missing time zone')
    return result.astimezone(homes.BEIJING)


def morning(base, now):
    last = time_of(base['updatedAt'])
    return (last.date() == now.astimezone(homes.BEIJING).date() and 9 <= last.hour < 15
            and last <= now and base.get('scheduleRevision') == homes.REVISION)


def pending(base):
    prior = {s['id']: s for s in base['sources']}
    configs = sorted(homes.sources(), key=lambda s: not s['id'].startswith('resale-watch-'))
    for cfg in homes.retry_configs(configs, prior):
        if prior[cfg['id']]['url'] != cfg['url']:
            continue
        if any(not p.get('ok') and (p.get('errorType') in NETWORK or
                   p.get('httpStatus') in (500, 502, 503, 504)) for p in cfg['resume']):
            yield cfg


def sample(base, configs, loader=homes.fetch):
    """One worker, no detail enrichment. Pass only verified public observations."""
    checked = homes.stamp()
    load = homes.bounded_loader(loader, recovery=True)
    results = {}
    for cfg in configs:
        _, rows, pages = homes.read_source(cfg, load)
        if not pages or not all(p['ok'] for p in pages):
            continue
        # Successful pages from the morning are reconstructed at publication.
        fresh = [p for p in pages if not p.get('reused')]
        if not fresh:
            continue
        results[cfg['id']] = dict(pages=fresh, rows=[r for r in rows if homes.candidate_fits(r)])
    return dict(schema=1, baseUpdatedAt=base['updatedAt'], observedAt=checked, results=results)


def verified(cfg, value):
    """Validate page provenance. History, clocks and source metadata stay local."""
    fresh, rows = value['pages'], value['rows']
    indexed = {p['url']: p for p in fresh}
    if not fresh or len(indexed) != len(fresh):
        raise ValueError('Invalid pages')
    pages = []
    if cfg.get('parser') == 'iw':
        expected = [p['url'] for p in cfg['resume']] if cfg['resume'][0].get('ok') else list(indexed)
        if not 2 <= len(expected) <= 3 or expected[0] != cfg['url'] or not all(
                homes.IW_PROJECT.fullmatch(url) for url in expected[1:]):
            raise ValueError('Invalid project pages')
    else:
        size = len(fresh) + sum(bool(p.get('ok')) for p in cfg['resume'])
        if size > cfg.get('maxPages', 1):
            raise ValueError('Too many pages')
        expected = [cfg['url']] + [cfg['url'] + f'b9{i}/' for i in range(2, size + 1)]
    for i, url in enumerate(expected):
        prev = cfg['resume'][i] if i < len(cfg['resume']) else {}
        if prev.get('ok'):
            if prev['url'] != url:
                raise ValueError('Changed prefix')
            pages.append(dict(prev, reused=True))
            continue
        page = indexed.pop(url)
        if page['ok'] is not True or type(page['count']) is not int or not 0 <= page['count'] <= 500:
            raise ValueError('Invalid successful page')
        pages.append(dict(url=url, ok=True, count=page['count']))
    if indexed or len(rows) > sum(p['count'] for p in fresh):
        raise ValueError('Unexpected pages or listings')
    urls = {p['url'] for p in fresh}
    clean = []
    for row in rows:
        prefix, suffix = {
            'xf-preview': ('xf-resale-', r'https://m\.99hdf\.com/ershoufang/hz-(\d+)\.html'),
            'iw-resale': ('iw-resale-', r'https://hz\.5i5j\.com/ershoufang/(\d+)\.html'),
            'iw': ('new-iw-', homes.IW_PROJECT),
        }.get(cfg.get('parser'), ('new-', r'https://hz\.newhouse\.fang\.com/loupan/(\d+)\.htm')
              if cfg['kind'] == 'new' else ('resale-', r'https://m\.fang\.com/esf/hz/(\d+_\d+)\.html'))
        link = re.fullmatch(suffix, row['url'])
        if not link or not re.fullmatch(prefix + link[1] + (r'-\d+' if prefix == 'new-iw-' else ''), row['id']):
            raise ValueError('Invalid listing identity')
        if (not isinstance(row['name'], str) or not row['name'].strip() or
                (row.get('total') is not None and not homes.positive(row['total'])) or
                row['source'] != cfg['id'] or row['sourcePage'] not in urls or row['kind'] != cfg['kind']
                or row['district'] != cfg['district'] or not homes.candidate_fits(row)):
            raise ValueError('Listing does not belong to this page')
        clean.append({k: row[k] for k in ('id','kind','name','district','region','address','url','unitPrice',
                     'total','priceBasis','areas','layout','status','source','sourcePage','mixedUse','title',
                     'orientation','buildingFloors','floorBand') if k in row})
    return clean, pages


def merge(base, packet, now):
    if packet['schema'] != 1 or packet['baseUpdatedAt'] != base['updatedAt'] or not morning(base, now):
        return base
    checked = time_of(packet['observedAt'])
    if not time_of(base['updatedAt']) < checked <= now or checked.hour >= 15:
        return base
    results = packet['results']
    replay = {cfg['id']: verified(cfg, results[cfg['id']]) for cfg in pending(base) if cfg['id'] in results}
    if not replay or len(replay) != len(results):
        return base
    result = homes.public_snapshot(homes.collect(base, failed_only=True, replay=replay, observed_at=packet['observedAt']))
    if (not result['items'] and base['items']) or not result['sources']:
        return base
    print(f'Listing recovery accepted {len(replay)} complete lists')
    return result


def read_recovery(url):
    # Optional address for a dedicated virtual host without a public A record.
    # Keep the configured HTTPS name for SNI and certificate verification.
    address = os.getenv('NEWS_HOME_RECOVERY_IPV4')
    if not address:
        return read_json(url, 5)
    ip = IPv4Address(address)
    if not ip.is_global:
        raise ValueError('Expected a public relay address')
    host = urlsplit(url).hostname
    raw = subprocess.check_output([
        'curl', '--disable', '--silent', '--fail', '--max-time', '8', '--connect-timeout', '4',
        '--max-filesize', str(homes.MAX_SNAPSHOT), '--resolve', f'{host}:443:{ip}', url
    ], timeout=10)
    if len(raw) > homes.MAX_SNAPSHOT:
        raise ValueError('Oversized recovery')
    return json.loads(raw)


def supplement(base, now):
    origin = os.getenv('NEWS_HOME_RECOVERY_ORIGIN')
    if not origin:
        return base
    try:
        if morning(base, now) and any(pending(base)):
            url = https_origin(origin, 'NEWS_HOME_RECOVERY_ORIGIN') + PATH
            return merge(base, read_recovery(url), now)
    except Exception as exc:
        # A missing or malformed optional result must never block a publication.
        print(f'Optional listing recovery unavailable ({type(exc).__name__})')
    return base


def run(directory, now):
    marker = directory / 'attempted'
    day = now.date().isoformat()
    if not 9 <= now.hour < 15 or (marker.exists() and marker.read_text().strip() == day):
        return
    base = homes.public_snapshot(read_json(site_url('/data/home-candidates.json?revision=' + str(int(now.timestamp()))), 15))
    if not morning(base, now):
        print('No current morning snapshot yet')
        return
    configs = list(pending(base))
    marker.write_text(day)
    if not configs:
        print('No interrupted lists')
        return
    packet = sample(base, configs)
    if not packet['results']:
        print('No verified results, keeping current publication')
        return
    if merge(base, packet, datetime.now(homes.BEIJING)) is base:
        raise ValueError('Unusable result')
    output = directory / 'recovery.json'
    homes.write_atomic(output, packet)
    output.chmod(0o644)
    print(f"Recovered {len(packet['results'])} of {len(configs)} interrupted lists")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    run(parser.parse_args().directory, datetime.now(homes.BEIJING))
