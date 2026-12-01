import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import build_news
import collect_news as news


class OfficialNewsTests(unittest.TestCase):
    now = news.parse_date('2026-12-01T03:00:00Z')
    sources = {s['id']: s for s in json.loads((ROOT / 'news/sources.json').read_bytes())}

    def collect(self, key, body, extra=None):
        responses = {self.sources[key]['url']: body, **(extra or {})}
        with patch.object(news, 'fetch', side_effect=lambda u: responses[u].encode()):
            return news.collect(self.sources[key], self.now)

    def test_rail_original_and_reports_share_the_effective_date_across_month_boundary(self):
        url = 'https://www.12306.cn/mormhweb/zxdt/202611/t20261125_46680.html'
        title = '关于进一步优化铁路旅客运输领域全面数字化电子发票有关事项的公告'
        row = f'<li><a title="{title}" href="{url}">{title}</a><span>(2026-11-25)</span></li>'
        body = '本公告自2026年12月1日起施行。购票人通过铁路12306办理购票业务的，在行程结束后可开具电子发票。'
        items, status = self.collect('rail-12306', row + row.replace('/zxdt/', '/zxdt_news/'), {url: body})
        self.assertEqual((status['status'], len(items)), ('ok', 1))
        original = items[0]
        self.assertTrue(original['dateOnly'])
        self.assertEqual(original['publishedAt'], '2026-11-24T16:00:00Z')
        self.assertIn('12306', original['excerpt'])
        reports = [dict(original, id=str(i), url=f'https://example.com/{i}', sourceId=source,
                        title=headline, excerpt='', category='tech', publishedAt=news.iso(self.now))
                   for i, (source, headline) in enumerate((
                       ('ithome', '今天起，购票人可为乘车人开具火车票电子发票'),
                       ('cctv-news', '铁路部门今起优化客运电子发票服务'),
                       ('chinanews-finance', '今起 购票人可为乘车人开具火车票电子发票')))]
        articles = news.merge_articles(reports, [original], self.now, self.sources)
        self.assertEqual({a['category'] for a in articles}, {'livelihood'})
        self.assertEqual({news.brief_event(a) for a in articles}, {'notice-rail-invoice-2026-12-01'})
        with tempfile.TemporaryDirectory() as folder:
            build_news.build_news_pages({'updatedAt': news.iso(self.now), 'articles': articles}, Path(folder))
            edition = json.loads((Path(folder) / 'data/latest.json').read_bytes())
        self.assertTrue(all(a['officialNotice']['url'] == url for a in edition['articles']))
        self.assertFalse(news.service_event(dict(original, title='火车票电子发票怎么报销', excerpt='')))

    def test_tax_year_release_and_application_are_distinct(self):
        notice = {'publishedAt': news.iso(self.now), 'title': '个税专项附加扣除信息确认今天开始'}
        self.assertEqual(news.service_event(notice), 'notice-tax-confirm-2027')
        self.assertEqual(news.service_event(dict(notice, title='2026年度个税专项附加扣除信息确认')), 'notice-tax-confirm-2026')
        tax = dict(notice, id='tax', category='livelihood', sourceId='chinanews', url='https://www.chinanews.com.cn/tax',
                   excerpt='12月1日至12月31日，纳税人可通过个人所得税App确认2027年度专项附加扣除信息。')
        other = dict(tax, id='other', sourceId='cctv-news', url='https://news.cctv.com/tax', excerpt='今天开始。')
        with tempfile.TemporaryDirectory() as folder:
            build_news.build_news_pages({'updatedAt': news.iso(self.now), 'articles': [other, tax]}, Path(folder))
            latest = json.loads((Path(folder) / 'data/latest.json').read_bytes())
        self.assertEqual(latest['articles'][0]['serviceGuide'], {'summary': tax['excerpt'], 'url': tax['url']})
        for headline in ('阶跃星辰发布新一代旗舰模型 Step 5：综合智能与任务执行效率双重提升',
                         '星帆发布新一代多模态模型 Nebula 2', 'Step 5 Preview API 正式上线'):
            self.assertEqual(news.article_category(headline, self.sources['ithome']), 'models')
        for headline in ('苹果推出新品；Anthropic 推迟新模型预训练六周｜极客早知道',
                         '豆包大模型已服务电视厂商，创维等推出量产电视',
                         '某机构发布大模型评测报告', 'DeepSeek 全家桶应用 API 发布',
                         '阶跃宣布将发布 Step 6 模型', '某机构发布行业报告：GPT-6 模型得分最高'):
            self.assertFalse(news.is_model_release(headline))

    def test_official_sources_require_a_recognized_list_and_dates(self):
        title = '国务院办公厅关于2027年部分节假日安排的通知'
        policy = {'TITLE': title, 'URL': 'https://www.gov.cn/zhengce/content/202611/content_123.htm',
                  'DOCRELPUBTIME': '2026-11-05'}
        body = json.dumps([policy, {**policy, 'URL': 'https://example.org/zhengce/content_123.htm'},
                           {**policy, 'DOCRELPUBTIME': '2027-01-01'}])
        self.assertEqual([a['title'] for a in self.collect('gov-policy', body)[0]], [title])
        row = '<li><a title="全国生产资料价格" href="./202611/t20261123_123.html">全国生产资料...</a><span>2026-11-24</span></li>'
        stats = self.collect('nbs-data', row)[0][0]
        self.assertEqual((stats['publishedAt'], stats['title']), ('2026-11-23T16:00:00Z', '全国生产资料价格'))
        for source in ('gov-policy', 'rail-12306', 'nbs-data', 'stepfun-news', 'deepseek-news'):
            self.assertEqual(self.collect(source, '<html>temporarily unavailable</html>')[1]['status'], 'unavailable')

    def test_vendor_sources_use_dated_permalinks_and_accept_quiet_periods(self):
        path = '/zh-cn/news/news261113/'
        root = 'https://api-docs.deepseek.com'
        sidebar = (f'<a href="{path}">DeepSeek 全家桶应用 API 发布 2026/11/13</a>'
                   '<a href="/zh-cn/news/news261122/">DeepSeek-V5 预览版发布 2026/11/22</a>')
        deep, _ = self.collect('deepseek-news', f'<a href="{path}">新闻</a>', {root + path: sidebar})
        self.assertEqual([r['category'] for r in deep], ['ai', 'models'])
        module = '/assets/index-abc.js'
        page = f'<script type="module" src="{module}"></script>'
        card = '{slug:"new-model",date:"2026-11-30",dateLabel:"2026年11月30日",title:"阶跃发布旗舰模型 Step 5 Preview"}'
        def read(card):
            return self.collect('stepfun-news', page, {'https://www.stepfun.com' + module: card})
        rows, _ = read(card)
        self.assertEqual(rows[0]['url'], 'https://www.stepfun.com/news/new-model')
        old, status = read(card.replace('2026-11-30', '2026-09-20'))
        self.assertEqual((old, status['status']), ([], 'ok'))

    def test_supplemental_entertainment_source_still_fills_gaps(self):
        def story(source, n, title):
            return {'sourceId': source, 'category': 'entertainment', 'title': title, 'excerpt': '',
                    'url': 'https://news.google.com/rss/articles/' + n, 'publishedAt': news.iso(self.now)}
        primary = story('chinanews-culture', 'main', '新电影上映')
        duplicate = story('gnews-cctv-ent', 'copy', '新电影上映 - 央视网')
        extra = story('gnews-cctv-ent', 'other', '舞台剧明日上演 - 央视网')
        kept = news.merge_articles([primary], [duplicate, extra], self.now, self.sources)
        self.assertEqual({a['url'] for a in kept}, {primary['url'], extra['url']})
        self.assertEqual(len(news.merge_articles([], [duplicate, extra], self.now, self.sources)), 2)
