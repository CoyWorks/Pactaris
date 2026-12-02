# Project instructions

Build a public, mobile-first BDSM/SM/kink platform for consenting adults, Dom/sub/top/bottom/switch dynamics and play partners, with overlapping romantic relationships. The confirmed product name is Pactaris. Use Pactaris in product prose, code identifiers, deployment paths, services and Docker project names; do not use the historical internal placeholder.

## Current scope

- Instances may run across different LANs/providers. Follow docs/INSTANCE_MANAGER.md for the planned separate operator portal, minimal household inventory, authenticated cross-network connectivity and fenced migration; never expose Instance destinations to end users. Personal-first standalone relationships are later #71 scope.

- One logical public product on OCI behind CloudPanel, with a manager and self-contained operator-managed instances. Each instance owns hosting, PostgreSQL, private storage, workers and backups and hosts multiple isolated households.
- A household is a private dynamic space, not a family/residence model. Support pairs and groups, multiple simultaneous contextual roles and overlapping relations; no global Dom/sub enum or automatic all-to-all graph.
- A person can be Dom to A and sub/bottom to B. Technical RBAC, dynamic role, standing, billing sponsorship and platform authority are separate.
- Core M0 includes relationship graph #35, versioned entitlements #53 and instance/identity/placement contracts #55/#58.
- Accounts can join households on different instances. Verify subject/audience and current local membership; manager metadata must not become a shared tenant-content database.
- The current hosted direction supersedes the historical Community/Cloud and SQLite self-hosting plan. Do not introduce edition flags or SQLite portability as default scope.
- Read README.md, docs/ARCHITECTURE.md, docs/DOMAIN_MODEL.md, docs/PLANS.md, docs/INFRASTRUCTURE.md, docs/EXISTING_SITE.md and the target issue before implementation.
- Agreed direction: React/Vite, Node.js/TypeScript/Express, PostgreSQL/Drizzle and systemd. Record exact versions/provider integration in #1. Central identity must support Google, Apple and local verified email/password accounts via a maintained broker/service and OIDC (#6/#58).

## Consent and privacy

- Make participation explicit and reversible. Never autoaccept invitations or agreements.
- Consent model (owner decision, 20 November 2026; docs/HOUSEHOLD_AUTHORITY.md): a sub consents once per Dom link. Within it the Dom acts directly (tasks, points, punishments, breach records) without per-item acceptance; Pactaris does not take over people's responsibility for consent. Pause, stop, blocked activities and ending a link always win. A household can hold several Doms and subs. Each sub has exactly one primary Dom with all rights by default, who hands out separate rights (create tasks, approve tasks, points and punishments) to members ranked above the sub; rank alone grants nothing, and the primary role moves only when the new Dom and the sub accept (owner decision, 21 November 2026). Sub ranking is manual; visibility is owner-controlled.
- Every participant can pause, stop, revoke consent and leave. An administrator cannot override another person's withdrawal or personal pause.
- Separate global identity, household membership, permissions, standing and relationships.
- Enforce tenant/resource authorization in API reads/writes, jobs, files, search, notifications and exports. Household role names are not permissions.
- Personal-private data is not accessible merely because someone administers the household.
- Basic relationship diversity, multiple contextual roles, negotiation, limits, safewords, safety, privacy, MFA, personal export, leave and deletion are not paywalled.
- Paid tiers expand capacity and convenience. Proposed numerical quotas/prices require validation. Downgrade never deletes content, evicts members, overrides agreement or blocks safe exit.
- Local safety under valid sessions must not depend on a fresh manager call. Stop controls cannot succeed offline without server acknowledgement.
- No covert tracking, hidden monitoring, blackmail, forced participation or device punishment features.

## Development

- Task direction: follow docs/TASK_PLANNING.md and #17/#18/#20. A Dom with standing relationship-scoped task authority can assign planned/recurring tasks (with optional rewards) directly into the sub's task/to-do lists. Per-task acceptance is optional, not a universal prerequisite. Preserve explicit standing scope, contextual roles, privacy, safe withdrawal and idempotent scheduled/reward effects; never infer task authority from a global Dom label.

