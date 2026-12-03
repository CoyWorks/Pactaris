import {disguisedText} from '../../packages/auth/text.js';
import {readDeploymentInfo} from '../../packages/http/deployment-info.js';
import {pushEndpoint, pushSubscription, type WebPushDevices} from './web-push.js';
import type {personalExport} from './personal-export.js';
import type {AccountDeletion} from './account-deletion.js';
import {reportInput, reportResolutions, type Moderation} from './moderation.js';
import {accountInput, AccountDeletionError} from '../../packages/auth/account-deletion.js';
import type {listRegistryInstances, listRegistryPlacements} from '../../packages/routing/inventory.js';
import {smtpChanges, type SmtpSettings} from './smtp-settings.js';
import {accountPresentation, preferredDisplayName} from './account-presentation.js';
import {publicPwa} from '../../packages/http/pwa.js';
import {isPartnerAction, partnerInput, PartnerError} from '../../packages/auth/partner.js';
import type {GatewayPartner} from './partner.js';
import {isCatalogAction, catalogInput, CatalogError} from '../../packages/auth/catalog.js';
import type {GatewayCatalog} from './catalog.js';
import {isRoutineAction, routineInput, RoutineError} from '../../packages/auth/routines.js';
import type {GatewayRoutines} from './routines.js';
import {isLibraryAction, libraryInput, LibraryError} from '../../packages/auth/library.js';
import type {GatewayLibrary} from './library.js';
import type {GatewayExchange} from './exchange.js';
import type {GatewayAuthority} from './authority.js';
import type {GatewayProof} from './proof.js';
import {accountQuery, reportQuery, settingsInput, type AdminConsole} from './admin.js';
import type {GatewayMaintenance} from './maintenance.js';
import {ProofCommandError, proofImageTypes, maxProofUpload, type ProofType} from '../../packages/auth/proof.js';
import {isAuthorityAction, authorityInput, AuthorityError} from '../../packages/auth/authority.js';
import {isExchangeAction, exchangeInput, ExchangeError} from '../../packages/auth/exchange.js';
import {isWorkspaceAction, workspaceInput, WorkspaceError} from '../../packages/auth/workspace.js';
import {workspaceReadActions} from '../../packages/auth/workspace-actions.js';
import type {GatewayWorkspace} from './workspace.js';
import {isConsentAction, consentInput, ConsentError} from '../../packages/auth/consent.js';
import type {GatewayConsent} from './consent.js';
import {isRelationshipAction, relationshipInput, RelationshipError} from '../../packages/auth/relationships.js';
import type {GatewayRelationships} from './relationships.js';
import express from 'express';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import type {GatewayConfig} from '../../packages/config/index.js';
import type {OidcLogin} from '../../packages/auth/oidc.js';
import {siteRoutes} from './site-routes.js';
import {icsCalendar, type CalendarFeeds} from './calendar-feed.js';
import type {HouseholdPlans} from './plans.js';
import {PlanError, paidTiers, type PaidTier} from '../../packages/auth/plans.js';
import {hash, type GatewayStore, type Session} from './store.js';
import type {HouseholdClient} from '../../packages/routing/private-client.js';
import {uuid} from '../../packages/auth/delegation.js';
import {createTranslator, type MessageKey} from '../../packages/i18n/index.js';
import {headers, frontend, errors} from '../../packages/http/index.js';
import manifest from '../../package.json' with {type: 'json'};
import {MemberError} from '../instance/members.js';
import type {GatewayMembers} from './members.js';
import {InvitationError} from '../instance/invitations.js';
import type {GatewayInvitations} from './invitations.js';
import {randomUUID} from 'node:crypto';
import {normalizeEmail} from '../../packages/auth/email.js';
import {OnboardingError, type OnboardingService} from './onboarding.js';
import {accountSecurityRoutes, type AccountSecurity} from './account-security.js';
const token = () => randomBytes(32).toString('base64url');
const LOGIN = '__Host-pactaris-login',
  SESSION = '__Host-pactaris-session',
  INVITE = '__Host-pactaris-invite';
