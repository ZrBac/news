import unittest
from datetime import date, datetime, timezone

import outing_calendar as calendar


class MonthlyCalendarTests(unittest.TestCase):
    def test_same_page_keeps_distinct_sessions_and_checks_each_rows_date_and_audience(self):
        url = 'https://www.zjhzlib.cn/hdyghz/1111.htm'
        index = f'<a href="{url}" title="杭州图书馆2026年12月活动一览">本月活动</a>'
        def row(*values):
            return '<tr>' + ''.join('<td>' + v + '</td>' for v in values) + '</tr>'
        rows = [row('活动名称', '时间', '活动地点', '参与方式')]
        for name, day, venue in [('唱片欣赏',12,'二楼音乐厅'), ('手作工作坊',13,'手作教室'), ('青少年手作',12,'教室'), ('夜读',14,'教室')]:
            rows.append(row(name, f'12月{day}日 14:00', venue, '无需报名'))
        rows += [row('少儿分馆'), row('周末小课堂', '12月13日 10:00', '教室', '无需报名')]
        page = '<title>杭州图书馆2026年12月活动一览</title><p>时间：2026-12-01</p><table>' + ''.join(rows) + '</table>'
        pages = {calendar.INDEX:index.encode(), url:page.encode()}
        now = datetime(2026,12,7,tzinfo=timezone.utc)
        sessions = calendar.fetch_weekend(date(2026,12,12), date(2026,12,13), now, get=pages.__getitem__)
        self.assertEqual([r['title'] for r in sessions], ['唱片欣赏', '手作工作坊'])
        self.assertEqual(len({r['id'] for r in sessions}), 2)
        self.assertEqual(sessions[1]['outing']['start'], '2026-12-13')
        self.assertEqual(sessions[0]['outing']['sessionTime'], '14:00')
        self.assertEqual(calendar.fetch_weekend(date(2027,1,2), date(2027,1,3), now, get=pages.__getitem__), [])