- Current feature priority: docs/EARLY_VERSION_BASICS.md supersedes the old six-block execution order. Deliver a useful owner-only household, dashboard/settings and basic unassigned/self-directed tasks before expanding relationships/emergency procedures. Setup/drafts must not require a second member or invented relationship; retain all applicable authorization/privacy/safety controls.

- Follow the efficient development and verification workflow in docs/DEVELOPMENT.md: targeted checks while editing, one full final verification for code changes, compact results, and repeat checks only when new evidence justifies them.
- Before installer/update/resume, Identity bootstrap, credentials, TLS/proxy or public-routing edits, read docs/FIRST_INSTALL_NOTES.md and preserve its regression requirements. It records the first operator-observed deployment; do not repeat destructive bootstrap or confuse tooling/runtime revisions.
- Propose a plan before large changes. Work in small buildable issues with clear acceptance criteria and dependencies.
- Inspect existing code before proposing a port. Distinguish verified behavior from schema fields, prototypes and historical claims.
- Keep domain services modular and deployment Docker-friendly. Avoid unnecessary services.
- Use transactions, unique operation keys and a durable outbox/worker for critical side effects.
- Test real tenant boundaries and safety races; re-check consent and authorization when jobs execute. Include pair/four-person/contextual switch fixtures, independent instance stores/audiences, manager outage and plan downgrade.
- Never commit secrets or real household data. Use English repository documentation and synthetic fixtures.
- Do not change or deploy the existing ChatGPT Site during planning. Review the cutover issue before migration/publication.

## Functional reference and translations

