# Blocking participants: implementation requirements

Status: design, not implemented. Issue #33. Owner decisions on 2 December 2026:
blocking prevents new invitations and also hides existing shared tasks and access between
the two people. A block must protect existing dynamic members and their own data.

## Required behaviour

- A person can block another person without needing their approval. The block applies
  to future invitations and to their existing shared dynamics, including dynamics
  hosted on separate instances. Do not reveal private membership lists to the other person.
- Both people must not see or act on shared tasks between them during the block.
  The block must also stop their direct authority, rewards, consequences, messages,
  notifications, integrations and automatic jobs where those involve the other person.
- A block must not delete existing records, remove other members or expose another
  member's private data. Shared resources with more than two participants require
  explicit authorization per reader and participant; hiding a task on one screen
  is insufficient if it is still visible via search, calendar, inbox, push, exports,
  direct URLs, APIs or another participant's view.
- A blocked person can still use their safety controls, leave a dynamic, revoke
  consent and request or export their own data according to existing rules. Audit
  and export behaviour for blocked shared records must be designed explicitly,
  including data that belongs to the requester and privacy of other participants.
- Invitation blocking must cover links and mail, existing pending invitations,
  retries and already queued delivery. It must not reveal to an inviter whether
  an account exists or whether they were blocked.
- Reads and writes require live authorization; queued or in-flight work must
  recheck blocks before side effects. Blocking races with invitations, tasks,
  notifications and automation must have deterministic safe outcomes.
- Blocking and unblocking must be auditable without exposing private household
  content. The operation must work across account, gateway and independent instance
  boundaries without making the gateway a shared content database. A stale or
  unreachable instance must fail closed for affected interactions.

The owner decided that existing agreements and automations automatically resume
when the block is lifted, subject to all current consent, authority, membership,
pause, safety and expiry checks. Unblocking must not clear a separate pause,
reinstate revoked consent or replay work missed during the block. The block itself
must remain distinct from a pause or consent revocation.

No code in this document implements blocking.
