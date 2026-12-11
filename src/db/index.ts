import type { ColumnDef, OrderByClause, SqlExpression, TableDef, WhereCondition } from './ormCompat.ts';
import * as schema from './schema.ts';
import {
  firestoreAuthStorage,
  firestoreCommitOps,
  firestoreGetDoc,
  firestoreListCollection,
  firestoreQueryEquals,
  getKnownChunkCount,
  isPermissionDeniedError,
  reassembleCollectionPayloads,
  SCHOOL_ID,
  serializeRowToFirestoreOps,
  toSafeDocId,
  type PendingWriteOp,
  type RequestAuthContext,
} from './firestoreRest.ts';

export { schema };

type RowRecord = Record<string, unknown>;

interface QueuedWriteEntry {
  op: PendingWriteOp;
  token: string;
}

declare global {
  var _memTables: Map<string, RowRecord[]> | undefined;
  var _memSequences: Map<string, number> | undefined;
  var _firestoreHydrated: boolean | undefined;
  var _firestoreSyncPromise: Promise<void> | undefined;
  var _initialSeedPushPromise: Promise<void> | undefined;
  var _staffAdminCache: Map<string, { isAdmin: boolean; checkedAt: number }> | undefined;
  var _firestoreWriteQueue: Map<string, QueuedWriteEntry> | undefined;
  var _firestoreWriteTimer: ReturnType<typeof setTimeout> | undefined;
  var _firestoreFlushPromise: Promise<void> | undefined;
}

const ADMIN_CACHE_TTL_MS = 5 * 60 * 1000;
const WRITE_COALESCE_MS = 40;
const SYNC_PULL_CONCURRENCY = 8;

function getTablesMap(): Map<string, RowRecord[]> {
  if (!global._memTables) {
    global._memTables = new Map<string, RowRecord[]>();
  }
  return global._memTables;
}

function getSeqMap(): Map<string, number> {
  if (!global._memSequences) {
    global._memSequences = new Map<string, number>();
  }
  return global._memSequences;
}

function getStaffAdminCache(): Map<string, { isAdmin: boolean; checkedAt: number }> {
  if (!global._staffAdminCache) {
    global._staffAdminCache = new Map();
  }
  return global._staffAdminCache;
}

function getWriteQueue(): Map<string, QueuedWriteEntry> {
  if (!global._firestoreWriteQueue) {
    global._firestoreWriteQueue = new Map();
  }
  return global._firestoreWriteQueue;
}

export interface SyncDeps {
  getDoc?: typeof firestoreGetDoc;
  listCollection?: typeof firestoreListCollection;
  queryEquals?: typeof firestoreQueryEquals;
  commitOps?: typeof firestoreCommitOps;
  backgroundInitialPush?: boolean;
}

let commitOpsExecutor: (ops: PendingWriteOp[], token: string) => Promise<void> = firestoreCommitOps;

export function setFirestoreCommitExecutorForTesting(
  fn?: (ops: PendingWriteOp[], token: string) => Promise<void>,
): void {
  commitOpsExecutor = fn || firestoreCommitOps;
}

export function resetFirestoreSyncStateForTesting(): void {
  global._firestoreHydrated = false;
  global._firestoreSyncPromise = undefined;
  global._initialSeedPushPromise = undefined;
  getStaffAdminCache().clear();
  if (global._firestoreWriteTimer) {
    clearTimeout(global._firestoreWriteTimer);
    global._firestoreWriteTimer = undefined;
  }
  getWriteQueue().clear();
}

export function enqueueFirestoreWriteOps(ops: PendingWriteOp[], token: string): void {
  if (!token || ops.length === 0) return;
  const queue = getWriteQueue();
  for (const op of ops) {
    queue.set(`${op.collection}/${op.docId}`, { op, token });
  }
  if (!global._firestoreWriteTimer) {
    const timer = setTimeout(() => {
      global._firestoreWriteTimer = undefined;
      void flushFirestoreWriteQueue();
    }, WRITE_COALESCE_MS);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    global._firestoreWriteTimer = timer;
  }
}

