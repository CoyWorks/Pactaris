import io
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
import alert

DISCORD = 'https://discord.com/api/webhooks/123456789012/' + 'a' * 60
original_lstat = Path.lstat


def root_lstat(path, *args, **kwargs):
    values = list(original_lstat(path, *args, **kwargs))
    values[4] = 0
    return os.stat_result(values)


def healthy(**changes):
    return {'messageKey': 'cli.monitor', 'ready': True, 'workerHeartbeatAgeSeconds': 20,
            'offsiteBackupAgeSeconds': 3600, 'installationDiskFreeBytes': 50 * 1024 ** 3} | changes


class AlertTests(unittest.TestCase):
    cfg = {'label': 'vm1', 'discord': {'webhookUrl': DISCORD}, 'telegram': None, 'thresholds': dict(alert.DEFAULTS)}

    def run_checks(self, sequence, offsite=True):
        """Runs check() once per report set, five minutes apart, and returns the messages sent."""
        sent, state = [], {}
        now = datetime(2026, 12, 3, 12, tzinfo=timezone.utc)
        for reports in sequence:
            with patch('sys.stdout', new_callable=io.StringIO):
                state = alert.check(self.cfg, reports, offsite, state, now, lambda cfg, text: sent.append(text) or True)
            now += timedelta(minutes=5)
        return sent

    def test_a_single_bad_run_does_not_page_but_two_do(self):
        down = {'instance': healthy(ready=False)}
        self.assertEqual(self.run_checks([down, {'instance': healthy()}]), [])
        sent = self.run_checks([down, down, down, {'instance': healthy()}])
        self.assertEqual(sent, ['⚠️ [vm1] instance: the readiness check fails', '✅ [vm1] instance: resolved (ready)'])

    def test_conditions_cover_backup_worker_disk_and_missing_reports(self):
        found = alert.conditions('instance', healthy(offsiteBackupAgeSeconds=30 * 3600, workerHeartbeatAgeSeconds=None,
                                                     installationDiskFreeBytes=2 * 1024 ** 3), alert.DEFAULTS, True)
        self.assertEqual(set(found), {'backup', 'worker', 'disk'})
        self.assertIn('30 h old', found['backup'])
        self.assertEqual(alert.conditions('identity', healthy(workerHeartbeatAgeSeconds=None), alert.DEFAULTS, True), {})
        self.assertEqual(alert.conditions('gateway', healthy(offsiteBackupAgeSeconds=None), alert.DEFAULTS, False), {})
        self.assertEqual(set(alert.conditions('gateway', None, alert.DEFAULTS, True)), {'report'})

    def test_a_lasting_problem_is_repeated_after_the_repeat_interval(self):
        stale = {'gateway': healthy(offsiteBackupAgeSeconds=40 * 3600)}
        sent = self.run_checks([stale] * (6 * 12 + 2))
        self.assertEqual(len(sent), 2)

    def test_failed_delivery_is_retried_next_run(self):
        down, state, attempts = {'gateway': healthy(ready=False)}, {}, []
        now = datetime(2026, 12, 3, 12, tzinfo=timezone.utc)
        with patch('sys.stdout', new_callable=io.StringIO):
            for ok in (False, False, True):
                state = alert.check(self.cfg, down, True, state, now, lambda cfg, text: attempts.append(ok) or ok)
                now += timedelta(minutes=5)
        self.assertEqual(attempts, [False, True])
        self.assertIn('sentAt', state['gateway:ready'])

    def test_configuration_accepts_only_known_destinations_from_a_root_only_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'alerts.json'

            def load(value, mode=0o600):
                path.write_text(json.dumps(value))
                path.chmod(mode)
                with patch.object(Path, 'lstat', root_lstat):
                    return alert.load_config(path)

            self.assertEqual(load({'discord': {'webhookUrl': DISCORD}})['label'], 'pactaris')
            telegram = {'botToken': '123456789:' + 'A' * 35, 'chatId': '-1001234567'}
            self.assertEqual(load({'telegram': telegram, 'thresholds': {'backupMaxHours': 30}})['thresholds']['backupMaxHours'], 30)
            for bad in [{}, {'discord': {'webhookUrl': 'https://evil.example/api/webhooks/1/x'}},
                        {'discord': {'webhookUrl': 'http://discord.com/api/webhooks/123456789/' + 'a' * 60}},
                        {'telegram': telegram | {'chatId': 'abc'}}, {'telegram': {'botToken': 'x', 'chatId': '1'}},
                        {'discord': {'webhookUrl': DISCORD}, 'thresholds': {'backupMaxHours': 0}},
                        {'discord': {'webhookUrl': DISCORD}, 'extra': 1}, {'discord': {'webhookUrl': DISCORD}, 'label': 'a\nb'}]:
                with self.assertRaises(alert.AlertError):
                    load(bad)
            with self.assertRaises(alert.AlertError):
                load({'discord': {'webhookUrl': DISCORD}}, mode=0o644)

    def test_not_configured_is_a_harmless_noop(self):
        with tempfile.TemporaryDirectory() as folder, patch('sys.stdout', new_callable=io.StringIO) as out:
            self.assertEqual(alert.main(['--config', str(Path(folder) / 'missing.json')]), 0)
            self.assertIn('alert.not_configured', out.getvalue())


if __name__ == '__main__':
    unittest.main()
