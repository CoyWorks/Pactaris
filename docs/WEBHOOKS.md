# Outbound automation webhooks — JSON contract v1

Add **Send webhook** to an assigned task, assigned habit or a personal task, or to a standalone rule with a supported trigger. Set an optional external reference (up to 120 characters), for example `CRM-TAK-1842`. Standalone rules also accept an optional message. The normal threshold, count cap and plan rules apply. Attached webhooks stay outside the standalone allowance. The automation run records enqueueing; the separate delivery history records actual HTTP attempts.

## Payload

[Complete assigned-task example](examples/webhook-task-completed.json). All example people and IDs are synthetic.

| Field | Meaning |
|---|---|
| `schemaVersion` | Integer `1`; future incompatible contracts require a new version |
| `id` | Unique delivery UUID, unchanged on every retry; deduplicate on this value |
| `type` | `taskDone`, `taskLate`, `ownTaskDone`, `habitReached` or `habitMissed` |
| `occurredAt` | UTC event timestamp; for a late task, the due timestamp |
| `dynamic.id` | Dynamic/household reference, not an Instance URL |
| `automation` | Rule ID/version/name, external reference, optional message and count condition |
| `source.creator`, `source.subject` | Household membership IDs and display names at the event; no global account IDs, email addresses or profile data |
| `source.resource` | A fixed snapshot of the actual task or habit |

An assigned task includes ID/version, title, description, lifecycle state, priority, deadline, availability, series ID, occurrence date, schedule, proof-required flag and configured reward terms/points. A personal task includes its own creation/update timestamps and schedule. An assigned habit includes timezone, daily/weekly period, weekdays, minimum/maximum mode, goal, period start, actual count, period result and configured reward/consequence settings. Unknown/not-applicable scheduling and reward fields are `null`. Optional fields may be added within v1; receivers must tolerate them.

Configured rewards are settings, not a claim that a reward or points were already granted. Approval is represented by the task state (`done` after approval). The webhook does not claim an actor identity that the event did not record. Proof bytes/IDs/URLs, private reflections, private limits, third-party task creators, catalogue source references and credentials are never sent. The initial implementation exports shared tasks/habits authored by the destination owner, and the owner's own tasks. Routine/check-in reflection and breach payloads are excluded.

Snapshots are captured in the source-event transaction, only while the rule may run. Editing a task after the event cannot rewrite an enqueued payload. Repeated count effects have distinct delivery IDs; retries of one effect keep the same ID and payload. Events from before a rule existed or while it was paused are not backfilled.

## Destinations in relationship settings

Open **Settings → Integrations and webhook destinations**. Create a named destination, choose an active relationship (or **My own tasks only**), choose the type and enter its connection settings. Then choose that saved destination in **Send webhook** when creating/editing an automation. One destination can serve multiple automations; adding a destination does not itself activate an automation.

| Type | Connection settings | Outbound format |
|---|---|---|
| Standard JSON | HTTPS URL, 64-hex signing key, optional bearer token | The v1 event contract above, with its stable ID and HMAC headers |
| Discord | Discord webhook URL; optional `thread_id` in the URL | A plain message with event, task/habit title, subject, reference, deadline, progress and configured reward points; mentions and link embeds are disabled |
| Telegram | Bot token, chat ID/channel username, optional topic ID | Bot API `sendMessage`, plain text, link previews disabled and `protect_content` enabled |
| Signal bridge | HTTPS `signal-cli-rest-api` `/v2/send` URL, registered/linked sender number, recipient number or `group.…` ID, optional bearer token | Bridge message with `number`, `recipients` and `message` |

Discord and Telegram use their own API credentials rather than the custom JSON HMAC protocol. Telegram tokens come from BotFather; the bot must be allowed to send to the selected chat. Signal requires a separately installed and linked bridge, exposed through authenticated public HTTPS port 443. The app does not install, register, link or administer Signal accounts. Do not expose an unauthenticated Signal bridge to the internet. Native chat messages are compact and may truncate long content; Standard JSON preserves the full structured event. The per-destination description switch controls the resource's description, not other configured reward terms or a separately authored automation message.

Saved destinations can be renamed, reconfigured, tested, disabled or deleted. Connection URLs/tokens are write-only. To change them, select **Replace connection settings** and supply all settings again; otherwise a name/scope edit preserves the encrypted connection. Copy a generated Standard JSON signing key before saving it. Deletion clears encrypted credentials and leaves a disabled identifier for existing rule/history references. Create a new destination to replace a deleted one. Changing a connection, name, relationship or enabled state cancels waiting deliveries and clears sharing approvals.

