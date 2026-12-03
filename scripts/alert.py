#!/usr/bin/env python3
"""Send operator alerts to Discord or Telegram when a component is unhealthy or its backup is too old.

Runs every few minutes from a systemd timer. It reads the same local health report as monitor.py and
posts only component names, conditions and ages: never URLs, account or household data.
"""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.error
import urllib.request

COMPONENTS = ('instance', 'gateway', 'identity')
DISCORD = re.compile(r'https://(discord\.com|discordapp\.com)/api/webhooks/[0-9]{5,30}/[A-Za-z0-9_-]{20,100}')
TELEGRAM_TOKEN = re.compile(r'[0-9]{5,15}:[A-Za-z0-9_-]{30,50}')
TELEGRAM_CHAT = re.compile(r'-?[0-9]{1,20}')
LABEL = re.compile(r'[A-Za-z0-9 ._-]{1,40}')
DEFAULTS = {
    'backupMaxHours': 26,
    'heartbeatMaxSeconds': 300,
    'diskMinGigabytes': 5,
    'confirmRuns': 2,
    'repeatHours': 6,
}


class AlertError(Exception):
    pass


def event(name, **fields):
    print(json.dumps({'event': name, **fields}), flush=True)


def load_config(path):
    """Root-only file with one or both destinations. Values are checked before any request is made."""
    info = path.lstat()
    if not path.is_file() or path.is_symlink() or info.st_uid != 0 or info.st_mode & 0o077:
        raise AlertError('alert.config_permissions')
    cfg = json.loads(path.read_text())
    if not isinstance(cfg, dict) or set(cfg) - {'label', 'discord', 'telegram', 'thresholds'}:
        raise AlertError('alert.config')
    label = cfg.get('label', 'pactaris')
    if not isinstance(label, str) or not LABEL.fullmatch(label):
        raise AlertError('alert.config_label')
    discord, telegram = cfg.get('discord'), cfg.get('telegram')
    if discord is None and telegram is None:
        raise AlertError('alert.config_destination')
    if discord is not None and (not isinstance(discord, dict) or set(discord) != {'webhookUrl'}
                                or not isinstance(discord['webhookUrl'], str) or not DISCORD.fullmatch(discord['webhookUrl'])):
        raise AlertError('alert.config_discord')
    if telegram is not None and (not isinstance(telegram, dict) or set(telegram) != {'botToken', 'chatId'}
                                 or not isinstance(telegram['botToken'], str) or not TELEGRAM_TOKEN.fullmatch(telegram['botToken'])
                                 or not isinstance(telegram['chatId'], str) or not TELEGRAM_CHAT.fullmatch(telegram['chatId'])):
        raise AlertError('alert.config_telegram')
    thresholds = dict(DEFAULTS)
    given = cfg.get('thresholds', {})
    if not isinstance(given, dict) or set(given) - set(DEFAULTS):
        raise AlertError('alert.config_thresholds')
    for key, value in given.items():
        if type(value) is not int or not 1 <= value <= 10_000:
            raise AlertError('alert.config_thresholds')
        thresholds[key] = value
    return {'label': label, 'discord': discord, 'telegram': telegram, 'thresholds': thresholds}


