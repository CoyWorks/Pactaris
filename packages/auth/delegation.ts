import {partnerActions} from './partner-actions.js';
import {catalogActions} from './catalog-actions.js';
import {routineActions} from './routine-actions.js';
import {libraryActions} from './library-actions.js';
import {workspaceActions} from './workspace-actions.js';
import {consentActions} from './consent-actions.js';
import {relationshipActions} from './relationship-actions.js';
import {exchangeActions} from './exchange-actions.js';
import {authorityActions} from './authority-actions.js';
import {proofActions} from './proof-actions.js';
import {readFile} from 'node:fs/promises';
import {randomUUID, createHash} from 'node:crypto';
import {importPKCS8, importSPKI, jwtVerify, SignJWT, type CryptoKey} from 'jose';
import type {GatewayConfig, InstanceConfig} from '../config/index.js';
export const summaryPath = (id: string) => `/internal/households/${id}/summary`;
export const audience = (instanceId: string) => `urn:pactaris:instance:${instanceId}`;
export const membershipActions = [
  'memberList',
  'memberAlias',
  'memberRemove',
  'ownerOffer',
  'ownerAccept',
  'ownerDecline',
  'ownerCancel',
  'memberReceipt',
] as const;
export type MembershipAction = (typeof membershipActions)[number];
export const isMembershipAction = (value: unknown): value is MembershipAction =>
  typeof value === 'string' && (membershipActions as readonly string[]).includes(value);
export const householdActions = [
  'personalExport',
  'create',
  'leave',
  'receipt',
  'inviteCreate',
  'invitePreview',
  'inviteAccept',
  'inviteDecline',
  'inviteRevoke',
  'inviteList',
  'inviteReceipt',
  ...membershipActions,
  ...relationshipActions,
  ...consentActions,
  ...workspaceActions,
  ...libraryActions,
  ...routineActions,
  ...catalogActions,
  ...partnerActions,
  ...exchangeActions,
  ...authorityActions,
  ...proofActions,
] as const;
export type HouseholdAction = (typeof householdActions)[number];
export type InvitationAction = Extract<HouseholdAction, `invite${string}`>;
export const isHouseholdAction = (value: unknown): value is HouseholdAction =>
  typeof value === 'string' && (householdActions as readonly string[]).includes(value);
export const commandPath = (id: string, action: HouseholdAction) => `/internal/households/${id}/commands/${action}`;
export const digest = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');
export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
/** Instance-scoped revocation journal transfer. Not bound to any account or household. */
export const journalActions = [
  'journalPending',
  'journalAck',
  'journalReplay',
  'maintenanceStatus',
  'maintenanceRun',
  'entitlementsApply',
] as const;
/** Replay batches carry central entries, so the journal body bound exceeds the household command bound. */
export const journalBodyLimit = 32768;
export type JournalAction = (typeof journalActions)[number];
export const isJournalAction = (value: unknown): value is JournalAction =>
  typeof value === 'string' && (journalActions as readonly string[]).includes(value);
export const journalPath = (action: JournalAction) => `/internal/journal/${action}`;
/** Account-wide erasure on one Instance, bound to the deleting account and that Instance only. */
export const accountActions = ['accountCheck', 'accountErase', 'accountExport'] as const;
export type AccountAction = (typeof accountActions)[number];
export const isAccountAction = (value: unknown): value is AccountAction =>
  typeof value === 'string' && (accountActions as readonly string[]).includes(value);
