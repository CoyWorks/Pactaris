#!/usr/bin/env python3
"""Create, encrypt and copy Pactaris database checkpoints to an off-host target."""

import argparse
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ElementTree

COMPONENTS = ('instance', 'gateway', 'identity')
RECIPIENT = re.compile(r'age1[023456789acdefghjklmnpqrstuvwxyz]{58}')
SAFE_PATH = re.compile(r'/[A-Za-z0-9._/-]{1,200}')
HOST = re.compile(r'[A-Za-z0-9.-]{1,253}')
USER = re.compile(r'[a-z_][a-z0-9_-]{0,31}')
ENDPOINT = re.compile(r'https://[A-Za-z0-9.-]{1,253}')
REGION = re.compile(r'[a-z]{2,6}-[a-z]+-[0-9]{1,2}')
BUCKET = re.compile(r'[a-z0-9][a-z0-9._-]{1,62}')
PREFIX = re.compile(r'[A-Za-z0-9._-]{1,60}(/[A-Za-z0-9._-]{1,60}){0,3}')
ACCESS_KEY = re.compile(r'[A-Za-z0-9+/=]{16,128}')
ARCHIVE = re.compile(r'(instance|gateway|identity)-[0-9]{8}T[0-9]{6}Z-[0-9]{19}\.tar\.age')


def event(name, **fields):
    print(json.dumps({'event': name, **fields}), flush=True)


class BackupError(Exception):
    pass


def load_config(path):
    """Validate the root-only target file. Shell-relevant values must match strict patterns."""
    info = path.lstat()
    if not path.is_file() or path.is_symlink() or info.st_uid != 0 or info.st_mode & 0o077:
        raise BackupError('offsite.config_permissions')
    cfg = json.loads(path.read_text())
    if not isinstance(cfg, dict) or set(cfg) - {'recipient', 'target', 'keep', 'components'}:
        raise BackupError('offsite.config')
    if not isinstance(cfg.get('recipient'), str) or not RECIPIENT.fullmatch(cfg['recipient']):
        raise BackupError('offsite.config_recipient')
    keep = cfg.get('keep', 14)
    if type(keep) is not int or not 1 <= keep <= 365:
        raise BackupError('offsite.config_keep')
    components = cfg.get('components', list(COMPONENTS))
    if not isinstance(components, list) or not components or any(c not in COMPONENTS for c in components) or len(set(components)) != len(components):
        raise BackupError('offsite.config_components')
    target = cfg.get('target')
    if not isinstance(target, dict) or target.get('type') not in ('directory', 'ssh', 's3'):
        raise BackupError('offsite.config_target')
    if target['type'] == 's3':
        return {'recipient': cfg['recipient'], 'target': s3_target(target), 'keep': keep, 'components': components}
    if not isinstance(target.get('path'), str) or not SAFE_PATH.fullmatch(target['path']) or '..' in target['path'].split('/'):
        raise BackupError('offsite.config_target')
    if target['type'] == 'directory':
        if set(target) != {'type', 'path'}:
            raise BackupError('offsite.config_target')
    else:
        if set(target) - {'type', 'path', 'host', 'user', 'port', 'identityFile', 'knownHostsFile'}:
            raise BackupError('offsite.config_target')
        port = target.get('port', 22)
        if (not isinstance(target.get('host'), str) or not HOST.fullmatch(target['host']) or target['host'].startswith('-')
                or not isinstance(target.get('user'), str) or not USER.fullmatch(target['user'])
                or type(port) is not int or not 1 <= port <= 65535):
            raise BackupError('offsite.config_target')
        for key in ('identityFile', 'knownHostsFile'):
            if not isinstance(target.get(key), str) or not SAFE_PATH.fullmatch(target[key]):
                raise BackupError('offsite.config_target')
        target['port'] = port
    return {'recipient': cfg['recipient'], 'target': target, 'keep': keep, 'components': components}


