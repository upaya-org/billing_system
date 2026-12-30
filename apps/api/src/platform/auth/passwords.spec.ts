// Run: npx tsx --test src/platform/auth/passwords.spec.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword, passwordProblem, verifyPassword } from './passwords';

test('a hash verifies only its own password', async () => {
  const h = await hashPassword('correct horse battery');
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery', h), true);
  assert.equal(await verifyPassword('correct horse batterY', h), false);
  assert.equal(await verifyPassword('anything', null), false);
  assert.notEqual(await hashPassword('correct horse battery'), h); // salted
});

test('password rules', () => {
  assert.equal(passwordProblem('short'), 'use at least 10 characters');
  assert.equal(passwordProblem('me@example.com', 'me@example.com'), 'do not use your email as the password');
  assert.equal(passwordProblem('aaaaaaaaaaaa'), 'use more different characters');
  assert.equal(passwordProblem('a long passphrase'), null);
});
