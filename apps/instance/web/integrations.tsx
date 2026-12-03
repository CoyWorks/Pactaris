import React, {useEffect, useState} from 'react';
import {createTranslator, type MessageKey} from '../../../packages/i18n/index.js';
import {
  integrationTypes,
  validIntegrationConfig,
  type IntegrationConfig,
  type IntegrationType,
} from '../../../packages/auth/integrations.js';
import type {WebhookDestination, WebhookListing} from '../../../packages/auth/webhooks.js';
import {WebhooksPanel} from './webhooks.js';
import {Layer} from './navigation.js';
type Draft = {
  id: string | null;
  version: string | null;
  operationId: string;
  name: string;
  relationshipId: string | null;
  type: IntegrationType;
  replace: boolean;
  config: IntegrationConfig;
};
const types: Record<IntegrationType, MessageKey> = {
  json: 'integration.type.json',
  discord: 'integration.type.discord',
  telegram: 'integration.type.telegram',
  signal: 'integration.type.signal',
};
const initial = (type: IntegrationType): IntegrationConfig => ({
  includeDescription: true,
  settings:
    type === 'json'
      ? {type, url: '', secret: '', bearerToken: ''}
      : type === 'discord'
        ? {type, url: ''}
        : type === 'telegram'
          ? {type, botToken: '', chatId: '', threadId: ''}
          : {type, url: '', number: '', recipient: '', bearerToken: ''},
});
export function IntegrationsPanel({
  householdId,
  csrfToken,
  language,
  blocked,
}: {
  householdId: string;
  csrfToken: string;
  language: string;
  blocked: boolean;
}) {
  const t = createTranslator(language),
    [data, setData] = useState<WebhookListing>(),
    [draft, setDraft] = useState<Draft>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [notice, setNotice] = useState<MessageKey>(),
    [refresh, setRefresh] = useState(0),
    [step, setStep] = useState(0);
  async function request(action: string, body: Record<string, unknown> = {}) {
    const response = await fetch('/api/households/' + householdId + '/workspace/' + action, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken},
      body: JSON.stringify({operationId: crypto.randomUUID(), ...body}),
    });
    if (!response.ok) throw Error('integration.failed');
    return (await response.json()).webhooks as WebhookListing;
  }
  useEffect(() => {
    let live = true;
    void request('webhookList')
      .then(value => {
        if (live) {
          setData(value);
          setError(false);
        }
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [householdId, csrfToken, refresh]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  function edit(d?: WebhookDestination) {
    setNotice(undefined);
    setError(false);
    setStep(0);
    setDraft({
      id: d?.id ?? null,
      version: d?.version ?? null,
      operationId: crypto.randomUUID(),
      name: d?.name ?? '',
      relationshipId: d?.relationshipId ?? null,
      type: d?.kind ?? 'json',
      replace: !d,
      config: initial(d?.kind ?? 'json'),
    });
  }
  function change(values: Partial<Draft>) {
    setDraft(old => (old ? {...old, ...values, operationId: crypto.randomUUID()} : old));
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError(false);
    try {
      setData(
        await request('webhookSave', {
          operationId: draft.operationId,
          destinationId: draft.id,
          version: draft.version,
          name: draft.name.trim(),
          relationshipId: draft.relationshipId,
          type: draft.type,
          config: draft.replace ? draft.config : null,
        }),
      );
      setDraft(undefined);
      setNotice('integration.saved');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  async function command(d: WebhookDestination, action: 'webhookTest' | 'webhookState', state?: string) {
    if (busy) return;
    setBusy(true);
    setError(false);
    setNotice(undefined);
    try {
      setData(await request(action, {destinationId: d.id, version: d.version, ...(state ? {state} : {})}));
      setNotice(action === 'webhookTest' ? 'integration.testQueued' : 'integration.saved');
      setRefresh(v => v + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const own = data?.destinations.filter(d => d.mine) ?? [];
  return (
    <section className="integration-settings">
      <h3>{t('integration.title')}</h3>
      <p>{t('integration.help')}</p>
      {error && !draft && <p role="alert">{t('errors.unavailable')}</p>}
      {notice && <p role="status">{t(notice)}</p>}
      {data?.canManage === false && <p>{t('integration.keyMissing')}</p>}
      <button type="button" disabled={busy || blocked || !data?.canManage} onClick={() => edit()}>
        {t('integration.add')}
      </button>
      <button type="button" className="secondary" disabled={busy} onClick={() => setRefresh(v => v + 1)}>
        {t('integration.refresh')}
      </button>
      {!own.length && data && <p>{t('integration.none')}</p>}
      <ul className="card-list">
        {own.map(d => (
          <li key={d.id}>
            <div>
              <h4>{d.name}</h4>
              <p>
                {t(types[d.kind])}
                {t('catalog.separator')}
                {d.origin}
              </p>
              {d.recipient && <p>{d.recipient}</p>}
              <p>
                {data?.relationships.find(r => r.id === d.relationshipId)?.name ??
                  t(d.relationshipId ? 'integration.relationshipUnavailable' : 'integration.personal')}
              </p>
              <p>{t(d.enabled ? 'integration.enabled' : 'integration.disabled')}</p>
              {d.managedBy === 'operator' ? (
                <p>{t('integration.operator')}</p>
              ) : (
                <>
                  <button type="button" disabled={busy || blocked} onClick={() => edit(d)}>
                    {t('integration.edit')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || blocked || !d.enabled}
                    onClick={() => void command(d, 'webhookTest')}
                  >
                    {t('integration.test')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || (!d.enabled && blocked)}
                    onClick={() => void command(d, 'webhookState', d.enabled ? 'disabled' : 'enabled')}
                  >
                    {t(d.enabled ? 'integration.disable' : 'integration.enable')}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() => void command(d, 'webhookState', 'deleted')}
                  >
                    {t('integration.delete')}
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      <WebhooksPanel
        key={refresh + ':' + String(data?.destinations.map(d => d.version).join(','))}
        householdId={householdId}
        csrfToken={csrfToken}
        language={language}
      />
      {draft && (
        <Layer
          status={error && <p role="alert">{t('errors.unavailable')}</p>}
          title={t(draft.id ? 'integration.edit' : 'integration.add')}
          backLabel={t('nav.back')}
          onClose={() => {
            if (!busy) setDraft(undefined);
          }}
        >
          <form
            onSubmit={e => {
              e.preventDefault();
              if (!draft.id && step < 2) {
                setStep(step + 1);
                return;
              }
              void save();
            }}
          >
            <fieldset disabled={busy || blocked}>
              {!draft.id && <p className="muted">{t('guided.stepProgress', {current: step + 1, total: 3})}</p>}
              {(draft.id || step === 0) && (
                <>
                  <h4>{t('guided.destinationName')}</h4>
                  <label>
                    {t('integration.name')}
                    <input required maxLength={80} value={draft.name} onChange={e => change({name: e.target.value})} />
                  </label>
                  <label>
                    {t('integration.relationship')}
                    <select
                      value={draft.relationshipId ?? ''}
                      onChange={e => change({relationshipId: e.target.value || null})}
                    >
                      <option value="">{t('integration.personal')}</option>
                      {data?.relationships.map(r => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {(draft.id || step === 1) && (
                <>
                  <h4>{t('guided.destinationConnect')}</h4>
                  <label>
                    {t('integration.type')}
                    <select
                      value={draft.type}
                      onChange={e => {
                        const type = e.target.value as IntegrationType;
                        change({type, replace: true, config: initial(type)});
                      }}
                    >
                      {integrationTypes.map(type => (
                        <option key={type} value={type}>
                          {t(types[type])}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!!draft.id && (
                    <label>
                      <input
                        type="checkbox"
                        disabled={draft.type !== data?.destinations.find(d => d.id === draft.id)?.kind}
                        checked={draft.replace}
                        onChange={e => change({replace: e.target.checked})}
                      />
                      {t('integration.replace')}
                    </label>
                  )}
                  {!!draft.id && <p>{t('integration.replaceHelp')}</p>}
                  {draft.replace && (
                    <ConnectionEditor language={language} value={draft.config} change={config => change({config})} />
                  )}
                </>
              )}
              {(draft.id || step === 2) && (
                <>
                  <h4>{t('guided.review')}</h4>
                  {!draft.id && (
                    <p>
                      {t('guided.destinationReview', {
                        name: draft.name || t('guided.untitled'),
                        type: t(types[draft.type]),
                        scope: draft.relationshipId
                          ? (data?.relationships.find(r => r.id === draft.relationshipId)?.name ??
                            t('integration.relationshipUnavailable'))
                          : t('integration.personal'),
                      })}
                    </p>
                  )}
                  <p>{t('webhook.data')}</p>
                  <p>{t('integration.changeCancels')}</p>
                </>
              )}
              {!draft.id && step > 0 && (
                <button type="button" onClick={() => setStep(step - 1)}>
                  {t('guided.back')}
                </button>
              )}
              {!draft.id && step < 2 ? (
                <button
                  type="submit"
                  disabled={
                    (step === 0 && !draft.name.trim()) ||
                    (step === 1 && draft.replace && !validIntegrationConfig(draft.config))
                  }
                >
                  {t('guided.continue')}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!draft.name.trim() || (draft.replace && !validIntegrationConfig(draft.config))}
                >
                  {t('integration.save')}
                </button>
              )}
              <button type="button" onClick={() => setDraft(undefined)}>
                {t('onboarding.cancel')}
              </button>
            </fieldset>
          </form>
        </Layer>
      )}
    </section>
  );
}
function ConnectionEditor({
  language,
  value,
  change,
}: {
  language: string;
  value: IntegrationConfig;
  change: (value: IntegrationConfig) => void;
}) {
  const t = createTranslator(language),
    s = value.settings,
    [copied, setCopied] = useState(false),
    [copyError, setCopyError] = useState(false);
  function field(name: string, key: MessageKey, maxLength: number, secret = false, optional = false) {
    const current = String((s as unknown as Record<string, string>)[name] ?? '');
    return (
      <label key={name}>
        {t(key)}
        <input
          type={secret ? 'password' : 'text'}
          required={!optional}
          autoComplete="off"
          spellCheck={false}
          maxLength={maxLength}
          value={current}
          onChange={e =>
            change({...value, settings: {...s, [name]: e.target.value.trim()} as IntegrationConfig['settings']})
          }
        />
      </label>
    );
  }
  return (
    <>
      {(s.type === 'json' || s.type === 'discord' || s.type === 'signal') &&
        field('url', 'integration.url', 2048, true)}
      {s.type === 'json' && (
        <>
          {field('secret', 'integration.secret', 64, true)}
          <button
            type="button"
            className="secondary"
            onClick={() =>
              change({
                ...value,
                settings: {
                  ...s,
                  secret: Array.from(crypto.getRandomValues(new Uint8Array(32)), n =>
                    n.toString(16).padStart(2, '0'),
                  ).join(''),
                },
              })
            }
          >
            {t('integration.generate')}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!s.secret}
            onClick={() => {
              void navigator.clipboard
                .writeText(s.secret)
                .then(() => {
                  setCopied(true);
                  setCopyError(false);
                })
                .catch(() => setCopyError(true));
            }}
          >
            {t('integration.copy')}
          </button>
          {copied && <p role="status">{t('integration.copied')}</p>}
          {copyError && <p role="alert">{t('errors.unavailable')}</p>}
          {field('bearerToken', 'integration.bearer', 512, true, true)}
          <p>{t('integration.secretHelp')}</p>
        </>
      )}
      {s.type === 'telegram' && (
        <>
          {field('botToken', 'integration.botToken', 201, true)}
          {field('chatId', 'integration.chatId', 65)}
          {field('threadId', 'integration.threadId', 15, false, true)}
          <p>{t('integration.telegramHelp')}</p>
        </>
      )}
      {s.type === 'signal' && (
        <>
          {field('number', 'integration.number', 16)}
          {field('recipient', 'integration.recipient', 206)}
          {field('bearerToken', 'integration.bearer', 512, true, true)}
          <p>{t('integration.signalHelp')}</p>
        </>
      )}
      <label>
        <input
          type="checkbox"
          checked={value.includeDescription}
          onChange={e => change({...value, includeDescription: e.target.checked})}
        />
        {t('integration.description')}
      </label>
    </>
  );
}
