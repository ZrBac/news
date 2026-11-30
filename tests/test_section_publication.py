import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from ai_editor import article_hash
from news_details import input_hash
from section_publication import merge


class SectionPublicationTests(unittest.TestCase):
    def setUp(self):
        self.first = '2026-11-30T01:00:00Z'
        self.second = '2026-11-30T02:00:00Z'
        self.third = '2026-11-30T03:00:00Z'
        self.article = {'id': 'one', 'title': '一条报道', 'publishedAt': self.first,
                        'url': 'https://example.com/original', 'category': 'general'}
        self.base = {'articles': [self.article], 'newsCheckedAt': self.first,
                     'sources': [{'id': 'feed'}, {'id':'web-discovery'}],
                     'editorial': {'trip': {'status': 'ok'}}}
        self.raw = {'scope': 'news', 'observedAt': self.second, 'newsCheckedAt': self.second,
                    'articles': [dict(self.article)], 'sources': [{'id':'second-feed'}]}

    def test_independent_updates_survive_either_completion_order(self):
        market = {'scope':'market', 'observedAt':self.second, 'exchangeRates':{'points':[1]}}
        outings = {'scope':'outings', 'observedAt':self.third, 'weekendArticles':[{'id':'weekend'}],
                   'sources':[{'id':'web-discovery', 'name':'杭州'}],
                   'editorial':{'trip':{'status':'updated'}}}
        result = merge(merge(merge(copy.deepcopy(self.base), outings), market), self.raw)
        reverse = merge(merge(merge(copy.deepcopy(self.base), self.raw), market), outings)
        self.assertEqual(result, reverse)
        self.assertEqual(result['exchangeRates']['points'], [1])
        self.assertEqual(result['editorial']['trip']['status'], 'updated')
        self.assertEqual(result['sources'], [{'id':'second-feed'}, {'id':'web-discovery', 'name':'杭州'}])
        self.assertEqual(result['newsCheckedAt'], self.second)
        old = dict(market, observedAt=self.first, exchangeRates={'points':[]})
        self.assertEqual(merge(result, old)['exchangeRates']['points'], [1])

    def test_raw_news_and_delayed_annotations_preserve_only_matching_inputs(self):
        editor = {'scope':'news-edit', 'observedAt':self.second, 'annotations':{'one':{
            'hash':article_hash(self.article), 'editorial':{'summary':'已编要点'},
            'newsDetail':{'summary':'据原文整理', 'inputHash':input_hash(self.article)}}},
            'editorial':{'usage':{'month':'2026-11', 'estimatedUsd':1.5}}}
        updated = merge(copy.deepcopy(self.base), editor)
        second = merge(updated, copy.deepcopy(self.raw))
        self.assertIn('newsDetail', second['articles'][0])
        different_link = dict(self.article, url='https://example.com/another-report')
        newer_raw = dict(self.raw, observedAt=self.third, newsCheckedAt=self.third, articles=[different_link])
        third = merge(second, newer_raw)
        self.assertIn('editorial', third['articles'][0])
        self.assertNotIn('newsDetail', third['articles'][0])
        changed = dict(self.article, title='稿件更正')
        result = merge(dict(self.base, articles=[changed]), editor)
        self.assertNotIn('editorial', result['articles'][0])
        self.assertEqual(result['newsCheckedAt'], self.first)
        self.assertEqual(result['editorial']['usage']['estimatedUsd'], 1.5)
