"""Collect independent Pages sections and merge completed observations under the deployment lock."""
import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import collect_news as news
from home_recovery import supplement
from collect_home_candidates import public_snapshot, BEIJING
from previous_snapshot import restore, validate
from site_config import site_url

DATA = Path('news/data')
BACKUP = Path('.cache/published')
STAGE = Path('.cache/section')
NEWS = ('articles', 'modelReleases', 'housingArticles', 'trends', 'trendState',
        'sourceQuality', 'sourceQualityState', 'retentionDays', 'newsCheckedAt')
OUTINGS = ('weekendArticles', 'weekendGuide', 'placeUpdates')
TRIP = ('placeCatalog', 'trip', 'research', 'tonight', 'tonightHome')
SCOPES = ('site', 'news', 'news-edit', 'outings', 'market', 'daily')


def stamp(value):
    return news.parse_date(value) if isinstance(value, str) else None


def newer(value, old):
    return bool(stamp(value) and (not stamp(old) or stamp(value) >= stamp(old)))


def write(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n')


def read(file):
    return json.loads(file.read_bytes())


def previous(name):
    # A deployment can finish while the CDN still serves the previous edition.
    path = site_url('/data/' + name + '.json?revision=' + str(int(datetime.now().timestamp())))
    file = BACKUP / (name + '.json')
    if name == 'news':
        return restore(path, file, lambda url: news.fetch(url, 30_000_000), datetime.now(timezone.utc))[1]
    values = []
    # A validated public seed can restore a newer sample after a runner outage.
    # The latest timestamp wins so it can never roll back a subsequent refresh.
    for get in (lambda: read(file), lambda: read(DATA.parent / 'home-candidates.json'),
                lambda: json.loads(news.fetch(path, 6_000_000))):
        try:
            values.append(public_snapshot(get()))
        except (OSError, ValueError, KeyError, TypeError):
            pass
    if not values:
        raise ValueError('No validated listing snapshot available')
    return max(values, key=lambda data: stamp(data['updatedAt']))


def command(name, *args):
    subprocess.run([sys.executable, 'scripts/' + name + '.py', *map(str, args)], check=True)


def fields(data, names):
    return {name: data[name] for name in names if name in data}


def reports(data):
    return [a for key in ('articles', 'modelReleases', 'housingArticles') for a in data.get(key, [])]


def recover_listings(now, patch):
    # Piggyback on one afternoon editorial run, never on the live news path.
    local = now.astimezone(BEIJING)
    # A delayed editorial run can still recover the morning snapshot once.
    if not 15 <= local.hour <= 21:
        return
    try:
        packet = supplement(previous('home-candidates'), now)
        checked = stamp(packet.get('updatedAt'))
        if not checked:
            return
        last = checked.astimezone(BEIJING)
        if (last.date() != local.date() or last.hour >= 15 or
                not any(not s.get('ok') for s in packet['sources'])):
            return
        path = DATA / 'home-candidates.json'
        write(path, packet)
        command('collect_home_candidates', '--force', '--failed-only')
        patch['homes'] = public_snapshot(read(path))
    except (OSError, ValueError, subprocess.CalledProcessError):
        print('::warning::Listing recovery unavailable. Preserving morning observations.')


def collect_patch(scope, mode, force, base):
    from news_schedule import should_collect
    now = datetime.now(timezone.utc)
    patch = {'scope': scope, 'observedAt': news.iso(now)}
    if scope == 'site':
        return patch
    prior = Path('.cache/previous.json')
    write(prior, base)
    output = DATA / 'news.json'
    write(output, base)
    if scope == 'news':
        if not should_collect(base, now, mode):
            return None
        command('collect_news', '--previous-file', prior)
        result = read(output)
        patch.update(fields(result, NEWS), sources=result['sources'])
        # Keep tonight's hourly forecast usable between daily outing searches.
        from tonight_plans import update_weather
        patch['eveningWeather'] = update_weather(base.get('eveningWeather', {}), now)
    elif scope == 'news-edit':
        command('ai_editor', '--only-news', '--previous-file', prior)
        result = read(output)
        from ai_editor import article_hash
        old = {a['id']:a for a in reports(base)}
        patch['annotations'] = {a['id']:{'hash':article_hash(a), **fields(a, ('editorial','newsDetail'))}
            for a in reports(result) if a['id'] in old and
            fields(a, ('editorial','newsDetail')) != fields(old[a['id']], ('editorial','newsDetail'))}
        patch['editorial'] = fields(result.get('editorial', {}), ('news', 'newsDetails', 'usage'))
        old_editorial = base.get('editorial', {})
        recover_listings(now, patch)
        if 'homes' not in patch and not patch['annotations'] and patch['editorial'] == fields(old_editorial, ('news', 'newsDetails', 'usage')):
            return None
    elif scope == 'outings':
        args = ['--previous-file', prior]
        command('collect_weekend', *args, *(['--force-search'] if force else []))
        command('collect_places', *args, *(['--force-search'] if force else []))
        command('ai_editor', '--skip-news', *args, *(['--force-outings'] if force else []))
        result = read(output)
        patch.update(fields(result, (*OUTINGS, 'eveningWeather')))
        patch['editorial'] = fields(result.get('editorial', {}), (*TRIP, 'usage'))
        patch['sources'] = [s for s in result['sources'] if s['id'] == 'web-discovery']
    elif scope == 'market':
        # Collectors retain previously verified data themselves. An unavailable
        # independent feed must not discard the other successful observations.
        for name, target, field in [('collect_housing_prices','housing','housingPrices'),
                                    ('collect_exchange_rates','exchange','exchangeRates'),
                                    ('collect_home_candidates','home-candidates','homes')]:
            try:
                if field == 'homes':
                    write(DATA / 'home-candidates.json', previous('home-candidates'))
                    command(name)
                else:
                    command(name, '--previous-file', prior)
                patch[field] = read(DATA / (target + '.json'))
            except (OSError, subprocess.CalledProcessError, ValueError):
                print('::warning::Retaining last publication for ' + field)
        if not any(k in patch for k in ('housingPrices','exchangeRates','homes')):
            raise ValueError('No market observations available')
    return patch


def prepare(scope, mode, force):
    base = previous('news') if scope != 'site' else {}
    if scope == 'daily':
        parts = []
        for section in ('outings', 'market'):
            try:
                parts.append(collect_patch(section, mode, force, base))
            except (OSError, subprocess.CalledProcessError, ValueError) as exc:
                print(f'::warning::Retaining last {section} publication ({type(exc).__name__})')
        if not parts:
            raise ValueError('No daily sections available')
        patch = {'scope': scope, 'parts': parts}
    else:
        patch = collect_patch(scope, mode, force, base)
    if patch is None:
        return False
    write(STAGE / 'changes.json', patch)
    return True


def merge(base, patch):
    from ai_editor import article_hash
    from news_details import input_hash
    scope = patch['scope']
    editorial = dict(base.get('editorial') or {})
    clocks = dict(base.get('sectionCheckedAt') or {})
    if not newer(patch['observedAt'], clocks.get(scope)):
        return base
    if scope == 'news':
        if not newer(patch['newsCheckedAt'], base.get('newsCheckedAt')):
            return base
        # A slower feed crawl may have started before an editorial publication.
        old = {a['id']:a for a in reports(base) if a.get('editorial') or a.get('newsDetail')}
        base.update(fields(patch, NEWS))
        for article in reports(base):
            prior = old.get(article['id'])
            if prior and article_hash(prior) == article_hash(article):
                article.update(fields(prior, ('editorial',)))
                detail = prior.get('newsDetail')
                if detail and detail.get('inputHash') == input_hash(article):
                    article['newsDetail'] = detail
        base['sources'] = [s for s in patch['sources'] if s['id'] != 'web-discovery'] + [
            s for s in base['sources'] if s['id'] == 'web-discovery']
    elif scope == 'news-edit':
        for article in reports(base):
            change = patch['annotations'].get(article['id'])
            if change and change['hash'] == article_hash(article):
                article.update(fields(change, ('editorial',)))
                detail = change.get('newsDetail')
                if detail and detail.get('inputHash') == input_hash(article):
                    article['newsDetail'] = detail
    elif scope == 'outings':
        base.update(fields(patch, OUTINGS))
        base['sources'] = [s for s in base['sources'] if s['id'] != 'web-discovery'] + patch['sources']
    elif scope == 'market':
        base.update(fields(patch, ('housingPrices','exchangeRates')))
    if 'eveningWeather' in patch and newer(patch['eveningWeather'].get('updatedAt'), base.get('eveningWeather', {}).get('updatedAt')):
        base['eveningWeather'] = patch['eveningWeather']
    edited = dict(patch.get('editorial') or {})
    usage = edited.pop('usage', {})
    old_usage = editorial.get('usage', {})
    if (usage.get('month',''), usage.get('estimatedUsd',0)) > (old_usage.get('month',''), old_usage.get('estimatedUsd',0)):
        editorial['usage'] = usage
    if edited:
        editorial.update(edited)
        editorial['schema'] = 1
        if newer(patch['observedAt'], editorial.get('checkedAt')):
            editorial['checkedAt'] = patch['observedAt']
    base['editorial'] = editorial
    clocks[scope] = patch['observedAt']
    base['sectionCheckedAt'] = clocks
    return base


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('collect','publish'))
    parser.add_argument('scope', choices=SCOPES)
    parser.add_argument('--mode', choices=('force','auto','skip'), default='auto')
    parser.add_argument('--force-outings', action='store_true')
    args = parser.parse_args()
    if args.action == 'collect':
        ready = prepare(args.scope, args.mode, args.force_outings)
        if os.getenv('GITHUB_OUTPUT'):
            with open(os.environ['GITHUB_OUTPUT'], 'a') as handle:
                handle.write('ready=' + str(ready).lower() + '\n')
        return
    base = previous('news')
    homes = previous('home-candidates')
    patch = read(STAGE / 'changes.json')
    if patch['scope'] != args.scope:
        raise ValueError('Incorrect publication scope')
    for part in patch['parts'] if args.scope == 'daily' else [patch]:
        base = merge(base, part)
        if 'homes' in part and newer(part['homes']['updatedAt'], homes['updatedAt']):
            homes = public_snapshot(part['homes'])
    now = datetime.now(timezone.utc)
    homes = supplement(homes, now)
    base['updatedAt'] = news.iso(now)
    validate(base, now)
    for filename, value in [('news',base),('home-candidates',homes)]:
        write(DATA / (filename + '.json'), value)


if __name__ == '__main__':
    main()