export const accountPath = (action: AccountAction) => `/internal/account/${action}`;
export class DelegationSigner {
  private key?: Promise<CryptoKey>;
  constructor(private config: GatewayConfig) {}
  async ready() {
    this.key ??= readFile(this.config.delegation.privateKeyFile, 'utf8').then(pem => importPKCS8(pem, 'EdDSA'));
    return this.key;
  }
  async sign(accountId: string, householdId: string, instanceId: string) {
    return new SignJWT({
      household_id: householdId,
      purpose: 'household.summary',
      method: 'GET',
      path: summaryPath(householdId),
    })
      .setProtectedHeader({alg: 'EdDSA', typ: 'pactaris-delegation+jwt', kid: this.config.delegation.keyId})
      .setIssuer(this.config.delegation.issuer)
      .setSubject(accountId)
      .setAudience(audience(instanceId))
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('30s')
      .sign(await this.ready());
  }
  async signCommand(
    accountId: string,
    householdId: string,
    instanceId: string,
    action: HouseholdAction,
    operationId: string,
    body: string | Buffer,
  ) {
    if (!uuid(accountId) || !uuid(householdId) || !uuid(instanceId) || !uuid(operationId) || !isHouseholdAction(action))
      throw new DelegationError('command.scope');
    return new SignJWT({
      household_id: householdId,
      purpose: 'household.command.' + action,
      method: 'POST',
      path: commandPath(householdId, action),
      operation_id: operationId,
      body_sha256: digest(body),
    })
      .setProtectedHeader({alg: 'EdDSA', typ: 'pactaris-command+jwt', kid: this.config.delegation.keyId})
      .setIssuer(this.config.delegation.issuer)
      .setSubject(accountId)
      .setAudience(audience(instanceId))
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('30s')
      .sign(await this.ready());
  }
  async signAccount(accountId: string, instanceId: string, action: AccountAction, operationId: string, body: string) {
    if (!uuid(accountId) || !uuid(instanceId) || !uuid(operationId) || !isAccountAction(action))
      throw new DelegationError('account.scope');
    return new SignJWT({
      purpose: 'instance.account.' + action,
      method: 'POST',
      path: accountPath(action),
      operation_id: operationId,
      body_sha256: digest(body),
    })
      .setProtectedHeader({alg: 'EdDSA', typ: 'pactaris-account+jwt', kid: this.config.delegation.keyId})
      .setIssuer(this.config.delegation.issuer)
      .setSubject(accountId)
      .setAudience(audience(instanceId))
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('30s')
      .sign(await this.ready());
  }
  async signJournal(instanceId: string, action: JournalAction, operationId: string, body: string) {
    if (!uuid(instanceId) || !uuid(operationId) || !isJournalAction(action)) throw new DelegationError('journal.scope');
    return new SignJWT({
      purpose: 'instance.journal.' + action,
      method: 'POST',
      path: journalPath(action),
      operation_id: operationId,
      body_sha256: digest(body),
    })
      .setProtectedHeader({alg: 'EdDSA', typ: 'pactaris-journal+jwt', kid: this.config.delegation.keyId})
      .setIssuer(this.config.delegation.issuer)
      .setSubject(instanceId)
      .setAudience(audience(instanceId))
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('30s')
      .sign(await this.ready());
  }
}

export class JournalVerifier {
  private keys = new Map<string, Promise<CryptoKey>>();
  constructor(private config: InstanceConfig) {}
  async verify(token: string, action: JournalAction, body: Buffer) {
    if (!this.config.delegation || token.length > 8192 || body.length > journalBodyLimit || !isJournalAction(action))
      throw new DelegationError('journal.disabled');
    try {
      const {payload} = await jwtVerify(
        token,
        async header => {
          if (header.alg !== 'EdDSA' || header.typ !== 'pactaris-journal+jwt' || !header.kid)
            throw Error('journal.header');
          const file = this.config.delegation!.publicKeys[header.kid];
          if (!file) throw Error('journal.key');
          if (!this.keys.has(header.kid))
            this.keys.set(
              header.kid,
              readFile(file, 'utf8').then(pem => importSPKI(pem, 'EdDSA')),
            );
          return this.keys.get(header.kid)!;
        },
        {
          algorithms: ['EdDSA'],
          issuer: this.config.delegation.issuer,
          audience: audience(this.config.instanceId),
          clockTolerance: 3,
          requiredClaims: ['sub', 'jti', 'iat', 'exp', 'purpose', 'method', 'path', 'operation_id', 'body_sha256'],
        },
      );
      const now = Math.floor(Date.now() / 1000);
      if (
        payload.sub !== this.config.instanceId ||
        !uuid(payload.jti) ||
        !uuid(payload.operation_id) ||
        payload.purpose !== 'instance.journal.' + action ||
        payload.method !== 'POST' ||
        payload.path !== journalPath(action) ||
        payload.body_sha256 !== digest(body) ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        payload.exp - payload.iat > 30 ||
        payload.iat > now + 3 ||
        payload.exp <= payload.iat
      )
        throw Error('journal.scope');
      return {operationId: payload.operation_id, jti: payload.jti, expiresAt: new Date((payload.exp + 3) * 1000)};
    } catch {
      throw new DelegationError('journal.invalid');
    }
  }
}

export class AccountVerifier {
  private keys = new Map<string, Promise<CryptoKey>>();
  constructor(private config: InstanceConfig) {}
  async verify(token: string, action: AccountAction, body: Buffer) {
    if (!this.config.delegation || token.length > 8192 || body.length > 4096 || !isAccountAction(action))
      throw new DelegationError('account.disabled');
    try {
      const {payload} = await jwtVerify(
        token,
        async header => {
          if (header.alg !== 'EdDSA' || header.typ !== 'pactaris-account+jwt' || !header.kid)
            throw Error('account.header');
          const file = this.config.delegation!.publicKeys[header.kid];
          if (!file) throw Error('account.key');
          if (!this.keys.has(header.kid))
            this.keys.set(
              header.kid,
              readFile(file, 'utf8').then(pem => importSPKI(pem, 'EdDSA')),
            );
          return this.keys.get(header.kid)!;
        },
        {
          algorithms: ['EdDSA'],
          issuer: this.config.delegation.issuer,
          audience: audience(this.config.instanceId),
          clockTolerance: 3,
          requiredClaims: ['sub', 'jti', 'iat', 'exp', 'purpose', 'method', 'path', 'operation_id', 'body_sha256'],
        },
      );
      const now = Math.floor(Date.now() / 1000);
      if (
        !uuid(payload.sub) ||
        !uuid(payload.jti) ||
        !uuid(payload.operation_id) ||
        payload.purpose !== 'instance.account.' + action ||
        payload.method !== 'POST' ||
        payload.path !== accountPath(action) ||
        payload.body_sha256 !== digest(body) ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        payload.exp - payload.iat > 30 ||
        payload.iat > now + 3 ||
        payload.exp <= payload.iat
      )
        throw Error('account.scope');
      return {
        accountId: payload.sub,
        operationId: payload.operation_id,
        jti: payload.jti,
        expiresAt: new Date((payload.exp + 3) * 1000),
      };
    } catch {
      throw new DelegationError('account.invalid');
    }
  }
}

