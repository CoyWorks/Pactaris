# Automation rules

Issue #39. Owner decisions of 28 November 2026; item-attached rules were added in migration `0078_attached_automations`. Code is in `apps/instance/web/automations.tsx`, `apps/instance/web/attached-automation.tsx` and `packages/auth/automation.ts`.

A rule says: **when** something happens (optionally a number of times within some days), **then** something follows. It is found under Dynamic → Automations.

## Creating a rule in the app

New standalone rules use a three-step guide: choose when the app should act and who the rule concerns, choose what should happen, then review a plain-language “If …, then …” sentence before saving. Less common event-count and daily-limit settings are under **More options**. Saving a new rule turns it on; supported standalone rules can be previewed against the last 14 days before saving.

Actions added while creating or editing a task, routine or habit remain in that item's form. Each completion or missed-result action now shows a plain-language summary, and count choices explain how they will be evaluated. This presentation does not alter the stored rule or its execution, permission, plan, pause or consent checks. The product-wide interaction decision is [ADR 0002](adr/0002-guided-user-experience.md).

## Who writes rules about whom

- **A Dom** who holds the points-and-punishments right over a sub writes rules about that sub.
- **Anyone** writes rules about themselves. Personal rules notify the writer or send a webhook for their own tasks.
- Nobody gives themselves points, rewards or punishments. That includes a Dom who is a sub to someone else: rights always go from one person to another (`authority_area` never holds for oneself, and `point_adjustments` refuses an issuer who is the recipient).
- An item creator can configure item outcomes in that item's create form. An item can have several actions for completion and, where supported, several actions for a missed occurrence. The item supplies its trigger and exact scope. These item-linked actions do not use the standalone automation allowance.
- **The sub sees every rule about them**: what it does, who set it, and its last runs. Nothing is hidden.
- Only the writer manages a rule. Attached rules can be edited, paused or archived from Automations. Editing cannot change the parent, subject or trigger branch; changes affect future events only.

## When

| Trigger | About | Can watch |
|---|---|---|
| `taskDone` | a Dom/sub task becomes done | any, one series, or one attached task |
| `taskLate` | a Dom/sub task's due time passed without it being handed in or done | any, one series, or one attached task |
| `habitReached`, `habitMissed` | a habit period the Dom set ends reached or missed | any, one habit, or attached to that habit |
| `breach` | a rule breach is recorded about the person | – |
| `ownTaskDone` | one of the person's own private tasks is done (personal rules only) | any, one own series, or one attached task |
| `routineDone` | the person records one of their routines (personal rules only) | any, one routine, or attached to that routine |

- A Dom cannot watch someone's private tasks or routines.
- *N times within D days*: 1–50 times within 1–30 days. The default is once.
- Counting starts when the rule is written, edited or resumed, and again after each time it fires.
- What happened while a rule was paused does not count.

## Then

- **Give points** or **take points** (1–10 000).
- **Give a punishment**: a title and description, optionally picked from the shop's punishments. It becomes a task, as for a punishment given by hand.
- **Send webhook**: a signed task/habit snapshot to the writer's own external destination, with an optional external reference.
- **Grant a reward**: a selected reward from the writer's catalogue, offered without deducting points.
- **Notify me**: a notice of kind `automation` to the writer. It has no content beyond the rule.
- **At most N times a day** (1–20), per rule.

## Outcomes configured with an item

The task editor separates actions for **When completed** and **When missed**. Each branch can contain multiple actions. A scheduled task's completion branch runs once when that occurrence reaches `done`; its missed branch runs once after that occurrence's due time passes without completion. A habit's missed branch runs once when its daily or weekly period closes with a missed result. A habit's existing goal and outcome fields remain the place to set its target count, normal reward/penalty points, punishment, streak milestone, and capped extra-completion points. For example, a minimum goal of 3 with an extra limit of 2 awards extra points for at most two completions beyond the goal.

Task reward points and catalog rewards remain their own task fields. Actions in the item-outcome editor are additional effects, so adding `Give points` there as well deliberately grants extra points. Personal tasks allow informational notices or opted-in webhooks; private routines still only notify their owner. Assigned task outcomes require the current task right for notices and the current outcomes right for points or punishments. A missed-task branch is available for assigned tasks and assigned habits, which have recorded due or period boundaries.

