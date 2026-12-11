import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import firebaseConfig from '../../firebase-applet-config.json';

export interface RequestAuthContext {
  token: string;
  uid: string;
  email: string;
  isAdmin: boolean;
}

export const firestoreAuthStorage = new AsyncLocalStorage<RequestAuthContext>();

export const SCHOOL_ID = 'sddk04';
export const MAX_STRING_CHUNK_CHARS = 450_000;
const MAX_COMMIT_WRITES = 200;
const MAX_COMMIT_BYTES = 2_000_000;
const COMMIT_CONCURRENCY = 3;

export class FirestoreHttpError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'FirestoreHttpError';
    this.status = status;
  }
}

export function isPermissionDeniedError(err: unknown): boolean {
  if (err instanceof FirestoreHttpError) {
    return err.status === 403;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return msg.includes('(403)') || msg.includes('PERMISSION_DENIED');
}

interface FirestoreValue {
  nullValue?: null;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  stringValue?: string;
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

function getDatabaseRoot(): string {
  const projectId = firebaseConfig.projectId;
  const dbId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '(default)';
  return `projects/${projectId}/databases/${dbId}/documents`;
}

function getBaseRestUrl(): string {
  return `https://firestore.googleapis.com/v1/${getDatabaseRoot()}`;
}

function getCommitUrl(): string {
  return `https://firestore.googleapis.com/v1/${getDatabaseRoot()}:commit`;
}

export function toSafeDocId(raw: string): string {
  const cleaned = String(raw || 'doc').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (cleaned.length >= 1 && cleaned.length <= 100) {
    return cleaned;
  }
  const hash = crypto.createHash('sha256').update(String(raw)).digest('hex').slice(0, 16);
  return `${cleaned.slice(0, 80)}_${hash}`;
}

export function boundRecordKey(raw: string): string {
  const s = String(raw || 'row');
  if (s.length >= 1 && s.length <= 128) {
    return s;
  }
  const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  return `${s.slice(0, 110)}_${hash}`;
}

export function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      return { nullValue: null };
    }
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => toFirestoreValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val) return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue ?? '';
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((item) => fromFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function decodeFirestoreFields(fields: Record<string, FirestoreValue> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

export interface PendingWriteOp {
  type: 'upsert' | 'delete';
  collection: string;
  docId: string;
  fields?: Record<string, unknown>;
}

const existingCreatedAtCache = new Map<string, string>();
const chunkCountCache = new Map<string, number>();

export function getKnownChunkCount(collection: string, docId: string): number {
  return chunkCountCache.get(`${collection}/${docId}`) ?? 0;
}

function getDocFullName(collection: string, docId: string): string {
  return `${getDatabaseRoot()}/${collection}/${docId}`;
}

function buildRuleExtraFields(tableName: string, row: Record<string, unknown>, actorUid: string): Record<string, unknown> {
  if (tableName === 'users') {
    return {
      uid: String(row.uid || ''),
      email: String(row.email || ''),
      roleCode: String(row.roleCode || 'guru'),
      isActive: Number(row.isActive ?? 1),
    };
  }
  if (tableName === 'private_draft_folders' || tableName === 'private_draft_files') {
    return {
      ownerUid: String(row.ownerUid || actorUid),
    };
  }
  return {};
}

export function serializeRowToFirestoreOps(params: {
  tableName: string;
  docId: string;
  recordKey: string;
  row: Record<string, unknown>;
  actorUid: string;
}): PendingWriteOp[] {
  const { tableName, docId, recordKey, row, actorUid } = params;
  const safeRecordKey = boundRecordKey(recordKey);
  const ops: PendingWriteOp[] = [];
  const cacheKey = `${tableName}/${docId}`;
  const prevChunkCount = chunkCountCache.get(cacheKey) ?? 0;

  // Special handling for school_settings with oversized base64 images (e.g. kop_logo_path ~960KB)
  if (tableName === 'school_settings' && typeof row.settingValue === 'string' && row.settingValue.length > MAX_STRING_CHUNK_CHARS) {
    const fullStr = row.settingValue;
    const chunks: string[] = [];
    for (let i = 0; i < fullStr.length; i += MAX_STRING_CHUNK_CHARS) {
      chunks.push(fullStr.slice(i, i + MAX_STRING_CHUNK_CHARS));
    }
    ops.push({
      type: 'upsert',
      collection: tableName,
      docId,
      fields: {
        schoolId: SCHOOL_ID,
        recordKey: safeRecordKey,
        payload: {
          settingKey: row.settingKey,
          isChunked: true,
          chunkCount: chunks.length,
          updatedAt: row.updatedAt,
        },
        updatedByUid: actorUid,
      },
    });
    chunks.forEach((chunkData, idx) => {
      ops.push({
        type: 'upsert',
        collection: tableName,
        docId: `${docId}__chunk_${idx}`,
        fields: {
          schoolId: SCHOOL_ID,
          recordKey: boundRecordKey(`${safeRecordKey}__chunk_${idx}`),
          payload: {
            parentKey: row.settingKey,
            chunkIndex: idx,
            chunkData,
            updatedAt: row.updatedAt,
          },
          updatedByUid: actorUid,
        },
      });
    });
    for (let idx = chunks.length; idx < prevChunkCount; idx++) {
      ops.push({
        type: 'delete',
        collection: tableName,
        docId: `${docId}__chunk_${idx}`,
      });
    }
    chunkCountCache.set(cacheKey, chunks.length);
    return ops;
  }

  // Convert Date instances to ISO strings inside payload
  const cleanPayload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    cleanPayload[k] = v instanceof Date ? v.toISOString() : v;
  }

  const extraFields = buildRuleExtraFields(tableName, row, actorUid);
  const serializedPayload = JSON.stringify(cleanPayload);

  // Generalized payload chunking for any table exceeding safe single-document limits (1 MiB max in Firestore)
  if (serializedPayload.length > MAX_STRING_CHUNK_CHARS) {
    const chunks: string[] = [];
    for (let i = 0; i < serializedPayload.length; i += MAX_STRING_CHUNK_CHARS) {
      chunks.push(serializedPayload.slice(i, i + MAX_STRING_CHUNK_CHARS));
    }
    ops.push({
      type: 'upsert',
      collection: tableName,
      docId,
      fields: {
        schoolId: SCHOOL_ID,
        recordKey: safeRecordKey,
        ...extraFields,
        payload: {
          __chunkedJson: true,
          chunkCount: chunks.length,
          parentDocId: docId,
        },
        updatedByUid: actorUid,
      },
    });
    chunks.forEach((chunkData, idx) => {
      ops.push({
        type: 'upsert',
        collection: tableName,
        docId: `${docId}__chunk_${idx}`,
        fields: {
          schoolId: SCHOOL_ID,
          recordKey: boundRecordKey(`${safeRecordKey}__chunk_${idx}`),
          ...extraFields,
          payload: {
            __chunkParentDocId: docId,
            chunkIndex: idx,
            chunkData,
          },
          updatedByUid: actorUid,
        },
      });
    });
    for (let idx = chunks.length; idx < prevChunkCount; idx++) {
      ops.push({
        type: 'delete',
        collection: tableName,
        docId: `${docId}__chunk_${idx}`,
      });
    }
    chunkCountCache.set(cacheKey, chunks.length);
    return ops;
  }

  const baseFields: Record<string, unknown> = {
    schoolId: SCHOOL_ID,
    recordKey: safeRecordKey,
    ...extraFields,
    payload: cleanPayload,
    updatedByUid: actorUid,
  };

  ops.push({
    type: 'upsert',
    collection: tableName,
    docId,
    fields: baseFields,
  });

  if (prevChunkCount > 0) {
    for (let idx = 0; idx < prevChunkCount; idx++) {
      ops.push({
        type: 'delete',
        collection: tableName,
        docId: `${docId}__chunk_${idx}`,
      });
    }
    chunkCountCache.delete(cacheKey);
  }

  return ops;
}

export function reassembleCollectionPayloads(
  tableName: string,
  docs: Array<{ docId: string; data: Record<string, unknown> }>,
): Array<Record<string, unknown>> {
  if (tableName === 'school_settings') {
    const legacyChunksByParent = new Map<string, Array<{ idx: number; data: string }>>();
    const jsonChunksByParent = new Map<string, Array<{ idx: number; data: string }>>();
    const mainDocs: Array<{ docId: string; payload: Record<string, unknown> }> = [];

    for (const d of docs) {
      const p = (d.data.payload || {}) as Record<string, unknown>;
      if (typeof p.parentKey === 'string' && typeof p.chunkIndex === 'number') {
        const list = legacyChunksByParent.get(p.parentKey) || [];
        list.push({ idx: p.chunkIndex, data: String(p.chunkData || '') });
        legacyChunksByParent.set(p.parentKey, list);
      } else if (typeof p.__chunkParentDocId === 'string' && typeof p.chunkIndex === 'number') {
        const list = jsonChunksByParent.get(p.__chunkParentDocId) || [];
        list.push({ idx: p.chunkIndex, data: String(p.chunkData || '') });
        jsonChunksByParent.set(p.__chunkParentDocId, list);
      } else if (p.__chunkedJson || typeof p.settingKey === 'string') {
        mainDocs.push({ docId: d.docId, payload: p });
      }
    }

    return mainDocs
      .map(({ docId, payload: p }) => {
        if (p.__chunkedJson) {
          const count = typeof p.chunkCount === 'number' ? p.chunkCount : undefined;
          const chunks = (jsonChunksByParent.get(docId) || [])
            .filter((c) => count === undefined || c.idx < count)
            .sort((a, b) => a.idx - b.idx);
          try {
            const parsed = JSON.parse(chunks.map((c) => c.data).join('')) as Record<string, unknown>;
            if (count !== undefined) chunkCountCache.set(`${tableName}/${docId}`, count);
            return parsed;
          } catch {
            return null;
          }
        }
        if (p.isChunked && typeof p.settingKey === 'string') {
          const count = typeof p.chunkCount === 'number' ? p.chunkCount : undefined;
          const chunks = (legacyChunksByParent.get(p.settingKey) || [])
            .filter((c) => count === undefined || c.idx < count)
            .sort((a, b) => a.idx - b.idx);
          if (count !== undefined) chunkCountCache.set(`${tableName}/${docId}`, count);
          return {
            settingKey: p.settingKey,
            settingValue: chunks.map((c) => c.data).join(''),
            updatedAt: String(p.updatedAt || ''),
          };
        }
        return {
          settingKey: p.settingKey,
          settingValue: String(p.settingValue ?? ''),
          updatedAt: String(p.updatedAt || ''),
        };
      })
      .filter((r): r is Record<string, unknown> => r !== null);
  }

  const jsonChunksByParent = new Map<string, Array<{ idx: number; data: string }>>();
  const headers: Array<{ docId: string; payload: Record<string, unknown> }> = [];

  for (const d of docs) {
    const p = d.data.payload;
    if (!p || typeof p !== 'object') continue;
    const rec = p as Record<string, unknown>;
    if (typeof rec.__chunkParentDocId === 'string' && typeof rec.chunkIndex === 'number') {
      const list = jsonChunksByParent.get(rec.__chunkParentDocId) || [];
      list.push({ idx: rec.chunkIndex, data: String(rec.chunkData || '') });
      jsonChunksByParent.set(rec.__chunkParentDocId, list);
    } else {
      headers.push({ docId: d.docId, payload: rec });
    }
  }

  const out: Array<Record<string, unknown>> = [];
  for (const { docId, payload } of headers) {
    if (payload.__chunkedJson) {
      const count = typeof payload.chunkCount === 'number' ? payload.chunkCount : undefined;
      const chunks = (jsonChunksByParent.get(docId) || [])
        .filter((c) => count === undefined || c.idx < count)
        .sort((a, b) => a.idx - b.idx);
      try {
        const parsed = JSON.parse(chunks.map((c) => c.data).join('')) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          if (count !== undefined) chunkCountCache.set(`${tableName}/${docId}`, count);
          out.push(parsed);
        }
      } catch {
        // Ignore corrupted chunk group instead of crashing sync
      }
    } else {
      out.push(payload);
    }
  }
  return out;
}

