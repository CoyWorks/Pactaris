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

Snapshots are captured in the source-event transaction, only while sharing is allowed. Editing a task after the event cannot rewrite an enqueued payload. Repeated count effects have distinct delivery IDs; retries of one effect keep the same ID and payload. Failed or previously unconsented events are not backfilled after consent is granted.

## Destination configuration and sharing

The first release uses an operator-managed allowlist. Users choose destinations and control sharing in **Dynamic → Automations → Webhook sharing and delivery history**. Creating/editing destination URLs and secrets in the app is not part of this release.

Add optional `webhooksFile` to the preserved Instance configuration. It must be an absolute path to a regular JSON file readable by the Instance service, mode `0600`. Keep it outside Git and outside public/static storage. Example structure (replace every placeholder):

```json
{"endpoints":[{"id":"destination UUID","householdId":"dynamic UUID","ownerId":"owner membership UUID","name":"External workflow","url":"https://receiver.example/hooks/pactaris","secret":"64 hexadecimal characters"}]}
```

Generate the 32-byte secret privately and provision it to the receiver through a separate trusted channel. The operator must retain this file with the protected server configuration backups; it is not stored in the application database or sent to the browser. The configured service user must own/read the file; do not place it under an untraversable root-only directory. Restart the Instance app and worker after setting the new config path. Contents of the destination file are re-read on use. The preserving updater retains the config path and does not generate a destination or secret automatically.

Each destination binds one dynamic and one owner membership. Both owner and subject explicitly opt in to sharing the listed data. The app exposes its name and HTTPS origin, not credential-bearing URL paths/query strings or signing keys. Revocation, participant pause/departure, rule edits, disabled destinations and household/relationship pauses stop pending deliveries. Changing a destination name, URL or signing key clears consent and cancels pending deliveries; both people must approve the new destination. An already-started attempt may have reached the receiver and cannot be recalled.

## HTTP contract

The worker sends an HTTPS `POST` with `Content-Type: application/json` and:

- `X-Pactaris-Delivery`: the payload's `id`.
- `X-Pactaris-Timestamp`: Unix seconds at this attempt.
- `X-Pactaris-Signature`: `v1=` plus hexadecimal HMAC-SHA256 of `timestamp + "." + deliveryId + "." + rawBody`, keyed by the decoded 32-byte hexadecimal secret.

Verify the signature with a timing-safe comparison against the exact raw request body, validate timestamp freshness (for example five minutes), then deduplicate delivery IDs. Signature/timestamp may change on retry; delivery ID and body do not. Return 2xx after durably accepting the event. A 2xx response acknowledges delivery, not the completion of the external workflow.

Only public IPv4 destinations on HTTPS port 443 are supported initially. All resolved addresses are checked, one verified address is pinned to the HTTPS connection, normal certificate/hostname verification remains enabled, and redirects are not followed. Private/loopback/link-local/reserved IPv4, IPv6 and credential-bearing URL authority components are rejected. The DNS and HTTP phases each have a five-second deadline. URL query/path tokens, secrets, response bodies and raw networking errors are never copied into logs or history.

## Reliability, retention and boundaries

Queueing commits atomically with the automation effect. Delivery uses a two-minute lease and at most five attempts over at most 24 hours. Network failures, HTTP 408/429 and 5xx retry with bounded exponential delay (30 seconds, two minutes, eight minutes, 32 minutes). Other 3xx/4xx failures stop immediately. A crash after the receiver accepted an event can cause another attempt; this is at-least-once delivery, not exactly-once execution in another system.

Before each claim the worker checks the destination fingerprint, current rule version/state, membership, authority, consent, parent plan freeze, pauses and current source lifecycle. Pauses do not build a later replay backlog. Personal pause/departure also clears the member's sharing approvals and removes stored delivery payloads involving them. Completed/failed payloads are cleared after seven days and delivery metadata after 30 days; captured source snapshots are also cleared after seven days. Revocation prevents future sharing and cannot erase copies already received externally. Restore fencing blocks worker delivery until revocations have been replayed.

Migration `0082_automation_webhooks` is additive; no earlier migration bytes change. Issue #43 remains open for app-managed endpoints, inbound API tokens and broader integration capabilities. No real external receiver was contacted by repository tests; validation uses synthetic endpoints, PostgreSQL queue scenarios and an injected delivery transport.
