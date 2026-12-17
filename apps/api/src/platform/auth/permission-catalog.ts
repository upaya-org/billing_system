import { ConfigurationPermission } from '../../modules/configuration/domain/configuration-permissions';
import { DocumentPermission } from '../../modules/documents/domain/document-permissions';
import { LedgerPermission } from '../../modules/ledger/domain/ledger-permissions';

/**
 * Every permission name the API checks. Used for the AUTH_DISABLED development user
 * and published in docs/security.md for the Keycloak realm set-up.
 */
export const ALL_PERMISSIONS: readonly string[] = [
  ...Object.values(LedgerPermission),
  ...Object.values(ConfigurationPermission),
  ...Object.values(DocumentPermission),
];