export async function flushFirestoreWriteQueue(): Promise<void> {
  if (global._firestoreWriteTimer) {
    clearTimeout(global._firestoreWriteTimer);
    global._firestoreWriteTimer = undefined;
  }

  if (global._firestoreFlushPromise) {
    await global._firestoreFlushPromise;
    if (getWriteQueue().size === 0) return;
  }

  const runFlush = async (): Promise<void> => {
    while (getWriteQueue().size > 0) {
      const queue = getWriteQueue();
      const entries = Array.from(queue.values());
      queue.clear();

      const opsByToken = new Map<string, PendingWriteOp[]>();
      for (const entry of entries) {
        const list = opsByToken.get(entry.token) || [];
        list.push(entry.op);
        opsByToken.set(entry.token, list);
      }

      for (const [token, tokenOps] of opsByToken.entries()) {
        try {
          await commitOpsExecutor(tokenOps, token);
        } catch (err) {
          console.warn('Firestore background write failed:', err instanceof Error ? err.message : err);
        }
      }
    }
  };

  global._firestoreFlushPromise = runFlush().finally(() => {
    global._firestoreFlushPromise = undefined;
  });

  await global._firestoreFlushPromise;
}

const ALL_SCHEMA_TABLES: TableDef[] = [
  schema.users,
  schema.schoolSettings,
  schema.academicYears,
  schema.classes,
  schema.subjects,
  schema.teachersStaff,
  schema.teacherSubjectAssignments,
  schema.students,
  schema.dailyAttendanceSessions,
  schema.subjectAttendanceDocs,
  schema.subjectTeacherMeetings,
  schema.subjectStudentSessions,
  schema.customTemplates,
  schema.customSheets,
  schema.holidays,
  schema.archives,
  schema.incomingLetters,
  schema.outgoingLetters,
  schema.letterTemplates,
  schema.letterheads,
  schema.legerSheets,
  schema.signatureSettings,
  schema.printTemplates,
  schema.rolesPermissions,
  schema.activityLogs,
  schema.backups,
  schema.privateDraftFolders,
  schema.privateDraftFiles,
  schema.kumerGradeSheets,
  schema.notifications,
  schema.fileCollectionRequests,
  schema.fileCollectionSubmissions,
];

function getTableRows(tableName: string): RowRecord[] {
  const map = getTablesMap();
  let arr = map.get(tableName);
  if (!arr) {
    arr = [];
    map.set(tableName, arr);
  }
  return arr;
}

function getPrimaryColumn(table: TableDef): ColumnDef | undefined {
  return Object.values(table.__columns).find((c) => c.isPrimary);
}

function getSerialColumn(table: TableDef): ColumnDef | undefined {
  return Object.values(table.__columns).find((c) => c.isSerial);
}

function getUniqueColumns(table: TableDef): ColumnDef[] {
  return Object.values(table.__columns).filter((c) => c.isPrimary || c.isUnique);
}

function getRowRecordKey(table: TableDef, row: RowRecord): string {
  const pk = getPrimaryColumn(table);
  if (pk && row[pk.propName] !== undefined && row[pk.propName] !== null) {
    return String(row[pk.propName]);
  }
  return String(row.id ?? row.code ?? row.settingKey ?? row.docScope ?? 'row');
}

function getNextSeq(tableName: string): number {
  const seqMap = getSeqMap();
  const next = (seqMap.get(tableName) ?? 0) + 1;
  seqMap.set(tableName, next);
  return next;
}

function syncSeqForTable(table: TableDef): void {
  const serialCol = getSerialColumn(table);
  if (!serialCol) return;
  const rows = getTableRows(table.__tableName);
  let maxId = getSeqMap().get(table.__tableName) ?? 0;
  for (const r of rows) {
    const val = Number(r[serialCol.propName]);
    if (Number.isInteger(val) && val > maxId) {
      maxId = val;
    }
  }
  getSeqMap().set(table.__tableName, maxId);
}

