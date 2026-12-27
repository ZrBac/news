import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from ai_editor import article_hash
from news_details import input_hash
import section_publication as publication
from section_publication import merge


class SectionPublicationTests(unittest.TestCase):
    def test_listing_recovery_only_for_failed_morning_round(self):
        from datetime import datetime, timezone
        observe = lambda h: datetime(2026, 12, 22, h, tzinfo=timezone.utc)
        packet = {'updatedAt': observe(1).isoformat(), 'sources':[{'ok':False}]}
        with patch.object(publication, 'previous', return_value=packet), patch.object(publication, 'command') as run, \
                patch.object(publication,'write'), patch.object(publication,'read',return_value=packet), \
                patch.object(publication,'public_snapshot',return_value=packet):
            result = {}
            publication.recover_listings(observe(4),result)
            self.assertFalse(result)
            publication.recover_listings(observe(10),result)
            self.assertEqual(result['homes'],packet)
            packet['updatedAt'] = observe(7).isoformat()
            publication.recover_listings(observe(13),{})
            run.assert_called_once_with('collect_home_candidates','--force','--failed-only')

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

    def test_public_listing_recovery_never_replaces_a_newer_publication(self):
        with tempfile.TemporaryDirectory() as folder, \
             patch.object(publication, "DATA", Path(folder) / "data"), \
             patch.object(publication, "BACKUP", Path(folder) / "cache"), \
             patch.object(publication, "site_url", return_value="https://example.com/data"), \
             patch.object(publication.news, "fetch", side_effect=TimeoutError()):
            seed = dict(schema=1, updatedAt=self.second, items=[], sources=[], profile="private")
            publication.write(Path(folder) / "home-candidates.json", seed)
            for when, expected in [(self.first, self.second), (self.third, self.third)]:
                publication.write(publication.BACKUP / "home-candidates.json", dict(seed, updatedAt=when))
                restored = publication.previous("home-candidates")
                self.assertEqual(restored["updatedAt"], expected)
                self.assertNotIn("profile", restored)

    def test_daily_stages_both_sections_once_and_keeps_partial_success(self):
        for outing in ({'scope':'outings'}, ValueError('feed unavailable')):
            with self.subTest(outing=outing), tempfile.TemporaryDirectory() as folder, \
                 patch.object(publication, 'STAGE', Path(folder)), \
                 patch.object(publication, 'previous', return_value=self.base) as previous, \
                 patch.object(publication, 'collect_patch', side_effect=[outing, {'scope':'market'}]) as collect:
                self.assertTrue(publication.prepare('daily', 'auto', False))
                previous.assert_called_once_with('news')
                self.assertEqual([c.args[0] for c in collect.call_args_list], ['outings','market'])
                staged = publication.read(Path(folder) / 'changes.json')
                self.assertEqual([part['scope'] for part in staged['parts']],
                                 ['market'] if isinstance(outing, Exception) else ['outings','market'])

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
