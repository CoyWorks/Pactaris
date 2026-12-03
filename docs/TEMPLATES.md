# Templates (#37)

Owner decisions, 3 December 2026: curated first-party templates only, free on every plan. Each template holds one kind of content. Automation rules are not part of templates. Every Dom may apply a habit template for a sub they may set habits for. A template database with own, shared and marketplace templates is later work (#172).

## What a template is

A template is a named, versioned list of ready-made items in one of three kinds:

| Kind | Applied as | Where it appears |
|---|---|---|
| Rules and protocols | Private library drafts (`documentCreate`, visibility `private`) | Library → Rules and protocols |
| Habits | For yourself: personal habit drafts (`routineCreate`). For a sub: assigned habits (`habitSave`), immediately paused (`habitState`) unless the Dom ticks *Start the habits now* | Routines → Habits, or Dynamic → People → Habits |
| Rewards and punishments | The person's own catalog items (`shopSave`), never in the shop (`listed: false`) | Dynamic → Rewards and punishments |

The curated content lives in `packages/templates/` (English in `en.ts`). It is user-style content that is copied into the dynamic, so it is written per message language; a later language adds its own file. Template names and texts are content, not UI messages; the screens around them use message keys.

## Applying

Dynamic → Templates (also in the add menu). The screen shows each template's summary and guidance, every item with its details, and the template version. The person unticks what they do not want, chooses who a habit template is for, and adds the rest.

- **Nothing is accepted or switched on for anyone.** Rules are private drafts until their author publishes them. A sub's habits are paused until the Dom starts them, or the Dom starts them explicitly in the same step. Personal habits stay drafts unless started explicitly. Rewards are not in the shop.
- **The existing commands do the work.** Each item goes through the same command, authorization, pause/block checks, plan limits and audit as when it is created by hand. A template grants no rights: a habit for a sub needs the `tasks` right over that sub, as always (HOUSEHOLD_AUTHORITY.md).
- **Partial failure and retries.** Items are created one after another. On an error (for example a plan limit) the screen stops, shows the error and keeps what was already added; *Try the rest again* continues with the remaining items. An uncertain request keeps its operation ID, so a retry never creates a second copy.
- **Plans.** Templates are free. Applied items count against the normal limits per item (HOUSEHOLD_PLANS.md); untick items to stay within them.

## Versions, provenance and rollback

- Each template has an `id` and an integer `version`, shown when applying. Changing a curated item means a new version; copies that were already applied never change.
- Applied items are independent records. They keep the template's name as their category, so their origin stays visible and editable; no link to the template is stored, and nothing about templates is in exports beyond the items themselves.
- **Undo** right after applying archives everything that template just added, with the normal archive commands (a sub's habits are archived, library drafts, routines and catalog items are archived). Archived items can be restored or deleted from their own section. After leaving the screen, items are managed one by one like any other.

## Validation

`tests/templates.test.ts` builds the create command for every item of every curated template (both habit targets) and runs it through the same input validators the gateway uses (`libraryInput`, `routineInput`, `authorityInput`). It also checks unique ids, sizes and that nothing is created public, listed or for the wrong person. A template that would fail those checks cannot be merged.

## Not in this version

- User-made, imported or shared templates (marketplace) and moderation for them.
- Automation rules, tasks and series in templates.
- Applying across several dynamics at once.