Only the creator manages or uses a destination. Relationship destinations can share only the creator's tasks/habits about accepted participants of that exact active relationship, with current outcomes authority. Personal destinations only support the creator's own task automations. Household administration does not confer management access.

**Your own notifications, no approvals** (owner decision, 2 December 2026). Everyone sets up their own destinations and notifications. A notification about a task or habit does not need an approval from the other people involved: a Dom may send "my sub finished / missed a task" to their own Discord. It is never covert: the sub sees every rule about them under Automations → Rules about you, and the delivery history of notifications about them. Relationship, member and household pauses, blocked tasks, ended relationships, lost authority and departure still stop queued deliveries.

**Never sent**, whatever the settings: proof photos and videos (and their IDs or URLs), private reflections and check-in answers, agreements and limits, play sessions, breach contents, account details and credentials. Payloads are built only from tasks and assigned habits, and a regression test asserts the exclusions. An already-started request may have reached the receiver and cannot be recalled.

**Send test message** queues a synthetic `type: "test"` event; it includes no real task or participant names. It uses the same worker, retry and delivery history flow. The app caps tests at ten per member per hour. Refresh the history to see the HTTP result; enqueueing is not confirmation of delivery. Technical bounds are twenty retained destinations per creator and one hundred per dynamic, independent of the standalone automation licence allowance.

## Protected storage and compatibility

App-managed connection settings are AES-256-GCM encrypted in the Instance database. A separate key is derived from the existing protected `storage.keyFile`, and authenticated context binds each ciphertext to its dynamic, owner and destination. Without configured protected storage, management fails closed; the UI explains this. Retain the existing storage key with the protected configuration backups. Losing/changing it makes saved credentials unreadable; reconfigure destinations or restore the correct key. Normal preserving updates keep this key. Neither the gateway/manager database nor browser listings receive decrypted saved connection settings. Personal export includes owned destination metadata and the owner’s current sharing approval, without connection URLs, encrypted blobs or tokens. Leaving/deletion disables owned app destinations and clears their stored credentials. Operator database access is not end-to-end encryption.

The original optional `webhooksFile` remains supported for operator-managed Standard JSON endpoints. It is a mode-0600 JSON file, readable by the Instance service, containing `{ "endpoints": [{ "id": "destination UUID", "householdId": "dynamic UUID", "ownerId": "owner membership UUID", "name": "External workflow", "url": "https://receiver.example/hooks", "secret": "64 hexadecimal characters" }] }`. Its IDs must not collide with app-managed destinations. File synchronization neither disables nor overwrites app-managed destinations. Operator destinations remain visible/selectable but cannot be edited through the app. This file is no longer required to create destinations in the UI.

## HTTP contract

Standard JSON sends an HTTPS `POST` with `Content-Type: application/json` and:

- `X-Pactaris-Delivery`: the payload's `id`.
- `X-Pactaris-Timestamp`: Unix seconds at this attempt.
- `X-Pactaris-Signature`: `v1=` plus hexadecimal HMAC-SHA256 of `timestamp + "." + deliveryId + "." + rawBody`, keyed by the decoded 32-byte hexadecimal secret.

Verify the signature with a timing-safe comparison against the exact raw request body, validate timestamp freshness (for example five minutes), then deduplicate delivery IDs. Signature/timestamp may change on retry; delivery ID and body do not. Return 2xx after durably accepting the event. A 2xx response acknowledges delivery, not the completion of the external workflow.

Only public IPv4 destinations on HTTPS port 443 are supported initially. All resolved addresses are checked, one verified address is pinned to the HTTPS connection, normal certificate/hostname verification remains enabled, and redirects are not followed. Private/loopback/link-local/reserved IPv4, IPv6 and credential-bearing URL authority components are rejected. The DNS and HTTP phases each have a five-second deadline. URL query/path tokens, secrets, response bodies and raw networking errors are never copied into logs or history. Discord uses `wait=true` and a returned message ID; Telegram requires a successful `ok` response. Their JSON acknowledgements are bounded to 64 KiB and discarded after validation.

## Reliability, retention and boundaries

Queueing commits atomically with the automation effect. Delivery uses a two-minute lease and at most five attempts over at most 24 hours. Network failures, HTTP 408/429 and 5xx retry with bounded exponential delay (30 seconds, two minutes, eight minutes, 32 minutes). Other 3xx/4xx failures stop immediately. A crash after the receiver accepted an event can cause another attempt; this is at-least-once delivery, not exactly-once execution in another system.

