import {HouseholdPlans} from './plans.js';
import {CalendarFeeds} from './calendar-feed.js';
import {WebPushDevices} from './web-push.js';
import {personalExport} from './personal-export.js';
import {AccountDeletion} from './account-deletion.js';
import {streamAccountExport} from './account-export.js';
import {Moderation} from './moderation.js';
import {listRegistryInstances, listRegistryPlacements} from '../../packages/routing/inventory.js';
import {SmtpSettings} from './smtp-settings.js';
import {loadInvitationMail} from './invitation-mail.js';
import {GatewayPartner} from './partner.js';
import {GatewayCatalog} from './catalog.js';
import {GatewayRoutines} from './routines.js';
import {GatewayLibrary} from './library.js';
import {GatewayExchange} from './exchange.js';
import {GatewayAuthority} from './authority.js';
import {GatewayWorkspace} from './workspace.js';
import {GatewayConsent} from './consent.js';
import {GatewayRelationships} from './relationships.js';
import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {loadGatewayConfig} from '../../packages/config/index.js';
import {database} from '../../packages/db/index.js';
import {requireSchema} from '../../packages/db/migrations.js';
import {OpenIdLogin} from '../../packages/auth/oidc.js';
import {DelegationSigner} from '../../packages/auth/delegation.js';
import {
  PrivateProofClient,
  PrivateHouseholdClient,
  PrivateCommandClient,
  PrivateInvitationClient,
  PrivateMemberClient,
  PrivateRelationshipClient,
  PrivateConsentClient,
  PrivateWorkspaceClient,
  PrivateLibraryClient,
  PrivateExchangeClient,
  PrivateAuthorityClient,
  PrivateRoutineClient,
  PrivateCatalogClient,
  PrivatePartnerClient,
} from '../../packages/routing/private-client.js';
import {GatewayMembers} from './members.js';
import {GatewayInvitations} from './invitations.js';
import {PgGatewayStore} from './store.js';
import {createGatewayApp} from './app.js';
import {GatewayProof} from './proof.js';
import {AdminConsole} from './admin.js';
import {GatewayMaintenance} from './maintenance.js';
import {OnboardingService, PgOnboardingStore} from './onboarding.js';
import {AccountSecurity} from './account-security.js';
try {
  const config = loadGatewayConfig(process.env.APP_CONFIG ?? '', process.argv.includes('--development')),
    db = database(config);
  const probe = async () => {
    await db.probe();
    await requireSchema(db.pool, 'gateway');
  };
  const store = new PgGatewayStore(db.pool, probe),
    login = new OpenIdLogin(config),
    signer = new DelegationSigner(config);
  await login.validateLocal();
  await signer.ready();
  const onboarding = new OnboardingService(
    new PgOnboardingStore(db.pool, config.onboarding.maxOwnedHouseholds, new PrivateHouseholdClient(signer)),
    new PrivateCommandClient(signer),
  );
  const smtp = config.invitationMailFile ? new SmtpSettings(db.pool, config) : undefined;
  const app = createGatewayApp(
    config,
    store,
    login,
    new PrivateHouseholdClient(signer),
    undefined,
    onboarding,
    new GatewayInvitations(
      db.pool,
      store,
      new PrivateHouseholdClient(signer),
      new PrivateInvitationClient(signer),
      loadInvitationMail(config, db.pool, smtp),
    ),
    new GatewayMembers(db.pool, store, new PrivateHouseholdClient(signer), new PrivateMemberClient(signer)),
    new GatewayRelationships(store, new PrivateHouseholdClient(signer), new PrivateRelationshipClient(signer)),
    new GatewayConsent(store, new PrivateHouseholdClient(signer), new PrivateConsentClient(signer)),
    new GatewayWorkspace(store, new PrivateHouseholdClient(signer), new PrivateWorkspaceClient(signer)),
    new GatewayLibrary(store, new PrivateHouseholdClient(signer), new PrivateLibraryClient(signer)),
    new GatewayRoutines(store, new PrivateHouseholdClient(signer), new PrivateRoutineClient(signer)),
    new GatewayCatalog(store, new PrivateHouseholdClient(signer), new PrivateCatalogClient(signer)),
    new GatewayPartner(store, new PrivateHouseholdClient(signer), new PrivatePartnerClient(signer)),
    smtp,
    {
      instances: after => listRegistryInstances(db.pool, after),
      placements: (id, after) => listRegistryPlacements(db.pool, id, after),
    },
    session => personalExport(session, store, new PrivateHouseholdClient(signer), signer),
    config.webPushFile ? WebPushDevices.load(db.pool, config.webPushFile) : undefined,
    new AccountDeletion(db.pool, signer),
    (session, write) => streamAccountExport(session, db.pool, signer, write),
    new Moderation(db.pool),
    new GatewayExchange(store, new PrivateHouseholdClient(signer), new PrivateExchangeClient(signer)),
    new GatewayAuthority(store, new PrivateHouseholdClient(signer), new PrivateAuthorityClient(signer)),
    new GatewayProof(store, new PrivateHouseholdClient(signer), new PrivateProofClient(signer)),
    new AdminConsole(db.pool, config.oidc.issuer, config.operatorSubjects),
    new GatewayMaintenance(db.pool, signer),
    config.accountSecurity ? new AccountSecurity(config.accountSecurity) : undefined,
    new CalendarFeeds(db.pool),
    new HouseholdPlans(db.pool, signer, false, config.planPrices),
  );
  const tls = config.listen.tls;
  const server = tls
    ? https.createServer({key: readFileSync(tls.keyFile), cert: readFileSync(tls.certFile), minVersion: 'TLSv1.2'}, app)
    : http.createServer(app);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.listen(config.listen.port, config.listen.address, () =>
    process.stdout.write(JSON.stringify({code: 'gateway.listening', port: config.listen.port}) + '\n'),
  );
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      void db.close().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  server.on('error', () => {
    process.stderr.write(JSON.stringify({code: 'gateway.listen_failed'}) + '\n');
    process.exit(1);
  });
} catch {
  process.stderr.write(JSON.stringify({code: 'gateway.start_failed', messageKey: 'errors.unavailable'}) + '\n');
  process.exit(1);
}
