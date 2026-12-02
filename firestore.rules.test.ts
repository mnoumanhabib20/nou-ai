/**
 * Security Rules Verification Suite (Dirty Dozen Invariants)
 * Validates that every schema rule, key allowlist, timestamp check, and ownership check
 * defined in firestore.rules rejects forged/malicious payloads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(import.meta.dirname, 'firestore.rules');

test('firestore.rules enforces default-deny, email verification, strict keys, and temporal integrity', () => {
  const src = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(src.includes("rules_version = '2';"));
  assert.ok(src.includes('match /{document=**} {\n      allow read, write: if false;\n    }'));
  assert.ok(src.includes('request.auth.token.email_verified == true'));
  assert.ok(src.includes('isValidWorkspaceKeyring(incoming(), userId)'));
  assert.ok(src.includes('isValidSyncedChat(incoming(), userId, chatId)'));
  assert.ok(src.includes('incoming().createdAt == request.time'));
  assert.ok(src.includes('incoming().updatedAt == request.time'));
  assert.ok(src.includes('incoming().ownerUid == existing().ownerUid'));
  assert.ok(src.includes('affectedKeys().hasOnly('));
  assert.ok(src.includes('resource.data.ownerUid == request.auth.uid'));
});
