# ADR 0002 — Guided, plain-language user experience

Date: 2026-12-01. Status: accepted.

## Decision

Design the whole app for people who may have no technical background. Prefer familiar language, visible outcomes and a guided path over exposing internal models or technical terms. Ask one clear question at a time, provide safe defaults, explain unfamiliar choices where they appear, and let people review the complete result before saving or activating it.

For automations, the user-facing model is:

1. **When should the app act?** Choose an event and, when relevant, the task, routine or habit it concerns.
2. **What should happen?** Choose an allowed outcome and fill in only the details needed for that outcome.
3. **Check the rule.** Show a plain-language sentence describing when it runs and what it does, explain relevant limits and safety behavior, and offer a preview when supported.

Use the familiar “If this happens, then do that” idea without exposing internal terms such as trigger, event, condition, action, identifier or payload. Advanced options may remain available, but must be clearly optional and explained in everyday language.

Apply the same approach to tasks, routines, settings, invitations, integrations and other app workflows. Keep consent, privacy, pause/stop, permissions and reversibility visible and understandable. Plain language must not hide material effects or weaken existing consent and authorization checks.

Integrations are advanced settings: use the names and terms used by each service, including Discord webhook and webhook URL, and explain where to find the required values. Selecting a configured destination in an automation should remain straightforward. Keep advanced connection settings accessible where needed.

## Consequences

- New workflows should be split into small, understandable choices with a review step before consequential changes.
- Existing technical domain terms may remain in code and documentation, but must not leak into user-facing text without a clear explanation.
- Automation creation and attached task/routine outcomes should present readable summaries and describe the actual behavior, limits and affected person.
- All visible copy continues to use translation keys and the existing localization catalog.
- This decision changes interaction design, not automation permissions, execution semantics or safety enforcement.

## First implementation slice

Guide standalone automation creation through event selection, outcome selection and a review step. Improve the attached task/routine condition editor with plain-language choices and an immediate explanation. Keep existing APIs, persisted data, limits and execution checks unchanged.

## Follow-up implementation slice

Apply the guided pattern to task, routine/check-in and integration creation. Show one group of choices at a time, summarize the task schedule or destination without exposing connection secrets, and keep editing existing items on its current path. This remains a staged rollout of the app-wide decision; other workflows should adopt it as they are improved.