def s3_target(target):
    """An S3-compatible bucket such as OCI Object Storage. Keys live in a separate root-only file."""
    if set(target) - {'type', 'endpoint', 'region', 'bucket', 'prefix', 'credentialsFile', 'prune'}:
        raise BackupError('offsite.config_target')
    prune = target.get('prune', True)
    if (not isinstance(target.get('endpoint'), str) or not ENDPOINT.fullmatch(target['endpoint'])
            or not isinstance(target.get('region'), str) or not REGION.fullmatch(target['region'])
            or not isinstance(target.get('bucket'), str) or not BUCKET.fullmatch(target['bucket'])
            or not isinstance(target.get('prefix', 'pactaris'), str) or not PREFIX.fullmatch(target.get('prefix', 'pactaris'))
            or {'.', '..'} & set(target.get('prefix', 'pactaris').split('/'))
            or not isinstance(target.get('credentialsFile'), str) or not SAFE_PATH.fullmatch(target['credentialsFile'])
            or type(prune) is not bool):
        raise BackupError('offsite.config_target')
    path = Path(target['credentialsFile'])
    info = path.lstat()
    if not path.is_file() or path.is_symlink() or info.st_uid != 0 or info.st_mode & 0o077:
        raise BackupError('offsite.credentials_permissions')
    keys = json.loads(path.read_text())
    if (not isinstance(keys, dict) or set(keys) != {'accessKeyId', 'secretAccessKey'}
            or not isinstance(keys['accessKeyId'], str) or not ACCESS_KEY.fullmatch(keys['accessKeyId'])
            or not isinstance(keys['secretAccessKey'], str) or not 16 <= len(keys['secretAccessKey']) <= 256):
        raise BackupError('offsite.credentials')
    return {'type': 's3', 'endpoint': target['endpoint'], 'region': target['region'], 'bucket': target['bucket'],
            'prefix': target.get('prefix', 'pactaris'), 'prune': prune, 'keys': keys}


