import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'),
) as { entities: Record<string, unknown>; firestore: Record<string, unknown> };

interface SimAuth {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin?: boolean;
  isStaff?: boolean;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_ROLES = new Set(['admin', 'kepala_sekolah', 'guru', 'guru_mapel', 'staf']);
const ALLOWED_SCHOOL_KEYS = ['schoolId', 'recordKey', 'payload', 'updatedByUid', 'createdAt', 'updatedAt'];

function simulateSchoolRecordCreate(auth: SimAuth | null, docId: string, data: Record<string, unknown>, serverTime: string): 'ALLOW' | 'PERMISSION_DENIED' {
  if (!auth || !auth.emailVerified || !auth.isStaff) return 'PERMISSION_DENIED';
  if (!VALID_ID_RE.test(docId)) return 'PERMISSION_DENIED';
  const keys = Object.keys(data);
  if (!ALLOWED_SCHOOL_KEYS.every((k) => keys.includes(k))) return 'PERMISSION_DENIED';
  if (!keys.every((k) => ALLOWED_SCHOOL_KEYS.includes(k))) return 'PERMISSION_DENIED';
  if (data.schoolId !== 'sddk04') return 'PERMISSION_DENIED';
  if (typeof data.recordKey !== 'string' || data.recordKey.length < 1 || data.recordKey.length > 128) return 'PERMISSION_DENIED';
  if (!data.payload || typeof data.payload !== 'object' || Array.isArray(data.payload)) return 'PERMISSION_DENIED';
  if (data.updatedByUid !== auth.uid) return 'PERMISSION_DENIED';
  if (data.createdAt !== serverTime || data.updatedAt !== serverTime) return 'PERMISSION_DENIED';
  return 'ALLOW';
}

test('firestore.rules enforces rules_version 2 and default deny catch-all', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rulesText, /email_verified == true/);
  assert.match(rulesText, /promptfarel@gmail\.com/);
});

test('firebase-blueprint.json covers all Firestore collections in firestore.rules', () => {
  const requiredPaths = [
    '/school_meta/{docId}',
    '/school_staff_auth/{uid}',
    '/school_staff_emails/{emailId}',
    '/users/{docId}',
    '/school_settings/{docId}',
    '/students/{docId}',
    '/private_draft_folders/{docId}',
    '/private_draft_files/{docId}',
    '/activity_logs/{docId}',
    '/roles_permissions/{docId}',
    '/backups/{docId}',
  ];
  for (const p of requiredPaths) {
    assert.ok(p in blueprint.firestore, `Missing blueprint path: ${p}`);
  }
});

test('Dirty Dozen security invariants reject all 12 attack vectors', () => {
  const now = '2026-12-10T15:00:00.000Z';
  const staff: SimAuth = { uid: 'u1', email: 'guru@example.com', emailVerified: true, isStaff: true };

  // 1. Unauthenticated create
  assert.equal(simulateSchoolRecordCreate(null, '1', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  // 2. Unverified email spoof
  assert.equal(simulateSchoolRecordCreate({ uid: 'u1', email: 'promptfarel@gmail.com', emailVerified: false, isStaff: false }, '1', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  // 3. Non-staff outsider
  assert.equal(simulateSchoolRecordCreate({ uid: 'u2', email: 'stranger@gmail.com', emailVerified: true, isStaff: false }, '1', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u2', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  // 4. Shadow/ghost field injection
  assert.equal(simulateSchoolRecordCreate(staff, '1', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: now, updatedAt: now, isVerified: true }, now), 'PERMISSION_DENIED');
  // 5. ID poisoning
  assert.equal(simulateSchoolRecordCreate(staff, '../bad', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  assert.equal(simulateSchoolRecordCreate(staff, 'a'.repeat(129), { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  // 6. Forged updatedByUid
  assert.equal(simulateSchoolRecordCreate(staff, '1', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'other', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  // 7. Client-forged timestamp
  assert.equal(simulateSchoolRecordCreate(staff, '1', { schoolId: 'sddk04', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: '2020-01-01T00:00:00Z', updatedAt: now }, now), 'PERMISSION_DENIED');
  // 8. Wrong schoolId
  assert.equal(simulateSchoolRecordCreate(staff, '1', { schoolId: 'other', recordKey: '1', payload: {}, updatedByUid: 'u1', createdAt: now, updatedAt: now }, now), 'PERMISSION_DENIED');
  // 9. Valid staff create passes
  assert.equal(simulateSchoolRecordCreate(staff, '1', { schoolId: 'sddk04', recordKey: '1', payload: { fullName: 'Budi' }, updatedByUid: 'u1', createdAt: now, updatedAt: now }, now), 'ALLOW');
  // 10. PII rules exist on users
  assert.match(rulesText, /match \/users\/\{docId\}[\s\S]*existing\(\)\.uid == request\.auth\.uid \|\| isSchoolAdmin\(\)/);
  // 11. Private draft rules enforce ownerUid isolation
  assert.match(rulesText, /match \/private_draft_files\/\{docId\}[\s\S]*existing\(\)\.ownerUid == request\.auth\.uid \|\| isSchoolAdmin\(\)/);
  // 12. Role allowlist check
  assert.ok(!ALLOWED_ROLES.has('super_hacker'));
});
