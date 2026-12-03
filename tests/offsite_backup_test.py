import hashlib
import http.server
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
import offsite_backup

RECIPIENT = 'age1' + 'q' * 58
original_lstat = Path.lstat


def root_lstat(path, *args, **kwargs):
    values = list(original_lstat(path, *args, **kwargs))
    values[4] = 0
    return os.stat_result(values)


class OffsiteBackupTests(unittest.TestCase):
    def config(self, folder, **changes):
        path = Path(folder) / 'offsite.json'
        value = {'recipient': RECIPIENT, 'target': {'type': 'directory', 'path': str(Path(folder) / 'target')}, 'keep': 2} | changes
        path.write_text(json.dumps(value))
        path.chmod(0o600)
        return path

    def load(self, path):
        with patch.object(Path, 'lstat', root_lstat):
            return offsite_backup.load_config(path)

    def install(self, folder, components=('instance', 'gateway')):
        root = Path(folder) / 'opt'
        release = root / 'gateway/current'
        (release / 'scripts').mkdir(parents=True)
        (release / 'backup.sh').write_text('')
        (release / 'scripts/encrypt_checkpoint.py').write_text('')
        for component in components:
            (root / component).mkdir(parents=True, exist_ok=True)
            (root / component / 'state.json').write_text('{}')
        return root

    def fake_run(self, root, fail=()):
        counter = iter(range(10**18, 10**18 + 1000))
        def run(command):
            if command[1].endswith('backup.sh'):
                component = command[command.index('--component') + 1]
                if component in fail:
                    return subprocess.CompletedProcess(command, 1, '', '')
                path = root / component / 'backups' / str(next(counter))
                path.mkdir(parents=True)
                line = json.dumps({'messageKey': 'cli.backupComplete', 'component': component, 'path': str(path)})
                return subprocess.CompletedProcess(command, 0, '{"messageKey":"cli.command"}\n' + line + '\n', '')
            output = Path(command[command.index('--output') + 1])
            self.assertEqual(command[command.index('--recipient') + 1], RECIPIENT)
            output.write_bytes(b'age-encrypted fixture')
            return subprocess.CompletedProcess(command, 0, '', '')
        return run

    def test_not_configured_is_a_harmless_noop(self):
        with tempfile.TemporaryDirectory() as folder, patch('sys.stdout', new_callable=io.StringIO) as out:
            self.assertEqual(offsite_backup.main(['--config', str(Path(folder) / 'missing.json')]), 0)
            self.assertIn('offsite.not_configured', out.getvalue())

    def test_directory_target_publishes_complete_archives_and_keeps_the_newest(self):
        with tempfile.TemporaryDirectory() as folder:
            root, state = self.install(folder), Path(folder) / 'state'
            cfg = self.load(self.config(folder))
            with patch.object(offsite_backup, 'run', side_effect=self.fake_run(root)), patch('sys.stdout', new_callable=io.StringIO):
                for _ in range(3):
                    self.assertEqual(offsite_backup.backup(cfg, root, state), 0)
            for component in ('instance', 'gateway'):
                archives = sorted((Path(folder) / 'target' / component).iterdir())
                self.assertEqual(len(archives), 2)
                self.assertTrue(all(offsite_backup.ARCHIVE.fullmatch(a.name) and a.read_bytes() == b'age-encrypted fixture' for a in archives))
            self.assertFalse((Path(folder) / 'target/identity').exists())
            self.assertEqual(list((state / 'staging').iterdir()), [])
            recorded = json.loads((state / 'state.json').read_text())
            self.assertIn('lastSuccessAt', recorded['instance'])

    def test_one_failed_component_is_reported_without_stopping_the_others(self):
        with tempfile.TemporaryDirectory() as folder:
            root, state = self.install(folder), Path(folder) / 'state'
            cfg = self.load(self.config(folder))
            with patch.object(offsite_backup, 'run', side_effect=self.fake_run(root, fail=('instance',))), patch('sys.stdout', new_callable=io.StringIO) as out:
                self.assertEqual(offsite_backup.backup(cfg, root, state), 1)
            self.assertIn('offsite.checkpoint_failed', out.getvalue())
            self.assertEqual(len(list((Path(folder) / 'target/gateway').iterdir())), 1)
            recorded = json.loads((state / 'state.json').read_text())
            self.assertIn('lastFailureAt', recorded['instance'])
            self.assertNotIn('lastSuccessAt', recorded['instance'])

    def test_configuration_rejects_unsafe_values(self):
        with tempfile.TemporaryDirectory() as folder:
            ssh = {'type': 'ssh', 'path': '/srv/pactaris', 'host': 'backup.example.org', 'user': 'pactaris',
                   'identityFile': '/root/.ssh/pactaris_backup', 'knownHostsFile': '/root/.ssh/known_hosts_backup'}
            self.assertEqual(self.load(self.config(folder, target=ssh))['target']['port'], 22)
            bad = [{'recipient': 'age1short'}, {'keep': 0}, {'components': ['instance', 'instance']}, {'extra': True},
                   {'target': {'type': 'directory', 'path': 'relative'}}, {'target': {'type': 'directory', 'path': '/srv/../etc'}},
                   {'target': {'type': 'directory', 'path': '/srv/a b'}}, {'target': {'type': 's3', 'path': '/x'}}, {'target': {'type': 'ftp', 'path': '/x'}},
                   {'target': ssh | {'host': '-oProxyCommand=x'}}, {'target': ssh | {'path': '/srv/$(id)'}},
                   {'target': ssh | {'user': 'root;id'}}, {'target': ssh | {'port': 0}}]
            for changes in bad:
                with self.assertRaises(offsite_backup.BackupError):
                    self.load(self.config(folder, **changes))
            path = self.config(folder)
            path.chmod(0o644)
            with self.assertRaises(offsite_backup.BackupError):
                self.load(path)

    def test_ssh_target_uses_strict_host_keys_and_a_temporary_name(self):
        target = {'type': 'ssh', 'path': '/srv/pactaris', 'host': 'backup.example.org', 'user': 'pactaris', 'port': 2222,
                  'identityFile': '/root/.ssh/pactaris_backup', 'knownHostsFile': '/root/.ssh/known_hosts_backup'}
        calls = []
        with patch.object(offsite_backup, 'run', side_effect=lambda command: calls.append(command) or subprocess.CompletedProcess(command, 0, '', '')):
            offsite_backup.publish(Path('/tmp/instance-20261119T024700Z-1000000000000000000.tar.age'), target, 'instance')
        self.assertTrue(all('StrictHostKeyChecking=yes' in call and 'BatchMode=yes' in call for call in calls))
        self.assertTrue(calls[1][-1].endswith(':/srv/pactaris/instance/.partial-instance-20261119T024700Z-1000000000000000000.tar.age'))
        self.assertIn('mv -n -- /srv/pactaris/instance/.partial-', calls[2][-1])