def sign(keys, region, method, host, path, query_string, digest, now):
    """AWS Signature Version 4 headers for one S3 request (host, date, payload hash, authorization)."""
    stamp, day = now.strftime('%Y%m%dT%H%M%SZ'), now.strftime('%Y%m%d')
    headers = {'host': host, 'x-amz-content-sha256': digest, 'x-amz-date': stamp}
    signed = ';'.join(sorted(headers))
    canonical = '\n'.join([method, path, query_string, ''.join(f'{k}:{headers[k]}\n' for k in sorted(headers)), signed, digest])
    scope = f'{day}/{region}/s3/aws4_request'
    to_sign = '\n'.join(['AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    signing = ('AWS4' + keys['secretAccessKey']).encode()
    for part in (day, region, 's3', 'aws4_request'):
        signing = hmac.new(signing, part.encode(), hashlib.sha256).digest()
    signature = hmac.new(signing, to_sign.encode(), hashlib.sha256).hexdigest()
    headers['authorization'] = (f"AWS4-HMAC-SHA256 Credential={keys['accessKeyId']}/{scope}, "
                                f'SignedHeaders={signed}, Signature={signature}')
    return headers


def s3_request(target, method, key='', query=None, body=None, length=0, digest=None):
    """One signed request, path-style, as OCI's S3 compatibility API expects."""
    host = urllib.parse.urlsplit(target['endpoint']).netloc
    path = '/' + urllib.parse.quote(target['bucket'] + ('/' + key if key else ''), safe='/-_.~')
    query_string = '&'.join(f'{urllib.parse.quote(k, safe="-_.~")}={urllib.parse.quote(v, safe="-_.~")}'
                            for k, v in sorted((query or {}).items()))
    headers = sign(target['keys'], target['region'], method, host, path, query_string,
                   digest or hashlib.sha256(b'').hexdigest(), datetime.now(timezone.utc))
    if body is not None:
        headers['content-length'] = str(length)
    request = urllib.request.Request(target['endpoint'] + path + ('?' + query_string if query_string else ''),
                                     data=body, method=method, headers={k: v for k, v in headers.items() if k != 'host'})
    try:
        with urllib.request.urlopen(request, timeout=600) as response:
            return response.read()
    except (urllib.error.URLError, OSError):
        # Status codes and bodies can echo request details; callers report a fixed code only.
        raise BackupError('offsite.transfer_failed') from None


def s3_folder(target, component):
    return f"{target['prefix']}/{component}"


def s3_names(target, component):
    """Archive names under the component's prefix, following continuation tokens."""
    names, token = [], None
    namespace = '{http://s3.amazonaws.com/doc/2006-03-01/}'
    while True:
        query = {'list-type': '2', 'prefix': s3_folder(target, component) + '/'}
        if token:
            query['continuation-token'] = token
        try:
            tree = ElementTree.fromstring(s3_request(target, 'GET', query=query))
        except ElementTree.ParseError:
            raise BackupError('offsite.prune_failed') from None
        for node in tree.iter():
            if node.tag in (namespace + 'Key', 'Key') and node.text:
                names.append(node.text.rsplit('/', 1)[-1])
        token = next((n.text for n in tree.iter() if n.tag in (namespace + 'NextContinuationToken', 'NextContinuationToken')), None)
        if not token:
            return names


def tooling(root):
    """Use the newest installed release tooling; every release ships backup.sh and the encryptor."""
    for component in ('gateway', 'instance'):
        release = root / component / 'current'
        if (release / 'backup.sh').is_file() and (release / 'scripts/encrypt_checkpoint.py').is_file():
            return release
    raise BackupError('offsite.tooling')


def run(command):
    return subprocess.run(command, check=False, capture_output=True, text=True, timeout=3600)


def checkpoint(release, root, component):
    result = run(['/bin/bash', str(release / 'backup.sh'), '--component', component, '--apply'])
    if result.returncode:
        raise BackupError('offsite.checkpoint_failed')
    for line in reversed(result.stdout.splitlines()):
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if message.get('messageKey') == 'cli.backupComplete' and message.get('component') == component:
            path = Path(message['path'])
            if path.parent == root / component / 'backups' and re.fullmatch(r'[0-9]{19}', path.name):
                return path
    raise BackupError('offsite.checkpoint_unknown')


def encrypt(release, source, staging, component, recipient):
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    destination = staging / f'{component}-{stamp}-{source.name}.tar.age'
    result = run(['/usr/bin/python3', str(release / 'scripts/encrypt_checkpoint.py'),
                  '--checkpoint', str(source), '--output', str(destination), '--recipient', recipient])
    if result.returncode or not destination.is_file():
        raise BackupError('offsite.encrypt_failed')
    return destination


def ssh_base(target):
    return ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', f"UserKnownHostsFile={target['knownHostsFile']}",
            '-o', 'IdentitiesOnly=yes', '-i', target['identityFile']]


def ssh(target, remote_command):
    return run(['ssh', *ssh_base(target), '-p', str(target['port']), '--', f"{target['user']}@{target['host']}", remote_command])


def publish(archive, target, component):
    """Copy under a temporary name first, so a partial transfer is never a visible backup."""
    if target['type'] == 's3':
        # A PUT only becomes visible once complete, so no temporary name is needed.
        sha = hashlib.sha256()
        with open(archive, 'rb') as source:
            for block in iter(lambda: source.read(1 << 20), b''):
                sha.update(block)
        with open(archive, 'rb') as source:
            s3_request(target, 'PUT', f'{s3_folder(target, component)}/{archive.name}', body=source,
                       length=archive.stat().st_size, digest=sha.hexdigest())
        return
    folder = f"{target['path'].rstrip('/')}/{component}"
    if target['type'] == 'directory':
        directory = Path(folder)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp(dir=directory, prefix='.partial-')
        try:
            with os.fdopen(fd, 'wb') as output, open(archive, 'rb') as source:
                shutil.copyfileobj(source, output)
                output.flush()
                os.fsync(output.fileno())
            os.link(temp, directory / archive.name)
        finally:
            Path(temp).unlink(missing_ok=True)
        return
    partial = f'{folder}/.partial-{archive.name}'
    if ssh(target, f'mkdir -p -m 700 -- {folder}').returncode:
        raise BackupError('offsite.transfer_failed')
    copy = run(['scp', '-q', *ssh_base(target), '-P', str(target['port']), '--', str(archive), f"{target['user']}@{target['host']}:{partial}"])
    if copy.returncode or ssh(target, f'mv -n -- {partial} {folder}/{archive.name}').returncode:
        raise BackupError('offsite.transfer_failed')


def prune(target, component, keep):
    """Keep the newest archives per component. Only names this tool writes are considered."""
    if target['type'] == 's3':
        # With prune off, a bucket lifecycle rule removes old archives, and the key may lack delete rights.
        if not target['prune']:
            return 0
        names = sorted(n for n in s3_names(target, component) if ARCHIVE.fullmatch(n) and n.startswith(component + '-'))
        for name in names[:-keep]:
            s3_request(target, 'DELETE', f'{s3_folder(target, component)}/{name}')
        return len(names[:-keep])
    folder = f"{target['path'].rstrip('/')}/{component}"
    if target['type'] == 'directory':
        names = sorted(p.name for p in Path(folder).iterdir() if ARCHIVE.fullmatch(p.name) and p.name.startswith(component + '-'))
        for name in names[:-keep]:
            (Path(folder) / name).unlink()
        return len(names[:-keep])
    listing = ssh(target, f'ls -1 -- {folder}')
    if listing.returncode:
        raise BackupError('offsite.prune_failed')
    names = sorted(n for n in listing.stdout.split() if ARCHIVE.fullmatch(n) and n.startswith(component + '-'))
    for name in names[:-keep]:
        if ssh(target, f'rm -f -- {folder}/{name}').returncode:
            raise BackupError('offsite.prune_failed')
    return len(names[:-keep])


def write_state(path, value):
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix='.state-')
    with os.fdopen(fd, 'w') as handle:
        json.dump(value, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)


