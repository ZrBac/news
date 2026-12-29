from datetime import datetime, timedelta
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import collect_home_candidates as c
import home_recovery as r


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 29, 11, tzinfo=c.BEIJING)
        self.checked = '2026-12-29T02:00:00+00:00'
        self.morning = '2026-12-29T01:17:58+00:00'
        self.old = '2026-12-28T01:17:22+00:00'
        self.cfg = next(x for x in c.sources() if x['id'] == 'resale-watch-zijundongyuan')
        self.other = next(x for x in c.sources() if x['id'] == 'resale-iw-zijundongyuan')
        row = dict(id='resale-3_1', name='紫郡东苑', district='西湖', kind='resale', layout='3室2厅',
                   areas=[139,139], url='https://m.fang.com/esf/hz/3_1.html', total=350, priceBasis='listing',
                   source=self.cfg['id'], sourcePage=self.cfg['url'])
        self.good = dict(c.observe(dict(row, id='iw-resale-2', source=self.other['id'],
                            url='https://hz.5i5j.com/ershoufang/2.html', sourcePage=self.other['url']), {}, self.morning))
        self.base = dict(schema=1, scheduleRevision=c.REVISION, updatedAt=self.morning,
                         sources=[dict(id=self.cfg['id'], url=self.cfg['url'], name=self.cfg['name'], ok=False,
                                    checkedAt=self.old, pages=[dict(url=self.cfg['url'], ok=False, errorType='HostSkipped')]),
                                  dict(id=self.other['id'], url=self.other['url'], name=self.other['name'], ok=True,
                                    checkedAt=self.morning, pages=[dict(url=self.other['url'], ok=True, checkedAt=self.morning)])],
                         items=[dict(c.observe(row, {}, self.old), stale=True), self.good])
        self.base = c.public_snapshot(self.base)
        self.page = ('<title>杭州二手房</title><input data-id="keyword" value="紫郡东苑">'
                     '<input data-id="area" value="138,141"><input data-id="purpose" value="住宅">'
                     '<input data-id="pageType" value="esfindex2022"><ul id="content">'
                     '<li class="listhouse"><a class="listtype" href="/esf/hz/3_1.html"><div class="txt">'
                     '<h3>紫郡东苑</h3><p><span>139㎡</span><span>3室2厅</span><span>南</span><span>紫郡东苑</span></p>'
                     '<div class="price"><em>330</em>万</div></div></a></li></ul>')
        self.calls = []
        with patch.object(c, 'stamp', return_value=self.checked):
            self.packet = r.sample(self.base, list(r.pending(self.base)), lambda u: self.calls.append(u) or self.page)

    def test_uses_only_interrupted_lists_and_rebuilds_history_without_network(self):
        self.assertEqual(self.calls, [self.cfg['url']])
        self.assertNotIn('history', json.dumps(self.packet))
        before = copy.deepcopy(self.base)
        with patch.object(c, 'read_source', side_effect=AssertionError('network')):
            result = r.merge(self.base, self.packet, self.now)
        self.assertEqual(self.base, before)
        self.assertEqual(result['scheduleRevision'], c.REVISION)
        self.assertEqual(result['updatedAt'], self.checked)
        self.assertIn(self.base['items'][1], result['items'])
        self.assertIn(self.base['sources'][1], result['sources'])
        changed = next(x for x in result['items'] if x['source'] == self.cfg['id'])
        self.assertEqual((changed['firstSeen'], changed['checkedAt']), (self.old, self.checked))
        self.assertEqual(changed['history'][0]['changes']['total'], {'from':350, 'to':330})
        self.assertEqual(result['targetTrends']['zijundongyuan'][-1][1], [330])
        self.assertIs(r.merge(result, self.packet, self.now), result)

    def test_rejects_mismatch_old_future_redirect_and_malformed_payload(self):
        for info in (dict(baseUpdatedAt=self.old), dict(observedAt=self.old), dict(results={}),
                     dict(observedAt=(self.now+timedelta(minutes=1)).isoformat())):
            self.assertIs(r.merge(self.base, dict(self.packet, **info), self.now), self.base)
        self.assertIs(r.merge(self.base, self.packet, self.now+timedelta(days=1)), self.base)
        with patch.dict(os.environ, NEWS_HOME_RECOVERY_ORIGIN='https://example.org'):
            with patch.object(r,'read_json',side_effect=TimeoutError):
                self.assertIs(r.supplement(self.base,self.now),self.base)
            for change in (dict(url='https://example.org/'),dict(source='wrong'),dict(id='resale-3_9')):
                data = copy.deepcopy(self.packet)
                data['results'][self.cfg['id']]['rows'][0].update(change)
                with patch.object(r, 'read_json', return_value=data):
                    self.assertIs(r.supplement(self.base,self.now),self.base)
            with patch.object(r.urllib.request,'urlopen') as req:
                req.return_value.__enter__.return_value.url = 'https://other.example.org'
                self.assertIs(r.supplement(self.base,self.now),self.base)

    def test_optional_address_preserves_the_https_name_and_size_limit(self):
        url = 'https://relay.example.org/api/news-home-recovery.json'
        with patch.dict(os.environ, NEWS_HOME_RECOVERY_IPV4='8.8.8.8'), \
             patch.object(r.subprocess,'check_output',return_value=b'{}') as command:
            self.assertEqual(r.read_recovery(url), {})
            args = command.call_args.args[0]
            self.assertEqual(args[-3:],['--resolve','relay.example.org:443:8.8.8.8',url])
            self.assertNotIn('--insecure',args)
            self.assertIn('--max-filesize',args)
            os.environ['NEWS_HOME_RECOVERY_IPV4']='127.0.0.1'
            with self.assertRaises(ValueError):
                r.read_recovery(url)
            command.assert_called_once()

    def test_forbidden_host_is_paused_without_disabling_other_hosts(self):
        for status in (401,403,429):
            def refused(url):
                if '5i5j' in url:
                    raise HTTPError(url,status,'denied',{},None)
                return 'ok'
            load = c.bounded_loader(refused)
            _, _, pages = c.read_source(self.other,load)
            self.assertEqual(pages[0]['httpStatus'],status)
            with self.assertRaises(c.HostRestricted):
                load(self.other['url'])
            self.assertEqual(load(self.cfg['url']),'ok')
            self.base['sources'][1].update(ok=False,pages=pages)
            self.assertEqual([x['id'] for x in r.pending(self.base)], [self.cfg['id']])

    def test_daily_marker_waits_for_morning_publication_and_prevents_repeat(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(r,'read_json') as read, \
             patch.object(r,'sample',return_value=self.packet) as sample, patch.object(r,'datetime') as clock:
            clock.now.return_value=self.now
            clock.fromisoformat.side_effect=datetime.fromisoformat
            read.side_effect=[dict(self.base,updatedAt=self.old),self.base]
            for _ in range(3):
                r.run(Path(temp), self.now)
            self.assertEqual(sample.call_count,1)
            self.assertEqual(read.call_count,2)
            self.assertEqual(json.loads((Path(temp)/'recovery.json').read_text()),self.packet)

    def test_preview_requires_community_district_city_sale_and_target_area(self):
        cfg = next(x for x in c.sources() if x['id']=='resale-xf-zijundongyuan')
        page = ('<title>协安紫郡(东苑),小区房源-幸福里</title>'
                '<meta name="keywords" content="协安紫郡(东苑),西湖三墩协安紫郡(东苑)">'
                '<a class="type-old-house" href="/ershoufang/hz-1234.html">'
                '<h2>4室2厅 协安紫郡(东苑)</h2><h3>139.16平/南/高楼层/三墩</h3>'
                '<p class="ttfe-f-house-card-info-price-total">430万</p></a>')
        result = c.parse_xf_preview(page,cfg)
        self.assertEqual((result[0]['name'],result[0]['total']),('紫郡东苑',430))
        self.assertFalse(c.parse_xf_preview(page.replace('139.16','89.26'),cfg))
        for a,b in [('东苑','西苑'),('西湖','余杭'),('hz-','bj-'),('430万','4300元/月')]:
            with self.assertRaises(ValueError):
                c.parse_xf_preview(page.replace(a,b),cfg)
        snap = c.public_snapshot(dict(schema=1,items=[c.observe(result[0],{},self.checked)],
                                      updatedAt=self.checked,sources=[dict(id=cfg['id'],ok=True,checkedAt=self.checked)]))
        self.assertNotIn('watchTrends',snap)
        self.assertNotIn('iwTargetTrends',snap)
