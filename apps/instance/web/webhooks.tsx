import React, {useEffect, useState} from 'react';
import {createTranslator} from '../../../packages/i18n/index.js';
import type {WebhookListing} from '../../../packages/auth/webhooks.js';
async function call(householdId: string, csrfToken: string, action: string, body: Record<string, unknown> = {}) {
  const r = await fetch('/api/households/' + householdId + '/workspace/' + action, {
    method: 'POST',
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
    headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken},
    body: JSON.stringify({operationId: crypto.randomUUID(), ...body}),
  });
  if (!r.ok) throw Error('webhook.failed');
  return (await r.json()).webhooks as WebhookListing;
}
function useWebhooks(householdId: string, csrfToken: string) {
  const [data, setData] = useState<WebhookListing>(),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void call(householdId, csrfToken, 'webhookList')
      .then(x => {
        if (live) setData(x);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [householdId, csrfToken]);
  return {data, setData, failed, setFailed};
}
export function WebhookPicker({
  householdId,
  csrfToken,
  language,
  disabled,
  value,
  onChange,
}: {
  householdId: string;
  csrfToken: string;
  language: string;
  disabled: boolean;
  value?: string;
  onChange: (id: string) => void;
}) {
  const t = createTranslator(language),
    {data, failed} = useWebhooks(householdId, csrfToken);
  return (
    <>
      <label>
        {t('webhook.destination')}
        <select required disabled={disabled} value={value ?? ''} onChange={e => onChange(e.target.value)}>
          <option value="">{t('webhook.choose')}</option>
          {data?.destinations
            .filter(d => d.mine && d.enabled)
            .map(d => (
              <option key={d.id} value={d.id}>
                {d.name}
                {t('catalog.separator')}
                {d.origin}
              </option>
            ))}
        </select>
      </label>
      <p className="muted">{t('webhook.data')}</p>
      {failed && <p role="alert">{t('errors.unavailable')}</p>}
      {data && !data.destinations.some(d => d.mine && d.enabled) && <p>{t('webhook.empty')}</p>}
    </>
  );
}
export function WebhooksPanel({
  householdId,
  csrfToken,
  language,
}: {
  householdId: string;
  csrfToken: string;
  language: string;
}) {
  const t = createTranslator(language),
    {data, failed} = useWebhooks(householdId, csrfToken);
  return (
    <details>
      <summary>{t('webhook.title')}</summary>
      <p>{t('webhook.data')}</p>
      <p>{t('webhook.recall')}</p>
      {failed && <p role="alert">{t('errors.unavailable')}</p>}
      {data && !data.deliveries.length && <p>{t('webhook.noDeliveries')}</p>}
      {!!data?.deliveries.length && (
        <div className="webhook-history">
          <table>
            <thead>
              <tr>
                <th>{t('webhook.delivery')}</th>
                <th>{t('webhook.state')}</th>
                <th>{t('webhook.attempts')}</th>
                <th>{t('webhook.http')}</th>
              </tr>
            </thead>
            <tbody>
              {data.deliveries.map(d => (
                <tr key={d.id}>
                  <td>
                    {data.destinations.find(x => x.id === d.destinationId)?.name}
                    <br />
                    {d.id}
                    {d.isTest && <span>{t('integration.testTitle')}</span>}
                  </td>
                  <td>{t(stateKey(d.state))}</td>
                  <td>{d.attempts}</td>
                  <td>{d.httpStatus ?? t('webhook.noResponse')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
function stateKey(state: string) {
  const keys = {
    pending: 'webhook.pending',
    sending: 'webhook.sending',
    delivered: 'webhook.delivered',
    failed: 'webhook.failed',
    cancelled: 'webhook.cancelled',
  } as const;
  return keys[state as keyof typeof keys] ?? keys.failed;
}
