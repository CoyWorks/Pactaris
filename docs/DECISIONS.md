# Decisions and remaining implementation choices

Updated 1 December 2026. Current user decisions override earlier planning alternatives.

## Confirmed

| Topic | Decision |
| --- | --- |
| Product | Public consenting-adult BDSM/SM/kink platform; Obedience as functional inspiration, original implementation |
| Domain | Multiple contextual roles/relationships; technical rights separate from dynamic roles |
| Runtime | React/Vite; Node.js/TypeScript/Express; PostgreSQL/Drizzle; systemd |
| Hosting | Initial co-location behind CloudPanel, with independently deployable Identity/Instance and separate data boundaries; remote instances over private LAN |
| Identity methods | Google + Apple + local verified email/password account creation, through a maintained central identity service exposing OIDC |
| Legacy data | None: empty new product; prior Site only a reference |
| First slice | Login, dynamic/invites, contextual relationships, consent/pause and task lifecycle, with export/leave |
| First-slice infrastructure | Service/data boundaries, minimum instance registration/status and GitHub install/update/status tooling; preserving second-version update |
| Updates | Approved pinned GitHub version/commit; staged checks/migrations/health and recovery; private-repo read access supported |
| Source rights | Proprietary/all rights reserved, LICENSE.txt; no open-source grant |
| Repo visibility | Public for now; owner intends private later; no automatic visibility change |
| Localization | English-only initially, mandatory key catalogs and independent locale/timezone from M0 |
| Changes | Approximately 60-second visible-app checks plus opt-in Web Push; no permanent-socket requirement |
| Plans | Free/paid entitlement architecture in core; prices/exact capacities not finalized |
| User experience | Guide people through app workflows in plain language, one decision at a time; explain the result before saving. See [ADR 0002](adr/0002-guided-user-experience.md). |
| Dom reads limits | Every Dom with a right over a person reads their safeword, hard/soft limits, aftercare and blocked activities, read-only. Visible by default; the person hides fields per choice (owner, 2 December 2026). See [CONSENT_SAFETY.md](CONSENT_SAFETY.md). |
| Webhook notifications | Everyone sets up their own notifications and destinations; no approval from the other people involved is needed (owner, 2 December 2026). Proof photos/videos, agreements, limits and play sessions are never sent. See [WEBHOOKS.md](WEBHOOKS.md). |
| Templates | Curated first-party templates only, free on every plan; a later template marketplace is separate work. Each template holds one kind: rules and protocols, habits, or rewards and punishments; automation rules are not in templates. Every Dom may apply a habit template for a sub they may set habits for (owner, 3 December 2026). See [TEMPLATES.md](TEMPLATES.md). |
| Dynamic icon | Owners and administrators choose an icon for the dynamic in Settings: one of the curated symbols on one of the curated colours, or the first letter of the name. No uploads (owner, 3 December 2026). The lists live in `packages/auth/household-icon.ts`; migration `0092_household_icon` stores the choice. |

## To resolve during implementation

| Choice | Scope / issue |
| --- | --- |
| Identity product | Authentik 2026.8.5 is deployed for the alpha; complete real local/social/recovery/MFA acceptance remains #6/#58 |
| Provider setup | Google OAuth client, Apple developer/App ID/Services ID/keys/return URLs/relay-email setup; test real integrations |
| Domains and servers | Central and instance origins, actual host CPU/RAM/disk, private addresses and allowed proxy sources; #1/#28 |
| Update trust/access | Version policy, artifact verification, instance read-only deploy credentials and source-private transition; #56 |
| Safety semantics | Individual/relationship/household scope, explicit resume and queued-work disposition; #11 |
| Storage/email | Private storage backend, sender/provider, size limits and retention; #21/#24 |
| Recovery/operations | RPO/RTO, backup key custody, restore rehearsal, source/proxy/identity outages; #29/#31 |
| Public launch | Adult-service policy, retention/data requests, support/reporting, pilot gates; #32/#34 |
| Commercial release | Sponsor scope/transfer, exact quotas/prices, provider suitability and graceful downgrade; #42/#54/#61 |
| Provenance | Existing-source and dependency rights/notices; proprietary notice does not replace third-party licenses; #50 |

Read [DOMAIN_MODEL.md](DOMAIN_MODEL.md), [INTERNATIONALIZATION.md](INTERNATIONALIZATION.md), [PLANS.md](PLANS.md), [INFRASTRUCTURE.md](INFRASTRUCTURE.md) and [INSTALL_UPDATE.md](INSTALL_UPDATE.md). Safety, privacy, basic MFA, personal export, stop/leave/delete are not subscription upsells.

## Explicit deployment contract

Identity and Instance are separately installable/updatable applications, not one central bundle. CloudPanel/proxy, Identity, manager and Instance may be hosted separately later without code changes. Defaults: CloudPanel administration 8443 (existing), Identity HTTPS 9443, every Instance HTTPS 9444. Ports, listen address, public origin and backend/TLS identity are configuration. Remote instance2 upstream resolution must use the private backend, not public proxy IP. See [INFRASTRUCTURE.md](INFRASTRUCTURE.md) for the user's example map and verification requirements. These are planning defaults, not configured services.

## Domain decision

All domains/subdomains and per-service origins are configurable. The current deployment starts on coyworks.nl. The owner confirmed purchase of pactaris.app as the product domain. Keep origins configurable; registration and live migration are separate deployment operations. No code assumes a fixed suffix or shared parent domain. Public-origin/issuer migration, unlike backend relocation, requires a tested identity/session/PWA/push/link cutover plan; see docs/INFRASTRUCTURE.md and #58/#62. No live domain/DNS changes are performed during planning.

## Minimal-input installation and public household entry

The desired fresh installer asks only which components (Identity, Instance or both) and the hostname in the normal trusted/provisioned-fleet path. Runtime/database/TLS/OIDC/proxy provisioning, secrets, enrollment, renewal and recovery should be automated. External provider/DNS/SMTP credentials are one-time central provisioning prerequisites, not recurring per-Instance prompts.

Users remain on one configured public Pactaris origin and choose authorized households, never Instance hostnames. A private gateway/placement and session-delegation contract replaces the earlier browser redirects to public Instance origins. Existing direct-instance callbacks are a technical alpha setup, to be migrated explicitly rather than changed by an update. See [INSTALLER_EXPERIENCE.md](INSTALLER_EXPERIENCE.md), #56/#58/#62.
