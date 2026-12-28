#!/usr/bin/env node
// Prints a Keycloak "Partial import" file for one customer realm: the cfp-web client
// (with the cfp-api audience), one realm role per permission the API checks, and two
// business roles. Build the API first (it reads the permission list from dist/).
//
//   npm run build -w apps/api
//   node apps/api/scripts/keycloak-import.mjs https://billing-staging.example.com > keycloak-import.json
//
// Then in the Keycloak admin console: the realm > Realm settings > Action > Partial import.
// Users are not in the file: create them with scripts/keycloak-users.mjs (docs/keycloak.md).
import { createRequire } from 'node:module';

const origin = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https?:\/\/[^/]+$/.test(origin)) {
  console.error('Give the web app origin, for example https://billing-staging.example.com');
  process.exit(1);
}

const require = createRequire(import.meta.url);
const { ALL_PERMISSIONS } = require('../dist/src/platform/auth/permission-catalog.js');
const view = ALL_PERMISSIONS.filter((p) => p.endsWith('.view'));

// ponytail: only the two business roles we are sure of. Accountant, Cashier, Approver and the
// rest wait for the role matrix (proposal G2 in docs/menu-structure.md); add them as composites here.
const business = [
  { name: 'Tenant admin', description: 'Every permission', composites: ALL_PERMISSIONS },
  { name: 'Viewer', description: 'Read only', composites: view },
];

const out = {
  clients: [
    {
      clientId: 'cfp-web',
      name: 'Upaya Billing web app',
      enabled: true,
      protocol: 'openid-connect',
      publicClient: false,
      clientAuthenticatorType: 'client-secret',
      standardFlowEnabled: true,
      implicitFlowEnabled: false,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: true, // Administration > Users calls the admin API as this client (docs/keycloak.md)
      redirectUris: [`${origin}/bff/callback`],
      webOrigins: [origin],
      attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': `${origin}/*` },
      protocolMappers: [
        {
          name: 'audience cfp-api',
          protocol: 'openid-connect',
          protocolMapper: 'oidc-audience-mapper',
          config: { 'included.custom.audience': 'cfp-api', 'access.token.claim': 'true', 'id.token.claim': 'false' },
        },
      ],
    },
  ],
  roles: {
    realm: [
      ...ALL_PERMISSIONS.map((name) => ({ name, description: 'Billing permission (checked by the API)' })),
      ...business.map((b) => ({ name: b.name, description: b.description, composite: true, composites: { realm: b.composites } })),
    ],
  },
};
console.log(JSON.stringify(out, null, 2));