Before each claim the worker checks the destination fingerprint, current rule version/state, membership, authority, parent plan freeze, pauses and current source lifecycle. Pauses do not build a later replay backlog. Personal pause/departure also removes stored delivery payloads involving the member. Completed/failed payloads are cleared after seven days and delivery metadata after 30 days; captured source snapshots are also cleared after seven days. Stopping a rule or destination prevents future deliveries and cannot erase copies already received externally. Restore fencing blocks worker delivery until revocations have been replayed.

Migrations `0082_automation_webhooks` and `0083_integration_destinations` are additive; no earlier migration bytes change. Existing operator endpoints, automations, signatures and queues remain supported. Issue #43 remains open for inbound API tokens and broader integration capabilities. No real external receiver was contacted by repository tests; validation uses synthetic endpoints, PostgreSQL queue scenarios and an injected delivery transport.


## Provider references

Original adapters follow the providers' public request contracts; no third-party application code is copied:

- [Discord Execute Webhook](https://docs.discord.com/developers/resources/webhook#execute-webhook).
- [Telegram Bot API sendMessage](https://core.telegram.org/bots/api#sendmessage).
- [signal-cli-rest-api bridge](https://github.com/bbernhard/signal-cli-rest-api).

The queue is at least once. Discord, Telegram and Signal do not consume our Standard JSON delivery-ID deduplication contract; an acknowledgement lost after acceptance can produce a duplicate chat message. Repository verification uses synthetic endpoints and an injected transport, not real accounts/channels. A real provider/bridge smoke test remains an operator/user deployment check. Additional application types should extend the small config/format adapter modules and their tests; no arbitrary scripts or executable templates are accepted.


## Gateway response contract

`webhookList` returns `status: "listed"`. `webhookSave`, `webhookState` and `webhookTest` return `status: "applied"`; destination mutations also return a refreshed listing. The Instance transport normalizes the management acknowledgement after its transaction commits, including receipt retries. The gateway verifies the exact action-specific status before forwarding the bounded, validated listing. A previous discriminator mismatch caused valid reads/saves to surface as “temporarily unavailable” and left **Add destination** disabled. Updating both the Instance and gateway fixes this without a database migration. The private response budget covers the bounded destination, relationship and delivery-history arrays.

The real PostgreSQL/private-HTTPS/browser-API regression scenario exercises listing, encrypted creation and retry, synthetic test queueing, disable, delete and refresh, including the management capability flag and exclusion of saved secrets. Provider delivery remains a separate acceptance step.

## Change, 2 December 2026

Sharing approvals were removed (Instance migration `0086_webhook_owner_notifications`): `webhookConsent` is no longer an action, earlier approval rows were deleted, and the listing shows only your own destinations plus the delivery history you are part of.

## Delivery worker

Webhooks are delivered by their own loop in the Instance worker, next to the regular tick (code review finding 3). A pass sends in up to four parallel lanes, stops claiming after 20 seconds or 40 deliveries, and claims one delivery at a time. A slow or unreachable endpoint holds one lane for at most one request (5 s DNS + 5 s HTTP) and never delays reminders, automation or the scheduler. The restore fence applies as for the tick. A failed pass logs `webhook.deferred` and tries again on the next interval.

## Conventions to know when reading the SQL

These are deliberate shortcuts in released migrations; they cannot be changed in place, so they are written down here.

- **`webhook_consents` is inert.** Since migration 0086 (no sharing approvals, owner decision of 2 December 2026) the table is emptied and nothing writes to it. Six live functions (`automation_apply_before_conditions`, `webhook_manage`, `webhook_sync`, `webhook_member_fence`, `integration_relationship_fence`, `account_export_page`) still delete from or check it; those statements are no-ops. Dropping the table would mean copying all six bodies again (see docs/schema/README.md), so it stays until one of those functions is replaced for another reason. Never write to it again.

- **Test deliveries** (`webhookTest`, migration 0083) store the destination ID in `webhook_deliveries.rule_id`, because the column is not null and a test has no rule. `is_test` is the field to check; never join a test delivery's `rule_id` to `automation_rules`.
- **Habit periods** reach `webhook_capture` (migration 0082) only through the automation event's `dedupe` key, which is `habit:<habit id>:<period start date>`. The period is read back with `split_part(dedupe, ':', 3)`. Keep that format when changing how habit events are recorded.

