import {sealIntegration, integrationMetadata, integrationContext} from './integration-config.js';
import type {IntegrationConfig} from '../../packages/auth/integrations.js';
import {createTranslator} from '../../packages/i18n/index.js';
import {syncWebhookEndpoints} from './webhook-delivery.js';
import {canonicalRelationship} from '../../packages/auth/relationships.js';
import type pg from 'pg';
import type {InstanceConfig} from '../../packages/config/index.js';
import {CommandVerifier, DelegationError, digest} from '../../packages/auth/delegation.js';
import {
  workspaceInput,
  WorkspaceError,
  type WorkspaceAction,
  type WorkspaceResult,
} from '../../packages/auth/workspace.js';
export class InstanceWorkspace {
  private verifier: CommandVerifier;
  constructor(
    private pool: pg.Pool,
    private config: InstanceConfig,
  ) {
    this.verifier = new CommandVerifier(config);
  }
  async execute(token: string, householdId: string, action: WorkspaceAction, body: Buffer): Promise<WorkspaceResult> {
    const verified = await this.verifier.verify(token, householdId, action, body);
    let input: ReturnType<typeof workspaceInput> & {membershipId: string};
    try {
      const parsed = JSON.parse(body.toString('utf8')),
        {membershipId, ...publicInput} = parsed;
      const {uuid} = await import('../../packages/auth/delegation.js');
      if (!uuid(membershipId)) throw new WorkspaceError('invalid');
      input = {...workspaceInput(action, publicInput), membershipId};
      if (input.operationId !== verified.operationId) throw new WorkspaceError('invalid');
    } catch {
      throw new WorkspaceError('invalid');
    }
    const fingerprint = digest(canonicalRelationship([householdId, verified.accountId, action, input])),
      db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const used = await db.query(
        'INSERT INTO pactaris.delegation_uses(jti,expires_at) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING jti',
        [verified.jti, verified.expiresAt],
      );
      if (!used.rowCount) throw new DelegationError('workspace.replay');
      const parameters = [
        householdId,
        this.config.instanceId,
        verified.accountId,
        verified.operationId,
        action,
        input,
        fingerprint,
      ];
      const command = 'SELECT pactaris.workspace_command($1,$2,$3,$4,$5,$6,$7)';
      const unread =
        action === 'workspaceRead'
          ? ` || jsonb_build_object('hasUnreadTaskInbox',pactaris.workspace_has_unread($1,$2,$3,($6::jsonb->>'membershipId')::uuid))`
          : '';
      if (action === 'webhookSave' || action === 'webhookState' || action === 'webhookTest') {
        let prepared: Record<string, unknown> = {};
        if (action === 'webhookSave' && input.config !== null) {
          const value = input.config as IntegrationConfig,
            id = String(input.destinationId ?? input.operationId);
          prepared = {
            ...integrationMetadata(value, String(input.name), input.relationshipId),
            sealedConfig: sealIntegration(this.config, integrationContext(householdId, input.membershipId, id), value),
          };
        }
        if (action === 'webhookTest') {
          const t = createTranslator(this.config.locale.language);
          prepared = {
            testPayload: {
              schemaVersion: 1,
              id: input.operationId,
              type: 'test',
              occurredAt: new Date().toISOString(),
              dynamic: {id: householdId},
              automation: {name: t('integration.testTitle'), reference: '', message: ''},
              source: {
                subject: {displayName: t('integration.testPerson')},
                resource: {kind: 'test', title: t('integration.testTitle'), description: t('integration.testDetails')},
              },
            },
          };
        }
        const safeInput = {...input, ...(action === 'webhookSave' ? {config: input.config === null ? null : {}} : {})};
        const result = await db.query('SELECT pactaris.webhook_manage($1,$2,$3,$4,$5,$6,$7) AS result', [
          householdId,
          this.config.instanceId,
          verified.accountId,
          action,
          safeInput,
          prepared,
          fingerprint,
        ]);
        await db.query('COMMIT');
        // The command returns a refreshed listing; the transport acknowledges this mutation.
        const out = result.rows[0].result as WorkspaceResult;
        out.status = 'applied';
        if (out.webhooks) out.webhooks.canManage = !!this.config.storage;
        return out;
      }
      if (action === 'webhookList') {
        await syncWebhookEndpoints(db, this.config);
        const result = await db.query('SELECT pactaris.webhook_command($1,$2,$3,$4,$5) AS result', [
          householdId,
          this.config.instanceId,
          verified.accountId,
          input,
          false,
        ]);
        await db.query('COMMIT');
        const out = result.rows[0].result as WorkspaceResult;
        if (out.webhooks) out.webhooks.canManage = !!this.config.storage;
        return out;
      }
      if (action === 'workspaceChanges') {
        const result = await db.query<{
          changes: {
            cursor: string;
            changed: ('workspace' | 'tasks' | 'notices' | 'routines' | 'library' | 'dynamic' | 'catalog')[];
          };
        }>('SELECT pactaris.workspace_change_check($1,$2,$3,$4,$5) AS changes', [
          householdId,
          this.config.instanceId,
          verified.accountId,
          input.membershipId,
          input.cursor,
        ]);
        const row = result.rows[0];
        if (!row) throw new WorkspaceError('unavailable');
        await db.query('COMMIT');
        return {
          householdId,
          operationId: verified.operationId,
          actorMembershipId: input.membershipId,
          status: 'listed',
          changeCursor: row.changes.cursor,
          changed: row.changes.changed,
        };
      }
      if (
        action === 'limitsView' ||
        action === 'limitsSharing' ||
        action === 'plannerRead' ||
        action === 'calendarMark' ||
        action === 'planUsage' ||
        action === 'planFrozenList' ||
        action === 'planSwap' ||
        action === 'plannerMove' ||
        action === 'sessionRead' ||
        action === 'sessionSave' ||
        action === 'sessionNote' ||
        action === 'sessionDelete' ||
        action === 'automationList' ||
        action === 'automationSave' ||
        action === 'automationState' ||
        action === 'automationPreview'
      ) {
        const fn = {
          plannerRead: 'planner_read',
          calendarMark: 'calendar_mark',
          planUsage: 'plan_usage',
          planFrozenList: 'plan_frozen_list',
          planSwap: 'plan_swap',
          plannerMove: 'planner_move',
          sessionRead: 'play_session_read',
          sessionSave: 'play_session_save',
          sessionNote: 'play_session_note',
          sessionDelete: 'play_session_delete',
          automationList: 'automation_list',
          automationSave: 'automation_save',
          automationState: 'automation_state',
          automationPreview: 'automation_preview',
          limitsView: 'limits_view',
          limitsSharing: 'limits_sharing',
        }[action];
        const result = await db.query(`SELECT pactaris.${fn}($1,$2,$3,$4) AS result`, [
          householdId,
          this.config.instanceId,
          verified.accountId,
          input,
        ]);
        await db.query('COMMIT');
        return result.rows[0].result as WorkspaceResult;
      }
      if (action === 'workspaceUnread') {
        const result = await db.query<{unread: boolean}>(
          'SELECT pactaris.workspace_has_unread($1,$2,$3,$4) AS unread',
          [householdId, this.config.instanceId, verified.accountId, input.membershipId],
        );
        const unreadRow = result.rows[0];
        if (!unreadRow) throw new WorkspaceError('unavailable');
        await db.query('COMMIT');
        return {
          householdId,
          operationId: verified.operationId,
          actorMembershipId: input.membershipId,
          status: 'listed',
          hasUnreadTaskInbox: unreadRow.unread,
        };
      }
      const result =
        action === 'pointsConfigure'
          ? await db.query("SELECT pactaris.workspace_points($1,$2,$3,$4,'configure',$5,$6) AS result", [
              householdId,
              this.config.instanceId,
              verified.accountId,
              verified.operationId,
              input,
              fingerprint,
            ])
          : await db.query(
              (action.startsWith('personalSeries')
                ? 'SELECT pactaris.personal_series_command($1,$2,$3,$4,$5,$6,$7)'
                : command) +
                unread +
                ' AS result',
              parameters,
            );
      const response = result.rows[0].result as WorkspaceResult;
      if (
        input.automation &&
        (action === 'taskCreate' || (action === 'personalSeriesSave' && !('seriesId' in input)))
      ) {
        const kind = action === 'taskCreate' ? 'task' : 'personalSeries';
        await db.query('SELECT pactaris.automation_attach($1,$2,$3,$4::jsonb)', [
          householdId,
          this.config.instanceId,
          verified.accountId,
          JSON.stringify({
            membershipId: input.membershipId,
            operationId: input.operationId,
            kind,
            itemId: input.operationId,
            automation: input.automation,
          }),
        ]);
      }
      if (action === 'workspaceRead') {
        const settings = await db.query("SELECT pactaris.workspace_points($1,$2,$3,$4,'read',$5,$6) AS result", [
          householdId,
          this.config.instanceId,
          verified.accountId,
          verified.operationId,
          input,
          fingerprint,
        ]);
        response.pointsSettings = settings.rows[0].result;
      }
      await db.query('COMMIT');
      return response;
    } catch (error) {
      await db.query('ROLLBACK');
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'P0001' &&
        'message' in error &&
        typeof error.message === 'string'
      ) {
        if (error.message === 'plan.horizon') throw new WorkspaceError('horizon');
        if (error.message === 'plan.limit') throw new WorkspaceError('capacity');
        const kind = error.message.replace('workspace.', '');
        if (['invalid', 'denied', 'conflict', 'capacity', 'paused'].includes(kind))
          throw new WorkspaceError(kind as 'invalid' | 'denied' | 'conflict' | 'capacity' | 'paused');
      }
      throw error;
    } finally {
      db.release();
    }
  }
}
