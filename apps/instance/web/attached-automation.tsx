import React, {useEffect} from 'react';
import {createTranslator, type MessageKey} from '../../../packages/i18n/index.js';
import {
  defaultItemCondition,
  type AttachedAutomationAction,
  type AttachedAutomationConfig,
  type AutomationAction,
  type AutomationTrigger,
} from '../../../packages/auth/automation.js';
import {WebhookPicker} from './webhooks.js';
import {ItemConditionEditor} from './item-condition.js';
import {AutomationOutcomePicker} from './shop.js';
import {WholeNumber} from './whole-number.js';

const actionKey: Record<AutomationAction, MessageKey> = {
  pointsAdd: 'automation.action.pointsAdd',
  pointsTake: 'automation.action.pointsTake',
  punishment: 'automation.action.punishment',
  reward: 'automation.action.reward',
  webhook: 'automation.action.webhook',
  notice: 'automation.action.notice',
};
const blank = (action: AutomationAction): AttachedAutomationAction => ({
  action,
  points: action === 'pointsAdd' || action === 'pointsTake' ? 5 : null,
  title: action === 'punishment' || action === 'reward' ? '' : null,
  description: '',
  ...(action === 'webhook' ? {webhookId: '', webhookReference: ''} : {}),
});

/** Task-linked outcomes, configured with the item and applied once for each matching occurrence. */
export function AttachedAutomationEditor({
  householdId,
  csrfToken,
  language,
  disabled,
  value,
  triggers,
  actions,
  completedActions,
  missedActions,
  onChange,
}: {
  householdId?: string;
  csrfToken?: string;
  language: string;
  disabled: boolean;
  value: AttachedAutomationConfig | null;
  triggers: readonly AutomationTrigger[];
  actions: readonly AutomationAction[];
  completedActions?: readonly AutomationAction[];
  missedActions?: readonly AutomationAction[];
  onChange: (value: AttachedAutomationConfig | null) => void;
}) {
  const t = createTranslator(language),
    config = value ?? {completed: [], missed: []};
  const personalRoutine =
    triggers.length === 1 && triggers[0] === 'routineDone' && actions.length === 1 && actions[0] === 'notice';
  const personalTask = triggers.length === 1 && triggers[0] === 'ownTaskDone';
  const showMissed = triggers.includes('taskLate') || triggers.includes('habitMissed');
  useEffect(() => {
    if (!showMissed && config.missed.length)
      onChange(config.completed.length ? {completed: config.completed, missed: []} : null);
  }, [showMissed, value, onChange]); // eslint-disable-line react-hooks/exhaustive-deps -- reacts only to the trigger list and the current value
  const change = (branch: 'completed' | 'missed', next: AttachedAutomationAction[]) => {
    const completed = branch === 'completed' ? next : config.completed,
      missed = branch === 'missed' ? next : config.missed;
    onChange(completed.length || missed.length ? {completed, missed} : null);
  };
  const group = (branch: 'completed' | 'missed') => {
    const list = config[branch],
      options = branch === 'completed' ? (completedActions ?? actions) : (missedActions ?? actions);
    const whenKey: MessageKey =
      branch === 'missed'
        ? triggers.includes('habitMissed')
          ? 'automation.trigger.habitMissed'
          : 'automation.trigger.taskLate'
        : triggers.includes('habitReached')
          ? 'automation.trigger.habitReached'
          : triggers.includes('ownTaskDone')
            ? 'automation.trigger.ownTaskDone'
            : triggers.includes('routineDone')
              ? 'automation.trigger.routineDone'
              : 'automation.trigger.taskDone';
    return (
      <section className="attached-outcome">
        <h4>{t(branch === 'completed' ? 'automation.attachComplete' : 'automation.attachMissed')}</h4>
        {list.map((item, index) => (
          <div className="attached-outcome-row" key={`${branch}-${index}`}>
            <label>
              {t('automation.then')}
              <select
                disabled={disabled || !actions.length}
                value={item.action}
                onChange={e => {
                  const next = [...list];
                  next[index] = blank(e.target.value as AutomationAction);
                  change(branch, next);
                }}
              >
                {options.map(action => (
                  <option key={action} value={action}>
                    {t(actionKey[action])}
                  </option>
                ))}
              </select>
            </label>
            {item.action === 'webhook' && householdId && csrfToken && (
              <>
                <WebhookPicker
                  householdId={householdId}
                  csrfToken={csrfToken}
                  language={language}
                  disabled={disabled}
                  value={item.webhookId}
                  onChange={webhookId => {
                    const next = [...list];
                    next[index] = {...item, webhookId};
                    change(branch, next);
                  }}
                />
                <label>
                  {t('webhook.reference')}
                  <input
                    maxLength={120}
                    disabled={disabled}
                    value={item.webhookReference ?? ''}
                    onChange={e => {
                      const next = [...list];
                      next[index] = {...item, webhookReference: e.target.value};
                      change(branch, next);
                    }}
                  />
                </label>
              </>
            )}
            {(item.action === 'pointsAdd' || item.action === 'pointsTake') && (
              <label>
                {t('authority.amount')}
                <WholeNumber
                  min={1}
                  max={10000}
                  disabled={disabled}
                  value={item.points ?? 5}
                  onChange={n => {
                    const next = [...list];
                    next[index] = {...item, points: n};
                    change(branch, next);
                  }}
                />
              </label>
            )}
            {householdId && (item.action === 'punishment' || item.action === 'reward') && (
              <AutomationOutcomePicker
                householdId={householdId}
                language={language}
                kind={item.action === 'reward' ? 'reward' : 'consequence'}
                selection={item.catalogSelection}
                disabled={disabled}
                onPick={picked => {
                  const next = [...list];
                  next[index] = {
                    ...item,
                    title: picked.title,
                    description: picked.description,
                    ...(item.action === 'reward'
                      ? {catalogSelection: {itemId: picked.itemId, version: picked.version}}
                      : {}),
                  };
                  change(branch, next);
                }}
              />
            )}
            {item.action === 'reward' && <p>{item.title || t('automation.rewardChoose')}</p>}
            {item.action === 'punishment' && (
              <>
                <label>
                  {t('library.title')}
                  <input
                    required
                    maxLength={120}
                    disabled={disabled}
                    value={item.title ?? ''}
                    onChange={e => {
                      const next = [...list];
                      next[index] = {...item, title: e.target.value};
                      change(branch, next);
                    }}
                  />
                </label>
                <label>
                  {t('library.body')}
                  <textarea
                    maxLength={500}
                    disabled={disabled}
                    value={item.description}
                    onChange={e => {
                      const next = [...list];
                      next[index] = {...item, description: e.target.value};
                      change(branch, next);
                    }}
                  />
                </label>
              </>
            )}
            <ItemConditionEditor
              language={language}
              disabled={disabled}
              value={item.condition}
              onChange={condition => {
                const next = [...list];
                next[index] = {...item, condition};
                change(branch, next);
              }}
            />
            {(() => {
              const condition = item.condition ?? defaultItemCondition,
                basis =
                  condition.operator === '!'
                    ? t(
                        condition.basis === 'total'
                          ? 'automation.conditionEach.total'
                          : condition.basis === 'missing'
                            ? 'automation.conditionEach.missing'
                            : 'automation.conditionEach.extra',
                      )
                    : t(
                        condition.basis === 'total'
                          ? 'automation.conditionBasis.total'
                          : condition.basis === 'missing'
                            ? 'automation.conditionBasis.missing'
                            : 'automation.conditionBasis.extra',
                      );
              const then =
                item.action === 'pointsAdd'
                  ? t('automation.givePoints', {count: item.points ?? 5})
                  : item.action === 'pointsTake'
                    ? t('automation.takePoints', {count: item.points ?? 5})
                    : item.action === 'punishment'
                      ? t('automation.punishmentNamed', {title: item.title ?? t('library.title')})
                      : item.action === 'reward'
                        ? t('automation.rewardNamed', {title: item.title ?? t('automation.rewardChoose')})
                        : t(actionKey[item.action]);
              const key =
                condition.operator === 'always'
                  ? 'automation.attachedSummary.always'
                  : condition.operator === '<'
                    ? 'automation.attachedSummary.less'
                    : condition.operator === '>'
                      ? 'automation.attachedSummary.more'
                      : condition.count === 0
                        ? 'automation.attachedSummary.eachFromStart'
                        : 'automation.attachedSummary.each';
              return (
                <p className="muted" role="status">
                  {t(key, {when: t(whenKey), then, basis, count: condition.count, limit: condition.limit})}
                </p>
              );
            })()}
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() =>
                change(
                  branch,
                  list.filter((_, i) => i !== index),
                )
              }
            >
              {t('automation.attachRemove')}
            </button>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          disabled={disabled || !options.length || list.length >= 10}
          onClick={() => change(branch, [...list, blank(options[0] ?? 'notice')])}
        >
          {t('automation.attachAddOutcome')}
        </button>
      </section>
    );
  };
  return (
    <fieldset className="bare attached-automation" disabled={disabled}>
      <h3>
        {t(
          personalRoutine
            ? 'automation.routineNotifications'
            : personalTask
              ? 'automation.personalTaskActions'
              : 'automation.itemOutcomes',
        )}
      </h3>
      <p className="muted">
        {t(
          personalRoutine
            ? 'automation.routineNotificationsHelp'
            : personalTask
              ? 'automation.personalTaskActionsHelp'
              : 'automation.attachHelp',
        )}
      </p>
      {!personalRoutine && !personalTask && <p className="muted">{t('automation.itemOutcomesHelp')}</p>}
      {!personalRoutine && !personalTask && actions.length === 1 && actions[0] === 'notice' && (
        <p className="muted">{t('automation.personalOnly')}</p>
      )}
      {group('completed')}
      {showMissed && group('missed')}
    </fieldset>
  );
}