def health(source, root, component):
    """The last JSON line from monitor.py, or None when the report could not be collected."""
    try:
        result = subprocess.run(['/usr/bin/python3', str(source / 'scripts/monitor.py'), '--component', component, '--root', str(root)],
                                check=False, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return None
    for line in reversed(result.stdout.splitlines()):
        try:
            message = json.loads(line)
        except ValueError:
            continue
        return message if message.get('messageKey') == 'cli.monitor' else None
    return None


def conditions(component, report, thresholds, offsite_configured):
    """Active problems for one component, as stable keys with a short operator-facing text."""
    if report is None:
        return {'report': 'the health report could not be collected'}
    found = {}
    if not report.get('ready'):
        found['ready'] = 'the readiness check fails'
    heartbeat = report.get('workerHeartbeatAgeSeconds')
    if component != 'identity' and (heartbeat is None or heartbeat > thresholds['heartbeatMaxSeconds']):
        found['worker'] = 'the worker heartbeat is missing' if heartbeat is None else f'the worker heartbeat is {heartbeat // 60} min old'
    backup = report.get('offsiteBackupAgeSeconds')
    if offsite_configured and (backup is None or backup > thresholds['backupMaxHours'] * 3600):
        found['backup'] = ('no off-host backup is recorded' if backup is None
                           else f'the last off-host backup is {backup // 3600} h old (limit {thresholds["backupMaxHours"]} h)')
    free = report.get('installationDiskFreeBytes')
    if isinstance(free, int) and free < thresholds['diskMinGigabytes'] * 1024 ** 3:
        found['disk'] = f'only {free / 1024 ** 3:.1f} GB disk space is free'
    return found


def post(url, payload):
    request = urllib.request.Request(url, data=json.dumps(payload).encode(), method='POST',
                                     headers={'Content-Type': 'application/json', 'User-Agent': 'Pactaris-alerts'})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return 200 <= response.status < 300
    except (urllib.error.URLError, OSError):
        return False


def send(cfg, text):
    """Deliver to every configured destination; true when at least one accepted it."""
    delivered = False
    if cfg['discord']:
        delivered |= post(cfg['discord']['webhookUrl'], {'content': text, 'allowed_mentions': {'parse': []}})
    if cfg['telegram']:
        url = f"https://api.telegram.org/bot{cfg['telegram']['botToken']}/sendMessage"
        delivered |= post(url, {'chat_id': cfg['telegram']['chatId'], 'text': text, 'disable_web_page_preview': True})
    return delivered


def write_state(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix='.state-')
    with os.fdopen(fd, 'w') as handle:
        json.dump(value, handle)
    os.replace(temp, path)


def check(cfg, reports, offsite_configured, state, now, deliver):
    """Update per-condition state and send what is due. Returns the new state.

    A problem is reported once it was seen in `confirmRuns` consecutive runs (a restart during an update
    does not page), repeated every `repeatHours` while it lasts, and followed by a resolved message.
    """
    limits = cfg['thresholds']
    active = {}
    for component, report in reports.items():
        for key, text in conditions(component, report, limits, offsite_configured).items():
            active[f'{component}:{key}'] = (component, text)
    new_state = {}
    for name, (component, text) in active.items():
        entry = dict(state.get(name, {}))
        entry['runs'] = entry.get('runs', 0) + 1
        last = entry.get('sentAt')
        due = entry['runs'] >= limits['confirmRuns'] and (
            last is None or (now - datetime.fromisoformat(last)).total_seconds() >= limits['repeatHours'] * 3600)
        if due and deliver(cfg, f"⚠️ [{cfg['label']}] {component}: {text}"):
            entry['sentAt'] = now.isoformat()
            event('alert.sent', condition=name)
        new_state[name] = entry
    for name, entry in state.items():
        if name not in active and entry.get('sentAt'):
            component = name.split(':', 1)[0]
            if not deliver(cfg, f"✅ [{cfg['label']}] {component}: resolved ({name.split(':', 1)[1]})"):
                new_state[name] = entry  # Try the resolved message again next run.
            else:
                event('alert.resolved', condition=name)
    return new_state


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=Path('/etc/pactaris/alerts.json'))
    parser.add_argument('--root', type=Path, default=Path('/opt/pactaris'))
    parser.add_argument('--source', type=Path, default=Path('/opt/pactaris-source'))
    parser.add_argument('--state', type=Path, default=Path('/var/lib/pactaris-alerts/state.json'))
    parser.add_argument('--offsite-config', type=Path, default=Path('/etc/pactaris/offsite-backup.json'))
    parser.add_argument('--test', action='store_true', help='send one test message and exit')
    args = parser.parse_args(argv)
    if not args.config.exists():
        event('alert.not_configured')
        return 0
    try:
        cfg = load_config(args.config)
    except (AlertError, OSError, ValueError) as error:
        event('alert.failed', code=str(error) if isinstance(error, AlertError) else 'alert.config')
        return 1
    if args.test:
        ok = send(cfg, f"ℹ️ [{cfg['label']}] Pactaris alerts are working.")
        event('alert.test', delivered=ok)
        return 0 if ok else 1
    installed = [c for c in COMPONENTS if (args.root / c / 'state.json').is_file()]
    reports = {c: health(args.source, args.root, c) for c in installed}
    try:
        state = json.loads(args.state.read_text()) if args.state.is_file() else {}
    except ValueError:
        state = {}
    write_state(args.state, check(cfg, reports, args.offsite_config.exists(), state, datetime.now(timezone.utc), send))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