function evaluateSqlWhere(row: RowRecord, expr: SqlExpression): boolean {
  const fullSql = expr.strings.join('?').toLowerCase();
  const vals = expr.values;

  if (fullSql.includes('lower(') && fullSql.includes(' or ')) {
    const strVal = vals.find((v) => typeof v === 'string');
    const target = String(strVal ?? '').trim().toLowerCase();
    const u = String(row.username ?? '').trim().toLowerCase();
    const e = String(row.email ?? '').trim().toLowerCase();
    return u === target || (e !== '' && e === target);
  }

  if (fullSql.includes('id <>') && fullSql.includes('coalesce')) {
    const excludedId = Number(vals[0]);
    const strVal = vals.find((v) => typeof v === 'string');
    const targetEmail = String(strVal ?? '').trim().toLowerCase();
    const rowEmail = String(row.email ?? '').trim().toLowerCase();
    return Number(row.id) !== excludedId && rowEmail !== '' && rowEmail === targetEmail;
  }

  if (fullSql.includes('coalesce') && fullSql.includes('lower(')) {
    const col = vals.find((v) => v && typeof v === 'object' && 'propName' in (v as object)) as ColumnDef | undefined;
    const strVal = String(vals.find((v) => typeof v === 'string') ?? '').trim().toLowerCase();
    const fieldVal = String((col ? row[col.propName] : row.email) ?? '').trim().toLowerCase();
    return fieldVal !== '' && fieldVal === strVal;
  }

  if (fullSql.includes('lower(')) {
    const col = vals.find((v) => v && typeof v === 'object' && 'propName' in (v as object)) as ColumnDef | undefined;
    const strVal = String(vals.find((v) => typeof v === 'string') ?? '').trim().toLowerCase();
    const fieldVal = String((col ? row[col.propName] : '') ?? '').trim().toLowerCase();
    return fieldVal === strVal;
  }

  return true;
}

function matchesWhere(row: RowRecord, cond?: WhereCondition): boolean {
  if (!cond) return true;
  if (cond.kind === 'eq') {
    return row[cond.column.propName] === cond.value;
  }
  return evaluateSqlWhere(row, cond);
}

function applyDefaultsForInsert(table: TableDef, input: RowRecord): RowRecord {
  const out: RowRecord = {};
  for (const [propName, col] of Object.entries(table.__columns)) {
    let val = input[propName];
    if (val === undefined) {
      if (col.isSerial) {
        val = getNextSeq(table.__tableName);
      } else if (col.defaultNow) {
        val = new Date();
      } else if (col.hasDefault) {
        val = Array.isArray(col.defaultValue)
          ? [...col.defaultValue]
          : col.defaultValue && typeof col.defaultValue === 'object'
            ? { ...(col.defaultValue as Record<string, unknown>) }
            : col.defaultValue;
      } else {
        val = null;
      }
    } else if (col.isSerial) {
      const numVal = Number(val);
      if (Number.isInteger(numVal) && numVal > (getSeqMap().get(table.__tableName) ?? 0)) {
        getSeqMap().set(table.__tableName, numVal);
      }
      val = numVal;
    }
    out[propName] = val;
  }
  return out;
}

function buildStaffAuthOps(row: RowRecord, actorUid: string): PendingWriteOp[] {
  const ops: PendingWriteOp[] = [];
  const email = String(row.email || '').trim().toLowerCase();
  const uid = String(row.uid || '').trim();
  const roleCode = String(row.roleCode || 'guru');
  const isActive = Number(row.isActive ?? 1);

  if (email && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) {
    ops.push({
      type: 'upsert',
      collection: 'school_staff_emails',
      docId: email,
      fields: {
        schoolId: SCHOOL_ID,
        email,
        roleCode,
        isActive: isActive === 1,
        updatedByUid: actorUid,
      },
    });
  }
  if (uid && !uid.startsWith('seed_') && !uid.startsWith('local_') && /^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
    ops.push({
      type: 'upsert',
      collection: 'school_staff_auth',
      docId: uid,
      fields: {
        schoolId: SCHOOL_ID,
        uid,
        email,
        roleCode,
        isActive: isActive === 1,
        updatedByUid: actorUid,
      },
    });
  }
  return ops;
}