- Obedience is functional inspiration. Read docs/OBEDIENCE_BASELINE.md; implement its mapped core habits, catalog/redemption, chat/live sharing and progress charts in addition to existing scope, using original code/assets/text.
- English-only first release. From the first scaffold, no hardcoded human-language system text in UI, templates or feature/domain logic. Resolve semantic keys/shortcodes through English message catalogs (#44, docs/INTERNATIONALIZATION.md).
- Cover central login, server manager, instances, accessibility labels, errors, seeded system labels, emails, push, audit presentation and report headings. Use stable API codes and structured parameters; no concatenated sentences or inline English fallback literals.
- Keep message language, BCP 47 formatting locale and IANA timezone separate. New translations/locales are validated packs; Dutch is not part of the initial deliverable.
- Preserve user-authored content and custom labels. Technical constants/developer-only logs/docs are not UI translations; never surface raw technical errors.
- Add CI key/parameter/locale validation and visible-literal checks. Message and locale support is M0, not a later rewrite.

## Confirmed clean start, source rights and first delivery

- This is an empty new product: no legacy users/identities/household data/files are migrated. Existing Site is a reference, with source reuse only after third-party rights/provenance review.
- First working version includes minimal central/main/internal infrastructure and instance registration/status, plus install.sh/update.sh/status.sh from GitHub (#56, docs/INSTALL_UPDATE.md). Demonstrate a second pinned-version update preserving data. Advanced fleet orchestration remains later.
- Support private GitHub access using scoped read-only instance credentials, with pinned versions, staged releases, update lock, recovery checkpoints, migrations, health checks and truthful rollback limits. Preserve secrets/config/database/files/instance identity.
- Project-owned source is proprietary/all rights reserved under LICENSE.txt, not open source. No generic modification, redistribution, self-hosting or commercial rights are granted. Respect third-party licenses/applicable law/platform terms. The owner plans private visibility later; do not change visibility incidentally.

## Independent Identity and Instance deployment

- Identity and Instance are separately installable/updatable applications. Shared source/packages are allowed; no mandatory shared runtime/config/database/migrations/release lock or localhost dependency. An optional co-location installer composes separate installations.
- Default HTTPS app ingress: Identity 9443, every Instance 9444. Existing CloudPanel admin uses 8443. Ports/domains/bind/backend/TLS names are validated config, not feature-code constants.
- The example public origins are identity.coyworks.nl, instance1.coyworks.nl and instance2.coyworks.nl. Remote instance upstream DNS must resolve to its private host from the proxy, not back to public ingress. Verify backend TLS identity even on loopback.
- Proxy, Identity, manager and Instance may be placed on separate hosts/proxies. Preserve public origin/issuer where possible; issuer changes require controlled auth migration.
- Independent component updates check compatible contracts and do not restart/migrate the other app. Test co-located and split-host arrangements (#62).

## Public domain configuration

- All domains/subdomains and per-service public origins are validated config. coyworks.nl is the initial deployment domain; the owner confirmed purchase of pactaris.app as the product domain; all origins remain configurable and live cutover is explicit. Never embed these in application behavior or assume a common parent domain.
- Use central URL-building helpers, exact issuer/origin/callback trust and host-scoped cookies. Internal subject/household/instance IDs survive domain changes.
- A public-domain change is a rehearsed migration, not a transparent backend address swap: review identity/provider registrations, sessions, PWA/push origins, old invite/feed/email links, DNS/TLS/proxy settings and rollback. Update scripts preserve configured domains.

## Minimal-input installer and private Instance routing

- Follow docs/INSTALLER_EXPERIENCE.md and #56/#58/#62. The target normal installer asks only Identity/Instance/both and hostname; consume trusted fleet configuration/enrollment and central one-time external credentials rather than inventing access or silently weakening security. This workflow is not implemented by the current alpha.
- Browser users select authorized households at the configured canonical product origin. Instance endpoints are private infrastructure; public callbacks, API/file links and redirects must not expose them. Earlier direct-instance OIDC setup is transitional and needs an explicit migration. Design gateway sessions/delegation before implementation; every Instance retains local tenant authorization.

## Central login slice

- Read docs/LOGIN_GATEWAY.md and docs/LOGIN_ROLLOUT.md before authentication, gateway, migration, delegation or setup changes. Gateway owns the browser session; no browser cookies or IdP tokens are passed to Instances. Keep per-request signed instance/household/method/path/purpose validation, replay rejection and live local membership/RLS enforcement.
- Preserve separate non-owner runtime, schema-migration and read-only BYPASSRLS backup roles. Migration/backup credential files remain root-only and must never be copied into service-readable secrets.
- Before changing a SQL function, find its current body in docs/schema/instance.md and follow "Changing a SQL function" in docs/schema/README.md: wrap the current layer in a new migration; never edit or copy from an older migration.
- The old direct-Instance OIDC blueprint is a historical test setup. The new pactaris-gateway blueprint is for fresh central clients; never reimport either over a working client without reviewing issuer/slug/callback/secret preservation.



## Documentation discovery and usage

Before implementing any GitHub issue or changing code:

1. Always read `AGENTS.md` and `README.md`.
2. Inventory the available Markdown documentation,
   including files in `docs/` and relevant subdirectories.
3. Identify documentation relevant to the requested
   feature, affected components and dependencies.
4. Read all relevant documents before making changes.
   Do not rely only on filenames or summaries.
5. Follow established architecture, product requirements,
   security rules and development conventions.
6. Prefer newer, explicitly confirmed decisions over
   historical plans, while respecting higher-priority
   project instructions.
7. If documentation conflicts or is ambiguous, investigate
   the related code, issues and decision history.
   Do not silently invent requirements.
8. Update relevant documentation when implementing
   features, changing behavior or resolving outdated plans.
9. In every pull request, include:
   - Documentation consulted.
   - Summary of implementation.
   - Tests performed and results.
   - Documentation updated.
   - Remaining limitations or unresolved conflicts.
10. Do not read unrelated documentation unnecessarily.
    Select documents based on relevance to the task.

The repository and its current documented decisions are
the source of truth. Existing code must be inspected
before changing behavior.

Never weaken consent, privacy, authorization, tenant
isolation or safety requirements to satisfy a task.
