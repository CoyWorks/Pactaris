import React, {useEffect, useState} from 'react';
import {createTranslator, type MessageKey} from '../../../packages/i18n/index.js';
import {limitFields, type LimitField, type LimitsView} from '../../../packages/auth/dom-limits.js';
import type {Activity} from '../../../packages/auth/consent.js';
import {Layer} from './navigation.js';

// A Dom reads their sub's limits, read-only; the sub chooses per field what their Doms see
// (owner decision, 2 December 2026; docs/CONSENT_SAFETY.md).
type Session = {csrfToken: string};
const fieldKeys: Record<LimitField, MessageKey> = {
  signal: 'consent.signal',
  hard: 'consent.hard',
  soft: 'consent.soft',
  aftercare: 'consent.aftercare',
  blockedActivities: 'domLimits.blocked',
};
const activityKeys: Record<Activity, MessageKey> = {
  task: 'consent.activity.task',
  protocol: 'consent.activity.protocol',
  reward: 'consent.activity.reward',
  consequence: 'consent.activity.consequence',
  session: 'consent.activity.session',
  reminder: 'consent.activity.reminder',
};

async function send(
  householdId: string,
  session: Session,
  action: 'limitsView' | 'limitsSharing',
  body: Record<string, unknown>,
): Promise<LimitsView | undefined> {
  try {
    const r = await fetch('/api/households/' + householdId + '/workspace/' + action, {
      method: 'POST',
      cache: 'no-store',
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken},
      body: JSON.stringify({operationId: crypto.randomUUID(), ...body}),
    });
    if (!r.ok) return undefined;
    return ((await r.json()) as {limitsView: LimitsView}).limitsView;
  } catch {
    return undefined;
  }
}

/** For a Dom: the sub's limits as the sub shares them. Read-only. */
export function SubLimits({
  householdId,
  session,
  language,
  subjectId,
  name,
  onClose,
}: {
  householdId: string;
  session: Session;
  language: string;
  subjectId: string;
  name: string;
  onClose: () => void;
}) {
  const t = createTranslator(language),
    [view, setView] = useState<LimitsView>(),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void send(householdId, session, 'limitsView', {subjectId}).then(v => {
      if (!live) return;
      if (v) setView(v);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [householdId, subjectId]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  const fields = view && !view.self ? view.fields : undefined;
  return (
    <Layer
      title={t('domLimits.title', {name: name || t('partner.unnamed')})}
      backLabel={t('nav.back')}
      onClose={onClose}
    >
      <p className="muted">{t('domLimits.readOnly')}</p>
      {failed && <p role="alert">{t('errors.unavailable')}</p>}
      {fields && (
        <dl className="limits-view">
          {limitFields.map(field => (
            <React.Fragment key={field}>
              <dt>{t(fieldKeys[field])}</dt>
              <dd>
                {view!.hidden.includes(field) ? (
                  <span className="muted">{t('domLimits.hidden')}</span>
                ) : field === 'blockedActivities' ? (
                  fields.blockedActivities?.length ? (
                    fields.blockedActivities.map(a => t(activityKeys[a])).join(t('catalog.separator'))
                  ) : (
                    <span className="muted">{t('domLimits.none')}</span>
                  )
                ) : fields[field] ? (
                  <span className="note-text">{fields[field]}</span>
                ) : (
                  <span className="muted">{t('domLimits.empty')}</span>
                )}
              </dd>
            </React.Fragment>
          ))}
        </dl>
      )}
    </Layer>
  );
}

/** For the person themselves: which of their limits their Doms may read, and who those Doms are. */
export function LimitsSharing({
  householdId,
  session,
  language,
}: {
  householdId: string;
  session: Session;
  language: string;
}) {
  const t = createTranslator(language),
    [view, setView] = useState<LimitsView>(),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void send(householdId, session, 'limitsView', {subjectId: null}).then(v => {
      if (!live) return;
      if (v) setView(v);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [householdId]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  async function toggle(field: LimitField, visible: boolean) {
    if (!view || busy) return;
    setBusy(true);
    setFailed(false);
    const hidden = visible ? view.hidden.filter(f => f !== field) : [...view.hidden, field];
    const next = await send(householdId, session, 'limitsSharing', {hidden});
    setBusy(false);
    if (next) setView(next);
    else setFailed(true);
  }
  if (!view || !view.self) return failed ? <p role="alert">{t('errors.unavailable')}</p> : null;
  return (
    <fieldset className="limits-sharing">
      <legend>{t('domLimits.sharingTitle')}</legend>
      <p className="muted">
        {view.readers.length
          ? t('domLimits.readers', {
              names: view.readers.map(r => r.name || t('partner.unnamed')).join(t('catalog.separator')),
            })
          : t('domLimits.noReaders')}
      </p>
      {limitFields.map(field => (
        <label key={field}>
          <input
            type="checkbox"
            disabled={busy}
            checked={!view.hidden.includes(field)}
            onChange={e => {
              void toggle(field, e.target.checked);
            }}
          />
          {t(fieldKeys[field])}
        </label>
      ))}
      {failed && <p role="alert">{t('errors.unavailable')}</p>}
    </fieldset>
  );
}