interface TypedSelectBuilder<TRow> {
  where(cond: WhereCondition): TypedSelectBuilder<TRow>;
  orderBy(clause: OrderByClause | ColumnDef): TypedSelectBuilder<TRow>;
  limit(n: number): TypedSelectBuilder<TRow>;
  then<TResult1 = TRow[], TResult2 = never>(
    onfulfilled?: ((value: TRow[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2>;
}

class DbExecutor {
  private txOps: PendingWriteOp[] | null = null;

  constructor(txOps: PendingWriteOp[] | null = null) {
    this.txOps = txOps;
  }

  private async emitOps(ops: PendingWriteOp[]): Promise<void> {
    if (ops.length === 0) return;
    if (this.txOps) {
      this.txOps.push(...ops);
      return;
    }
    const authCtx = firestoreAuthStorage.getStore();
    if (!authCtx?.token) return;
    enqueueFirestoreWriteOps(ops, authCtx.token);
  }

  select(): {
    from<T extends TableDef>(table: T): TypedSelectBuilder<T['$inferSelect']>;
  };
  select<P extends Record<string, unknown>>(projection: P): {
    from<T extends TableDef>(table: T): TypedSelectBuilder<{ [K in keyof P]: P[K] extends SqlExpression<infer R> ? R : number }>;
  };
  select(projection?: Record<string, unknown>): any {
    let targetTable: TableDef | null = null;
    let whereCond: WhereCondition | undefined;
    let orderClause: OrderByClause | undefined;
    let limitCount: number | undefined;

    const execute = async (): Promise<RowRecord[]> => {
      if (!targetTable) return [];
      const allRows = getTableRows(targetTable.__tableName);
      let filtered = whereCond ? allRows.filter((r) => matchesWhere(r, whereCond)) : [...allRows];

      if (projection && 'cnt' in projection) {
        return [{ cnt: filtered.length }];
      }

      if (orderClause) {
        const prop = orderClause.column.propName;
        const dir = orderClause.direction === 'desc' ? -1 : 1;
        filtered.sort((a, b) => {
          const av = a[prop];
          const bv = b[prop];
          if (typeof av === 'number' && typeof bv === 'number') {
            return (av - bv) * dir;
          }
          return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
        });
      }

      if (limitCount !== undefined) {
        filtered = filtered.slice(0, limitCount);
      }

      return filtered.map((r) => ({ ...r }));
    };

    const queryBuilder: any = {
      where(cond: WhereCondition) {
        whereCond = cond;
        return queryBuilder;
      },
      orderBy(clause: OrderByClause | ColumnDef) {
        if ('kind' in clause) {
          orderClause = clause;
        } else {
          orderClause = { kind: 'order', column: clause, direction: 'asc' };
        }
        return queryBuilder;
      },
      limit(n: number) {
        limitCount = n;
        return queryBuilder;
      },
      then<TResult1 = RowRecord[], TResult2 = never>(
        onfulfilled?: ((value: RowRecord[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return execute().then(onfulfilled, onrejected);
      },
    };

    return {
      from(table: TableDef) {
        targetTable = table;
        return queryBuilder;
      },
    };
  }

  insert<T extends TableDef>(table: T) {
    let inputValues: RowRecord[] = [];
    let conflictMode: 'none' | 'ignore' | 'update' = 'none';
    let conflictTarget: ColumnDef | undefined;
    let conflictSet: RowRecord | undefined;

    const execute = async (): Promise<Array<T['$inferSelect']>> => {
      const rows = getTableRows(table.__tableName);
      const uniqueCols = getUniqueColumns(table);
      const resultRows: RowRecord[] = [];
      const pendingOps: PendingWriteOp[] = [];
      const actorUid = firestoreAuthStorage.getStore()?.uid || 'system';

      for (const rawInput of inputValues) {
        const prepared = applyDefaultsForInsert(table, rawInput);
        let conflictIdx = -1;

        if (conflictMode !== 'none') {
          const checkCols = conflictTarget ? [conflictTarget] : uniqueCols;
          conflictIdx = rows.findIndex((existing) =>
            checkCols.some((c) => prepared[c.propName] !== null && prepared[c.propName] !== undefined && existing[c.propName] === prepared[c.propName]),
          );
        }

        if (conflictIdx >= 0) {
          if (conflictMode === 'ignore') {
            continue;
          }
          if (conflictMode === 'update' && conflictSet) {
            const updated: RowRecord = { ...rows[conflictIdx] };
            for (const [k, v] of Object.entries(conflictSet)) {
              if (v !== undefined) updated[k] = v;
            }
            rows[conflictIdx] = updated;
            resultRows.push({ ...updated });
            const recordKey = getRowRecordKey(table, updated);
            pendingOps.push(
              ...serializeRowToFirestoreOps({
                tableName: table.__tableName,
                docId: toSafeDocId(recordKey),
                recordKey,
                row: updated,
                actorUid,
              }),
            );
            if (table.__tableName === 'users') {
              pendingOps.push(...buildStaffAuthOps(updated, actorUid));
            }
            continue;
          }
        }

        rows.push(prepared);
        resultRows.push({ ...prepared });
        const recordKey = getRowRecordKey(table, prepared);
        pendingOps.push(
          ...serializeRowToFirestoreOps({
            tableName: table.__tableName,
            docId: toSafeDocId(recordKey),
            recordKey,
            row: prepared,
            actorUid,
          }),
        );
        if (table.__tableName === 'users') {
          pendingOps.push(...buildStaffAuthOps(prepared, actorUid));
        }
      }

      if (table.__tableName === 'users' && resultRows.length > 0) {
        getStaffAdminCache().clear();
      }
      await this.emitOps(pendingOps);
      return resultRows as Array<T['$inferSelect']>;
    };

    const builder = {
      values(vals: RowRecord | RowRecord[]) {
        inputValues = Array.isArray(vals) ? vals : [vals];
        return builder;
      },
      onConflictDoNothing() {
        conflictMode = 'ignore';
        return builder;
      },
      onConflictDoUpdate(cfg: { target: ColumnDef; set: RowRecord }) {
        conflictMode = 'update';
        conflictTarget = cfg.target;
        conflictSet = cfg.set;
        return builder;
      },
      returning() {
        return builder;
      },
      then<TResult1 = Array<T['$inferSelect']>, TResult2 = never>(
        onfulfilled?: ((value: Array<T['$inferSelect']>) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return execute().then(onfulfilled, onrejected);
      },
    };

    return builder;
  }

  update<T extends TableDef>(table: T) {
    let patch: RowRecord = {};
    let whereCond: WhereCondition | undefined;

    const execute = async (): Promise<Array<T['$inferSelect']>> => {
      const rows = getTableRows(table.__tableName);
      const updatedRows: RowRecord[] = [];
      const pendingOps: PendingWriteOp[] = [];
      const actorUid = firestoreAuthStorage.getStore()?.uid || 'system';

      for (let i = 0; i < rows.length; i++) {
        if (!matchesWhere(rows[i], whereCond)) continue;
        const nextRow: RowRecord = { ...rows[i] };
        for (const [k, v] of Object.entries(patch)) {
          if (v !== undefined) nextRow[k] = v;
        }
        rows[i] = nextRow;
        updatedRows.push({ ...nextRow });
        const recordKey = getRowRecordKey(table, nextRow);
        pendingOps.push(
          ...serializeRowToFirestoreOps({
            tableName: table.__tableName,
            docId: toSafeDocId(recordKey),
            recordKey,
            row: nextRow,
            actorUid,
          }),
        );
        if (table.__tableName === 'users') {
          pendingOps.push(...buildStaffAuthOps(nextRow, actorUid));
        }
      }

      if (table.__tableName === 'users' && updatedRows.length > 0) {
        getStaffAdminCache().clear();
      }
      await this.emitOps(pendingOps);
      return updatedRows as Array<T['$inferSelect']>;
    };

    const builder = {
      set(vals: RowRecord) {
        patch = vals;
        return builder;
      },
      where(cond: WhereCondition) {
        whereCond = cond;
        return builder;
      },
      returning() {
        return builder;
      },
      then<TResult1 = Array<T['$inferSelect']>, TResult2 = never>(
        onfulfilled?: ((value: Array<T['$inferSelect']>) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return execute().then(onfulfilled, onrejected);
      },
    };

    return builder;
  }

  delete<T extends TableDef>(table: T) {
    let whereCond: WhereCondition | undefined;

    const execute = async (): Promise<Array<T['$inferSelect']>> => {
      const rows = getTableRows(table.__tableName);
      const kept: RowRecord[] = [];
      const deleted: RowRecord[] = [];
      const pendingOps: PendingWriteOp[] = [];

      for (const r of rows) {
        if (matchesWhere(r, whereCond)) {
          deleted.push(r);
          const recordKey = getRowRecordKey(table, r);
          const safeId = toSafeDocId(recordKey);
          pendingOps.push({
            type: 'delete',
            collection: table.__tableName,
            docId: safeId,
          });
          const knownChunks = getKnownChunkCount(table.__tableName, safeId);
          const fallbackChunks = table.__tableName === 'school_settings' ? 4 : 0;
          const maxChunkIdx = Math.max(knownChunks, fallbackChunks);
          for (let idx = 0; idx < maxChunkIdx; idx++) {
            pendingOps.push({
              type: 'delete',
              collection: table.__tableName,
              docId: `${safeId}__chunk_${idx}`,
            });
          }
        } else {
          kept.push(r);
        }
      }
      getTablesMap().set(table.__tableName, kept);
      if (table.__tableName === 'users' && deleted.length > 0) {
        getStaffAdminCache().clear();
      }
      await this.emitOps(pendingOps);
      return deleted as Array<T['$inferSelect']>;
    };

    const builder = {
      where(cond: WhereCondition) {
        whereCond = cond;
        return builder;
      },
      returning() {
        return builder;
      },
      then<TResult1 = Array<T['$inferSelect']>, TResult2 = never>(
        onfulfilled?: ((value: Array<T['$inferSelect']>) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return execute().then(onfulfilled, onrejected);
      },
    };

    return builder;
  }

  async execute(_sqlExpr: SqlExpression): Promise<{ rows: RowRecord[] }> {
    for (const t of ALL_SCHEMA_TABLES) {
      syncSeqForTable(t);
    }
    return { rows: [] };
  }

  async transaction<R>(fn: (tx: DbExecutor) => Promise<R>): Promise<R> {
    const snapshot = new Map<string, RowRecord[]>();
    for (const [k, v] of getTablesMap().entries()) {
      snapshot.set(k, v.map((row) => ({ ...row })));
    }
    const seqSnapshot = new Map<string, number>(getSeqMap());
    const txOps: PendingWriteOp[] = [];
    const txExecutor = new DbExecutor(txOps);

    try {
      const result = await fn(txExecutor);
      const authCtx = firestoreAuthStorage.getStore();
      if (authCtx?.token && txOps.length > 0) {
        enqueueFirestoreWriteOps(txOps, authCtx.token);
      }
      return result;
    } catch (err) {
      global._memTables = snapshot;
      global._memSequences = seqSnapshot;
      throw err;
    }
  }
}

export const db = new DbExecutor();

export async function ensureDbReady(): Promise<void> {
  // Store initializes synchronously in memory and hydrates from Firestore on authenticated requests
}

function hydrateDateFields(table: TableDef, payload: RowRecord): RowRecord {
  const out: RowRecord = { ...payload };
  for (const [propName, col] of Object.entries(table.__columns)) {
    if (col.defaultNow && typeof out[propName] === 'string') {
      const d = new Date(out[propName] as string);
      if (!Number.isNaN(d.getTime())) {
        out[propName] = d;
      }
    }
  }
  return out;
}

export async function pushAllMemoryTablesToFirestore(
  authCtx: RequestAuthContext,
  commitFn: typeof firestoreCommitOps = commitOpsExecutor,
): Promise<void> {
  // Clear queued stale ops for schema tables before pushing full authoritative state
  const queue = getWriteQueue();
  for (const key of Array.from(queue.keys())) {
    if (!key.startsWith('school_meta/')) {
      queue.delete(key);
    }
  }

  const ops: PendingWriteOp[] = [];
  for (const table of ALL_SCHEMA_TABLES) {
    const rows = getTableRows(table.__tableName);
    for (const row of rows) {
      const recordKey = getRowRecordKey(table, row);
      ops.push(
        ...serializeRowToFirestoreOps({
          tableName: table.__tableName,
          docId: toSafeDocId(recordKey),
          recordKey,
          row,
          actorUid: authCtx.uid,
        }),
      );
      if (table.__tableName === 'users') {
        ops.push(...buildStaffAuthOps(row, authCtx.uid));
      }
    }
  }

  ops.push({
    type: 'upsert',
    collection: 'school_meta',
    docId: 'bootstrap',
    fields: {
      schoolId: SCHOOL_ID,
      recordKey: 'bootstrap',
      payload: {
        app: 'SDN Duri Kosambi 04 Pagi',
        npsn: '20102080',
        seededAt: new Date().toISOString(),
      },
      updatedByUid: authCtx.uid,
    },
  });

  await commitFn(ops, authCtx.token);
}

export async function syncStoreWithFirestore(authCtx: RequestAuthContext, deps?: SyncDeps): Promise<void> {
  if (global._firestoreHydrated) return;

  const getDocFn = deps?.getDoc || firestoreGetDoc;
  const listFn = deps?.listCollection || firestoreListCollection;
  const queryFn = deps?.queryEquals || firestoreQueryEquals;
  const commitFn = deps?.commitOps || commitOpsExecutor;
  const backgroundPush = deps?.backgroundInitialPush !== false;

  if (!global._firestoreSyncPromise) {
    global._firestoreSyncPromise = (async () => {
      try {
        const meta = await getDocFn('school_meta', 'bootstrap', authCtx.token);
        if (!meta.exists) {
          if (authCtx.isAdmin) {
            // Memory already holds the full seeded store; mark hydrated immediately so login stays fast
            // and push initial snapshot to Firestore asynchronously in background.
            global._firestoreHydrated = true;
            if (!global._initialSeedPushPromise) {
              const runPush = pushAllMemoryTablesToFirestore(authCtx, commitFn).catch((err) => {
                global._initialSeedPushPromise = undefined;
                console.warn('Background initial Firestore bootstrap failed:', err instanceof Error ? err.message : err);
              });
              if (backgroundPush) {
                global._initialSeedPushPromise = runPush;
              } else {
                global._initialSeedPushPromise = runPush;
                await runPush;
              }
            }
          }
          return;
        }

        const tablesToLoad = ALL_SCHEMA_TABLES.filter((table) => {
          if (table.__tableName === 'backups' && !authCtx.isAdmin) {
            return false;
          }
          return true;
        });

        const loadSingleTable = async (table: TableDef): Promise<void> => {
          const tableName = table.__tableName;
          let docs: Array<{ docId: string; data: Record<string, unknown> }> = [];

          try {
            if (tableName === 'users') {
              docs = authCtx.isAdmin
                ? await listFn('users', authCtx.token)
                : await queryFn('users', 'uid', authCtx.uid, authCtx.token);
            } else if (tableName === 'private_draft_folders' || tableName === 'private_draft_files') {
              docs = authCtx.isAdmin
                ? await listFn(tableName, authCtx.token)
                : await queryFn(tableName, 'ownerUid', authCtx.uid, authCtx.token);
            } else {
              docs = await listFn(tableName, authCtx.token);
            }
          } catch (err) {
            if (isPermissionDeniedError(err)) {
              console.warn(`Skipping Firestore sync for restricted collection ${tableName} (403).`);
              return;
            }
            throw err;
          }

          const payloads = reassembleCollectionPayloads(tableName, docs);

          if (tableName === 'users' && !authCtx.isAdmin) {
            if (payloads.length > 0) {
              const userRow = hydrateDateFields(table, payloads[0]);
              const existing = getTableRows('users');
              const idx = existing.findIndex((u) => u.id === userRow.id || u.uid === userRow.uid);
              if (idx >= 0) existing[idx] = userRow;
              else existing.push(userRow);
            }
            return;
          }

          if (tableName === 'school_settings') {
            if (payloads.length > 0) {
              getTablesMap().set(tableName, payloads);
            }
            return;
          }

          const rows = payloads.map((p) => hydrateDateFields(table, p));
          if (tableName === 'users') {
            const existingUsers = getTableRows('users');
            for (const row of rows) {
              if (!row.passwordHash) {
                const memMatch = existingUsers.find(
                  (u) => u.id === row.id || (u.username && u.username === row.username),
                );
                if (memMatch?.passwordHash) {
                  row.passwordHash = memMatch.passwordHash;
                }
              }
            }
          }
          getTablesMap().set(tableName, rows);
          syncSeqForTable(table);
        };

        for (let i = 0; i < tablesToLoad.length; i += SYNC_PULL_CONCURRENCY) {
          const slice = tablesToLoad.slice(i, i + SYNC_PULL_CONCURRENCY);
          await Promise.all(slice.map((t) => loadSingleTable(t)));
        }

        global._firestoreHydrated = true;
      } catch (err) {
        global._firestoreSyncPromise = undefined;
        console.warn('Firestore sync deferred:', err instanceof Error ? err.message : err);
      }
    })();
  }
  return global._firestoreSyncPromise;
}

const BOOTSTRAPPED_ADMIN_EMAILS = new Set([
  'promptfarel@gmail.com',
  'farel.badut@gmail.com',
  'chansography@gmail.com',
  'chansphotograper162@gmail.com',
  'dyahlimah@gmail.com',
]);

export async function hydrateFirestoreIfBootstrapped(
  params: {
    token: string;
    uid: string;
    email?: string;
  },
  deps?: SyncDeps,
): Promise<{ bootstrapped: boolean; isAdmin: boolean }> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  const getDocFn = deps?.getDoc || firestoreGetDoc;
  const adminCache = getStaffAdminCache();

  const resolveAdminStatus = async (): Promise<boolean> => {
    if (BOOTSTRAPPED_ADMIN_EMAILS.has(cleanEmail)) {
      return true;
    }
    const cached = adminCache.get(params.uid);
    if (cached && Date.now() - cached.checkedAt < ADMIN_CACHE_TTL_MS) {
      return cached.isAdmin;
    }

    // If hydrated in memory, check loaded user rows first to avoid network calls
    if (global._firestoreHydrated) {
      const memUsers = getTableRows('users');
      const matched = memUsers.find(
        (u) =>
          (String(u.uid || '') === params.uid || (cleanEmail !== '' && String(u.email || '').toLowerCase() === cleanEmail)),
      );
      if (matched) {
        const isAdminFromMem = matched.roleCode === 'admin' && Number(matched.isActive ?? 1) === 1;
        adminCache.set(params.uid, { isAdmin: isAdminFromMem, checkedAt: Date.now() });
        return isAdminFromMem;
      }
    }

    let isAdmin = false;
    try {
      const authDoc = await getDocFn('school_staff_auth', params.uid, params.token);
      if (authDoc.exists && authDoc.data?.roleCode === 'admin' && authDoc.data?.isActive === true) {
        isAdmin = true;
      } else if (cleanEmail) {
        const emailDoc = await getDocFn('school_staff_emails', cleanEmail, params.token);
        if (emailDoc.exists && emailDoc.data?.roleCode === 'admin' && emailDoc.data?.isActive === true) {
          isAdmin = true;
        }
      }
    } catch {
      // Ignore permission check failure when user is not yet in Firestore
    }
    adminCache.set(params.uid, { isAdmin, checkedAt: Date.now() });
    return isAdmin;
  };

  if (global._firestoreHydrated) {
    const isAdmin = await resolveAdminStatus();
    return { bootstrapped: true, isAdmin };
  }

  const isAdmin = await resolveAdminStatus();

  try {
    const meta = await getDocFn('school_meta', 'bootstrap', params.token);
    if (!meta.exists) {
      return { bootstrapped: false, isAdmin };
    }
    await syncStoreWithFirestore(
      {
        token: params.token,
        uid: params.uid,
        email: cleanEmail,
        isAdmin,
      },
      deps,
    );
    return { bootstrapped: true, isAdmin };
  } catch {
    return { bootstrapped: false, isAdmin };
  }
}
