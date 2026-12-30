import { ConfigurationPermission } from '../../modules/configuration/domain/configuration-permissions';
import { DocumentPermission } from '../../modules/documents/domain/document-permissions';
import { LedgerPermission } from '../../modules/ledger/domain/ledger-permissions';

/**
 * Every permission name the API checks. Seeded in iam.permission (0028; a spec checks it) so
 * roles can grant them; also the AUTH_DISABLED development user's set.
 */
export const ALL_PERMISSIONS: readonly string[] = [
  ...Object.values(LedgerPermission),
  ...Object.values(ConfigurationPermission),
  ...Object.values(DocumentPermission),
];