// Invitation ID plus the SHA-256 of the link secret, so the secret itself never leaves the browser tab.
function inviteCookie(req: express.Request): {invitationId: string; tokenHash: string} | undefined {
  const values = (req.headers.cookie ?? '')
    .split(';')
    .map(v => v.trim())
    .filter(v => v.startsWith(INVITE + '='));
  const match =
    values.length === 1 ? /^([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(values[0]!.slice(INVITE.length + 1)) : null;
  return match && uuid(match[1]) ? {invitationId: match[1]!, tokenHash: match[2]!} : undefined;
}
export function cookie(req: express.Request, name: string): string | undefined {
  const values = (req.headers.cookie ?? '')
    .split(';')
    .map(v => v.trim())
    .filter(v => v.startsWith(name + '='));
  if (values.length !== 1) return;
  const v = values[0]!.slice(name.length + 1);
  return /^[a-zA-Z0-9_-]{43}$/.test(v) ? v : undefined;
}
function setCookie(res: express.Response, name: string, value: string, seconds: number) {
  res.append('Set-Cookie', `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`);
}
type OperatorInventory = {
  instances: (after: string | null) => ReturnType<typeof listRegistryInstances>;
  placements: (instanceId: string, after: string | null) => ReturnType<typeof listRegistryPlacements>;
};
export function createGatewayApp(
  config: GatewayConfig,
  store: GatewayStore,
  oidc: OidcLogin,
  households: HouseholdClient,
  webRoot = join(process.cwd(), 'dist/web'),
  onboarding?: Pick<OnboardingService, 'create' | 'leave' | 'pending'>,
  invitations?: Pick<GatewayInvitations, 'create' | 'list' | 'revoke' | 'respond'>,
  members?: Pick<GatewayMembers, 'list' | 'change' | 'operations'>,
  relationships?: Pick<GatewayRelationships, 'execute' | 'list'>,
  consent?: Pick<GatewayConsent, 'execute' | 'state' | 'grant' | 'restrict' | 'revokeSession' | 'revokeSessionHash'>,
  workspace?: Pick<GatewayWorkspace, 'read' | 'execute'>,
  library?: Pick<GatewayLibrary, 'list' | 'execute'>,
  routines?: Pick<GatewayRoutines, 'list' | 'execute'>,
  catalog?: Pick<GatewayCatalog, 'execute'>,
  partner?: Pick<GatewayPartner, 'execute'>,
  smtp?: Pick<SmtpSettings, 'status' | 'save' | 'verify' | 'testMail'>,
  inventory?: OperatorInventory,
  exportPersonal?: (session: Session) => ReturnType<typeof personalExport>,
  webPush?: WebPushDevices,
  accountDeletion?: Pick<AccountDeletion, 'request'>,
  streamExport?: (session: Session, write: (chunk: string) => Promise<void>) => Promise<void>,
  moderation?: Pick<Moderation, 'report' | 'reports' | 'close' | 'setSuspended'>,
  exchange?: Pick<GatewayExchange, 'execute' | 'read'>,
  authority?: Pick<GatewayAuthority, 'execute' | 'list' | 'habits' | 'progress' | 'shop'>,
  proof?: Pick<GatewayProof, 'upload' | 'view' | 'remove'>,
  admin?: AdminConsole,
  maintenance?: Pick<GatewayMaintenance, 'gateway' | 'status' | 'instances' | 'runInstance'>,
  accountSecurity?: Pick<AccountSecurity, 'overview' | 'remove' | 'links'>,
  calendarFeeds?: Pick<CalendarFeeds, 'status' | 'issue' | 'revoke' | 'resolve'>,
  plans?: Pick<
    HouseholdPlans,
    | 'view'
    | 'quote'
    | 'changeLevel'
    | 'cancelOwn'
    | 'credit'
    | 'setExtraMembers'
    | 'operatorSubscription'
    | 'operatorView'
  >,
) {
  const app = express();
  headers(app, new URL(config.publicOrigin).protocol === 'https:');
  app.set('trust proxy', config.trustedProxyAddresses);
  function loginFailure(req: express.Request, res: express.Response, status: number, code: string, key: MessageKey) {
    if (req.get('accept')?.includes('text/html')) {
      const t = createTranslator(config.locale.language),
        escape = (value: string) =>
          value.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);
      res
        .status(status)
        .type('html')
        .send(
          `<!doctype html><html lang="${config.locale.language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(t('app.title'))}</title><main><h1>${escape(t('app.title'))}</h1><p>${escape(t(key))}</p><a href="/">${escape(t('portal.return'))}</a></main></html>`,
        );
    } else res.status(status).json({code, messageKey: key});
  }

  app.get('/health/live', (_req, res) => {
    res.json({status: 'alive'});
  });
  app.get('/health/ready', async (_req, res) => {
    try {
      await store.probe();
      res.json({status: 'ready'});
    } catch {
      res.status(503).json({status: 'unavailable', messageKey: 'errors.unavailable'});
    }
  });
  if (config.site) siteRoutes(app, config.site, config.publicOrigin, config.locale.language);
  app.use((req, res, next) => {
    if (req.get('host') !== new URL(config.publicOrigin).host) {
      res.status(400).json({code: 'invalid_host', messageKey: 'errors.request'});
      return;
    }
    next();
  });
  app.get('/api/status', async (req, res) => {
    let readiness = 'unavailable';
    try {
      await store.probe();
      readiness = 'ready';
    } catch {}
    // The exact deployed revision is shown to signed-in people only; anonymous callers get the version.
    const id = cookie(req, SESSION);
    let signedIn = false;
    if (id)
      try {
        signedIn = !!(await store.session(id, config.session.idleSeconds, config.session.requireVerifiedEmail));
      } catch {}
    res.json({
      component: 'gateway',
      version: manifest.version,
      readiness,
      authentication: 'oidc',
      locale: config.locale,
      deployment: signedIn ? await readDeploymentInfo() : null,
      announcement: admin ? await admin.announcement() : null,
    });
  });
  app.get(['/auth/login', '/auth/operator', '/auth/reauth'], async (req, res) => {
    if (req.path === '/auth/operator' && !config.operatorSubjects.length) {
      loginFailure(req, res, 404, 'not_found', 'errors.notFound');
      return;
    }
    if (!(await store.throttle(req.ip ?? 'unknown'))) {
      loginFailure(req, res, 429, 'rate_limited', 'errors.rateLimited');
      return;
    }
    const binding = token(),
      attempt = {state: token(), nonce: token(), verifier: token()};
    try {
      // Operator sign-in with a configured operator flow (docs/OPERATOR_ACCESS.md): Identity runs that flow
      // first, which always asks for a second factor and signs in again, then continues to the normal
      // authorization request. `prompt=login` is left out there, because it would run the default sign-in
      // flow once more, where a remembered second factor is skipped.
      const operatorFlow = req.path === '/auth/operator' ? config.oidc.operatorFlow : undefined;
      let url = await oidc.start(attempt, req.path !== '/auth/login' && !operatorFlow);
      if (operatorFlow) {
        const authorize = new URL(url),
          flow = new URL('/if/flow/' + operatorFlow + '/', authorize.origin);
        flow.searchParams.set('next', authorize.pathname + authorize.search);
        url = flow.href;
      }
      // The installed app asks for its longer session; operator sign-in always gets a browser session and
      // returns to the operator console instead of the dynamic.
      const client = req.path === '/auth/operator' ? 'operator' : req.query.client === 'app' ? 'app' : 'browser';
      await store.beginLogin(binding, attempt, client);
      setCookie(res, LOGIN, binding, 300);
      res.redirect(302, url);
    } catch {
      loginFailure(req, res, 503, 'login_unavailable', 'errors.loginUnavailable');
    }
  });
  // Remembers an invitation across sign-in so it can admit a new account while registration is closed.
  app.post('/api/auth/invitation', express.json({limit: 512, strict: true, inflate: false}), (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (
      req.get('origin') !== config.publicOrigin ||
      !body ||
      Object.keys(body).sort().join(',') !== 'invitationId,token' ||
      !uuid(body.invitationId) ||
      typeof body.token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(body.token)
    ) {
      res.status(400).json({code: 'invalid_invitation', messageKey: 'errors.request'});
      return;
    }
    setCookie(res, INVITE, `${body.invitationId}.${hash(body.token)}`, 1800);
    res.status(204).end();
  });
  app.get('/auth/oidc/callback', async (req, res) => {
    const binding = cookie(req, LOGIN);
    setCookie(res, LOGIN, '', 0);
    // Build from preserved configuration, never Host/X-Forwarded-Host or a returnTo URL.
    const url = new URL(req.originalUrl, config.publicOrigin),
      states = url.searchParams.getAll('state');
    if (!binding || states.length !== 1) {
      loginFailure(req, res, 400, 'login_failed', 'errors.loginFailed');
      return;
    }
    const attempt = await store.consumeLogin(binding, states[0]!);
    if (!attempt) {
      loginFailure(req, res, 400, 'login_failed', 'errors.loginFailed');
      return;
    }
    try {
      const identity = await oidc.finish(url, attempt),
        email = normalizeEmail(identity.verifiedEmail);
      if (config.session.requireVerifiedEmail && !email) {
        loginFailure(req, res, 403, 'email_verification_required', 'account.verifyEmail');
        return;
      }
      const operator = identity.issuer === config.oidc.issuer && config.operatorSubjects.includes(identity.subject);
      const invite = inviteCookie(req);
      if (invite) setCookie(res, INVITE, '', 0);
      if (
        admin &&
        !operator &&
        (await admin.registrationClosedFor(identity.issuer, identity.subject)) &&
        !(invite && email && (await admin.invitationAdmits(invite.invitationId, invite.tokenHash, email)))
      ) {
        loginFailure(req, res, 403, 'registration_closed', 'errors.registrationClosed');
        return;
      }
      const account = await store.account(
        identity.issuer,
        identity.subject,
        identity.name,
        email,
        identity.identityUser,
      );
      const previous = cookie(req, SESSION);
      if (previous) await store.logout(previous);
      const bounds = attempt.client === 'app' ? config.session.app : config.session;
      const sessionToken = token();
      await store.createSession(
        sessionToken,
        account,
        token(),
        bounds.idleSeconds,
        bounds.absoluteSeconds,
        email,
        identity.mfaAt,
        identity.authAt,
      );
      setCookie(res, SESSION, sessionToken, bounds.absoluteSeconds);
      res.redirect(303, attempt.client === 'operator' ? '/operator' : '/');
    } catch {
      loginFailure(req, res, 400, 'login_failed', 'errors.loginFailed');
    }
  });
  async function authenticate(req: express.Request, res: express.Response): Promise<Session | undefined> {
    const id = cookie(req, SESSION),
      session = id
        ? await store.session(id, config.session.idleSeconds, config.session.requireVerifiedEmail)
        : undefined;
    if (!session) {
      res.status(401).json({code: 'authentication_required', messageKey: 'errors.authenticationRequired'});
      return;
    }
    return session;
  }
  function csrfAllowed(req: express.Request, session: Session) {
    const csrf = req.get('x-csrf-token');
    return (
      req.get('origin') === config.publicOrigin &&
      !!csrf &&
      Buffer.byteLength(csrf) === Buffer.byteLength(session.csrfToken) &&
      timingSafeEqual(Buffer.from(csrf), Buffer.from(session.csrfToken))
    );
  }
  async function authorizeOperator(req: express.Request, res: express.Response) {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!(await store.operatorAuthorized?.(cookie(req, SESSION)!, config.oidc.issuer, config.operatorSubjects))) {
      res.status(403).json({code: 'operator_authentication_required', messageKey: 'operator.authenticationRequired'});
      return;
    }
    return session;
  }
  app.get('/api/operator/session', async (req, res) => {
    const id = cookie(req, SESSION);
    if (
      id &&
      store.operatorDenial &&
      !(await store.operatorAuthorized?.(id, config.oidc.issuer, config.operatorSubjects))
    ) {
      // Say why, so the console does not show the same sign-in screen without explanation.
      const reason = await store.operatorDenial(id, config.oidc.issuer, config.operatorSubjects);
      if (reason) {
        res
          .status(reason === 'signedOut' ? 401 : 403)
          .json({code: 'operator_authentication_required', reason, messageKey: 'operator.authenticationRequired'});
        return;
      }
    }
    if (await authorizeOperator(req, res)) res.json({authorized: true});
  });
  app.get(['/api/operator/instances', '/api/operator/instances/:id/placements'], async (req, res) => {
    if (!(await authorizeOperator(req, res))) return;
    const {id} = req.params;
    const after = req.query.after;
    if (
      Object.keys(req.query).some(key => key !== 'after') ||
      (after !== undefined && !uuid(after)) ||
      (id !== undefined && !uuid(id))
    ) {
      res.status(400).json({code: 'invalid_inventory_request', messageKey: 'errors.request'});
      return;
    }
    const result = id ? await inventory?.placements(id, after ?? null) : await inventory?.instances(after ?? null);
    if (!result) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    res.json(result);
  });
  app.get(
    '/api/operator/smtp',
    operatorRoute('smtp', async (_req, res) => {
      if (!smtp) {
        res.json({configured: false});
        return;
      }
      res.json({configured: true, ...(await smtp.status())});
    }),
  );
  app.post(
    '/api/operator/smtp/:action',
    express.json({limit: 4096, strict: true, inflate: false}),
    async (req, res) => {
      const session = await authorizeOperator(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      if (!smtp || !['save', 'verify', 'test'].includes(req.params.action)) {
        res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
        return;
      }
      const action = req.params.action;
      const changes = action === 'save' ? smtpChanges(req.body) : undefined;
      const recipient =
        action === 'test' && req.body && Object.keys(req.body).length === 1 ? normalizeEmail(req.body.to) : undefined;
      if ((action === 'save' && !changes) || (action === 'test' && !recipient)) {
        res.status(400).json({code: 'invalid_smtp_settings', messageKey: 'operator.smtpInvalid'});
        return;
      }
      if (!(await store.throttle('operator.smtp:' + action, action === 'test' ? 3 : 10))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      try {
        if (changes) {
          if (!(await smtp.save(session.account.id, changes))) {
            res.status(400).json({code: 'invalid_smtp_settings', messageKey: 'operator.smtpInvalid'});
            return;
          }
        } else if (recipient) await smtp.testMail(recipient);
        else await smtp.verify();
      } catch {
        // The relay refused or could not be reached; no relay detail is passed to the browser.
        process.stderr.write(JSON.stringify({code: 'operator.failed', section: 'smtp.' + action}) + '\n');
        res.status(502).json({code: 'smtp_failed', messageKey: 'operator.smtpFailed'});
        return;
      }
      res.status(204).end();
    },
  );
  // Abuse reports and limited account actions. Operators never receive household content.
  // A failing part of the console answers with its own error and leaves a code in the service log,
  // so one broken section never hides the rest.
  function operatorRoute(
    name: string,
    handler: (req: express.Request, res: express.Response, session: Session) => Promise<void>,
  ) {
    return async (req: express.Request, res: express.Response) => {
      const session = await authorizeOperator(req, res);
      if (!session) return;
      if (req.method !== 'GET' && !csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      try {
        await handler(req, res, session);
      } catch {
        process.stderr.write(JSON.stringify({code: 'operator.failed', section: name}) + '\n');
        if (!res.headersSent) res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
      }
    };
  }
  const invalid = (res: express.Response) => {
    res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
  };
  // Household plans (docs/HOUSEHOLD_PLANS.md): operator detail, grants, extra members and subscription control.
  app.get(
    '/api/operator/households/:id/plan',
    operatorRoute('plan', async (req, res) => {
      if (!plans || !uuid(req.params.id)) {
        invalid(res);
        return;
      }
      try {
        res.json(await plans.operatorView(req.params.id));
      } catch (error) {
        if (error instanceof PlanError) {
          res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
          return;
        }
        throw error;
      }
    }),
  );
  app.post(
    '/api/operator/households/:id/plan',
    express.json({limit: 256, strict: true, inflate: false}),
    operatorRoute('plan.change', async (req, res, session) => {
      const b = req.body as Record<string, unknown> | undefined,
        id = req.params.id;
      if (!plans || !uuid(id) || !b || typeof b.action !== 'string') {
        invalid(res);
        return;
      }
      try {
        if (
          b.action === 'grant' &&
          Object.keys(b).sort().join(',') === 'action,months,tier' &&
          paidTiers.includes(b.tier as PaidTier) &&
          Number.isInteger(b.months)
        )
          await plans.credit(id, b.tier as PaidTier, b.months as number, 'operator', {operatorId: session.account.id});
        else if (
          b.action === 'members' &&
          Object.keys(b).sort().join(',') === 'action,extra' &&
          Number.isInteger(b.extra)
        )
          await plans.setExtraMembers(session.account.id, id, b.extra as number);
        else if (['pause', 'resume', 'stop'].includes(b.action) && Object.keys(b).join(',') === 'action')
          await plans.operatorSubscription(session.account.id, id, b.action as 'pause' | 'resume' | 'stop');
        else {
          invalid(res);
          return;
        }
        res.json(await plans.operatorView(id));
      } catch (error) {
        if (error instanceof PlanError) {
          res.status(error.kind === 'invalid' ? 400 : error.kind === 'conflict' ? 409 : 404).json({
            code: 'plan_' + error.kind,
            messageKey: 'plan.' + (error.kind === 'conflict' ? 'conflict' : 'failed'),
          });
          return;
        }
        throw error;
      }
    }),
  );
  const missing = (res: express.Response) => {
    res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
  };
  app.get(
    '/api/operator/reports',
    operatorRoute('reports', async (req, res) => {
      const query = reportQuery(req.query as Record<string, unknown>);
      if (!query) {
        invalid(res);
        return;
      }
      if (admin) {
        res.json(await admin.reports(query));
        return;
      }
      if (!moderation || query.category) {
        missing(res);
        return;
      }
      res.json(await moderation.reports(query.state, query.after ?? null));
    }),
  );
  app.get(
    '/api/operator/reports/:id',
    operatorRoute('report', async (req, res) => {
      if (!uuid(req.params.id) || Object.keys(req.query).length) {
        invalid(res);
        return;
      }
      const report = await admin?.report(req.params.id as string);
      if (!report) {
        missing(res);
        return;
      }
      res.json(report);
    }),
  );
  app.post(
    '/api/operator/reports/:id/notes',
    express.json({limit: 4096, strict: true, inflate: false}),
    operatorRoute('report.note', async (req, res, session) => {
      const body = req.body as Record<string, unknown> | undefined;
      if (
        !admin ||
        !uuid(req.params.id) ||
        !body ||
        Object.keys(body).sort().join(',') !== 'body,operationId' ||
        !uuid(body.operationId) ||
        typeof body.body !== 'string' ||
        body.body !== body.body.trim() ||
        !body.body ||
        [...body.body].length > 2000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(body.body) ||
        disguisedText(body.body)
      ) {
        invalid(res);
        return;
      }
      res
        .status(
          (await admin.addNote(
            session.account.id,
            req.params.id as string,
            (body.operationId as string).toLowerCase(),
            body.body,
          ))
            ? 204
            : 404,
        )
        .end();
    }),
  );
  app.post(
    '/api/operator/reports/:id/reopen',
    express.json({limit: 64, strict: true, inflate: false}),
    operatorRoute('report.reopen', async (req, res, session) => {
      if (!admin || !uuid(req.params.id) || Object.keys(req.body ?? {}).length) {
        invalid(res);
        return;
      }
      res.status((await admin.reopen(session.account.id, req.params.id as string)) ? 204 : 409).end();
    }),
  );
  app.post(
    '/api/operator/reports/:id/delete',
    express.json({limit: 64, strict: true, inflate: false}),
    operatorRoute('report.delete', async (req, res, session) => {
      if (!admin || !uuid(req.params.id) || Object.keys(req.body ?? {}).length) {
        invalid(res);
        return;
      }
      res.status((await admin.deleteReport(session.account.id, req.params.id as string)) ? 204 : 404).end();
    }),
  );
  app.get(
    '/api/operator/operators',
    operatorRoute('operators', async (req, res) => {
      if (Object.keys(req.query).length) {
        invalid(res);
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      res.json(await admin.operators());
    }),
  );
  app.post(
    '/api/operator/operators/:id/:action',
    express.json({limit: 64, strict: true, inflate: false}),
    operatorRoute('operators.change', async (req, res, session) => {
      const action = req.params.action;
      if (
        !admin ||
        !uuid(req.params.id) ||
        !['grant', 'revoke'].includes(action as string) ||
        Object.keys(req.body ?? {}).length
      ) {
        invalid(res);
        return;
      }
      if (!(await store.throttle('operator.grants:' + session.account.id, 20))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      const changed =
        action === 'grant'
          ? await admin.grantOperator(session.account.id, req.params.id as string)
          : await admin.revokeOperator(session.account.id, req.params.id as string);
      res.status(changed ? 204 : 409).end();
    }),
  );
  app.get(
    '/api/operator/maintenance',
    operatorRoute('maintenance', async (req, res) => {
      if (Object.keys(req.query).length) {
        invalid(res);
        return;
      }
      if (!maintenance) {
        missing(res);
        return;
      }
      const [gateway, instances] = await Promise.all([maintenance.status(), maintenance.instances()]);
      res.json({gateway, ...instances});
    }),
  );
  app.post(
    '/api/operator/maintenance/run',
    express.json({limit: 256, strict: true, inflate: false}),
    operatorRoute('maintenance.run', async (req, res, session) => {
      const body = req.body as Record<string, unknown> | undefined;
      if (
        !maintenance ||
        !body ||
        Object.keys(body).sort().join(',') !== 'dry,target' ||
        typeof body.dry !== 'boolean' ||
        (body.target !== 'gateway' && !uuid(body.target))
      ) {
        invalid(res);
        return;
      }
      if (!(await store.throttle('operator.maintenance:' + session.account.id, 10))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      if (body.target === 'gateway') {
        res.json({
          target: 'gateway',
          dry: body.dry,
          counts: await maintenance.gateway('operator', body.dry, session.account.id),
        });
        return;
      }
      const counts = await maintenance.runInstance(session.account.id, (body.target as string).toLowerCase(), body.dry);
      if (!counts) {
        missing(res);
        return;
      }
      res.json({target: body.target, dry: body.dry, counts});
    }),
  );
  app.get(
    '/api/operator/overview',
    operatorRoute('overview', async (req, res) => {
      if (Object.keys(req.query).length) {
        invalid(res);
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      res.json(await admin.overview());
    }),
  );
  app.get(
    '/api/operator/accounts',
    operatorRoute('accounts', async (req, res) => {
      const query = accountQuery(req.query as Record<string, unknown>);
      if (!query) {
        invalid(res);
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      res.json(await admin.accounts(query));
    }),
  );
  app.get(
    '/api/operator/accounts/:id',
    operatorRoute('account', async (req, res) => {
      if (!uuid(req.params.id) || Object.keys(req.query).length) {
        invalid(res);
        return;
      }
      const account = await admin?.account(req.params.id as string);
      if (!account) {
        missing(res);
        return;
      }
      res.json(account);
    }),
  );
  app.get(
    '/api/operator/households',
    operatorRoute('households', async (req, res) => {
      const after = req.query.after;
      if (Object.keys(req.query).some(k => k !== 'after') || (after !== undefined && !uuid(after))) {
        invalid(res);
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      res.json(await admin.households((after as string | undefined) ?? null));
    }),
  );
  app.get(
    '/api/operator/events',
    operatorRoute('events', async (req, res) => {
      const after = req.query.after;
      if (Object.keys(req.query).some(k => k !== 'after') || (after !== undefined && !uuid(after))) {
        invalid(res);
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      res.json(await admin.events((after as string | undefined) ?? null));
    }),
  );
  app.get(
    '/api/operator/settings',
    operatorRoute('settings', async (req, res) => {
      if (Object.keys(req.query).length) {
        invalid(res);
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      res.json(await admin.settings());
    }),
  );
  app.put(
    '/api/operator/settings',
    express.json({limit: 2048, strict: true, inflate: false}),
    operatorRoute('settings.save', async (req, res, session) => {
      const input = settingsInput(req.body);
      if (!input) {
        res.status(400).json({code: 'invalid_settings', messageKey: 'operator.settingsInvalid'});
        return;
      }
      if (!admin) {
        missing(res);
        return;
      }
      const saved = await admin.saveSettings(session.account.id, input);
      if (!saved) {
        res.status(409).json({code: 'settings_conflict', messageKey: 'operator.settingsConflict'});
        return;
      }
      res.json(saved);
    }),
  );
  app.post(
    '/api/operator/reports/:id/close',
    express.json({limit: 256, strict: true, inflate: false}),
    async (req, res) => {
      const session = await authorizeOperator(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const resolution = req.body?.resolution;
      if (
        !moderation ||
        !uuid(req.params.id) ||
        Object.keys(req.body ?? {}).join(',') !== 'resolution' ||
        !(reportResolutions as readonly unknown[]).includes(resolution)
      ) {
        res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
        return;
      }
      res.status((await moderation.close(session.account.id, req.params.id, resolution)) ? 204 : 409).end();
    },
  );
  app.post(
    '/api/operator/accounts/:id/:action',
    express.json({limit: 64, strict: true, inflate: false}),
    async (req, res) => {
      const session = await authorizeOperator(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      if (!moderation || !uuid(req.params.id) || !['suspend', 'restore'].includes(req.params.action)) {
        res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
        return;
      }
      if (!(await store.throttle('operator.account:' + session.account.id, 20))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res
        .status(
          (await moderation.setSuspended(session.account.id, req.params.id, req.params.action === 'suspend'))
            ? 204
            : 409,
        )
        .end();
    },
  );
  app.post('/api/account/report', express.json({limit: 4096, strict: true, inflate: false}), async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const input = reportInput(req.body);
    if (!input || !moderation) {
      res.status(400).json({code: 'invalid_report', messageKey: 'account.reportInvalid'});
      return;
    }
    // A household can only be named by someone who can currently access it.
    if (input.householdId && !(await store.placement(session.account.id, input.householdId))) {
      res.status(400).json({code: 'invalid_report', messageKey: 'account.reportInvalid'});
      return;
    }
    if (!(await store.throttle('account.report:' + session.account.id, 5))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    try {
      if (!(await moderation.report(session.account.id, input))) {
        res.status(409).json({code: 'conflict', messageKey: 'errors.commandConflict'});
        return;
      }
      res.status(201).json({status: 'received', messageKey: 'account.reportReceived'});
    } catch {
      res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
    }
  });
  function onboardingFailure(res: express.Response, error: unknown) {
    if (error instanceof OnboardingError) {
      const status = {conflict: 409, limit: 409, unavailable: 503, denied: 404}[error.kind];
      const key: MessageKey =
        error.kind === 'limit'
          ? 'onboarding.limit'
          : error.kind === 'unavailable'
            ? 'onboarding.noInstance'
            : error.kind === 'conflict'
              ? 'errors.commandConflict'
              : 'errors.notFound';
      res.status(status).json({code: 'onboarding_' + error.kind, messageKey: key});
    } else res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
  }
  app.get('/api/session', async (req, res) => {
    const session = await authenticate(req, res);
    if (session) res.json(session);
  });
  app.get('/api/account/push', async (req, res) => {
    if (!(await authenticate(req, res))) return;
    res.json({publicKey: webPush?.publicKey ?? null});
  });
  app.post('/api/account/push/:action', express.json({limit: 2500, strict: true, inflate: false}), async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    if (!webPush || !['subscribe', 'status', 'unsubscribe', 'test'].includes(req.params.action)) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    const sessionToken = cookie(req, SESSION)!;
    if (req.params.action === 'subscribe') {
      const subscription = pushSubscription(req.body);
      if (subscription) {
        if (!(await store.throttle('push.subscribe:' + session.account.id, 10))) {
          res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
          return;
        }
        if (await webPush.subscribe(sessionToken, subscription)) {
          res.status(204).end();
          return;
        }
        res.status(401).json({code: 'authentication_required', messageKey: 'errors.authenticationRequired'});
        return;
      }
    } else {
      const endpoint = req.body && Object.keys(req.body).join(',') === 'endpoint' && pushEndpoint(req.body.endpoint);
      if (endpoint) {
        if (req.params.action === 'status') {
          res.json({active: await webPush.status(sessionToken, endpoint)});
          return;
        }
        if (req.params.action === 'unsubscribe') {
          await webPush.unsubscribe(sessionToken, endpoint);
          res.status(204).end();
          return;
        }
        if (
          (await store.throttle('push.test:' + session.account.id, 3)) &&
          (await webPush.queueTest(sessionToken, endpoint))
        ) {
          res.status(202).end();
          return;
        }
        res.status(409).json({code: 'push_not_queued', messageKey: 'push.testUnavailable'});
        return;
      }
    }
    res.status(400).json({code: 'invalid_push_subscription', messageKey: 'push.failed'});
  });
  app.put('/api/account/presentation', express.json({limit: 1024, strict: true, inflate: false}), async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const value = accountPresentation(req.body);
    if (value === undefined) {
      res.status(400).json({code: 'invalid_presentation', messageKey: 'account.presentationInvalid'});
      return;
    }
    if (!(await store.throttle('account.presentation:' + session.account.id))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    await store.updateAccountPresentation(session.account.id, value);
    res.json({presentation: value});
  });
  app.post(
    '/api/account/adult-confirmation',
    express.json({limit: 256, strict: true, inflate: false}),
    async (req, res) => {
      const session = await authenticate(req, res);
      if (!session) return;
      if (
        !csrfAllowed(req, session) ||
        !req.body ||
        Object.keys(req.body).join(',') !== 'adult' ||
        req.body.adult !== true ||
        !store.confirmAdult
      ) {
        res.status(400).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      await store.confirmAdult(session.account.id);
      res.json({adultConfirmed: true});
    },
  );
  accountSecurityRoutes(app, store, accountSecurity, authenticate, csrfAllowed, req => cookie(req, SESSION));
  app.put('/api/account/display-name', express.json({limit: 1024, strict: true, inflate: false}), async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const name = preferredDisplayName(req.body);
    if (name === undefined) {
      res.status(400).json({code: 'invalid_display_name', messageKey: 'account.displayNameInvalid'});
      return;
    }
    if (!(await store.throttle('account.presentation:' + session.account.id))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    const displayName = await store.updatePreferredName?.(session.account.id, name);
    if (displayName === undefined) {
      res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
      return;
    }
    res.json({displayName, preferredName: name});
  });
  app.post('/api/account/export', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const token = cookie(req, SESSION)!;
    if (!(await store.recentlyAuthenticated?.(token))) {
      res.status(403).json({code: 'recent_authentication_required', messageKey: 'account.exportReauthenticate'});
      return;
    }
    if (!(await store.throttle('account.export:' + session.account.id, 2))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    if (streamExport) {
      // Version 2 streams the complete export; nothing is retained on the gateway.
      res.attachment('pactaris-personal-export.json').type('application/json');
      try {
        await streamExport(
          session,
          chunk =>
            new Promise<void>(resolve => {
              if (res.write(chunk)) resolve();
              else res.once('drain', () => resolve());
            }),
        );
        res.end();
      } catch {
        res.destroy();
      }
      return;
    }
    if (!exportPersonal) throw Error('account.export_unavailable');
    const data = await exportPersonal(session);
    if (!(await store.recentlyAuthenticated?.(token))) {
      res.status(403).json({code: 'recent_authentication_required', messageKey: 'account.exportReauthenticate'});
      return;
    }
    res.attachment('pactaris-personal-export.json').json(data);
  });
  // Account-wide deletion: fresh provider authentication, no blocking sole-owner households.
  app.post('/api/account/delete', express.json({limit: 256, strict: true, inflate: false}), async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const token = cookie(req, SESSION)!;
    if (!(await store.recentlyAuthenticated?.(token))) {
      res.status(403).json({code: 'recent_authentication_required', messageKey: 'account.deleteReauthenticate'});
      return;
    }
    if (!(await store.throttle('account.delete:' + session.account.id, 3))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    let input: {operationId: string};
    try {
      input = accountInput(req.body);
    } catch {
      res.status(400).json({code: 'request_invalid', messageKey: 'errors.request'});
      return;
    }
    try {
      if (!accountDeletion) throw new AccountDeletionError('unavailable');
      const result = await accountDeletion.request(session.account.id, input.operationId);
      if (result.status === 'blocked') {
        res.status(409).json({
          code: 'account_delete_blocked',
          messageKey: 'account.deleteBlocked',
          householdIds: result.blockedHouseholds,
        });
        return;
      }
      consent?.revokeSession(token);
      setCookie(res, SESSION, '', 0);
      res.status(202).json({status: 'pending', messageKey: 'account.deletePending'});
    } catch {
      res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
    }
  });
  app.get('/api/account/sessions', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    res.json(
      await store.sessionsForAccount(session.account.id, cookie(req, SESSION)!, config.session.requireVerifiedEmail),
    );
  });
  app.delete('/api/account/sessions/:id', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    if (!uuid(req.params.id)) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    const removed = await store.revokeSessionById(session.account.id, cookie(req, SESSION)!, req.params.id);
    if (removed) consent?.revokeSessionHash(removed);
    res.status(204).end();
  });
  app.post('/api/account/revoke-other-sessions', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const removed = await store.revokeOtherSessions(session.account.id, cookie(req, SESSION)!);
    for (const sessionHash of removed) consent?.revokeSessionHash(sessionHash);
    res.status(204).end();
  });
  app.post('/auth/logout', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    consent?.revokeSession(cookie(req, SESSION)!);
    await store.logout(cookie(req, SESSION)!);
    setCookie(res, SESSION, '', 0);
    res.status(204).end();
  });
  app.use('/api/households', express.json({limit: 4096, strict: true, inflate: false}));
  app.get('/api/households/operations', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!onboarding) {
      onboardingFailure(res, undefined);
      return;
    }
    try {
      res.json({operations: await onboarding.pending(session.account.id)});
    } catch (error) {
      onboardingFailure(res, error);
    }
  });
  app.post('/api/households', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const input = req.body;
    if (
      !input ||
      Object.keys(input).sort().join(',') !== 'name,operationId' ||
      !uuid(input.operationId) ||
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name !== input.name.trim() ||
      [...input.name].length > 120 ||
      /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(input.name) ||
      disguisedText(input.name)
    ) {
      res.status(400).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    if (session.adultConfirmed === false) {
      res.status(403).json({code: 'adult_confirmation_required', messageKey: 'account.adultRequired'});
      return;
    }
    if (!onboarding) {
      onboardingFailure(res, undefined);
      return;
    }
    if (!(await store.throttle('onboarding.create:' + session.account.id))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    try {
      const operation = await onboarding.create(session.account.id, input.operationId, input.name);
      if (operation.status === 'released') {
        res.status(409).json({code: 'operation_closed', messageKey: 'onboarding.closed'});
        return;
      }
      res.status(operation.status === 'pending' ? 202 : 201).json(operation);
    } catch (error) {
      onboardingFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/leave', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const input = req.body,
      id = req.params.householdId;
    if (!uuid(id) || !input || Object.keys(input).join(',') !== 'operationId' || !uuid(input.operationId)) {
      res.status(400).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    if (!onboarding) {
      onboardingFailure(res, undefined);
      return;
    }
    try {
      const operation = await onboarding.leave(session.account.id, id, input.operationId);
      res.status(operation.status === 'pending' ? 202 : 200).json(operation);
    } catch (error) {
      onboardingFailure(res, error);
    }
  });
  app.get('/api/households', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    const after = req.query.after;
    if (after !== undefined && !uuid(after)) {
      res.status(400).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const placements = await store.placements(session.account.id, after as string | undefined),
      page = placements.slice(0, 25);
    const result: Array<{id: string; name: string; icon?: string | null; iconColor?: string | null}> = [];
    let partial = false;
    for (let start = 0; start < page.length; start += 5) {
      const responses = await Promise.allSettled(
        page.slice(start, start + 5).map(p => households.summary(session.account.id, p)),
      );
      for (const r of responses) {
        if (r.status === 'rejected') partial = true;
        else if (r.value)
          result.push({
            id: r.value.id,
            name: r.value.name,
            icon: r.value.icon ?? null,
            iconColor: r.value.iconColor ?? null,
          });
      }
    }
    res.json({households: result, partial, nextCursor: placements.length > 25 ? page.at(-1)!.householdId : null});
  });
  app.get('/api/households/:householdId', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    const id = req.params.householdId;
    if (!uuid(id)) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    const placement = await store.placement(session.account.id, id);
    if (!placement) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    try {
      const summary = await households.summary(session.account.id, placement);
      if (!summary) {
        res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
        return;
      }
      res.json({id: summary.id, name: summary.name, icon: summary.icon ?? null, iconColor: summary.iconColor ?? null});
    } catch {
      res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
    }
  });

  function inviteFailure(res: express.Response, error: unknown) {
    const kind = error instanceof InvitationError ? error.kind : 'unavailable';
    const statuses = {invalid: 400, denied: 404, conflict: 409, capacity: 409, proof: 403, unavailable: 503};
    res.status(statuses[kind]).json({code: 'invite_' + kind, messageKey: ('invitations.' + kind) as MessageKey});
  }
  app.use('/api/invitations', express.json({limit: 4096, strict: true, inflate: false}));
  app.get('/api/households/:householdId/invitations', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!uuid(req.params.householdId)) {
      inviteFailure(res, new InvitationError('invalid'));
      return;
    }
    try {
      if (!invitations) throw new InvitationError('unavailable');
      res.json(await invitations.list(session.account.id, req.params.householdId));
    } catch (error) {
      inviteFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/invitations', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const body = req.body;
    if (
      !uuid(req.params.householdId) ||
      !body ||
      Object.keys(body).sort().join(',') !== 'email,operationId,token' ||
      !uuid(body.operationId) ||
      typeof body.token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(body.token) ||
      !normalizeEmail(body.email)
    ) {
      inviteFailure(res, new InvitationError('invalid'));
      return;
    }
    if (!(await store.throttle('invite:' + session.account.id))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    try {
      if (!invitations) throw new InvitationError('unavailable');
      res
        .status(201)
        .json(
          await invitations.create(
            session.account.id,
            req.params.householdId,
            body.operationId,
            body.token,
            body.email,
          ),
        );
    } catch (error) {
      inviteFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/invitations/:invitationId/revoke', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const body = req.body;
    if (
      !uuid(req.params.householdId) ||
      !uuid(req.params.invitationId) ||
      !body ||
      Object.keys(body).join(',') !== 'operationId' ||
      !uuid(body.operationId)
    ) {
      inviteFailure(res, new InvitationError('invalid'));
      return;
    }
    try {
      if (!invitations) throw new InvitationError('unavailable');
      res.json(
        await invitations.revoke(session.account.id, req.params.householdId, req.params.invitationId, body.operationId),
      );
    } catch (error) {
      inviteFailure(res, error);
    }
  });
  app.post('/api/invitations/:invitationId/:action', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const action = req.params.action,
      body = req.body,
      expected =
        action === 'preview' ? 'token' : action === 'accept' ? 'operationId,termsVersion,token' : 'operationId,token';
    if (
      !uuid(req.params.invitationId) ||
      !['preview', 'accept', 'decline'].includes(action) ||
      !body ||
      Object.keys(body).sort().join(',') !== expected ||
      typeof body.token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(body.token) ||
      (action !== 'preview' && !uuid(body.operationId)) ||
      (action === 'accept' && (typeof body.termsVersion !== 'string' || !/^[1-9][0-9]{0,15}$/.test(body.termsVersion)))
    ) {
      inviteFailure(res, new InvitationError('invalid'));
      return;
    }
    if (action === 'accept' && session.adultConfirmed === false) {
      res.status(403).json({code: 'adult_confirmation_required', messageKey: 'account.adultRequired'});
      return;
    }
    if (!(await store.throttle('invite:' + session.account.id))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    try {
      if (!invitations) throw new InvitationError('unavailable');
      res.json(
        await invitations.respond(
          session.account.id,
          cookie(req, SESSION)!,
          req.params.invitationId,
          action === 'preview' ? 'invitePreview' : action === 'accept' ? 'inviteAccept' : 'inviteDecline',
          body.token,
          action === 'preview' ? randomUUID() : body.operationId,
          body.termsVersion,
        ),
      );
    } catch (error) {
      inviteFailure(res, error);
    }
  });

  function memberFailure(res: express.Response, error: unknown) {
    const kind = error instanceof MemberError ? error.kind : 'unavailable';
    res
      .status({invalid: 400, denied: 404, conflict: 409, reauthenticate: 403, unavailable: 503}[kind])
      .json({code: 'member_' + kind, messageKey: ('members.' + kind) as MessageKey});
  }
  app.get('/api/member-operations', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (req.query.householdId !== undefined && !uuid(req.query.householdId)) {
      memberFailure(res, new MemberError('invalid'));
      return;
    }
    try {
      if (!members) throw new MemberError('unavailable');
      res.json(await members.operations(session.account.id, req.query.householdId as string | undefined));
    } catch (error) {
      memberFailure(res, error);
    }
  });
  app.get('/api/households/:householdId/members', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!uuid(req.params.householdId) || (req.query.after !== undefined && !uuid(req.query.after))) {
      memberFailure(res, new MemberError('invalid'));
      return;
    }
    try {
      if (!members) throw new MemberError('unavailable');
      res.json(await members.list(session.account.id, req.params.householdId, req.query.after as string | undefined));
    } catch (error) {
      memberFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/members/:action', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const action = req.params.action,
      input = req.body,
      expected =
        action === 'alias'
          ? 'name,operationId'
          : action === 'remove' || action === 'offer'
            ? 'operationId,targetMembershipId'
            : 'offerId,operationId';
    if (
      !uuid(req.params.householdId) ||
      !['alias', 'remove', 'offer', 'accept', 'decline', 'cancel'].includes(action) ||
      !input ||
      Object.keys(input).sort().join(',') !== expected ||
      !uuid(input.operationId) ||
      ((action === 'remove' || action === 'offer') && !uuid(input.targetMembershipId)) ||
      (['accept', 'decline', 'cancel'].includes(action) && !uuid(input.offerId)) ||
      (action === 'alias' &&
        (typeof input.name !== 'string' ||
          [...input.name].length > 80 ||
          input.name !== input.name.trim() ||
          /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(input.name) ||
          disguisedText(input.name)))
    ) {
      memberFailure(res, new MemberError('invalid'));
      return;
    }
    if (!(await store.throttle('member:' + session.account.id))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    try {
      if (!members) throw new MemberError('unavailable');
      const map = {
        alias: 'memberAlias',
        remove: 'memberRemove',
        offer: 'ownerOffer',
        accept: 'ownerAccept',
        decline: 'ownerDecline',
        cancel: 'ownerCancel',
      } as const;
      const result = await members.change(
        session.account.id,
        cookie(req, SESSION)!,
        req.params.householdId,
        map[action as keyof typeof map],
        input,
      );
      res.status(result.status === 'pending' ? 202 : 200).json(result);
    } catch (error) {
      memberFailure(res, error);
    }
  });
  function relationshipFailure(res: express.Response, error: unknown) {
    const kind = error instanceof RelationshipError ? error.kind : 'unavailable';
    res
      .status({invalid: 400, denied: 404, conflict: 409, unavailable: 503}[kind])
      .json({code: 'relationship_' + kind, messageKey: ('relationships.' + kind) as MessageKey});
  }
  app.get('/api/households/:householdId/relationships', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!uuid(req.params.householdId) || (req.query.after !== undefined && !uuid(req.query.after))) {
      relationshipFailure(res, new RelationshipError('invalid'));
      return;
    }
    try {
      if (!relationships) throw new RelationshipError('unavailable');
      res.json(
        await relationships.list(session.account.id, req.params.householdId, req.query.after as string | undefined),
      );
    } catch (error) {
      relationshipFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/relationships/:action', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    const action = 'relationship' + req.params.action.slice(0, 1).toUpperCase() + req.params.action.slice(1);
    try {
      if (!uuid(req.params.householdId) || !isRelationshipAction(action) || action === 'relationshipList')
        throw new RelationshipError('invalid');
      const input = relationshipInput(action, req.body);
      if (!(await store.throttle('relationship:' + session.account.id))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      if (!relationships) throw new RelationshipError('unavailable');
      res.json(await relationships.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      relationshipFailure(res, error);
    }
  });
  function consentFailure(res: express.Response, error: unknown) {
    const kind = error instanceof ConsentError ? error.kind : 'unavailable';
    res
      .status({invalid: 400, denied: 404, conflict: 409, unavailable: 503}[kind])
      .json({code: 'consent_' + kind, messageKey: ('consent.' + kind) as MessageKey});
  }
  app.get('/api/households/:householdId/safety', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!uuid(req.params.householdId)) throw new ConsentError('invalid');
      if (!consent) throw new ConsentError('unavailable');
      res.json(await consent.state(session.account.id, req.params.householdId));
    } catch (error) {
      consentFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/consent/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (
        !uuid(req.params.householdId) ||
        !isConsentAction(action) ||
        action === 'localRestrict' ||
        action === 'consentState'
      )
        throw new ConsentError('invalid');
      if (!consent) throw new ConsentError('unavailable');
      if (action === 'safetyGrant') {
        if (!(await store.throttle('safetyGrant:' + session.account.id))) {
          res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
          return;
        }
        res.json(
          await consent.grant(
            session.account.id,
            cookie(req, SESSION)!,
            session.expiresAt,
            req.params.householdId,
            req.body,
          ),
        );
        return;
      }
      const input = consentInput(action, req.body);
      if (
        ['agreementPropose', 'agreementRevise', 'agreementAccept', 'limitsUpdate'].includes(action) &&
        !(await store.throttle('consent:' + session.account.id))
      ) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await consent.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      consentFailure(res, error);
    }
  });
  // Bearer proof + exact Origin, never ambient session cookies. This route must
  // remain independent of central account/placement reads during an outage.
  app.post(
    '/api/local-safety/:ticketId',
    express.json({limit: 4096, strict: true, inflate: false}),
    async (req, res) => {
      try {
        if (req.get('origin') !== config.publicOrigin || !uuid(req.params.ticketId)) throw new ConsentError('denied');
        if (!consent) throw new ConsentError('unavailable');
        res.json(await consent.restrict(req.params.ticketId, req.body));
      } catch (error) {
        consentFailure(res, error);
      }
    },
  );
  function workspaceFailure(res: express.Response, error: unknown) {
    const kind = error instanceof WorkspaceError ? error.kind : 'unavailable';
    res
      .status(
        {invalid: 400, denied: 404, conflict: 409, capacity: 409, horizon: 409, paused: 409, unavailable: 503}[kind],
      )
      .json({code: 'workspace_' + kind, messageKey: ('workspace.' + kind) as MessageKey});
  }
  app.get('/api/account/task-inbox', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      const input = req.query.households;
      if (typeof input !== 'string' || input.length > 295 || Object.keys(req.query).length !== 1)
        throw new WorkspaceError('invalid');
      const ids = input.toLowerCase().split(',');
      if (ids.length > 8 || new Set(ids).size !== ids.length || !ids.every(uuid)) throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      if (!(await store.throttle('selectorUnread:' + session.account.id))) {
        res.set('Retry-After', '300').status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      const outcomes = await Promise.allSettled(
        ids.map(id => workspace.execute(session.account.id, id, 'workspaceUnread', {operationId: randomUUID()})),
      );
      const unread = ids.filter((_, index) => {
        const outcome = outcomes[index];
        return outcome?.status === 'fulfilled' && outcome.value.hasUnreadTaskInbox === true;
      });
      const partial = outcomes.some(
        outcome =>
          outcome.status === 'rejected' &&
          (!(outcome.reason instanceof WorkspaceError) || outcome.reason.kind !== 'denied'),
      );
      res.json({unread, partial});
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  app.get('/api/households/:householdId/workspace', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (
        !uuid(req.params.householdId) ||
        (req.query.after !== undefined && !uuid(req.query.after)) ||
        !['open', 'done', 'archived'].includes(String(req.query.filter ?? 'open'))
      )
        throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      res.json(
        await workspace.read(
          session.account.id,
          req.params.householdId,
          String(req.query.filter ?? 'open'),
          req.query.after as string | undefined,
        ),
      );
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  // Private calendar subscription (docs/CALENDAR_FEED.md). The secret is in the path because calendar
  // apps cannot send headers; it is long, random, stored as a hash, and renewing or revoking stops it.
  app.get('/calendar/:file', async (req, res) => {
    res.set({'Cache-Control': 'private, max-age=300', 'Referrer-Policy': 'no-referrer'});
    const match = /^([A-Za-z0-9_-]{43})\.ics$/.exec(req.params.file);
    if (!match || !calendarFeeds || !workspace) {
      res.status(404).type('text/plain').send('');
      return;
    }
    if (!(await store.throttle('calendar:' + hash(match[1]!), 60))) {
      res.status(429).type('text/plain').send('');
      return;
    }
    try {
      const feed = await calendarFeeds.resolve(match[1]!);
      if (!feed) {
        res.status(404).type('text/plain').send('');
        return;
      }
      const zone = feed.timeZone,
        today = new Intl.DateTimeFormat('en-CA', {
          timeZone: zone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date());
      const shift = (n: number) => {
        const d = new Date(today + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() + n);
        return d.toISOString().slice(0, 10);
      };
      const items = [];
      for (const from of [shift(-7), shift(35)]) {
        const result = await workspace.execute(feed.accountId, feed.householdId, 'plannerRead', {
          operationId: randomUUID(),
          from,
          days: 42,
          personId: null,
          timeZone: zone,
        });
        items.push(...(result.planner?.items ?? []));
      }
      res
        .type('text/calendar; charset=utf-8')
        .send(
          icsCalendar(
            items,
            feed.householdId,
            config.publicOrigin,
            createTranslator(config.locale.language)('calendar.hiddenTitle'),
          ),
        );
    } catch (error) {
      res
        .status(error instanceof WorkspaceError && ['denied', 'invalid'].includes(error.kind) ? 404 : 503)
        .type('text/plain')
        .send('');
    }
  });
  app.get('/api/households/:householdId/calendar-feed', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (
      !uuid(req.params.householdId) ||
      !calendarFeeds ||
      !(await store.placement(session.account.id, req.params.householdId))
    ) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    res.json(await calendarFeeds.status(session.account.id, req.params.householdId));
  });
  app.post('/api/households/:householdId/calendar-feed', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    if (
      !uuid(req.params.householdId) ||
      !calendarFeeds ||
      !(await store.placement(session.account.id, req.params.householdId))
    ) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    if (!(await store.throttle('calendar.issue:' + session.account.id, 10))) {
      res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
      return;
    }
    const token = await calendarFeeds.issue(session.account.id, req.params.householdId),
      url = new URL('/calendar/' + token + '.ics', config.publicOrigin);
    res.json({
      ...(await calendarFeeds.status(session.account.id, req.params.householdId)),
      url: url.href,
      webcalUrl: 'webcal://' + url.host + url.pathname,
    });
  });
  app.delete('/api/households/:householdId/calendar-feed', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (!csrfAllowed(req, session)) {
      res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
      return;
    }
    if (!uuid(req.params.householdId) || !calendarFeeds) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    await calendarFeeds.revoke(session.account.id, req.params.householdId);
    res.json({active: false, createdAt: null, lastUsedAt: null});
  });
  app.post(
    '/api/households/:householdId/calendar-mark',
    express.json({limit: 512, strict: true, inflate: false}),
    async (req, res) => {
      try {
        const session = await authenticate(req, res);
        if (!session) return;
        if (!csrfAllowed(req, session)) {
          res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
          return;
        }
        const b = req.body as Record<string, unknown> | undefined;
        if (!uuid(req.params.householdId) || !b || Object.keys(b).sort().join(',') !== 'hidden,kind,resourceId')
          throw new WorkspaceError('invalid');
        if (!workspace) throw new WorkspaceError('unavailable');
        res.json(
          await workspace.execute(session.account.id, req.params.householdId, 'calendarMark', {
            operationId: randomUUID(),
            kind: b.kind,
            resourceId: b.resourceId,
            hidden: b.hidden,
          }),
        );
      } catch (error) {
        workspaceFailure(res, error);
      }
    },
  );
  // What every member sees about the dynamic's plan, the holder's own cancel and the owner's level change.
  // Ownership lives on the Instance: the member list says which member is the caller and their role.
  async function ownsHousehold(accountId: string, householdId: string) {
    if (!members) return false;
    let after: string | undefined;
    for (let page = 0; page < 60; page++) {
      const r = await members.list(accountId, householdId, after),
        self = r.members.find(m => m.isSelf);
      if (self) return self.technicalRole === 'owner';
      if (!r.nextCursor) return false;
      after = r.nextCursor;
    }
    return false;
  }
  const planFailure = (res: express.Response, error: unknown) => {
    if (error instanceof PlanError) {
      const [status, code, messageKey] =
        error.kind === 'conflict'
          ? [409, 'plan_changed', 'plan.quoteChanged']
          : error.kind === 'payments'
            ? [409, 'payments_unavailable', 'plan.paymentsUnavailable']
            : error.kind === 'invalid'
              ? [400, 'invalid_request', 'errors.request']
              : [404, 'not_found', 'errors.notFound'];
      res.status(status).json({code, messageKey});
      return;
    }
    res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
  };
  app.get('/api/households/:householdId/plan', async (req, res) => {
    const session = await authenticate(req, res);
    if (!session) return;
    if (
      !plans ||
      !uuid(req.params.householdId) ||
      !(await store.placement(session.account.id, req.params.householdId))
    ) {
      res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      return;
    }
    // `?brief=1` (the Today notice) skips the ownership lookup on the Instance; it never changes the level.
    const brief = req.query.brief === '1';
    if (Object.keys(req.query).some(k => k !== 'brief') || (req.query.brief !== undefined && !brief)) {
      res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
      return;
    }
    try {
      res.json(
        await plans.view(
          session.account.id,
          req.params.householdId,
          brief ? false : await ownsHousehold(session.account.id, req.params.householdId),
        ),
      );
    } catch {
      res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
    }
  });
  app.post(
    '/api/households/:householdId/plan/:action',
    express.json({limit: 256, strict: true, inflate: false}),
    async (req, res) => {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const householdId = req.params.householdId,
        accountId = session.account.id;
      if (!plans || !uuid(householdId) || !(await store.placement(accountId, householdId))) {
        res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
        return;
      }
      const b = req.body as Record<string, unknown> | undefined,
        keys = b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b).sort().join(',') : undefined;
      try {
        if (req.params.action === 'extend') {
          // Any member adds months at the current level; the level itself is the owner's choice.
          if (
            keys !== 'months' ||
            !Number.isInteger(b!.months) ||
            (b!.months as number) < 1 ||
            (b!.months as number) > 60
          ) {
            res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
            return;
          }
          const view = await plans.view(accountId, householdId);
          if (view.tier === 'free') {
            res.status(409).json({code: 'level_required', messageKey: 'plan.levelRequired'});
            return;
          }
          // No payment provider yet (docs/HOUSEHOLD_PLANS.md): extending is announced but not possible.
          res.status(409).json({code: 'payments_unavailable', messageKey: 'plan.paymentsUnavailable'});
          return;
        }
        if (req.params.action === 'quote' || req.params.action === 'level') {
          const wanted = req.params.action === 'quote' ? 'tier' : 'tier,version';
          if (
            keys !== wanted ||
            !paidTiers.includes(b!.tier as PaidTier) ||
            (req.params.action === 'level' && typeof b!.version !== 'string')
          ) {
            res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
            return;
          }
          if (!(await ownsHousehold(accountId, householdId))) {
            res.status(403).json({code: 'owner_only', messageKey: 'plan.ownerOnly'});
            return;
          }
          if (req.params.action === 'quote') {
            res.json(await plans.quote(householdId, b!.tier as PaidTier));
            return;
          }
          await plans.changeLevel(accountId, householdId, b!.tier as PaidTier, b!.version as string);
          res.json(await plans.view(accountId, householdId, true));
          return;
        }
        if (req.params.action === 'swap') {
          // Choose which item stays active: one paused item comes back, one active item of the same group pauses.
          if (keys !== 'activateId,freezeId,kind') {
            res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
            return;
          }
          if (!workspace) {
            res.status(503).json({code: 'unavailable', messageKey: 'errors.unavailable'});
            return;
          }
          try {
            await workspace.execute(accountId, householdId, 'planSwap', {
              operationId: randomUUID(),
              kind: b!.kind,
              activateId: b!.activateId,
              freezeId: b!.freezeId,
            });
            res.json(
              (await workspace.execute(accountId, householdId, 'planFrozenList', {operationId: randomUUID()})).frozen ??
                [],
            );
          } catch (error) {
            workspaceFailure(res, error);
          }
          return;
        }
        if (req.params.action === 'cancel') {
          if (keys !== '') {
            res.status(400).json({code: 'invalid_request', messageKey: 'errors.request'});
            return;
          }
          try {
            await plans.cancelOwn(accountId, householdId);
          } catch (error) {
            if (error instanceof PlanError) {
              res.status(404).json({code: 'not_found', messageKey: 'plan.notHolder'});
              return;
            }
            throw error;
          }
          res.json(await plans.view(accountId, householdId, await ownsHousehold(accountId, householdId)));
          return;
        }
        res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
      } catch (error) {
        planFailure(res, error);
      }
    },
  );
  app.get('/api/households/:householdId/planner', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      const q = req.query,
        keys = Object.keys(q);
      if (
        !uuid(req.params.householdId) ||
        keys.some(k => !['from', 'days', 'person', 'timeZone'].includes(k)) ||
        typeof q.from !== 'string' ||
        typeof q.days !== 'string' ||
        !/^[1-9][0-9]?$/.test(q.days) ||
        (q.person !== undefined && !uuid(q.person)) ||
        typeof q.timeZone !== 'string'
      )
        throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      res.json(
        await workspace.execute(session.account.id, req.params.householdId, 'plannerRead', {
          operationId: randomUUID(),
          from: q.from,
          days: Number(q.days),
          personId: q.person ?? null,
          timeZone: q.timeZone,
        }),
      );
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  // The Plan panel's usage: the caller's own use for per-person limits, the dynamic's for the others.
  app.get('/api/households/:householdId/plan/usage', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!uuid(req.params.householdId) || Object.keys(req.query).length) throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      res.json(
        (await workspace.execute(session.account.id, req.params.householdId, 'planUsage', {operationId: randomUUID()}))
          .usage ?? {},
      );
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  // Items paused by the plan that the caller may choose for.
  app.get('/api/households/:householdId/plan/frozen', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!uuid(req.params.householdId) || Object.keys(req.query).length) throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      res.json(
        (
          await workspace.execute(session.account.id, req.params.householdId, 'planFrozenList', {
            operationId: randomUUID(),
          })
        ).frozen ?? [],
      );
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  // Planner: move a one-off item to another day (the time of day stays).
  app.post(
    '/api/households/:householdId/planner/move',
    express.json({limit: 512, strict: true, inflate: false}),
    async (req, res) => {
      try {
        const session = await authenticate(req, res);
        if (!session) return;
        if (!csrfAllowed(req, session)) {
          res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
          return;
        }
        const b = req.body as Record<string, unknown> | undefined;
        if (
          !uuid(req.params.householdId) ||
          !b ||
          typeof b !== 'object' ||
          Object.keys(b).sort().join(',') !== 'day,itemId,kind,timeZone'
        )
          throw new WorkspaceError('invalid');
        if (!workspace) throw new WorkspaceError('unavailable');
        await workspace.execute(session.account.id, req.params.householdId, 'plannerMove', {
          operationId: randomUUID(),
          kind: b.kind,
          itemId: b.itemId,
          day: b.day,
          timeZone: b.timeZone,
        });
        res.status(204).end();
      } catch (error) {
        workspaceFailure(res, error);
      }
    },
  );
  app.get('/api/households/:householdId/workspace/changes', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (
        !uuid(req.params.householdId) ||
        Object.keys(req.query).some(k => k !== 'cursor') ||
        (req.query.cursor !== undefined && !uuid(req.query.cursor))
      )
        throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      if (!(await store.throttle('workspaceChanges:' + session.account.id))) {
        res.set('Retry-After', '300').status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      const result = await workspace.execute(session.account.id, req.params.householdId, 'workspaceChanges', {
        operationId: randomUUID(),
        cursor: req.query.cursor ?? null,
      });
      res.json({cursor: result.changeCursor, changed: result.changed});
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  app.get('/api/households/:householdId/workspace/unread', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!uuid(req.params.householdId) || Object.keys(req.query).length) throw new WorkspaceError('invalid');
      if (!workspace) throw new WorkspaceError('unavailable');
      if (!(await store.throttle('workspaceUnread:' + session.account.id))) {
        res.set('Retry-After', '300').status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      const result = await workspace.execute(session.account.id, req.params.householdId, 'workspaceUnread', {
        operationId: randomUUID(),
      });
      res.json({hasUnreadTaskInbox: result.hasUnreadTaskInbox});
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/workspace/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (
        !uuid(req.params.householdId) ||
        !isWorkspaceAction(action) ||
        action === 'workspaceRead' ||
        action === 'workspaceUnread' ||
        action === 'workspaceChanges'
      )
        throw new WorkspaceError('invalid');
      const input = workspaceInput(action, req.body);
      if (!workspace) throw new WorkspaceError('unavailable');
      if (!workspaceReadActions.has(action) && !(await store.throttle('workspace:' + session.account.id))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await workspace.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      workspaceFailure(res, error);
    }
  });
  function libraryFailure(res: express.Response, error: unknown) {
    const kind = error instanceof LibraryError ? error.kind : 'unavailable';
    res
      .status({invalid: 400, denied: 404, conflict: 409, unavailable: 503}[kind])
      .json({code: 'library_' + kind, messageKey: ('library.' + kind) as MessageKey});
  }
  app.get('/api/households/:householdId/library', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!uuid(req.params.householdId) || Object.keys(req.query).some(k => !['kind', 'filter', 'after'].includes(k)))
        throw new LibraryError('invalid');
      const input = {
        kind: req.query.kind ?? 'rule',
        filter: req.query.filter ?? 'active',
        query: '',
        ...(req.query.after !== undefined ? {after: req.query.after} : {}),
      };
      libraryInput('documentList', {operationId: randomUUID(), ...input});
      if (!library) throw new LibraryError('unavailable');
      res.json(await library.list(session.account.id, req.params.householdId, input));
    } catch (error) {
      libraryFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/library/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (!uuid(req.params.householdId) || !isLibraryAction(action)) throw new LibraryError('invalid');
      const input = libraryInput(action, req.body);
      if (!library) throw new LibraryError('unavailable');
      if (
        !['documentRead', 'documentList'].includes(action) &&
        !(await store.throttle('library:' + session.account.id))
      ) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      const result = await library.execute(session.account.id, req.params.householdId, action, input);
      if (action === 'documentAttachmentGet') {
        if (result.attachment === undefined) throw new LibraryError('unavailable');
        res.attachment('attachment.txt').type('text/plain').send(Buffer.from(result.attachment, 'base64'));
        return;
      }
      res.json(result);
    } catch (error) {
      libraryFailure(res, error);
    }
  });
  function authorityFailure(res: express.Response, error: unknown) {
    const kind = error instanceof AuthorityError ? error.kind : 'unavailable';
    res
      .status(
        {invalid: 400, denied: 404, conflict: 409, paused: 409, capacity: 409, horizon: 409, unavailable: 503}[kind],
      )
      .json({code: 'authority_' + kind, messageKey: ('authority.' + kind) as MessageKey});
  }
  app.get(
    [
      '/api/households/:householdId/authority',
      '/api/households/:householdId/authority/habits',
      '/api/households/:householdId/authority/progress',
      '/api/households/:householdId/authority/shop',
    ],
    async (req, res) => {
      try {
        const session = await authenticate(req, res);
        if (!session) return;
        if (!uuid(req.params.householdId) || Object.keys(req.query).length) throw new AuthorityError('invalid');
        if (!authority) throw new AuthorityError('unavailable');
        res.json(
          await (req.path.endsWith('/shop')
            ? authority.shop(session.account.id, req.params.householdId)
            : req.path.endsWith('/progress')
              ? authority.progress(session.account.id, req.params.householdId)
              : req.path.endsWith('/habits')
                ? authority.habits(session.account.id, req.params.householdId)
                : authority.list(session.account.id, req.params.householdId)),
        );
      } catch (error) {
        authorityFailure(res, error);
      }
    },
  );
  app.post('/api/households/:householdId/authority/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (
        !uuid(req.params.householdId) ||
        !isAuthorityAction(action) ||
        action === 'authorityList' ||
        action === 'habitList' ||
        action === 'progressList' ||
        action === 'shopList'
      )
        throw new AuthorityError('invalid');
      const input = authorityInput(action, req.body);
      if (!authority) throw new AuthorityError('unavailable');
      if (!(await store.throttle('authority:' + session.account.id))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await authority.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      authorityFailure(res, error);
    }
  });
  function exchangeFailure(res: express.Response, error: unknown) {
    const kind = error instanceof ExchangeError ? error.kind : 'unavailable';
    res
      .status(
        {invalid: 400, denied: 404, conflict: 409, paused: 409, capacity: 409, horizon: 409, unavailable: 503}[kind],
      )
      .json({code: 'exchange_' + kind, messageKey: ('exchange.' + kind) as MessageKey});
  }
  app.get(
    [
      '/api/households/:householdId/exchange',
      '/api/households/:householdId/exchange/reviews',
      '/api/households/:householdId/exchange/terms',
      '/api/households/:householdId/exchange/notices',
      '/api/households/:householdId/exchange/notice-preferences',
    ],
    async (req, res) => {
      try {
        const session = await authenticate(req, res);
        if (!session) return;
        const kind = req.path.endsWith('/reviews')
          ? 'reviewList'
          : req.path.endsWith('/terms')
            ? 'termsGet'
            : req.path.endsWith('/notices')
              ? 'noticeList'
              : req.path.endsWith('/notice-preferences')
                ? 'noticePreferences'
                : 'exchangeList';
        const allowed = kind === 'exchangeList' ? ['box', 'before'] : kind === 'noticeList' ? ['after'] : [];
        if (!uuid(req.params.householdId) || Object.keys(req.query).some(k => !allowed.includes(k)))
          throw new ExchangeError('invalid');
        const input =
          kind === 'exchangeList'
            ? {box: req.query.box ?? 'open', ...(req.query.before !== undefined ? {before: req.query.before} : {})}
            : kind === 'noticeList' && req.query.after !== undefined
              ? {after: req.query.after}
              : {};
        exchangeInput(kind, {operationId: randomUUID(), ...input});
        if (!exchange) throw new ExchangeError('unavailable');
        res.json(await exchange.read(session.account.id, req.params.householdId, kind, input));
      } catch (error) {
        exchangeFailure(res, error);
      }
    },
  );
  app.post('/api/households/:householdId/exchange/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (
        !uuid(req.params.householdId) ||
        !isExchangeAction(action) ||
        ['exchangeList', 'reviewList', 'termsGet', 'noticeList', 'noticePreferences'].includes(action)
      )
        throw new ExchangeError('invalid');
      const input = exchangeInput(action, req.body);
      if (!exchange) throw new ExchangeError('unavailable');
      if (!(await store.throttle('exchange:' + session.account.id))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await exchange.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      exchangeFailure(res, error);
    }
  });
  function routineFailure(res: express.Response, error: unknown) {
    const kind = error instanceof RoutineError ? error.kind : 'unavailable';
    res
      .status(
        {invalid: 400, denied: 404, conflict: 409, paused: 409, capacity: 409, horizon: 409, unavailable: 503}[kind],
      )
      .json({code: 'routines_' + kind, messageKey: ('routines.' + kind) as MessageKey});
  }
  app.get('/api/households/:householdId/routines', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!uuid(req.params.householdId) || Object.keys(req.query).some(k => !['kind', 'filter', 'after'].includes(k)))
        throw new RoutineError('invalid');
      const input = {
        kind: req.query.kind ?? 'habit',
        filter: req.query.filter ?? 'current',
        ...(req.query.after !== undefined ? {after: req.query.after} : {}),
      };
      routineInput('routineList', {operationId: randomUUID(), ...input});
      if (!routines) throw new RoutineError('unavailable');
      res.json(await routines.list(session.account.id, req.params.householdId, input));
    } catch (error) {
      routineFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/routines/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (!uuid(req.params.householdId) || !isRoutineAction(action)) throw new RoutineError('invalid');
      const input = routineInput(action, req.body);
      if (!routines) throw new RoutineError('unavailable');
      if (
        ![
          'routineRead',
          'routineList',
          'routinePause',
          'routineArchive',
          'progressReverse',
          'checkinList',
          'checkinWithdraw',
        ].includes(action) &&
        !(await store.throttle('routine:' + session.account.id))
      ) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await routines.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      routineFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/catalog/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (!uuid(req.params.householdId) || !isCatalogAction(action)) throw new CatalogError('invalid');
      const input = catalogInput(action, req.body);
      if (!catalog) throw new CatalogError('unavailable');
      if (
        ![
          'catalogRead',
          'catalogList',
          'catalogArchive',
          'redemptionOptions',
          'redemptionList',
          'redemptionDecline',
          'redemptionCancel',
          'redemptionReverse',
        ].includes(action) &&
        !(await store.throttle('catalog:' + session.account.id))
      ) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await catalog.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      const kind = error instanceof CatalogError ? error.kind : 'unavailable';
      res
        .status(
          {invalid: 400, denied: 404, conflict: 409, habitGoalPending: 422, capacity: 409, unavailable: 503}[kind],
        )
        .json({code: 'catalog_' + kind, messageKey: ('catalog.' + kind) as MessageKey});
    }
  });
  function proofFailure(res: express.Response, error: unknown) {
    const kind = error instanceof ProofCommandError ? error.kind : 'unavailable';
    res
      .status({invalid: 400, denied: 404, conflict: 409, paused: 409, gone: 410, unavailable: 503}[kind])
      .json({code: 'proof_' + kind, messageKey: ('proof.' + kind) as MessageKey});
  }
  // The assignee attaches one photo before submitting. The body is the image itself (no JSON envelope).
  app.post(
    '/api/households/:householdId/participant-tasks/:taskId/proof',
    express.raw({type: [...proofImageTypes], limit: maxProofUpload, inflate: false}),
    async (req, res) => {
      try {
        const session = await authenticate(req, res);
        if (!session) return;
        if (!csrfAllowed(req, session)) {
          res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
          return;
        }
        const type = String(req.get('content-type') ?? '')
            .split(';')[0]!
            .trim()
            .toLowerCase(),
          operationId = req.get('x-operation-id');
        if (
          !uuid(req.params.householdId) ||
          !uuid(req.params.taskId) ||
          !uuid(operationId) ||
          Object.keys(req.query).length ||
          !(proofImageTypes as readonly string[]).includes(type) ||
          !Buffer.isBuffer(req.body) ||
          !req.body.length
        )
          throw new ProofCommandError('invalid');
        if (!proof) throw new ProofCommandError('unavailable');
        if (!(await store.throttle('proof.upload:' + session.account.id, 10))) {
          res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
          return;
        }
        res.json(
          await proof.upload(
            session.account.id,
            req.params.householdId,
            req.params.taskId,
            type as ProofType,
            req.body,
            operationId.toLowerCase(),
          ),
        );
      } catch (error) {
        proofFailure(res, error);
      }
    },
  );
  // Viewing is a POST so a cross-site link cannot use up someone's single view. The view is recorded
  // only after the whole image was handed to the browser.
  app.post('/api/households/:householdId/proofs/:proofId/view', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      if (!uuid(req.params.householdId) || !uuid(req.params.proofId) || Object.keys(req.query).length)
        throw new ProofCommandError('invalid');
      if (!proof) throw new ProofCommandError('unavailable');
      if (!(await store.throttle('proof.view:' + session.account.id, 30))) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      const image = await proof.view(session.account.id, req.params.householdId, req.params.proofId);
      res.on('finish', () => {
        void image.confirm().catch(() => undefined);
      });
      res
        .set({'Cache-Control': 'no-store', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff'})
        .type(image.type)
        .send(image.bytes);
    } catch (error) {
      proofFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/proofs/:proofId/remove', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const body = req.body as Record<string, unknown> | undefined;
      if (
        !uuid(req.params.householdId) ||
        !uuid(req.params.proofId) ||
        Object.keys(req.query).length ||
        !body ||
        Object.keys(body).join(',') !== 'operationId' ||
        !uuid(body.operationId)
      )
        throw new ProofCommandError('invalid');
      if (!proof) throw new ProofCommandError('unavailable');
      res.json(
        await proof.remove(
          session.account.id,
          req.params.householdId,
          req.params.proofId,
          (body.operationId as string).toLowerCase(),
        ),
      );
    } catch (error) {
      proofFailure(res, error);
    }
  });
  app.post('/api/households/:householdId/participant-tasks/:action', async (req, res) => {
    try {
      const session = await authenticate(req, res);
      if (!session) return;
      if (!csrfAllowed(req, session)) {
        res.status(403).json({code: 'request_denied', messageKey: 'errors.request'});
        return;
      }
      const action = req.params.action;
      if (!uuid(req.params.householdId) || !isPartnerAction(action) || action === 'partnerPushStatus')
        throw new PartnerError('invalid');
      const input = partnerInput(action, req.body);
      if (!partner) throw new PartnerError('unavailable');
      if (
        ![
          'partnerInbox',
          'partnerInboxPreferences',
          'partnerDeliveryPreferences',
          'partnerPoints',
          'partnerInboxRead',
          'partnerSeriesList',
          'partnerSeriesCancel',
          'partnerPolicyList',
          'partnerPolicyRevoke',
          'partnerOptions',
          'partnerRead',
          'partnerList',
          'partnerCancel',
          'partnerDecline',
          'approvalList',
          'approvalRead',
        ].includes(action) &&
        !(await store.throttle('partner:' + session.account.id))
      ) {
        res.status(429).json({code: 'rate_limited', messageKey: 'errors.rateLimited'});
        return;
      }
      res.json(await partner.execute(session.account.id, req.params.householdId, action, input));
    } catch (error) {
      const kind = error instanceof PartnerError ? error.kind : 'unavailable';
      res
        .status(
          {
            invalid: 400,
            denied: 404,
            conflict: 409,
            paused: 409,
            capacity: 409,
            horizon: 409,
            proofRequired: 409,
            unavailable: 503,
          }[kind],
        )
        .json({code: 'partner_' + kind, messageKey: ('partner.' + kind) as MessageKey});
    }
  });
  app.use('/api', (_req, res) => {
    res.status(404).json({code: 'not_found', messageKey: 'errors.notFound'});
  });
  const pwaHead = publicPwa(app, webRoot, config.locale.language, !!webPush);
  frontend(
    app,
    webRoot,
    ['/', '/households/:householdId', '/join', '/profile', '/profile/notifications', '/operator'],
    pwaHead,
  );
  errors(app);
  return app;
}