def backup(cfg, root, state_dir):
    release = tooling(root)
    staging = state_dir / 'staging'
    staging.mkdir(mode=0o700, parents=True, exist_ok=True)
    state_path = state_dir / 'state.json'
    state = json.loads(state_path.read_text()) if state_path.is_file() else {}
    failed = 0
    for component in cfg['components']:
        if not (root / component / 'state.json').is_file():
            continue
        archive = None
        try:
            source = checkpoint(release, root, component)
            archive = encrypt(release, source, staging, component, cfg['recipient'])
            publish(archive, cfg['target'], component)
            pruned = prune(cfg['target'], component, cfg['keep'])
            state[component] = {'lastSuccessAt': datetime.now(timezone.utc).isoformat(), 'archive': archive.name}
            event('offsite.backup_complete', component=component, archive=archive.name, pruned=pruned)
        except (BackupError, OSError, ValueError, subprocess.TimeoutExpired) as error:
            failed += 1
            state.setdefault(component, {})['lastFailureAt'] = datetime.now(timezone.utc).isoformat()
            event('offsite.backup_failed', component=component, code=str(error) if isinstance(error, BackupError) else 'offsite.error')
        finally:
            if archive:
                archive.unlink(missing_ok=True)
        write_state(state_path, state)
    return 1 if failed else 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=Path('/etc/pactaris/offsite-backup.json'))
    parser.add_argument('--root', type=Path, default=Path('/opt/pactaris'))
    parser.add_argument('--state-dir', type=Path, default=Path('/var/lib/pactaris-offsite-backup'))
    args = parser.parse_args(argv)
    if not args.config.exists():
        # Installed before a target exists: harmless until the operator adds the file.
        event('offsite.not_configured')
        return 0
    try:
        return backup(load_config(args.config), args.root, args.state_dir)
    except (BackupError, OSError, ValueError) as error:
        event('offsite.backup_failed', code=str(error) if isinstance(error, BackupError) else 'offsite.config')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