class FakeBucket(http.server.BaseHTTPRequestHandler):
    """A minimal path-style S3 endpoint: PUT, ListObjectsV2 and DELETE on one bucket."""
    objects = {}
    seen = []

    def log_message(self, *args):
        pass

    def key(self):
        path = urllib.parse.urlsplit(self.path).path
        assert path.startswith('/pactaris-backups')
        return urllib.parse.unquote(path[len('/pactaris-backups/'):])

    def check(self, body=b''):
        FakeBucket.seen.append((self.command, self.headers['authorization']))
        assert self.headers['authorization'].startswith('AWS4-HMAC-SHA256 Credential=' + 'A' * 20 + '/')
        assert '/eu-amsterdam-1/s3/aws4_request' in self.headers['authorization']
        assert self.headers['x-amz-content-sha256'] == hashlib.sha256(body).hexdigest()

    def do_PUT(self):
        body = self.rfile.read(int(self.headers['content-length']))
        self.check(body)
        FakeBucket.objects[self.key()] = body
        self.send_response(200)
        self.end_headers()

    def do_DELETE(self):
        self.check()
        FakeBucket.objects.pop(self.key(), None)
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        self.check()
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        keys = sorted(k for k in FakeBucket.objects if k.startswith(query['prefix'][0]))
        xml = '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' + ''.join(
            f'<Contents><Key>{k}</Key></Contents>' for k in keys) + '</ListBucketResult>'
        self.send_response(200)
        self.end_headers()
        self.wfile.write(xml.encode())


