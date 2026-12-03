# Local operations monitoring

Run one check per installed component from a host monitor under an operator account with the required local config, systemd and Docker access.

```bash
python3 /opt/pactaris-source/scripts/monitor.py --component gateway
python3 /opt/pactaris-source/scripts/monitor.py --component instance
python3 /opt/pactaris-source/scripts/monitor.py --component identity
```

Use `--root` for a custom installation root. The command emits one JSON object. Exit zero means the existing readiness checks passed. Exit one means a readiness or collection failure. Node components use the verified backend HTTPS request, systemd checks and the worker heartbeat. Identity uses its existing container healthcheck. Monitor public HTTPS separately to verify CloudPanel routing.

| Field | Meaning |
| --- | --- |
| `ready` | Result of the component readiness check |
| `probeDurationMs` | Time spent checking local readiness |
| `workerHeartbeatAgeSeconds` | Time since the Node worker published its last heartbeat, or null for Identity or an unavailable heartbeat |
| `databaseCheckpointAgeSeconds` | Time since the latest marked local checkpoint with a matching SQL dump size, or null if none is known |
| `offsiteBackupAgeSeconds` | Time since the last confirmed off-host copy for this component, or null if none is recorded (see [RECOVERY.md](RECOVERY.md#scheduled-off-host-backups)) |
| `installationDiskFreeBytes` | Free bytes on the installation filesystem |

The report contains no database URLs, credentials, account identifiers, household content, invite links or private paths. Treat the local monitoring account as an operator credential. Keep collected status data within the operator monitoring system.

Alert after successive readiness failures so a brief service restart during an update does not page immediately. Alert separately on backup age using the operator's checkpoint cadence and on free space based on the observed growth of deployment backups. If readiness fails, compare the public URL with the local result, then check the affected component's service and worker status. If checkpoint age rises, inspect its protected dump diagnostics and confirm that the backup job actually runs. A local database checkpoint does not verify off-host recovery.

Queue and delivery failure metrics remain follow-up in #30. Alerts for readiness, worker heartbeat, off-host backup age and disk space are described below.

The Gateway worker publishes aggregate invitation delivery counts when a mail relay is configured. The local monitor includes queued and currently due jobs, failed jobs within the queue's retention window, and the age in seconds of the oldest due job. An empty due queue has a null age. A missing or unreadable worker sample likewise has a null queue report. Check the worker heartbeat age before acting on queue figures. Sample collection leaves job payloads, addresses, and relay credentials out of monitor output.

## Alerts to Discord or Telegram

Owner decision, 3 December 2026: operator alerts go to a Discord or Telegram chat. `scripts/alert.py` runs every five minutes from a systemd timer, reads the health report of each installed component through `monitor.py` and posts when something is wrong:

| Condition | Default limit | Setting |
|---|---|---|
| The readiness check fails, or no report could be collected | — | — |
| The worker heartbeat (gateway, instance) is missing or old | 300 seconds | `heartbeatMaxSeconds` |
| No off-host backup is recorded, or the last one is too old (only when `/etc/pactaris/offsite-backup.json` exists) | 26 hours, from the 24-hour RPO in [RECOVERY.md](RECOVERY.md#recovery-objectives) | `backupMaxHours` |
| Free disk space on the installation filesystem is low | 5 GB | `diskMinGigabytes` |

A problem is sent once it is seen in two runs in a row (`confirmRuns`), so a restart during an update does not page. It is repeated every six hours while it lasts (`repeatHours`), and a *resolved* message follows when it clears. A failed delivery is retried on the next run. Messages contain only the server label, the component and the condition, never URLs, account IDs or household data.

Set it up on the server; never paste a webhook URL or bot token into chat, tickets or the repository:

1. **Discord:** in the server's channel settings, *Integrations → Webhooks → New Webhook*, and copy the webhook URL. **Telegram:** create a bot with @BotFather and note its token, add it to the chat, and note the chat ID.
2. Create the root-only configuration and fill in one or both destinations:

```bash
install -m 600 -o root -g root /dev/null /etc/pactaris/alerts.json
nano /etc/pactaris/alerts.json
```

```json
{
  "label": "pactaris-vm1",
  "discord": {"webhookUrl": "https://discord.com/api/webhooks/..."},
  "telegram": {"botToken": "...", "chatId": "..."},
  "thresholds": {"backupMaxHours": 26}
}
```

3. Install the units, send a test message, then enable the timer:

```bash
bash /opt/pactaris-source/scripts/install_alerts.sh
python3 /usr/local/lib/pactaris/alert.py --test
systemctl enable --now pactaris-alerts.timer
journalctl -u pactaris-alerts.service -n 20 --no-pager
```

Without `/etc/pactaris/alerts.json` each run only logs `alert.not_configured`. Re-run `install_alerts.sh` after a change to the script. The alerts use the same local checks as `monitor.py`; they do not notice an outage of the whole VM. For that, add an external uptime check of the public URL.

