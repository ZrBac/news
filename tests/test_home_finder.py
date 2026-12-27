import datetime as dt
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import collect_home_candidates as collector


class CandidateTests(unittest.TestCase):
    def test_detail_must_match_the_advertised_unit(self):
        html = """
          pageConfig.houseid='12'; pageConfig.groupid='34'; pageConfig.district='西湖';
          pageConfig.purpose='住宅'; pageConfig.buildingarea='125.1'; pageConfig.totalprice='350';
          pageConfig.totalfloor='16'; pageConfig.floor='中楼层'; pageConfig.fitment='简装';
          <ul class="fy-info-list"><li>3室2厅2卫 户型</li></ul>
          <p>其他推荐 4室2厅1卫 户型</p>"""
        unit = dict(id='resale-8_34', district='西湖', areas=[125.1,125.1], total=350, layout='3室2厅')
        for key in ['resale-8_34','resale-3_12']:
            info = collector.resale_facts(html, dict(unit, id=key))
            self.assertEqual((info['layout'], info['buildingFloors']), ('3室2厅2卫', 16))
        for change in [dict(id='resale-8_12'), dict(total=355), dict(district='余杭'), dict(layout='4室2厅')]:
            self.assertFalse(collector.resale_facts(html, {**unit, **change}))

    def test_recovery_preserves_successful_source_and_observation_clock(self):
        original = json.loads((Path(__file__).resolve().parents[1] / 'news/home-candidates.json').read_text())
        configs = collector.sources()[:2]
        prior = dict(sources=[{**configs[0], 'ok':True}, {**configs[1], 'ok':False}],
                     items=[dict(original['items'][0], source=configs[0]['id'])])
        def check(config, loader):
            self.assertEqual(config['id'], configs[1]['id'])
            return config, [], [{'ok':False, 'url':config['url']}]
        with patch.object(collector,'sources',return_value=configs), patch.object(collector,'read_source',side_effect=check) as fetch:
            result = collector.collect(prior, failed_only=True)
        fetch.assert_called_once()
        self.assertEqual(result['items'], prior['items'])

    def test_publisher_address_placeholders_are_removed_from_saved_snapshots(self):
        seed = json.loads((Path(__file__).resolve().parents[1] / 'news/home-candidates.json').read_text())
        for address, expected in [('[undefined]余杭闲富中路', '余杭闲富中路'),
                                  ('【null】西湖区', '西湖区'), ('null', ''),
                                  ('[余杭]闲富中路', '[余杭]闲富中路')]:
            seed['items'][0]['address'] = address
            result = collector.public_snapshot(seed)
            self.assertEqual(result['items'][0]['address'], expected)

    def test_pages_schedule_checks_once_each_beijing_morning(self):
        previous = {'scheduleRevision': collector.REVISION, 'updatedAt': '2026-11-02T01:01:00Z', 'sources': [{'ok': True}]}
        def due(stamp):
            return collector.refresh_due(previous, dt.datetime.fromisoformat(stamp.replace('Z', '+00:00')))
        self.assertFalse(due('2026-11-02T07:59:00Z'))
        self.assertFalse(due('2026-11-02T08:00:00Z'))
        previous['updatedAt'] = '2026-11-02T08:01:00Z'
        self.assertFalse(due('2026-11-03T00:59:00Z'))
        self.assertTrue(due('2026-11-03T01:00:00Z'))
        previous['sources'] = [{'ok': False}]
        self.assertFalse(due('2026-11-02T08:59:00Z'))
        self.assertTrue(due('2026-11-02T09:01:00Z'))

    def test_expanded_watch_accepts_more_than_500_rows_without_removing_the_bound(self):
        seed = json.loads((Path(__file__).resolve().parents[1] / 'news/home-candidates.json').read_text())
        seed['items'] = [dict(seed['items'][0], id=str(n)) for n in range(650)]
        self.assertEqual(len(collector.public_snapshot(seed)['items']), 650)
        seed['items'] *= 2
        with self.assertRaises(ValueError):
            collector.public_snapshot(seed)

    def test_listing_trends_are_daily_in_beijing_and_never_forward_fill(self):
        now = dt.datetime.fromisoformat("2026-12-26T16:30:00+00:00")
        stamp = now.isoformat()
        source = dict(id="resale-watch-qiushili", checkedAt=stamp, ok=True)
        row = dict(source=source["id"], checkedAt=stamp, firstSeen=stamp, total=320, priceBasis="listing",
                   history=[dict(at=stamp, changes={"total": {"from": 330, "to": 320}})])
        data = dict(sources=[source], items=[row, dict(row, stale=True), dict(row, missing=True)])
        previous = {"qiushili": [["2026-11-27", [333], 0, 0], ["2026-11-28", [321], 1, 0]],
                    "private": [["2026-12-26", [1], 0, 0]]}
        result = collector.listing_trends(previous, data, now)
        self.assertEqual(result, {"qiushili": [["2026-11-28", [321], 1, 0], ["2026-12-27", [320], 1, 1]]})
        self.assertEqual(collector.listing_trends(result, data, now), result)
        source.update(ok=False)
        self.assertEqual(collector.listing_trends(result, data, now + dt.timedelta(days=1))["qiushili"],
                         [["2026-12-27", [320], 1, 1]])

    def test_public_snapshot_never_publishes_notebook_fields(self):
        value = json.loads((Path(__file__).resolve().parents[1] / 'news/home-candidates.json').read_text())
        value.update(homes=['private'], profile={'private': True}, token='private', notebook='private')
        value['items'][0].update(notes='private', photos=['private'], visits=['private'])
        value['sources'][0]['token'] = 'private'
        public = collector.public_snapshot(value)
        self.assertNotIn('private', json.dumps(public))
        self.assertTrue(all(collector.candidate_fits(item) for item in public['items']))
        self.assertEqual(public['updatedAt'], value['updatedAt'])
        with self.assertRaises(ValueError):
            collector.public_snapshot({'schema': 1, 'homes': []})

    def test_previous_snapshot_chooses_newest_and_does_not_call_private_server(self):
        seed = Path(__file__).resolve().parents[1] / 'news/home-candidates.json'
        value = json.loads(seed.read_text())
        value['updatedAt'] = (dt.datetime.fromisoformat(value['updatedAt'].replace('Z', '+00:00')) + dt.timedelta(hours=1)).isoformat()
        with tempfile.TemporaryDirectory() as folder:
            saved = Path(folder) / 'saved.json'
            collector.write_atomic(saved, value)
            with patch.object(collector.urllib.request, 'urlopen', side_effect=TimeoutError()):
                actual = collector.read_previous(saved, 'https://news.example.com/data/home-candidates.json', seed)
            self.assertEqual(actual['updatedAt'], value['updatedAt'])
            with self.assertRaises(ValueError):
                collector.read_previous(saved, 'https://old.example.com/api/homes/notebook', seed)

    def test_failed_pages_refresh_retains_observations_and_marks_failed_sources(self):
        seed = json.loads((Path(__file__).resolve().parents[1] / 'news/home-candidates.json').read_text())
        def unavailable(url):
            raise TimeoutError()
        result = collector.public_snapshot(collector.collect(seed, unavailable))
        old = {item['id']: item for item in seed['items']}
        self.assertGreater(len(result['items']), 0)
        for item in result['items']:
            self.assertEqual(item['checkedAt'], old[item['id']]['checkedAt'])
            self.assertEqual(item['history'], old[item['id']]['history'])
            self.assertTrue(item.get('stale'))
        self.assertFalse(any(s['ok'] for s in result['sources']))

    def test_snapshot_origin_tracks_deployment_and_rejects_other_destinations(self):
        origin = 'https://reader.example.org'
        with patch.dict(os.environ, NEWS_SITE_URL=origin), patch.object(collector.urllib.request, 'urlopen', side_effect=TimeoutError()) as fetch:
            collector.read_previous(None, origin + '/data/home-candidates.json')
            self.assertEqual(fetch.call_count, 1)
            fetch.reset_mock()
            for url in ('https://news.example.com/data/home-candidates.json',
                        origin + '.evil.example/data/home-candidates.json',
                        origin + ':8443/data/home-candidates.json',
                        origin + '/data/home-candidates.json?other=1',
                        origin + '/data/home-candidates.json#fragment',
                        origin + '/api/homes/notebook',
                        'https://user@reader.example.org/data/home-candidates.json'):
                with self.subTest(url=url), self.assertRaises(ValueError):
                    collector.read_previous(None, url)
            fetch.assert_not_called()

    def test_area_and_room_requirements_match_browser_rules(self):
        cases = json.loads((Path(__file__).parent / 'fixtures/home-requirements.json').read_text())
        for case in cases:
            with self.subTest(case=case['label']):
                self.assertEqual(collector.candidate_fits(case), case['fits'])

    def new_page(self, unit='per平方米', value=28000, tags='普通住宅', status='在售'):
        data = {'@type': 'ItemList', 'itemListElement': [{'item': {'name': '测试住宅', 'description': '西湖 三墩 三居 110-120㎡',
                'url': 'https://hz.newhouse.fang.com/loupan/20101.htm', 'offers': {'price': value, 'unitText': unit}}}]}
        return '<title>杭州西湖楼盘</title><script type="application/ld+json">' + json.dumps(data) + '</script>' + \
            f'<li id="lp_20101"><div class="fangyuan"><span>{status}</span><a>{tags}</a></div><div class="house_type">三居 —110-120㎡</div></li>'

    def test_unit_prices_are_not_total_prices(self):
        config = collector.sources()[0]
        item = collector.parse_new(self.new_page(), config)[0]
        self.assertEqual(item['unitPrice'], 28000)
        self.assertIsNone(item['total'])
        self.assertEqual(item['areas'], [110, 120])
        total = collector.parse_new(self.new_page('per套', 3200000), config)[0]
        self.assertEqual(total['total'], 320)
        self.assertIsNone(total['unitPrice'])
        unknown = collector.parse_new(self.new_page('unknown'), config)[0]
        self.assertIsNone(unknown['total'])
        self.assertIsNone(unknown['unitPrice'])

    def test_commercial_and_city_checks(self):
        config = collector.sources()[0]
        self.assertEqual(collector.parse_new(self.new_page(tags='酒店式公寓'), config), [])
        self.assertTrue(collector.parse_new(self.new_page(tags='普通住宅 酒店式公寓'), config)[0]['mixedUse'])
        with self.assertRaises(ValueError):
            collector.parse_new(self.new_page().replace('杭州西湖楼盘', '上海楼盘'), config)
        self.assertEqual(collector.parse_new(self.new_page(status='售罄'), config)[0]['status'], '售罄')

    def test_resale_search_does_not_adopt_recommendations_or_rent(self):
        config = dict(id='test-search', name='西雅图', aliases=['西雅图'], district='西湖', region='三墩')
        def row(path, title, price):
            return f'<li><a href="{path}"><div class="img"><p></p></div><div class="txt"><h3>{title}</h3><p>121.8㎡ 4室2厅</p><div class="price"><em>{price}</em>万</div></div></a></li>'
        body = '<title>杭州房产搜索</title><section id="wapquanwangso_A03_03">' + \
            row('/esf/hz/3_123.html', '万科西雅图四室', 350) + row('/esf/hz/3_124.html', '其他小区', 250) + \
            row('/esf/sh/3_125.html', '西雅图', 320) + '</section><section id="wapquanwangso_A03_04">' + \
            row('/esf/hz/3_126.html', '西雅图出租', 4000) + '</section>'
        found = collector.parse_resale(body, config)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]['total'], 350)
        self.assertEqual(found[0]['areas'], [121.8, 121.8])

    def test_community_list_checks_filters_and_exact_phase_without_capping_prices(self):
        config = next(c for c in collector.sources() if c['id'] == 'resale-watch-zijundongyuan')
        def row(key, title, area=139.9, price=420):
            return (f'<li class="listhouse"><a class="listtype" href="/esf/hz/3_{key}.html"><div class="txt">'
                    f'<h3>{title}</h3><p><span>{area}㎡</span><span>3室2厅</span><span>南</span><span>协安紫郡</span></p>'
                    f'<div class="price"><em>{price}</em>万</div></div></a></li>')
        html = ('<title>杭州二手房</title><input data-id="keyword" value="紫郡东苑">'
                '<input data-id="area" value="138,141"><input data-id="purpose" value="住宅">'
                '<input data-id="pageType" value="esfindex2022"><ul id="content">' +
                row(1, '紫郡东苑3房2卫') + row(2, '紫郡西苑') + row(3, '紫郡东苑', 108) +
                row(4, '协安紫郡') + row(5, '紫郡西苑近紫郡东苑') + '</ul>')
        found = collector.parse_resale_list(html, config)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]['total'], 420)
        self.assertEqual(found[0]['name'], '协安紫郡')
        self.assertEqual(found[0]['layout'], '3室2厅2卫')
        self.assertEqual(found[0]['priceBasis'], 'listing')
        with self.assertRaises(ValueError):
            collector.parse_resale_list(html.replace('value="138,141"','value=""'), config)
        with self.assertRaises(ValueError):
            collector.parse_resale_list(html.replace('value="紫郡东苑"','value="紫郡西苑"'), config)

    def test_resale_backup_requires_exact_community_and_does_not_mix_prices(self):
        cfg = next(s for s in collector.sources() if s['id'] == 'resale-iw-zijundongyuan')
        page = """<title>杭州紫郡东苑二手房 · 我爱我家</title>
        <div class="listCon"><div class="listTit"><a href="/ershoufang/123456789.html">紫郡东苑四房</a></div>
        <div class="listX"><p>4室2厅2卫 · 139.9㎡ · 南 · 中楼层/17层</p>
        <a href="/xiaoqu/100000000002357.html">紫郡东苑</a></div><div class="redC">350万</div></div>"""
        item, = collector.parse_iw_resale(page, cfg)
        self.assertEqual((item['total'],item['buildingFloors'],item['source']), (350,17,cfg['id']))
        for text in (page.replace('002357','002358'),page.replace('350万','350元/月'),'<title>登录</title>'):
            with self.assertRaises(ValueError):
                collector.parse_iw_resale(text,cfg)
        now = dt.datetime.fromisoformat('2026-12-27T02:00:00+00:00')
        row = collector.observe(item, {}, now.isoformat())
        data = dict(sources=[dict(id=cfg['id'],ok=True,checkedAt=now.isoformat())],
                    items=[row,dict(row,total=260,buildingFloors=30),dict(row,total=300,layout="3室2厅1卫")])
        self.assertFalse(collector.listing_trends({},data,now,targeted=True))
        trend = collector.listing_trends({},data,now,targeted=True,backup=True)
        self.assertEqual(trend['zijundongyuan'][0][1], [350])
        self.assertNotIn('reappearedAt',collector.observe(item,dict(row,stale=True),now.isoformat()))
        self.assertIn('reappearedAt',collector.observe(item,dict(row,missing=True),now.isoformat()))

    def test_watch_sources_replace_old_broad_community_searches(self):
        sources = collector.sources()
        watches = {s['id']: s for s in sources if s.get('parser') == 'community'}
        self.assertEqual(len(watches), 39)
        self.assertNotIn('resale-watch-qiuxueli', watches)
        self.assertNotIn('resale-watch-zizhangtai', watches)
        self.assertEqual(watches['resale-watch-baojiayufu']['scanAreas'], [119, 121])
        self.assertEqual(watches['resale-watch-weilaihai']['scanAreas'], [127, 139])
        self.assertEqual(watches['resale-watch-xixihuafu']['scanAreas'], [116, 117])
        self.assertFalse(collector.community_matches('协安紫郡', '近紫郡东苑', watches['resale-watch-zijundongyuan']))
        self.assertTrue(collector.community_matches('翡翠城·梧桐郡', '', watches['resale-watch-feicuicheng4']))
        self.assertFalse(collector.community_matches('富力西溪悦居溪区', '近西溪悦城', watches['resale-watch-xixiyueju']))
        self.assertFalse(collector.community_matches('其他楼盘', '近宝嘉誉府', watches['resale-watch-baojiayufu']))
        self.assertFalse(any(s['id'] in ('resale-xiyatu', 'resale-zizaicheng') for s in sources))
        self.assertTrue(collector.refresh_due({'scheduleRevision': 'pages-candidates-v1'}, dt.datetime.now(dt.timezone.utc)))

    def test_history_only_records_changes_and_preserves_first_observation(self):
        item = {'id': 'one', 'total': 350, 'unitPrice': None, 'status': '平台挂牌'}
        first = collector.observe(item, {}, '2026-10-25T01:00:00+00:00')
        same = collector.observe(item, first, '2026-10-26T01:00:00+00:00')
        self.assertEqual(same['history'], [])
        changed = collector.observe(dict(item, total=340), same, '2026-10-26T08:00:00+00:00')
        self.assertEqual(changed['history'][0]['changes']['total'], {'from': 350, 'to': 340})
        self.assertEqual(first['firstSeen'], changed['firstSeen'])

    def test_source_failure_retains_last_good_data_and_timestamp(self):
        config = collector.sources()[0]
        item = collector.observe(collector.parse_new(self.new_page(), config)[0], {}, '2026-10-25T01:00:00+00:00')
        previous = {'items': [item], 'sources': [{'id': config['id'], 'checkedAt': item['checkedAt']}]}
        def unavailable(url):
            raise TimeoutError()
        result = collector.collect(previous, unavailable)
        self.assertEqual(result['items'][0]['checkedAt'], item['checkedAt'])
        self.assertTrue(result['items'][0]['stale'])
        self.assertFalse(result['sources'][0]['ok'])

    def resale_list(self):
        fields = {'district': '151', 'comarea': '2349', 'price': '300^350', 'purpose': '住宅',
                  'tags': '3', 'pageType': 'esfindex2022', 'total': '1'}
        inputs = ''.join(f'<input data-id="{k}" value="{v}">' for k, v in fields.items())
        card = '<li class="listhouse"><a class="listtype" href="//m.fang.com/esf/hz/3_123.html">' \
               '<div class="img"><p></p></div><div class="txt"><h3>精装三房</h3><p>' \
               '<span>89.52㎡</span><span>3室2厅</span><span>南</span><span>紫金名门</span></p>' \
               '<div class="price"><span><em>330</em>万</span><span>36863元/㎡</span></div></div></a></li>'
        return '<title>杭州三墩二手房</title>' + inputs + '<ul id="content">' + card + '</ul>' + \
               '<ul id="recommend">' + card.replace('3_123', '3_456') + '</ul>'

    def test_resale_list_requires_the_requested_city_region_price_and_residential_filters(self):
        config = next(x for x in collector.sources() if x['id'] == 'resale-area-sandun')
        body = self.resale_list()
        rows = collector.parse_resale_list(body, config)
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]['name'], rows[0]['total'], rows[0]['areas']), ('紫金名门', 330, [89.52, 89.52]))
        for before, after in [('杭州', '上海'), ('value="2349"', 'value="2918"'), ('300^350', ''),
                              ('value="住宅"', 'value="商铺"'), ('value="3"', 'value=""')]:
            with self.subTest(before=before), self.assertRaises(ValueError):
                collector.parse_resale_list(body.replace(before, after), config)
        for before, after in [('/esf/hz/', '/zf/hz/'), ('<em>330</em>', '<em>360</em>')]:
            self.assertEqual(collector.parse_resale_list(body.replace(before, after), config), [])

    def test_pagination_deduplicates_moved_items_and_stays_on_the_district_list(self):
        config = collector.sources()[0]
        next_url = config['url'] + 'b92/'
        calls = []
        first = collector.observe(collector.parse_new(self.new_page(), config)[0], {}, '2026-10-25T01:00:00+00:00')
        def loader(url):
            calls.append(url)
            if url == config['url']:
                return self.new_page() + '<a href="' + next_url + '">下一页</a>'
            return self.new_page() + '<a href="https://unrelated.example/b93/">下一页</a>'
        with patch.object(collector, 'sources', return_value=[config]):
            result = collector.collect({'items': [first]}, loader)
        self.assertEqual(calls, [config['url'], next_url])
        self.assertEqual(len(result['items']), 1)
        self.assertNotIn('missing', result['items'][0])
        self.assertEqual(result['items'][0]['firstSeen'], first['firstSeen'])

    def test_resume_reads_failed_page_and_follows_only_newly_verified_next_link(self):
        cfg = collector.sources()[0]
        url = cfg['url']
        second, third = url+'b92/', url+'b93/'
        first_at = '2026-12-26T01:00:00+00:00'
        later = '2026-12-26T07:00:00+00:00'
        def morning(page):
            if page == second:
                raise TimeoutError()
            return self.new_page() + f'<a href="{second}">下一页</a>'
        calls = []
        def recovery(page):
            calls.append(page)
            if page == second:
                return self.new_page().replace('20101','20102') + f'<a href="{third}">下一页</a>'
            return self.new_page().replace('20101','20103')
        with patch.object(collector,'sources',return_value=[cfg]):
            with patch.object(collector,'stamp',return_value=first_at):
                baseline = collector.public_snapshot(collector.collect(loader=morning))
            with patch.object(collector,'stamp',return_value=later):
                result = collector.collect(baseline, recovery, failed_only=True)
        self.assertEqual(calls,[second,third])
        self.assertEqual(len(result['items']),3)
        self.assertEqual(next(i for i in result['items'] if i['id']=='new-20101'),baseline['items'][0])
        check = result['sources'][0]
        self.assertTrue(check['ok'])
        self.assertEqual([p['checkedAt'] for p in check['pages']],[first_at,later,later])
        self.assertEqual(check['count'],3)

    def test_backup_project_facts_and_resume(self):
        cfg = next(c for c in collector.sources() if c['id']=='iw-yuhang')
        link = 'https://wap.5i5j.com/hz/loupan/123.html'
        listing = """<title>杭州余杭新楼盘房价</title><div class="loupanlist_box">
          <div class="lplist_con"><h2><a href="/hz/loupan/123.html">测试住宅</a></h2>
          <div class="weizhi">普通住宅/余杭/闲林</div><p class="mianji">建面105-145㎡</p>
          <span class="shou_type_tag">在售</span></div></div>"""
        info = """<title>测试住宅详情_杭州我爱我家新房</title><h1 class="loupan_tit">测试住宅</h1>
          <div class="huxing_box"><a href="/hz/loupan/huxingxiangqing_new_98.html" class="hx_con">
          <p class="tit">4室2厅2卫</p><span class="shou_type_tag">在售</span>
          <div class="hx_mj_cx">建面126.34平/朝向南</div>
          <div class="hx_price"><span>430</span><i>万/套</i></div></a></div>"""
        def morning(url):
            if url == cfg['url']:
                return listing
            raise TimeoutError()
        calls = []
        with patch.object(collector, 'sources', return_value=[cfg]):
            data = collector.public_snapshot(collector.collect(loader=morning))
            self.assertTrue(data['sources'][0]['partial'])
            result = collector.public_snapshot(collector.collect(
                data, lambda url: calls.append(url) or info, failed_only=True))
        self.assertEqual(calls, [link])
        unit, = result['items']
        self.assertEqual((unit['areas'], unit['layout'], unit['total'],unit['url']),
                         ([126.34,126.34],'4室2厅2卫',430,link))
        project, = collector.iw_projects(listing, cfg)
        for before, after in [('普通住宅','别墅'),('余杭/','上城/'),('/hz/loupan/', 'https://bad.example/')]:
            self.assertEqual(collector.iw_projects(listing.replace(before,after),cfg),[])
        for before, after in [('在售','售罄'),('126.34','99'),('4室','2室')]:
            self.assertFalse(collector.iw_plans(info.replace(before,after),cfg,project))
        with self.assertRaises(ValueError):
            collector.iw_plans(info.replace('测试住宅','另一楼盘'),cfg,project)
        plan, = collector.iw_plans(info.replace('万/套','元/㎡'),cfg,project)
        self.assertIsNone(plan['total'])

    def test_absence_limit_reserves_space_for_active_and_interrupted_sources(self):
        now = '2026-12-26T01:00:00+00:00'
        unit = dict(areas=[125,125],layout='3室2厅',source='new-yuhang',checkedAt=now)
        old = [dict(unit, id=str(i), missing=True) for i in range(130)]
        expired = dict(unit,id='expired',missing=True,checkedAt='2026-12-16T01:00:00+00:00')
        current, prior = dict(unit,id='current'),dict(unit,id='prior',stale=True)
        self.assertEqual(collector.retained_candidates([expired],now),[])
        result = collector.retained_candidates(old+[prior,current],now)
        self.assertEqual(len(result),122)
        with patch.object(collector,'MAX_ITEMS',2):
            self.assertEqual(collector.retained_candidates(old+[prior,current],now),[current,prior])

    def test_partial_page_failure_keeps_its_old_rows_without_refreshing_their_dates(self):
        config = collector.sources()[0]
        next_url = config['url'] + 'b92/'
        old = collector.observe(collector.parse_new(self.new_page(), config)[0], {}, '2026-10-25T01:00:00+00:00')
        second = dict(old, id='new-20102', sourcePage=next_url)
        moved = dict(old, id='new-20103', sourcePage=config['url'])
        def loader(url):
            if url == next_url:
                raise TimeoutError()
            return self.new_page(value=29000) + '<a href="' + next_url + '">下一页</a>'
        with patch.object(collector, 'sources', return_value=[config]):
            result = collector.collect({'items': [old, second, moved]}, loader)
        rows = {x['id']: x for x in result['items']}
        self.assertFalse(result['sources'][0]['ok'])
        self.assertTrue(result['sources'][0]['partial'])
        self.assertEqual(rows[old['id']]['unitPrice'], 29000)
        self.assertTrue(rows[second['id']]['stale'])
        self.assertNotIn('missing', rows[second['id']])
        self.assertEqual(rows[second['id']]['checkedAt'], second['checkedAt'])
        self.assertTrue(rows[moved['id']]['stale'])
        self.assertNotIn('missing', rows[moved['id']], 'the row could have moved onto the unread page')

    def test_fresh_result_wins_over_absence_in_an_overlapping_source(self):
        config = collector.sources()[0]
        other = dict(config, id='new-overlap', url='https://hz.newhouse.fang.com/house/s/xihu/another/')
        old = collector.observe(collector.parse_new(self.new_page(), other)[0], {}, '2026-10-25T01:00:00+00:00')
        def loader(url):
            return self.new_page(tags='酒店式公寓') if url == other['url'] else self.new_page()
        with patch.object(collector, 'sources', return_value=[config, other]):
            result = collector.collect({'items': [old]}, loader)
        self.assertEqual(len(result['items']), 1)
        self.assertNotIn('missing', result['items'][0])
        self.assertNotIn('stale', result['items'][0])

    def test_repeated_connection_failures_only_pause_the_unreachable_host(self):
        calls = []
        def loader(url):
            calls.append(url)
            if 'unreachable.example' in url:
                raise collector.urllib.error.URLError('timeout')
            return 'ok'
        load = collector.bounded_loader(loader)
        for i in range(7):
            with self.assertRaises(collector.HostSkipped if i >= 3 else collector.urllib.error.URLError):
                load('https://unreachable.example/' + str(i))
        self.assertEqual(len(calls), 3)
        self.assertEqual(load('https://working.example/'), 'ok')
        # A new collection starts with a fresh network check.
        with self.assertRaises(collector.urllib.error.URLError):
            collector.bounded_loader(loader)('https://unreachable.example/')
        self.assertEqual(len(calls), 5)

    def test_recovery_deadline_finishes_without_discarding_partial_results(self):
        with patch.object(collector.time, 'monotonic', side_effect=[0,10,241]):
            calls = []
            load = collector.bounded_loader(lambda url: calls.append(url) or "read",recovery=True)
            self.assertEqual(load('https://first.example/'), 'read')
            with self.assertRaises(collector.RecoveryPaused):
                load('https://later.example/')
            self.assertEqual(calls,['https://first.example/'])
        with patch.object(collector.urllib.request, 'urlopen', side_effect=TimeoutError) as request:
            with self.assertRaises(TimeoutError):
                collector.fetch('https://first.example/', recovery=True)
            self.assertEqual(request.call_count, 1)

    def test_network_retry_is_bounded_and_does_not_retry_access_denials(self):
        with patch.object(collector.urllib.request, 'urlopen', side_effect=TimeoutError()) as request:
            with self.assertRaises(TimeoutError):
                collector.fetch('https://example.com/')
            self.assertEqual(request.call_count, 2)
        denial = collector.urllib.error.HTTPError('https://example.com/', 403, 'Forbidden', {}, None)
        with patch.object(collector.urllib.request, 'urlopen', side_effect=denial) as request:
            with self.assertRaises(collector.urllib.error.HTTPError):
                collector.fetch('https://example.com/')
            self.assertEqual(request.call_count, 1)


if __name__ == '__main__':
    unittest.main()