class S3TargetTests(unittest.TestCase):
    def setUp(self):
        FakeBucket.objects, FakeBucket.seen = {}, []
        self.server = http.server.HTTPServer(('127.0.0.1', 0), FakeBucket)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def target(self, prune=True):
        return {'type': 's3', 'endpoint': f'http://127.0.0.1:{self.server.server_port}', 'region': 'eu-amsterdam-1',
                'bucket': 'pactaris-backups', 'prefix': 'pactaris', 'prune': prune,
                'keys': {'accessKeyId': 'A' * 20, 'secretAccessKey': 's' * 40}}

    def test_signature_matches_the_aws_reference_example(self):
        from datetime import datetime, timezone
        headers = offsite_backup.sign({'accessKeyId': 'AKIAIOSFODNN7EXAMPLE', 'secretAccessKey': 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'},
                                      'us-east-1', 'GET', 'examplebucket.s3.amazonaws.com', '/', 'max-keys=2&prefix=J',
                                      hashlib.sha256(b'').hexdigest(), datetime(2013, 5, 24, tzinfo=timezone.utc))
        self.assertTrue(headers['authorization'].endswith('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7'))

    def test_publishes_and_keeps_the_newest_archives(self):
        with tempfile.TemporaryDirectory() as folder:
            for second in range(4):
                archive = Path(folder) / f'instance-20261203T02470{second}Z-100000000000000000{second}.tar.age'
                archive.write_bytes(b'encrypted ' + bytes([second]))
                offsite_backup.publish(archive, self.target(), 'instance')
                offsite_backup.prune(self.target(), 'instance', 2)
        self.assertEqual(sorted(FakeBucket.objects), [
            'pactaris/instance/instance-20261203T024702Z-1000000000000000002.tar.age',
            'pactaris/instance/instance-20261203T024703Z-1000000000000000003.tar.age'])
        self.assertIn('DELETE', [method for method, _ in FakeBucket.seen])

    def test_prune_off_never_deletes(self):
        with tempfile.TemporaryDirectory() as folder:
            for second in range(3):
                archive = Path(folder) / f'gateway-20261203T02470{second}Z-100000000000000000{second}.tar.age'
                archive.write_bytes(b'x')
                offsite_backup.publish(archive, self.target(prune=False), 'gateway')
                self.assertEqual(offsite_backup.prune(self.target(prune=False), 'gateway', 1), 0)
        self.assertEqual(len(FakeBucket.objects), 3)
        self.assertNotIn('DELETE', [method for method, _ in FakeBucket.seen])

    def test_failure_reports_a_fixed_code_only(self):
        target = self.target() | {'endpoint': 'http://127.0.0.1:1'}
        with self.assertRaises(offsite_backup.BackupError) as raised:
            offsite_backup.s3_request(target, 'GET', query={'list-type': '2', 'prefix': 'pactaris/'})
        self.assertEqual(str(raised.exception), 'offsite.transfer_failed')

    def test_configuration_needs_root_only_credentials(self):
        with tempfile.TemporaryDirectory() as folder:
            keys = Path(folder) / 'keys.json'
            keys.write_text(json.dumps({'accessKeyId': 'A' * 20, 'secretAccessKey': 's' * 40}))
            keys.chmod(0o600)
            target = {'type': 's3', 'endpoint': 'https://ns.compat.objectstorage.eu-amsterdam-1.oraclecloud.com',
                      'region': 'eu-amsterdam-1', 'bucket': 'pactaris-backups', 'credentialsFile': str(keys)}
            config = Path(folder) / 'offsite.json'
            config.write_text(json.dumps({'recipient': RECIPIENT, 'target': target}))
            config.chmod(0o600)
            with patch.object(Path, 'lstat', root_lstat):
                loaded = offsite_backup.load_config(config)
                self.assertEqual((loaded['target']['prefix'], loaded['target']['prune']), ('pactaris', True))
                for bad in [{'endpoint': 'http://plain.example'}, {'region': 'Amsterdam'}, {'bucket': 'A/B'},
                            {'prefix': '../x'}, {'prune': 'yes'}, {'extra': 1}]:
                    config.write_text(json.dumps({'recipient': RECIPIENT, 'target': target | bad}))
                    with self.assertRaises(offsite_backup.BackupError):
                        offsite_backup.load_config(config)
                config.write_text(json.dumps({'recipient': RECIPIENT, 'target': target}))
                keys.chmod(0o644)
                with self.assertRaises(offsite_backup.BackupError):
                    offsite_backup.load_config(config)


if __name__ == '__main__':
    unittest.main()