export class CommandVerifier {
  private keys = new Map<string, Promise<CryptoKey>>();
  constructor(private config: InstanceConfig) {}
  /** `maxBody` is raised only by the proof upload route; every other command stays at 4 KiB. */
  async verify(token: string, householdId: string, action: HouseholdAction, body: Buffer, maxBody = 4096) {
    if (
      !this.config.delegation ||
      token.length > 8192 ||
      body.length > maxBody ||
      !uuid(householdId) ||
      !isHouseholdAction(action)
    )
      throw new DelegationError('command.disabled');
    try {
      const {payload} = await jwtVerify(
        token,
        async header => {
          if (header.alg !== 'EdDSA' || header.typ !== 'pactaris-command+jwt' || !header.kid)
            throw Error('command.header');
          const file = this.config.delegation!.publicKeys[header.kid];
          if (!file) throw Error('command.key');
          if (!this.keys.has(header.kid))
            this.keys.set(
              header.kid,
              readFile(file, 'utf8').then(pem => importSPKI(pem, 'EdDSA')),
            );
          return this.keys.get(header.kid)!;
        },
        {
          algorithms: ['EdDSA'],
          issuer: this.config.delegation.issuer,
          audience: audience(this.config.instanceId),
          clockTolerance: 3,
          requiredClaims: [
            'sub',
            'jti',
            'iat',
            'exp',
            'household_id',
            'purpose',
            'method',
            'path',
            'operation_id',
            'body_sha256',
          ],
        },
      );
      const now = Math.floor(Date.now() / 1000);
      if (
        !uuid(payload.sub) ||
        !uuid(payload.jti) ||
        !uuid(payload.operation_id) ||
        payload.household_id !== householdId ||
        payload.purpose !== 'household.command.' + action ||
        payload.method !== 'POST' ||
        payload.path !== commandPath(householdId, action) ||
        payload.body_sha256 !== digest(body) ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        payload.exp - payload.iat > 30 ||
        payload.iat > now + 3 ||
        payload.exp <= payload.iat
      )
        throw Error('command.scope');
      return {
        accountId: payload.sub,
        operationId: payload.operation_id,
        jti: payload.jti,
        expiresAt: new Date((payload.exp + 3) * 1000),
      };
    } catch {
      throw new DelegationError('command.invalid');
    }
  }
}
export class DelegationError extends Error {}
export class DelegationVerifier {
  private keys = new Map<string, Promise<CryptoKey>>();
  constructor(private config: InstanceConfig) {}
  async verify(token: string, householdId: string) {
    if (!this.config.delegation || token.length > 8192) throw new DelegationError('delegation.disabled');
    try {
      const {payload} = await jwtVerify(
        token,
        async header => {
          if (header.alg !== 'EdDSA' || header.typ !== 'pactaris-delegation+jwt' || !header.kid)
            throw Error('delegation.header');
          const file = this.config.delegation!.publicKeys[header.kid];
          if (!file) throw Error('delegation.key');
          if (!this.keys.has(header.kid))
            this.keys.set(
              header.kid,
              readFile(file, 'utf8').then(pem => importSPKI(pem, 'EdDSA')),
            );
          return this.keys.get(header.kid)!;
        },
        {
          algorithms: ['EdDSA'],
          issuer: this.config.delegation.issuer,
          audience: audience(this.config.instanceId),
          clockTolerance: 3,
          requiredClaims: ['sub', 'jti', 'iat', 'exp', 'household_id', 'purpose', 'method', 'path'],
        },
      );
      const now = Math.floor(Date.now() / 1000);
      if (
        !uuid(payload.sub) ||
        !uuid(payload.jti) ||
        payload.household_id !== householdId ||
        payload.purpose !== 'household.summary' ||
        payload.method !== 'GET' ||
        payload.path !== summaryPath(householdId) ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        payload.exp - payload.iat > 30 ||
        payload.iat > now + 3 ||
        payload.exp <= payload.iat
      )
        throw Error('delegation.scope');
      return {accountId: payload.sub, jti: payload.jti, expiresAt: new Date((payload.exp + 3) * 1000)};
    } catch {
      throw new DelegationError('delegation.invalid');
    }
  }
}