export async function firestoreGetDoc(
  collection: string,
  docId: string,
  token: string,
): Promise<{ exists: boolean; data?: Record<string, unknown> }> {
  const url = `${getBaseRestUrl()}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) {
    return { exists: false };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new FirestoreHttpError(`Firestore GET ${collection}/${docId} failed (${res.status}): ${errText.slice(0, 300)}`, res.status);
  }
  const docJson = (await res.json()) as FirestoreDocument;
  const decoded = decodeFirestoreFields(docJson.fields);
  if (typeof decoded.createdAt === 'string') {
    existingCreatedAtCache.set(`${collection}/${docId}`, decoded.createdAt);
  }
  return { exists: true, data: decoded };
}

export async function firestoreListCollection(
  collection: string,
  token: string,
): Promise<Array<{ docId: string; data: Record<string, unknown> }>> {
  const results: Array<{ docId: string; data: Record<string, unknown> }> = [];
  let pageToken = '';

  do {
    const qs = new URLSearchParams({ pageSize: '500' });
    if (pageToken) qs.set('pageToken', pageToken);
    const url = `${getBaseRestUrl()}/${encodeURIComponent(collection)}?${qs.toString()}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new FirestoreHttpError(`Firestore LIST ${collection} failed (${res.status}): ${errText.slice(0, 300)}`, res.status);
    }
    const json = (await res.json()) as { documents?: FirestoreDocument[]; nextPageToken?: string };
    for (const doc of json.documents || []) {
      const fullName = doc.name || '';
      const docId = fullName.split('/').pop() || '';
      const decoded = decodeFirestoreFields(doc.fields);
      if (typeof decoded.createdAt === 'string') {
        existingCreatedAtCache.set(`${collection}/${docId}`, decoded.createdAt);
      }
      results.push({ docId, data: decoded });
    }
    pageToken = json.nextPageToken || '';
  } while (pageToken);

  return results;
}