Each branch action is stored as an attached rule and processed through the same event worker as standalone rules. A matching occurrence is deduplicated, and each action has its own audit/run record. Existing safety, consent, right, blocked-activity, plan-pause and daily-limit checks still apply. A missed event does not mean a task was withdrawn or paused; those states do not earn a consequence.

## Count conditions and editing

Migration `0080_item_conditions` adds optional count conditions to attached actions. Earlier actions default to once per outcome. Configure them at creation, then edit each saved action in Dynamic → Automations. The subject and item scope stay fixed, versions prevent lost updates, and editing restarts event counting so queued older events do not acquire new effects. Subs see the configured condition in their read-only rule view. Pausing or archiving remains available.

| Condition | Evaluation |
|---|---|
| Once | One effect for the selected completion/missed branch |
| Less than (`<`) | One effect when the selected count is strictly below the threshold |
| More than (`>`) | One effect when the selected count is strictly above the threshold |
| Per count (`!`) | One effect for each selected count after the configured offset, up to the configurable cap |

Choose completed count, missing count (`max(0, goal - total)`) or extra count (`max(0, total - goal)`). A habit uses its closed daily/weekly period; its total and goal are captured with the result, so later goal edits cannot reinterpret a queued outcome. A single task occurrence has goal 1, completed count 1 for done and 0 for late. These conditions do not count multiple separate task occurrences as one habit period. The selected reached/missed branch still gates each action: configure both branches if an action should apply regardless of whether the habit goal was reached.

Examples: reached → extra count → per count → cap 2 grants up to two bonus effects; missed → missing count → per count debits once per missing completion; missed → completed count < 1 gives one specific punishment. The cap is configurable from 1 to 20 and is unrelated to plan capacity. Normal task reward fields and habit reward/penalty/milestone fields still apply independently. Avoid configuring the same reward in both places unless the additional effect is intended.

Repeated effects share one transaction and one run receipt. A failure rolls back all effects; retries cannot double-apply them. The per-rule rolling daily maximum counts individual effects, not receipts; an action exceeding the remaining allowance is skipped entirely. Each points adjustment stays within 1–10,000 points; the displayed run total can be up to 200,000. A specific punishment creates one task per effect. Conditions are evaluated at completion/deadline/period closure, not as live reversible rewards on each increment. Automatic reversal of already executed consequences is not supported; use the existing ledger/task correction controls.

The release manifest now registers previously omitted migrations 0078 and 0079 before 0080, and grants the runtime the checked attachment command. Updating from 0077 applies all three in order. Earlier migration files and checksums remain unchanged. This fixes the former create-form/backend mismatch; there is no data rewrite of user-authored rules.

## Catalogue rewards and punishments

The action picker offers **Grant a reward** to members holding outcomes authority over the subject. Select one of your own current reward catalogue items. The Instance verifies its household, creator, current version and kind, then saves the title and description as a fixed snapshot. The recipient sees the saved terms, but does not receive the private source catalogue reference. Later edits to the catalogue do not rewrite saved rules or earned rewards. Saving the rule again requires choosing a current catalogue version; an archived or plan-frozen source suppresses future reward grants.

A matching event earns a zero-cost reward, recorded as `requested` in the existing Rewards list. The issuer can mark it fulfilled later; either party may cancel before fulfilment. No points are reserved or deducted, and rewards can be earned while points are disabled. Each earned reward uses the existing agreement/activity guard, an audited automation run, a catalogue receipt/outbox record and an in-app notice. Count multipliers create distinct earned rewards in the same atomic transaction.

**Give a punishment** now offers the creator's punishment list during item creation as well as later editing. Choosing one copies its title and description; these remain editable and are saved with the action. Execution creates an ordinary assigned punishment task through the existing authority guard. Selecting a catalogue entry does not grant extra permissions. Personal actions cannot grant points, rewards or punishments; the editor explains why these actions are unavailable.

Migration `0081_automation_catalog` adds the reward action and composite catalogue-version reference. Standalone rules and item-linked outcomes share the same execution, count, safety and daily-limit handling. Webhook delivery uses the versioned JSON contract in [WEBHOOKS.md](WEBHOOKS.md).

## Webhooks

