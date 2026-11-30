# Obedience-inspired baseline

Functional reference checked 16 November 2026 using public first-party descriptions. This is a mapping of advertised features, not a tested account audit or a promise of exact screen-by-screen equivalence. Implement original code, layout and wording.

| Reference capability | Project work |
| --- | --- |
| Daily/weekly habits and progress | #63; separate from one-off tasks #17 |
| Minimum/maximum count goals, custom one-off due dates and per-habit timezone | #63, #17, #18 |
| Reward/consequence catalogs, points spending and manual/automatic outcomes | #20, #64; advanced automation remains #39 |
| Per-item completion and missed outcomes; count caps on extra habit completion | Attached item outcomes, with habit goals and `extraLimit` |
| Rules and organization categories | #16, #27, #63, #64 |
| Multiple partners and contextual switch use | Core relationship model #35 with consent #10 and visibility #9 |
| Timely partner updates | #65 plus authorized task/progress/reward events |
| Partner chat | #65; explicitly listed in developer's App Store description |
| Habit statistics/graphs | #41 promoted to M1; basic views free, advanced analysis can expand later |
| Reminders | #18, #22, #23 |
| Color themes | Accessible default theme plus later convenience #45 |
| Notes and ideas | #66 as a project requirement; mentions on homepage are testimonials, not independently verified feature documentation |

Sources:

- [Developer Google Play listing](https://play.google.com/store/apps/details?id=com.obedience&hl=en): habit, point/outcome, live sharing, chart, reminder and theme overview.
- [Official FAQ](https://obedienceapp.com/faq): count targets, one-off scheduling, multiple partners, switches, timezone and category behavior.
- [Developer App Store listing](https://apps.apple.com/us/app/obedience-bdsm-habit-tracker/id1484629691): rules and chat among advertised features.
- [Official homepage](https://obedienceapp.com/): testimonials and references to companion products; do not treat customer wishes as verified native functionality.

The FAQ explains multi-partner and switch support; the project extends this into explicit many-participant dynamic spaces with independent technical rights. Basic progress charts belong in the core. Automatic outcomes require explicit prior configuration, current consent and pause guards; disabling them is always possible and withdrawal never earns a consequence.

The official [API documentation](https://github.com/Obedience-App/obedience-api) and [FAQ](https://obedienceapp.com/faq), rechecked 30 November 2026, describe less-than, greater-than and per-count action conditions. Attached actions support these comparisons, count offsets and configurable caps, using original UI and code. The project evaluates habit conditions on the closed period and task conditions per occurrence, preserving its approval, pause and worker model. It does not claim Obedience's live incremental/reversal behavior or identical screens. See [AUTOMATION.md](AUTOMATION.md) for exact count semantics and correction limits.

Embrace is a separate companion journal product. Do not claim its full journaling feature set is native Obedience parity. Basic notes (#66) are distinct from optional richer journaling (#46). Free/paid capacities must account for habits, catalog entries and basic communication while preserving the usable free dynamic.

Use this mapping in the pilot checklist (#34). Verify each core flow through the actual app; a present schema or a UI mockup is not completion.
