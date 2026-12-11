import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boundRecordKey,
  FirestoreHttpError,
  MAX_STRING_CHUNK_CHARS,
  reassembleCollectionPayloads,
  serializeRowToFirestoreOps,
  toSafeDocId,
  type PendingWriteOp,
} from './firestoreRest.ts';
import {
  enqueueFirestoreWriteOps,
  flushFirestoreWriteQueue,
  hydrateFirestoreIfBootstrapped,
  resetFirestoreSyncStateForTesting,
  setFirestoreCommitExecutorForTesting,
  syncStoreWithFirestore,
  type SyncDeps,
} from './index.ts';

test('boundRecordKey caps keys cleanly at <= 128 chars', () => {
  const shortKey = 'doc_123';
  assert.equal(boundRecordKey(shortKey), shortKey);

  const longKey = 'kumer_sheet_'.repeat(20);
  const bounded = boundRecordKey(longKey);
  assert.ok(bounded.length >= 1 && bounded.length <= 128);
  assert.equal(bounded, boundRecordKey(longKey));
});

test('generalized chunking splits and reassembles oversized non-settings payloads cleanly', () => {
  const bigBlob = 'A'.repeat(MAX_STRING_CHUNK_CHARS + 50_000);
  const row = {
    id: 42,
    ownerUid: 'teacher-uid-1',
    data: {
      title: 'Dokumen Besar',
      file_data_url: `data:application/pdf;base64,${bigBlob}`,
    },
    updatedAt: '2026-12-10T10:00:00Z',
  };

  const docId = toSafeDocId('42');
  const ops = serializeRowToFirestoreOps({
    tableName: 'private_draft_files',
    docId,
    recordKey: '42',
    row,
    actorUid: 'teacher-uid-1',
  });

  assert.ok(ops.length >= 3, 'Expected header + at least 2 chunk docs');
  assert.equal(ops[0].fields?.ownerUid, 'teacher-uid-1');
  assert.equal(ops[1].fields?.ownerUid, 'teacher-uid-1');
  for (const op of ops) {
    assert.ok(op.docId.length <= 128);
    assert.ok(String(op.fields?.recordKey || '').length <= 128);
  }

  const fakeDocs = ops.map((op) => ({
    docId: op.docId,
    data: op.fields || {},
  }));
  const reassembled = reassembleCollectionPayloads('private_draft_files', fakeDocs);
  assert.equal(reassembled.length, 1);
  assert.equal(reassembled[0].id, 42);
  assert.equal((reassembled[0].data as { title: string }).title, 'Dokumen Besar');
  assert.equal(
    (reassembled[0].data as { file_data_url: string }).file_data_url,
    row.data.file_data_url,
  );
});

test('non-admin syncStoreWithFirestore skips backups and survives 403 on restricted collection', async () => {
  resetFirestoreSyncStateForTesting();
  const listedCollections: string[] = [];

  const deps: SyncDeps = {
    getDoc: async (coll, docId) => {
      if (coll === 'school_meta' && docId === 'bootstrap') {
        return { exists: true, data: { payload: { seededAt: '2026-12-10' } } };
      }
      return { exists: false };
    },
    queryEquals: async () => [],
    listCollection: async (coll) => {
      listedCollections.push(coll);
      if (coll === 'roles_permissions') {
        throw new FirestoreHttpError('Permission denied', 403);
      }
      if (coll === 'school_settings') {
        return [{ docId: 'school_name', data: { payload: { settingKey: 'school_name', settingValue: 'SDN Duri Kosambi 04 Pagi', updatedAt: '' } } }];
      }
      return [];
    },
  };

  await syncStoreWithFirestore(
    { token: 'tok-staff', uid: 'staff-1', email: 'guru@example.com', isAdmin: false },
    deps,
  );

  assert.equal(listedCollections.includes('backups'), false);
  assert.equal(global._firestoreHydrated, true);

  resetFirestoreSyncStateForTesting();
});

test('hydrateFirestoreIfBootstrapped executes zero Firestore GETs once hydrated', async () => {
  resetFirestoreSyncStateForTesting();
  let getDocCalls = 0;

  global._firestoreHydrated = true;
  const result = await hydrateFirestoreIfBootstrapped(
    { token: 'tok-admin', uid: 'admin-1', email: 'promptfarel@gmail.com' },
    {
      getDoc: async () => {
        getDocCalls++;
        return { exists: false };
      },
    },
  );

  assert.equal(result.bootstrapped, true);
  assert.equal(result.isAdmin, true);
  assert.equal(getDocCalls, 0);

  resetFirestoreSyncStateForTesting();
});

test('coalescing write-behind queue deduplicates repeated doc writes and catches commit failures safely', async () => {
  resetFirestoreSyncStateForTesting();
  const committedBatches: PendingWriteOp[][] = [];

  setFirestoreCommitExecutorForTesting(async (ops) => {
    committedBatches.push(ops);
  });

  enqueueFirestoreWriteOps(
    [
      { type: 'upsert', collection: 'school_settings', docId: 'school_name', fields: { v: 1 } },
      { type: 'upsert', collection: 'school_settings', docId: 'school_name', fields: { v: 2 } },
      { type: 'upsert', collection: 'students', docId: '10', fields: { fullName: 'Budi' } },
    ],
    'token-a',
  );

  await flushFirestoreWriteQueue();

  assert.equal(committedBatches.length, 1);
  assert.equal(committedBatches[0].length, 2);
  const settingsOp = committedBatches[0].find((o) => o.collection === 'school_settings');
  assert.equal((settingsOp?.fields as { v: number }).v, 2);

  // Verify transient error during background commit does not throw
  setFirestoreCommitExecutorForTesting(async () => {
    throw new FirestoreHttpError('Service unavailable', 503);
  });
  enqueueFirestoreWriteOps(
    [{ type: 'upsert', collection: 'activity_logs', docId: '999', fields: { ok: true } }],
    'token-a',
  );
  await flushFirestoreWriteQueue();

  setFirestoreCommitExecutorForTesting(undefined);
  resetFirestoreSyncStateForTesting();
});