**Send webhook** exports a versioned task/habit snapshot, including an optional external automation reference. It is available for tasks and assigned habits; private reflections and breach contents are excluded. Destinations are created in Settings → Integrations, with Standard JSON, Discord, Telegram and Signal bridge types, and bound to one owner and an active relationship (or personal tasks). Legacy operator-configured JSON destinations remain supported. No approval from the other people involved is needed (owner decision, 2 December 2026); proof photos and videos, agreements, limits and play sessions are never sent. Delivery is queued atomically, signed, retried with a stable ID, and shown separately from automation enqueueing in the app. See [WEBHOOKS.md](WEBHOOKS.md) for payload fields, receiver verification, configuration, retention and rollout.

## Safety, checked on every run

The worker skips the run and records why when any of these hold:
- the dynamic is stopped;
- either person is paused or has left, or the relationship that carries the Dom right is paused or ended (`paused`; migration 0088, `authority_held`);
- the Dom no longer holds the right (`noRight`);
- points are off for the dynamic (`pointsOff`);
- the sub blocked that kind of outcome (`blocked`): rewards for *give points*, consequences for *take points* and punishments;
- the daily limit is reached (`dailyLimit`);
- the rule is above the writer's plan limit (`plan`).

Further rules:
- A rule never accepts an agreement or invitation, and never clears a pause.
- Actions do not create events, so one rule never sets off another.
- Actions execute predefined application behavior. The webhook action performs a guarded outbound HTTPS request; see WEBHOOKS.md.
- A punishment task that a rule creates is an ordinary task. When it is done later, that is a normal event.

## Dry run

*Try on the last 14 days* replays the recorded events of the last 14 days with the rule's fields, including the daily limit, and says how often it would have fired. Nothing changes. Events are recorded from this release on, so the dry run cannot look back before it.

## Plans

- Item-linked outcomes configured while creating a private task, shared task, task series, routine or assigned habit belong to that item and do not count against the standalone allowance. They are saved in the same transaction as their item. A task can carry multiple completion and missed actions; the latter are available where the item has a due or period outcome.
- Standalone active rules count per writer: Free 5, level 1 10, level 2 50 (`packages/auth/plans.ts`). Only standalone rules are paused above that limit; attached rules remain active, subject to the same safety, consent, permission and daily-run checks.
- Creating or resuming a standalone rule beyond the limit is refused with `workspace_capacity`.
- After a downgrade nothing is deleted or paused in the database. Only the writer's oldest active rules up to the limit run; the others show *Paused by the plan* and skip with `plan`.
- If an older entitlement snapshot omits the automation key or carries the previous Free value of 2, the instance derives the current allowance from the snapshot's task limit (Free 5, level 1 10, level 2 50).

## How it works

- **Events.** Database triggers record each event in `automation_events`, in the same transaction as the change:
  - Dom/sub task done (`partner_tasks`);
  - own task done (`tasks`);
  - habit result (`authority_habit_results`);
  - breach (`exchanges`);
  - routine progress (`progress_events`).

  The worker's `automation_scan_late` adds `taskLate` for due times in the last two days, only where a `taskLate` rule exists. A unique `dedupe` key per household keeps each event single.
- **Worker** (`run_automation`, from `apps/instance/worker.ts`):
  - It processes pending events in order under the dynamic's lock.
  - Each rule and event pair is recorded once in `automation_runs` (primary key), so a retry or restart never repeats an action.
  - Silent `counted` rows and events older than 31 days are pruned.
- **Workspace actions:** `automationList`, `automationSave` (`ruleId:null` creates; the operation ID becomes the rule ID), `automationState` and `automationPreview`.
- **Attached creation:** item creation calls `automation_attach` in the same transaction; the database derives the parent, owner, subject, item title and exact resource scope.
- **Audit:** `workspace.automationSave`, `workspace.automationState` and `automation.applied`.
- **Export and deletion:**
  - Section `automationRules` of the personal export lists the rules the person wrote, with their last 100 runs.
  - Account deletion removes rules the person wrote, rules about them, and events about them.

## Not in this version

- Thresholds on the points balance.
- Rules on purchases.
- Inbound API tokens and broader integrations: #43.

## Reward notices

When a rule grants a catalogue reward, the person receiving it gets a `reward` notice from the Dom who set the rule (migration `0089_reward_notice`). The earlier `automation` notice to that person could never be seen; such notices are no longer stored.