export async function firestoreQueryEquals(
  collection: string,
  fieldPath: string,
  value: string,
  token: string,
): Promise<Array<{ docId: string; data: Record<string, unknown> }>> {
  const url = `${getBaseRestUrl()}:runQuery`;
  const body = {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: 'EQUAL',
          value: { stringValue: value },
        },
      },
      limit: 500,
    },
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new FirestoreHttpError(`Firestore QUERY ${collection} failed (${res.status}): ${errText.slice(0, 300)}`, res.status);
  }
  const rows = (await res.json()) as Array<{ document?: FirestoreDocument }>;
  const out: Array<{ docId: string; data: Record<string, unknown> }> = [];
  for (const row of rows) {
    if (!row.document) continue;
    const docId = (row.document.name || '').split('/').pop() || '';
    const decoded = decodeFirestoreFields(row.document.fields);
    if (typeof decoded.createdAt === 'string') {
      existingCreatedAtCache.set(`${collection}/${docId}`, decoded.createdAt);
    }
    out.push({ docId, data: decoded });
  }
  return out;
}

async function sendCommitBatchWithRetry(
  writesBatch: Array<Record<string, unknown>>,
  token: string,
): Promise<void> {
  const bodyJson = JSON.stringify({ writes: writesBatch });
  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(getCommitUrl(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: bodyJson,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const isTransient = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
        if (isTransient && attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
        throw new FirestoreHttpError(`Firestore commit failed (${res.status}): ${errText.slice(0, 400)}`, res.status);
      }

      const json = (await res.json()) as { writeResults?: Array<{ updateTime?: string }> };
      writesBatch.forEach((w, idx) => {
        const upd = w.update as { name?: string } | undefined;
        if (upd?.name) {
          const parts = upd.name.split('/');
          const docId = parts.pop() || '';
          const coll = parts.pop() || '';
          const key = `${coll}/${docId}`;
          if (!existingCreatedAtCache.has(key)) {
            const ts = json.writeResults?.[idx]?.updateTime || new Date().toISOString();
            existingCreatedAtCache.set(key, ts);
          }
        }
      });
      return;
    } catch (err) {
      if (err instanceof FirestoreHttpError) throw err;
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

export async function firestoreCommitOps(ops: PendingWriteOp[], token: string): Promise<void> {
  if (ops.length === 0) return;

  // Deduplicate ops by collection+docId keeping the latest operation
  const dedup = new Map<string, PendingWriteOp>();
  for (const op of ops) {
    dedup.set(`${op.collection}/${op.docId}`, op);
  }
  const uniqueOps = Array.from(dedup.values());

  const writes: Array<Record<string, unknown>> = uniqueOps.map((op) => {
    const fullName = getDocFullName(op.collection, op.docId);
    if (op.type === 'delete') {
      existingCreatedAtCache.delete(`${op.collection}/${op.docId}`);
      return { delete: fullName };
    }
    const cacheKey = `${op.collection}/${op.docId}`;
    const existingCreatedAt = existingCreatedAtCache.get(cacheKey);
    const fieldsObj: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(op.fields || {})) {
      if (v !== undefined) {
        fieldsObj[k] = toFirestoreValue(v);
      }
    }
    const transforms: Array<{ fieldPath: string; setToServerValue: string }> = [
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
    ];
    if (existingCreatedAt) {
      fieldsObj.createdAt = { timestampValue: existingCreatedAt };
    } else {
      transforms.push({ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' });
    }
    return {
      update: {
        name: fullName,
        fields: fieldsObj,
      },
      updateTransforms: transforms,
    };
  });

  // Batch by both count and payload byte size
  const batches: Array<Array<Record<string, unknown>>> = [];
  let currentBatch: Array<Record<string, unknown>> = [];
  let batchBytes = 0;

  for (const w of writes) {
    const serializedLen = JSON.stringify(w).length;
    if (
      currentBatch.length >= MAX_COMMIT_WRITES ||
      (currentBatch.length > 0 && batchBytes + serializedLen > MAX_COMMIT_BYTES)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      batchBytes = 0;
    }
    currentBatch.push(w);
    batchBytes += serializedLen;
  }
  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  for (let i = 0; i < batches.length; i += COMMIT_CONCURRENCY) {
    const slice = batches.slice(i, i + COMMIT_CONCURRENCY);
    await Promise.all(slice.map((b) => sendCommitBatchWithRetry(b, token)));
  }
}
