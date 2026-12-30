// Run: npx tsx --test src/platform/auth/permission-catalog.spec.ts
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ALL_PERMISSIONS } from './permission-catalog';

// Roles grant iam.permission rows by name (0028): a name the API checks but no migration seeds
// could never be granted to anyone.
test('every API permission name is seeded in iam.permission', () => {
  const dir = join(__dirname, '../../../db/migrations');
  const seeded = readdirSync(dir).filter((f) => f >= '0028').map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  const missing = ALL_PERMISSIONS.filter((name) => !seeded.includes(`'${name}'`));
  assert.deepEqual(missing, []);
});
