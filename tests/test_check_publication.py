import io
import hashlib
import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import check_publication as check


class PublicationHealthTests(unittest.TestCase):
    def test_packet_requires_exact_content_address_and_folder(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'data').mkdir()
            digest = hashlib.sha256(b'{}').hexdigest()[:16]
            path = '/data/gaming.' + digest + '.json'
            file = root / path[1:]
            file.write_bytes(b'{}')
            self.assertEqual(check.packet(root, path), {})
            file.write_bytes(b'[]')
            for invalid in [path, '/data/../data/' + file.name, 'https://other.example' + path]:
                with self.assertRaises(ValueError):
                    check.packet(root, invalid)

    def test_independent_section_clocks_and_host_pause(self):
        now = datetime.fromisoformat('2026-12-27T07:00:00+08:00')
        latest = '2026-12-26T21:00:00+08:00'
        stale = '2026-12-22T08:15:00+08:00'
        status = dict(updatedAt=latest, newsCheckedAt=latest, outingsCheckedAt=latest)
        trip = dict(status='ok', picks=[{}], weather=dict(updatedAt=stale))
        rates = dict(status='ok', lastSuccessAt=latest, points=[{}])
        parts = dict(weekend={'editorial': {'trip': trip}},
                     housing={'housingPrices': dict(checkedAt=latest,records=[{}])},
                     exchange={'exchangeRates': dict(rates,currencies={'JPY': rates,'THB': rates})})
        homes = dict(updatedAt=stale, sources=[
            dict(url='https://a.example/all',ok=False,pages=[{'errorType':'HostSkipped'}]),
            dict(url='https://b.example/all',ok=True)])
        notes, warnings = check.health(now,status,parts,homes)
        self.assertIn('a.example 跳过 1', notes)
        self.assertEqual([w.split('尚')[0] for w in warnings[:2]], ['周末天气','房源'])
        self.assertEqual(len(warnings),3)
        self.assertTrue(warnings[-1].startswith('a.example'))

    def test_live_probe_compares_the_whole_manifest_with_one_delayed_retry(self):
        status = {'siteRevision':'ab', 'sections':{'news':'current'}}
        old = dict(status,sections={'news':'previous'})
        with patch.object(check,'urlopen',side_effect=[io.BytesIO(json.dumps(old).encode()),
                                                     io.BytesIO(json.dumps(status).encode())]) as get, \
                patch.object(check.time,'sleep') as wait:
            self.assertTrue(check.live_matches(status))
            wait.assert_called_once_with(20)
            self.assertEqual(get.call_count,2)
