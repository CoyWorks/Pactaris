# Operator keys, secrets and integrations

One place to find every key, token and webhook the operator sets up on the server, what it is for, where it lives and how to create it. The detailed background stays in the linked documents.

## Ground rules

- **Never** paste a key, password, token or webhook URL into chat (including AI assistants), an issue, a pull request, a commit or a shell command line. Type it into a root-only file with an editor on the server.
- Create each file empty with the right mode first, then edit it:

  ```bash
  install -m 600 -o root -g root /dev/null /etc/pactaris/<file>.json
  nano /etc/pactaris/<file>.json
  ```

- Keep a copy of every secret you created yourself in the operator's password manager. Keys that encrypt stored data (storage key, Web Push keys, SMTP queue key, the age backup identity) must survive updates and server rebuilds: losing them makes the encrypted data unreadable.
- After changing a script that runs from `/usr/local/lib/pactaris` (backup, alerts, housekeeping), re-run its `install_*.sh` script.

## Overview

| What | Purpose | Where on the server | How it is created | Details |
|---|---|---|---|---|
| age backup recipient (public) | Encrypts off-host backups | `recipient` in `/etc/pactaris/offsite-backup.json` | `age-keygen` on the recovery machine; only the `age1…` public line goes to the server | [RECOVERY.md](RECOVERY.md#encrypted-copies-and-isolated-restore-drills) |
| age backup identity (private) | Decrypts backups during a restore | **Not on the server.** Offline, in the password manager | Same `age-keygen` run | [RECOVERY.md](RECOVERY.md#encrypted-copies-and-isolated-restore-drills) |
| OCI Customer Secret Key | Uploads backups to OCI Object Storage | `/etc/pactaris/offsite-s3.json` | OCI Console, per backup user | [Below](#oci-object-storage-for-backups) |
| Discord webhook / Telegram bot token | Operator alerts | `/etc/pactaris/alerts.json` | Discord channel settings, or @BotFather | [Below](#alerts-to-discord-or-telegram) |
| SMTP mailbox password and queue key | Invitation and account e-mail | Identity `identity.env`, gateway relay file | `setup-invitation-smtp.py` (prompts; nothing on the command line) | [CENTRAL_SMTP.md](CENTRAL_SMTP.md) |
| Web Push VAPID keys and encryption key | Device notifications | `webPushFile` in the gateway config | `web-push generate-vapid-keys --json`, `openssl rand -hex 32` | [WEB_PUSH.md](WEB_PUSH.md) |
| Instance storage key | Encrypts proof files and app-managed webhook settings | `storage.keyFile` (`secrets/proof.key`), provisioned by the deployer | Created on install; keep it | [TASK_PROOF.md](TASK_PROOF.md), [WEBHOOKS.md](WEBHOOKS.md) |
| GitHub token for live deploy | Lets the server check CI and deploy `main` | `/etc/pactaris/deploy-live.github-token` | Fine-grained token: Actions read, Contents read, Commit statuses write | [LIVE_DEPLOY.md](LIVE_DEPLOY.md) |
| Bootstrap files | Installer and login preparation | `/etc/pactaris/bootstrap/` | Installer | [FIRST_INSTALL_NOTES.md](FIRST_INSTALL_NOTES.md) |

## OCI Object Storage for backups

Owner decision, 3 December 2026. Background, retention and restore drills: [RECOVERY.md](RECOVERY.md).

1. **Backup key pair.** On a machine you trust (not the server), run `age-keygen -o pactaris-backup.key`. Store the whole file in the password manager. Its `# public key: age1…` line is the recipient for the server.
2. **Bucket.** In the OCI Console, create a private bucket, for example `pactaris-backups`, in the compartment designated for the Amazon S3 Compatibility API (*Tenancy details → Object Storage settings*). Note the **Object Storage namespace** and the **region identifier**, for example `eu-amsterdam-1`.
3. **User and rights.** Create a separate IAM user for backups in its own group. Give the group only these object rights on that bucket: `OBJECT_CREATE`, `OBJECT_INSPECT` and `OBJECT_READ`. Do not grant `OBJECT_DELETE` or `OBJECT_OVERWRITE`: a compromised server can then add backups but never remove or replace existing ones.
4. **Retention.** Add a lifecycle rule on the bucket that deletes objects with prefix `pactaris/` after, for example, 30 days. OCI asks for a policy that lets the Object Storage service of the region manage objects; add the statement it shows.
5. **Customer Secret Key.** In the backup user's settings, *Customer Secret Keys → Generate Secret Key*. The secret is shown once. On the server:

   ```bash
   install -m 600 -o root -g root /dev/null /etc/pactaris/offsite-s3.json
   nano /etc/pactaris/offsite-s3.json
   ```

   ```json
   {"accessKeyId": "...", "secretAccessKey": "..."}
   ```

6. **Backup configuration.** `prune` stays `false` because the lifecycle rule deletes old archives:

   ```bash
   install -m 600 -o root -g root /dev/null /etc/pactaris/offsite-backup.json
   nano /etc/pactaris/offsite-backup.json
   ```

   ```json
   {
     "recipient": "age1...",
     "keep": 14,
     "target": {
       "type": "s3",
       "endpoint": "https://<namespace>.compat.objectstorage.<region>.oraclecloud.com",
       "region": "<region>",
       "bucket": "pactaris-backups",
       "prefix": "pactaris",
       "credentialsFile": "/etc/pactaris/offsite-s3.json",
       "prune": false
     }
   }
   ```

7. **Install, test, enable:**

   ```bash
   apt install -y age
   bash /opt/pactaris-source/scripts/install_offsite_backup.sh
   systemctl start pactaris-offsite-backup.service
   journalctl -u pactaris-offsite-backup.service -n 20 --no-pager
   systemctl enable --now pactaris-offsite-backup.timer
   ```

   The journal shows `offsite.backup_complete` per component. Check in the OCI Console that the archives arrived under `pactaris/<component>/`.

**Rotating the OCI key:** generate a second Customer Secret Key (a user can have two), replace both values in `offsite-s3.json`, run the service once, then delete the old key in OCI.

## Alerts to Discord or Telegram

Owner decision, 3 December 2026. What is checked and when a message is sent: [OPERATIONS_MONITORING.md](OPERATIONS_MONITORING.md#alerts-to-discord-or-telegram).

1. **Destination.**
   - **Discord:** in the channel's settings, *Integrations → Webhooks → New Webhook*, then *Copy Webhook URL*. Anyone with the URL can post in that channel, so treat it as a secret.
   - **Telegram:** message @BotFather, `/newbot`, and keep the token. Add the bot to the operator chat, send a message there, and read the chat ID from `https://api.telegram.org/bot<token>/getUpdates` in your own browser (not on a shared machine).
2. **Configuration.** Fill in one or both destinations; `label` names the server in each message:

   ```bash
   install -m 600 -o root -g root /dev/null /etc/pactaris/alerts.json
   nano /etc/pactaris/alerts.json
   ```

   ```json
   {
     "label": "pactaris-vm1",
     "discord": {"webhookUrl": "https://discord.com/api/webhooks/..."},
     "telegram": {"botToken": "...", "chatId": "..."}
   }
   ```

3. **Install, test, enable:**

   ```bash
   bash /opt/pactaris-source/scripts/install_alerts.sh
   python3 /usr/local/lib/pactaris/alert.py --test
   systemctl enable --now pactaris-alerts.timer
   ```

   The test message must arrive in the chat before enabling the timer.

**Rotating:** for Discord, delete the webhook in Discord and create a new one; for Telegram, `/revoke` the token with @BotFather. Put the new value in `alerts.json` and run `--test` again.

## If a secret leaked

1. Revoke or rotate it at the provider first (OCI key, Discord webhook, Telegram token, GitHub token, SMTP password).
2. Put the new value in the server file and test as above.
3. For keys that encrypt stored data (storage key, Web Push, SMTP queue key, the age identity), do not just replace them: follow the rotation notes in the linked document, because existing data was encrypted with the old key.
