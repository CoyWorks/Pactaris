# Automation rules

Issue #39. Owner decisions of 28 November 2026; item-attached rules were added in migration `0078_attached_automations`. Code is in `apps/instance/web/automations.tsx`, `apps/instance/web/attached-automation.tsx` and `packages/auth/automation.ts`.

A rule says: **when** something happens (optionally a number of times within some days), **then** something follows. It is found under Dynamic → Automations.

## Who writes rules about whom

- **A Dom** who holds the points-and-punishments right over a sub writes rules about that sub.
- **Anyone** writes rules about themselves. A personal rule only notifies the writer.
- Nobody gives themselves points, rewards or punishments. That includes a Dom who is a sub to someone else: rights always go from one person to another (`authority_area` never holds for oneself, and `point_adjustments` refuses an issuer who is the recipient).
- An item creator can configure item outcomes in that item's create form. An item can have several actions for completion and, where supported, several actions for a missed occurrence. The item supplies its trigger and exact scope. These item-linked actions do not use the standalone automation allowance.
- **The sub sees every rule about them**: what it does, who set it, and its last runs. Nothing is hidden.
- Only the writer manages a rule. Attached rules can be paused or archived from Automations; their trigger and action are set with the item.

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
- **Notify me**: a notice of kind `automation` to the writer. It has no content beyond the rule.
- **At most N times a day** (1–20), per rule.

## Outcomes configured with an item

The task editor separates actions for **When completed** and **When missed**. Each branch can contain multiple actions. A scheduled task's completion branch runs once when that occurrence reaches `done`; its missed branch runs once after that occurrence's due time passes without completion. A habit's missed branch runs once when its daily or weekly period closes with a missed result. A habit's existing goal and outcome fields remain the place to set its target count, normal reward/penalty points, punishment, streak milestone, and capped extra-completion points. For example, a minimum goal of 3 with an extra limit of 2 awards extra points for at most two completions beyond the goal.

Task reward points and catalog rewards remain their own task fields. Actions in the item-outcome editor are additional effects, so adding `Give points` there as well deliberately grants extra points. Personal tasks and routines only allow informational notices to their owner. Assigned task outcomes require the current task right for notices and the current outcomes right for points or punishments. A missed-task branch is available for assigned tasks and assigned habits, which have recorded due or period boundaries.

Each branch action is stored as an attached rule and processed through the same event worker as standalone rules. A matching occurrence is deduplicated, and each action has its own audit/run record. Existing safety, consent, right, blocked-activity, plan-pause and daily-limit checks still apply. A missed event does not mean a task was withdrawn or paused; those states do not earn a consequence.

## Safety, checked on every run

The worker skips the run and records why when any of these hold:
- the dynamic is stopped;
- either person is paused or has left (`paused`);
- the Dom no longer holds the right (`noRight`);
- points are off for the dynamic (`pointsOff`);
- the sub blocked that kind of outcome (`blocked`): rewards for *give points*, consequences for *take points* and punishments;
- the daily limit is reached (`dailyLimit`);
- the rule is above the writer's plan limit (`plan`).

Further rules:
- A rule never accepts an agreement or invitation, and never clears a pause.
- Actions do not create events, so one rule never sets off another.
- There is no code, no external call and no device control.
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
- Rewards from the catalog as an action.
- Rules on purchases.
- Webhooks: #43, planned as a further action.
