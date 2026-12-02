import {uuid} from './delegation.js';
import {integrationTypes, type IntegrationType} from './integrations.js';
export type WebhookDestination = {
  id: string;
  name: string;
  origin: string;
  ownerId: string;
  mine: boolean;
  kind: IntegrationType;
  version: string;
  managedBy: 'app' | 'operator';
  enabled: boolean;
  relationshipId: string | null;
  recipient: string;
};
export type WebhookDelivery = {
  id: string;
  destinationId: string;
  ruleId: string;
  state: string;
  attempts: number;
  httpStatus: number | null;
  createdAt: string;
  isTest?: boolean;
};
export type WebhookListing = {
  destinations: WebhookDestination[];
  deliveries: WebhookDelivery[];
  relationships: {id: string; name: string}[];
  canManage?: boolean;
};
export function validWebhookId(v: unknown): v is string {
  return uuid(v);
}
export function validWebhookReference(v: unknown): v is string {
  return typeof v === 'string' && v === v.trim() && v.length <= 120 && !/[\u0000-\u001f\u007f]/.test(v);
}
export function webhookListing(v: unknown): WebhookListing {
  const x = v as WebhookListing;
  if (
    !x ||
    !Array.isArray(x.destinations) ||
    x.destinations.length > 100 ||
    !Array.isArray(x.deliveries) ||
    x.deliveries.length > 50
  )
    throw Error('routing.response');
  const destinations = x.destinations.map(d => {
    if (
      !d ||
      !uuid(d.id) ||
      !uuid(d.ownerId) ||
      typeof d.name !== 'string' ||
      d.name.length > 80 ||
      typeof d.origin !== 'string' ||
      !d.origin.startsWith('https://') ||
      typeof d.mine !== 'boolean' ||
      !(integrationTypes as readonly string[]).includes(d.kind ?? 'json') ||
      !/^\d{1,15}$/.test(d.version ?? '1') ||
      !['app', 'operator'].includes(d.managedBy ?? 'operator') ||
      typeof (d.enabled ?? true) !== 'boolean' ||
      (d.relationshipId != null && !uuid(d.relationshipId)) ||
      typeof (d.recipient ?? '') !== 'string' ||
      (d.recipient ?? '').length > 256
    )
      throw Error('routing.response');
    return {
      id: d.id,
      name: d.name,
      origin: d.origin,
      ownerId: d.ownerId,
      mine: d.mine,
      kind: d.kind ?? 'json',
      version: d.version ?? '1',
      managedBy: d.managedBy ?? 'operator',
      enabled: d.enabled ?? true,
      relationshipId: d.relationshipId ?? null,
      recipient: d.recipient ?? '',
    };
  });
  const deliveries = x.deliveries.map(d => {
    if (
      !d ||
      !uuid(d.id) ||
      !uuid(d.ruleId) ||
      !uuid(d.destinationId) ||
      !['pending', 'sending', 'delivered', 'failed', 'cancelled'].includes(d.state) ||
      !Number.isInteger(d.attempts) ||
      d.attempts < 0 ||
      d.attempts > 5 ||
      (d.httpStatus !== null && (!Number.isInteger(d.httpStatus) || d.httpStatus < 100 || d.httpStatus > 599)) ||
      !Number.isFinite(Date.parse(d.createdAt))
    )
      throw Error('routing.response');
    return {
      id: d.id,
      destinationId: d.destinationId,
      ruleId: d.ruleId,
      state: d.state,
      attempts: d.attempts,
      httpStatus: d.httpStatus,
      createdAt: d.createdAt,
      isTest: d.isTest === true,
    };
  });
  const relationships = x.relationships ?? [];
  if (
    !Array.isArray(relationships) ||
    relationships.length > 100 ||
    relationships.some(r => !r || !uuid(r.id) || typeof r.name !== 'string' || r.name.length > 120)
  )
    throw Error('routing.response');
  return {
    destinations,
    deliveries,
    relationships: relationships.map(r => ({id: r.id, name: r.name})),
    canManage: x.canManage === true,
  };
}
