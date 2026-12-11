import fs from 'node:fs';
import path from 'node:path';
import { eq, sql, desc } from '../../src/db/ormCompat.ts';
import { db, ensureDbReady } from '../../src/db/index.ts';
import {
  academicYears,
  activityLogs,
  archives,
  backups,
  classes,
  customSheets,
  customTemplates,
  dailyAttendanceSessions,
  fileCollectionRequests,
  fileCollectionSubmissions,
  holidays,
  incomingLetters,
  kumerGradeSheets,
  legerSheets,
  letterheads,
  letterTemplates,
  notifications,
  outgoingLetters,
  printTemplates,
  privateDraftFiles,
  privateDraftFolders,
  rolesPermissions,
  schoolSettings,
  signatureSettings,
  students,
  subjectAttendanceDocs,
  subjects,
  subjectStudentSessions,
  subjectTeacherMeetings,
  teachersStaff,
  teacherSubjectAssignments,
  users,
  type SubjectAttendanceDateColumn,
  type SubjectAttendancePaperConfig,
} from '../../src/db/schema.ts';
import type { DbUserRecord } from '../../src/db/users.ts';
import {
  ALL_PERMISSIONS,
  createInitialSeedState,
  DEFAULT_SCHOOL_SETTINGS,
  type AppDatabaseState,
} from '../../src/lib/seedData.ts';
import {
  createDefaultPrintTemplate,
  type PrintDocScope,
  type PrintTemplateConfig,
} from '../../src/utils/printLayoutLogic.ts';
import {
  createDefaultSignatureConfig,
  type SignatureConfig,
  type SignatureDocScope,
} from '../../src/utils/signatureLogic.ts';
import {
  createDefaultSubjectPaperConfig,
  findDuplicateSubjectDoc,
  generateAutoMonthDates,
  type AttendanceMark,
  type DateConfigMode,
  type SubjectAttendanceDocRecord,
} from '../../src/utils/subjectStudentAttendanceLogic.ts';
import type { SubjectTeacherMeetingRecord } from '../../src/utils/subjectTeacherLogic.ts';
import { getJakartaDateParts, getJakartaNowISO } from '../utils/domain.ts';
import { syncAllTeacherUsersToStaff } from '../utils/teacherSync.ts';

let seedPromise: Promise<void> | null = null;

export const DEFAULT_ROLES = [
  {
    code: 'admin',
    name: 'Administrator',
    description: 'Akses penuh seluruh modul administrasi, pengguna, dan cadangan sistem.',
    permissionCodes: [...ALL_PERMISSIONS],
  },
  {
    code: 'kepala_sekolah',
    name: 'Kepala Sekolah',
    description: 'Persetujuan surat keluar, supervisi absensi guru & siswa, serta laporan.',
    permissionCodes: [...ALL_PERMISSIONS.filter((p) => p !== 'users.manage' && p !== 'backups.manage')],
  },
  {
    code: 'guru',
    name: 'Guru Kelas / Wali Kelas',
    description: 'Pengelolaan absensi harian kelas, data siswa binaan, leger nilai, dan surat.',
    permissionCodes: [
      'dashboard.view', 'students.view', 'students.manage',
      'attendance.view', 'attendance.manage',
      'attendance.subject.view', 'attendance.subject.manage',
      'attendance.custom.view', 'attendance.custom.manage',
      'holidays.view', 'leger.view', 'leger.manage',
      'grades.view', 'grades.manage', 'private_drafts.manage',
    ],
  },
  {
    code: 'guru_mapel',
    name: 'Guru Mata Pelajaran',
    description: 'Pengelolaan absensi siswa mata pelajaran, input nilai mapel, dan rekap pertemuan guru mapel.',
    permissionCodes: [
      'dashboard.view', 'students.view',
      'attendance.view', 'attendance.subject.view', 'attendance.subject.manage',
      'attendance.custom.view', 'holidays.view',
      'grades.view', 'grades.manage', 'private_drafts.manage',
    ],
  },
  {
    code: 'staf',
    name: 'Staf Administrasi',
    description: 'Pengelolaan arsip digital, surat masuk/keluar, kop surat, dan tata usaha.',
    permissionCodes: [
      'dashboard.view', 'archives.view', 'archives.manage',
      'incoming.view', 'incoming.manage', 'outgoing.view', 'outgoing.create',
      'letterheads.manage', 'students.view', 'teachers.view', 'holidays.view',
      'private_drafts.manage', 'private_drafts.inspect_all',
    ],
  },
];

export const ARCHIVE_CATEGORIES = [
  { id: 1, name: 'SK Kepala Sekolah', description: 'Surat Keputusan pembagian tugas, panitia, dan penetapan sekolah' },
  { id: 2, name: 'Surat Edaran', description: 'Surat edaran dinas, pemberitahuan orang tua, dan pengumuman resmi' },
  { id: 3, name: 'Kurikulum', description: 'Silabus, KOSP, jadwal pelajaran, kalender akademik, dan perangkat ajar' },
  { id: 4, name: 'Kesiswaan', description: 'Data PPDB, mutasi siswa, rekap kelulusan, dan buku induk' },
  { id: 5, name: 'Sarana Prasarana', description: 'Inventaris barang, Aset KIB, dan pemeliharaan gedung' },
  { id: 6, name: 'Keuangan / BOS', description: 'RKAS, SPJ BOS/BOP, dan laporan pertanggungjawaban keuangan' },
  { id: 7, name: 'Lainnya', description: 'Dokumen administrasi umum dan arsip pendukung lainnya' },
];

async function ensureDefaultRolesInDb(tx: typeof db = db): Promise<void> {
  const roleCount = await tx.select({ cnt: sql<number>`count(*)::int` }).from(rolesPermissions);
  if ((roleCount[0]?.cnt ?? 0) === 0) {
    const now = getJakartaNowISO();
    for (const r of DEFAULT_ROLES) {
      await tx
        .insert(rolesPermissions)
        .values({
          code: r.code,
          name: r.name,
          description: r.description,
          permissionCodes: r.permissionCodes,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  }
}

export async function ensureDatabaseSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = (async () => {
      try {
        await ensureDbReady();
        const countRows = await db.select({ cnt: sql<number>`count(*)::int` }).from(schoolSettings);
        const alreadyHasSettings = (countRows[0]?.cnt ?? 0) > 0;

        if (alreadyHasSettings) {
          await ensureDefaultRolesInDb();
          return;
        }

        // Auto-import full school backup JSON if bundled in workspace assets
        const candidateBackups = [
          'public/assets/aistudio/backup_sddk04_2026-12-10_5d0d8da8.json',
          'public/assets/aistudio/backup_sddk04_2026-12-09_fd9af5d2.json',
          'public/assets/aistudio/backup_sddk04_2026-12-08_29590fec.json',
        ];
        const bundledBackupPath = candidateBackups
          .map((rel) => path.resolve(process.cwd(), rel))
          .find((abs) => fs.existsSync(abs));

        if (bundledBackupPath) {
          try {
            const rawJson = fs.readFileSync(bundledBackupPath, 'utf8');
            const parsed = JSON.parse(rawJson) as { state?: Partial<AppDatabaseState> & { subjectAttendanceDocs?: SubjectAttendanceDocRecord[] } };
            if (parsed?.state && parsed.state.settings) {
              await ensureDefaultRolesInDb();
              await restoreFullBackupState(parsed.state);
              await syncAllTeacherUsersToStaff();

              // Ensure fallback primary operator Google accounts exist if not already present
              const fallbackOperators = [
                {
                  uid: 'seed_operator_promptfarel',
                  username: 'promptfarel.admin',
                  fullName: 'Administrator Sekolah',
                  email: 'promptfarel@gmail.com',
                },
                {
                  uid: 'seed_operator_chansphotograper162',
                  username: 'operator.sddk04',
                  fullName: 'Administrator Sekolah',
                  email: 'chansphotograper162@gmail.com',
                },
                {
                  uid: 'seed_operator_farel_badut',
                  username: 'farel.admin',
                  fullName: 'Administrator Sekolah (Farel)',
                  email: 'farel.badut@gmail.com',
                },
              ];
              let addedAny = false;
              for (const op of fallbackOperators) {
                const existingOp = await db
                  .select()
                  .from(users)
                  .where(sql`lower(${users.email}) = ${op.email}`)
                  .limit(1);
                if (existingOp.length === 0) {
                  await db.insert(users).values({
                    uid: op.uid,
                    username: op.username,
                    fullName: op.fullName,
                    email: op.email,
                    nip: null,
                    position: 'Administrator Sekolah',
                    roleId: 1,
                    roleCode: 'admin',
                    roleName: 'Administrator',
                    assignedClassIds: [],
                    assignedSubjectIds: [],
                    teacherStaffId: null,
                    avatarPath: null,
                    permissions: [...ALL_PERMISSIONS],
                    isActive: 1,
                  });
                  addedAny = true;
                }
              }
              if (addedAny) {
                await resetAllSerialSequences(db);
              }
              return;
            }
          } catch (backupErr) {
            console.error('Failed auto-importing bundled school backup, falling back to default seed:', backupErr);
          }
        }

        const seed = createInitialSeedState();
        const now = getJakartaNowISO();

        // 1. School settings
        for (const [k, v] of Object.entries(seed.settings)) {
          await db
            .insert(schoolSettings)
            .values({ settingKey: k, settingValue: String(v ?? ''), updatedAt: now })
            .onConflictDoNothing();
        }

        // 2. Roles
        for (const r of DEFAULT_ROLES) {
          await db
            .insert(rolesPermissions)
            .values({
              code: r.code,
              name: r.name,
              description: r.description,
              permissionCodes: r.permissionCodes,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }

        // 3. Academic Years
        for (const ay of seed.academicYears) {
          await db
            .insert(academicYears)
            .values({
              name: ay.name,
              activeSemester: ay.active_semester,
              isActive: ay.is_active,
              startDate: ay.start_date || null,
              endDate: ay.end_date || null,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }

        // 4. Classes
        for (const c of seed.classes) {
          await db
            .insert(classes)
            .values({
              name: c.name,
              gradeLevel: c.grade_level,
              academicYearId: c.academic_year_id,
              academicYearName: c.academic_year_name,
              homeroomTeacher: c.homeroom_teacher,
              homeroomNip: c.homeroom_nip || null,
              isActive: c.is_active ?? 1,
              isArchived: c.is_archived ?? 0,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }

        // 5. Subjects
        for (const s of seed.subjects) {
          await db
            .insert(subjects)
            .values({
              code: s.code,
              name: s.name,
              category: s.category,
              isActive: s.is_active,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }

        // 6. Teachers & Staff
        for (const t of seed.teachers) {
          await db
            .insert(teachersStaff)
            .values({
              fullName: t.full_name,
              nip: t.nip,
              nuptk: t.nuptk,
              nrk: t.nrk,
              category: t.category,
              position: t.position,
              employmentStatus: t.employment_status,
              subjectIds: t.subject_ids || [],
              assignedClassIds: t.assigned_class_ids || [],
              notes: t.notes || null,
              email: t.email,
              phone: t.phone,
              userId: t.user_id,
              isActive: t.is_active,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }

        // 7. Assignments
        for (const a of seed.assignments) {
          await db.insert(teacherSubjectAssignments).values({
            data: a as unknown as Record<string, unknown>,
            updatedAt: now,
          });
        }

        // 8. Students
        for (const st of seed.students) {
          await db.insert(students).values({
            nis: st.nis,
            nisn: st.nisn,
            fullName: st.full_name,
            gender: st.gender,
            classId: st.class_id,
            className: st.class_name || null,
            academicYearId: st.academic_year_id,
            birthPlace: st.birth_place,
            birthDate: st.birth_date,
            parentName: st.parent_name,
            fatherName: st.father_name || null,
            motherName: st.mother_name || null,
            guardianName: st.guardian_name || null,
            parentPhone: st.parent_phone,
            address: st.address,
            status: st.status,
            updatedAt: now,
          });
        }

        // 9. Subject Teacher Meetings
        for (const m of seed.subjectTeacherMeetings) {
          await db.insert(subjectTeacherMeetings).values({
            data: m as unknown as Record<string, unknown>,
            updatedAt: now,
          });
        }

        // 10. Default Subject Student Attendance Doc (EMPTY attendanceRecords by default!)
        const jakartaNow = getJakartaDateParts();
        const defaultDates = generateAutoMonthDates(jakartaNow.year, jakartaNow.month, { excludeWeekends: false });
        await db.insert(subjectAttendanceDocs).values({
          ownerUid: 'seed',
          teacherId: 3,
          teacherName: 'Budi Santoso, S.Pd',
          teacherNip: '198908172022211005',
          subjectId: 2,
          subjectCode: 'PJOK',
          subjectName: 'Pendidikan Jasmani, Olahraga, dan Kesehatan',
          classId: 24,
          className: '6D',
          academicYearId: 1,
          academicYearName: '2026/2027',
          semester: 'Ganjil',
          month: jakartaNow.month,
          year: jakartaNow.year,
          title: 'Daftar Hadir PJOK Kelas VI D',
          dateMode: 'auto',
          datesConfig: defaultDates,
          attendanceRecords: {}, // ALWAYS EMPTY ON CREATION
          paperConfig: createDefaultSubjectPaperConfig(),
          notes: null,
          createdAt: now,
          updatedAt: now,
        });

        // 11. Custom templates, holidays, letter templates, letterheads, print templates, signature settings, logs
        for (const ct of seed.customTemplates) {
          await db.insert(customTemplates).values({ data: ct as unknown as Record<string, unknown>, updatedAt: now });
        }
        for (const h of seed.holidays) {
          await db.insert(holidays).values({ data: h as unknown as Record<string, unknown>, updatedAt: now });
        }
        for (const lt of seed.letterTemplates) {
          await db.insert(letterTemplates).values({ data: lt as unknown as Record<string, unknown>, updatedAt: now });
        }
        for (const lh of seed.letterheads) {
          await db.insert(letterheads).values({ data: lh as unknown as Record<string, unknown>, updatedAt: now });
        }
        for (const pt of seed.printTemplates) {
          await db
            .insert(printTemplates)
            .values({
              id: pt.id,
              scopeKey: pt.scopeKey,
              data: pt as unknown as Record<string, unknown>,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }
        for (const scope of ['daily_student', 'subject_teacher'] as const) {
          await db
            .insert(signatureSettings)
            .values({
              docScope: scope,
              data: seed.signatureSettings[scope] as unknown as Record<string, unknown>,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }
        for (const log of seed.activityLogs) {
          await db.insert(activityLogs).values({ data: log as unknown as Record<string, unknown>, updatedAt: now });
        }
      } catch (err) {
        seedPromise = null;
        console.error('Database initial seed check failed:', err);
        throw err;
      }
    })();
  }
  return seedPromise;
}

export async function getSettingsMap(): Promise<Record<string, string>> {
  await ensureDbReady();
  const rows = await db.select().from(schoolSettings);
  const map: Record<string, string> = { ...DEFAULT_SCHOOL_SETTINGS };
  for (const r of rows) {
    map[r.settingKey] = r.settingValue;
  }
  return map;
}

export async function getPublicSchoolInfo(): Promise<{
  googleLoginEnabled: boolean;
  school: {
    school_name: string;
    npsn: string;
    jenjang: string;
    status_sekolah: string;
    logo_path: string;
  };
}> {
  await ensureDatabaseSeeded();
  const s = await getSettingsMap();
  return {
    googleLoginEnabled: s.google_login_enabled !== '0',
    school: {
      school_name: s.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
      npsn: s.npsn || '20202080',
      jenjang: s.jenjang || 'SD',
      status_sekolah: s.status_sekolah || 'Negeri',
      logo_path: s.logo_path || '/assets/logo-jaya-raya.jpg',
    },
  };
}

export function mapDbUserToAuthUser(u: DbUserRecord) {
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    email: u.email,
    nip: u.nip,
    position: u.position,
    roleId: u.roleId,
    roleCode: u.roleCode,
    roleName: u.roleName,
    assignedClassIds: u.assignedClassIds || [],
    assignedSubjectIds: u.assignedSubjectIds || [],
    teacherStaffId: u.teacherStaffId,
    avatarPath: u.avatarPath,
    permissions: u.permissions || [],
  };
}

export async function appendActivityLog(params: {
  user?: { dbUser: DbUserRecord } | null;
  action: string;
  module: string;
  entity_type?: string | null;
  entity_id?: number | string | null;
  details?: string | null;
}): Promise<void> {
  try {
    const now = getJakartaNowISO();
    const entry = {
      user_id: params.user?.dbUser.id ?? null,
      user_name: params.user?.dbUser.fullName ?? 'Sistem',
      role_name: params.user?.dbUser.roleName ?? 'Sistem',
      action: params.action,
      module: params.module,
      entity_type: params.entity_type ?? null,
      entity_id: params.entity_id ?? null,
      details: params.details ?? null,
      created_at: now,
    };
    await db.insert(activityLogs).values({ data: entry, updatedAt: now });
  } catch (err) {
    console.warn('appendActivityLog skipped:', err instanceof Error ? err.message : err);
  }
}

export async function getAllSignatureSettings(): Promise<Record<'daily_student' | 'subject_teacher', SignatureConfig>> {
  const rows = await db.select().from(signatureSettings);
  const out: Record<'daily_student' | 'subject_teacher', SignatureConfig> = {
    daily_student: createDefaultSignatureConfig('daily_student'),
    subject_teacher: createDefaultSignatureConfig('subject_teacher'),
  };
  for (const r of rows) {
    if (r.docScope === 'daily_student' || r.docScope === 'subject_teacher') {
      out[r.docScope] = {
        ...createDefaultSignatureConfig(r.docScope),
        ...(r.data as unknown as Partial<SignatureConfig>),
        docScope: r.docScope,
      };
    }
  }
  return out;
}

export async function getAllPrintTemplates(): Promise<PrintTemplateConfig[]> {
  const rows = await db.select().from(printTemplates);
  if (rows.length === 0) {
    return [
      createDefaultPrintTemplate('daily_student'),
      createDefaultPrintTemplate('homeroom'),
      createDefaultPrintTemplate('subject_teacher'),
      createDefaultPrintTemplate('subject_recap'),
      createDefaultPrintTemplate('custom_attendance'),
    ];
  }
  return rows.map((r) => ({
    ...createDefaultPrintTemplate((r.scopeKey || 'subject_teacher') as PrintDocScope),
    ...(r.data as unknown as Partial<PrintTemplateConfig>),
    id: r.id,
    scopeKey: (r.scopeKey || 'subject_teacher') as PrintDocScope,
  }));
}

export function mapStudentRow(s: typeof students.$inferSelect) {
  return {
    id: s.id,
    nis: s.nis,
    nisn: s.nisn,
    full_name: s.fullName,
    gender: (s.gender === 'P' ? 'P' : 'L') as 'L' | 'P',
    class_id: s.classId,
    class_name: s.className,
    academic_year_id: s.academicYearId,
    birth_place: s.birthPlace,
    birth_date: s.birthDate,
    parent_name: s.parentName,
    father_name: s.fatherName,
    mother_name: s.motherName,
    guardian_name: s.guardianName,
    parent_phone: s.parentPhone,
    address: s.address,
    status: s.status,
    updatedAt: s.updatedAt,
  };
}

export function mapClassRow(c: typeof classes.$inferSelect) {
  return {
    id: c.id,
    name: c.name,
    grade_level: c.gradeLevel,
    academic_year_id: c.academicYearId,
    academic_year_name: c.academicYearName,
    homeroom_teacher: c.homeroomTeacher,
    homeroom_nip: c.homeroomNip,
    is_active: c.isActive,
    is_archived: c.isArchived,
    updatedAt: c.updatedAt,
  };
}

export function mapAcademicYearRow(a: typeof academicYears.$inferSelect) {
  return {
    id: a.id,
    name: a.name,
    active_semester: (a.activeSemester === 'Genap' ? 'Genap' : 'Ganjil') as 'Ganjil' | 'Genap',
    is_active: a.isActive,
    start_date: a.startDate,
    end_date: a.endDate,
    updatedAt: a.updatedAt,
  };
}

export function mapTeacherRow(t: typeof teachersStaff.$inferSelect) {
  return {
    id: t.id,
    full_name: t.fullName,
    nip: t.nip,
    nuptk: t.nuptk,
    nrk: t.nrk,
    category: t.category as 'guru_kelas' | 'guru_mapel' | 'tendik' | 'kepala_sekolah',
    position: t.position,
    employment_status: t.employmentStatus,
    subject_ids: t.subjectIds || [],
    assigned_class_ids: t.assignedClassIds || [],
    notes: t.notes,
    email: t.email,
    phone: t.phone,
    user_id: t.userId,
    is_active: t.isActive,
    created_at: t.createdAt || undefined,
    updatedAt: t.updatedAt,
  };
}

export function mapSubjectRow(s: typeof subjects.$inferSelect) {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    category: s.category,
    role_scope: s.roleScope || 'all',
    owner_user_id: s.ownerUserId ?? null,
    is_active: s.isActive,
    updatedAt: s.updatedAt,
  };
}

export function mapSubjectAttendanceDoc(row: typeof subjectAttendanceDocs.$inferSelect): SubjectAttendanceDocRecord {
  return {
    id: row.id,
    ownerUid: row.ownerUid,
    teacherId: row.teacherId,
    teacherName: row.teacherName,
    teacherNip: row.teacherNip,
    subjectId: row.subjectId,
    subjectCode: row.subjectCode,
    subjectName: row.subjectName,
    classId: row.classId,
    className: row.className,
    academicYearId: row.academicYearId,
    academicYearName: row.academicYearName,
    semester: row.semester === 'Genap' ? 'Genap' : 'Ganjil',
    month: row.month,
    year: row.year,
    title: row.title,
    dateMode: (row.dateMode === 'manual' || row.dateMode === 'custom' ? row.dateMode : 'auto') as DateConfigMode,
    datesConfig: Array.isArray(row.datesConfig) ? row.datesConfig : [],
    attendanceRecords:
      row.attendanceRecords && typeof row.attendanceRecords === 'object' ? row.attendanceRecords : {},
    paperConfig: {
      ...createDefaultSubjectPaperConfig(),
      ...(row.paperConfig || {}),
    },
    notes: row.notes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function isPrivilegedRole(roleCode: string): boolean {
  return roleCode === 'admin' || roleCode === 'kepala_sekolah' || roleCode === 'staf';
}

export function canAccessSubjectDoc(
  user: { uid: string; dbUser: DbUserRecord },
  doc: SubjectAttendanceDocRecord,
): boolean {
  if (isPrivilegedRole(user.dbUser.roleCode)) return true;
  if (doc.ownerUid === user.uid || doc.ownerUid === 'seed') return true;
  if (user.dbUser.teacherStaffId && doc.teacherId === user.dbUser.teacherStaffId) return true;
  const assignedClasses = user.dbUser.assignedClassIds || [];
  if (assignedClasses.length > 0 && assignedClasses.includes(doc.classId)) return true;
  return false;
}

export async function listSubjectAttendanceDocs(
  user: { uid: string; dbUser: DbUserRecord },
  filters: {
    teacherId?: number | null;
    subjectId?: number | null;
    classId?: number | null;
    month?: number | null;
    year?: number | null;
    academicYearId?: number | null;
  },
): Promise<SubjectAttendanceDocRecord[]> {
  const rows = await db.select().from(subjectAttendanceDocs).orderBy(desc(subjectAttendanceDocs.id));
  return rows
    .map(mapSubjectAttendanceDoc)
    .filter((doc) => {
      if (!canAccessSubjectDoc(user, doc)) return false;
      if (filters.teacherId && doc.teacherId !== filters.teacherId) return false;
      if (filters.subjectId && doc.subjectId !== filters.subjectId) return false;
      if (filters.classId && doc.classId !== filters.classId) return false;
      if (filters.month && doc.month !== filters.month) return false;
      if (filters.year && doc.year !== filters.year) return false;
      if (filters.academicYearId && doc.academicYearId !== filters.academicYearId) return false;
      return true;
    });
}

export async function getSubjectAttendanceDocWithStudents(docId: number) {
  const rows = await db.select().from(subjectAttendanceDocs).where(eq(subjectAttendanceDocs.id, docId)).limit(1);
  if (rows.length === 0) return null;
  const doc = mapSubjectAttendanceDoc(rows[0]);
  const allStu = await db.select().from(students).where(eq(students.classId, doc.classId));
  const activeStudents = allStu
    .filter((s) => s.status.toLowerCase() === 'aktif')
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'));
  return {
    doc,
    students: activeStudents.map((s) => ({
      student_id: s.id,
      nis: s.nis,
      nisn: s.nisn,
      full_name: s.fullName,
      gender: s.gender,
    })),
  };
}

export async function createSubjectAttendanceDoc(
  user: { uid: string; dbUser: DbUserRecord },
  payload: {
    teacherId?: number | null;
    teacherName?: string;
    teacherNip?: string | null;
    subjectId?: number | null;
    subjectName?: string;
    subjectCode?: string | null;
    classId: number;
    academicYearId?: number;
    semester?: string;
    month: number;
    year: number;
    title?: string;
    dateMode?: DateConfigMode;
    excludeWeekends?: boolean;
    datesConfig?: SubjectAttendanceDateColumn[];
    paperConfig?: Partial<SubjectAttendancePaperConfig>;
    notes?: string | null;
    allowDuplicate?: boolean;
  },
) {
  const now = getJakartaNowISO();
  const classRow = (await db.select().from(classes).where(eq(classes.id, payload.classId)).limit(1))[0];
  if (!classRow) {
    throw new Error('Kelas yang dipilih tidak ditemukan.');
  }

  const allAys = await db.select().from(academicYears);
  const ayRow =
    allAys.find((a) => a.id === payload.academicYearId) ||
    allAys.find((a) => a.isActive === 1) ||
    allAys[0];

  const teacherRow = payload.teacherId
    ? (await db.select().from(teachersStaff).where(eq(teachersStaff.id, payload.teacherId)).limit(1))[0]
    : null;
  const subjectRow = payload.subjectId
    ? (await db.select().from(subjects).where(eq(subjects.id, payload.subjectId)).limit(1))[0]
    : null;

  const existingAll = (await db.select().from(subjectAttendanceDocs)).map(mapSubjectAttendanceDoc);
  const duplicate = findDuplicateSubjectDoc(
    {
      teacherId: teacherRow?.id ?? payload.teacherId ?? null,
      subjectId: subjectRow?.id ?? payload.subjectId ?? null,
      classId: classRow.id,
      month: payload.month,
      year: payload.year,
      academicYearId: ayRow?.id ?? 1,
    },
    existingAll,
  );

  if (duplicate && !payload.allowDuplicate) {
    return {
      requiresConfirmation: true as const,
      duplicateDoc: duplicate,
      message: `Dokumen absensi untuk mata pelajaran ${duplicate.subjectName} kelas ${duplicate.className} bulan ${duplicate.month}/${duplicate.year} sudah ada ("${duplicate.title}"). Apakah Anda ingin tetap membuat dokumen baru?`,
    };
  }

  const mode: DateConfigMode =
    payload.dateMode === 'manual' || payload.dateMode === 'custom' ? payload.dateMode : 'auto';
  const datesConfig: SubjectAttendanceDateColumn[] =
    Array.isArray(payload.datesConfig) && payload.datesConfig.length > 0
      ? payload.datesConfig
      : mode === 'auto'
        ? generateAutoMonthDates(payload.year, payload.month, { excludeWeekends: Boolean(payload.excludeWeekends) })
        : [];

  const resolvedTeacherName = teacherRow?.fullName || payload.teacherName?.trim() || user.dbUser.fullName;
  const resolvedTeacherNip = teacherRow?.nip ?? payload.teacherNip ?? user.dbUser.nip ?? null;
  const resolvedSubjectName = subjectRow?.name || payload.subjectName?.trim() || 'Mata Pelajaran';
  const resolvedSubjectCode = subjectRow?.code ?? payload.subjectCode ?? null;
  const resolvedTitle =
    payload.title?.trim() || `Daftar Hadir ${resolvedSubjectName} Kelas ${classRow.name}`;

  const [inserted] = await db
    .insert(subjectAttendanceDocs)
    .values({
      ownerUid: user.uid,
      teacherId: teacherRow?.id ?? payload.teacherId ?? null,
      teacherName: resolvedTeacherName,
      teacherNip: resolvedTeacherNip,
      subjectId: subjectRow?.id ?? payload.subjectId ?? null,
      subjectCode: resolvedSubjectCode,
      subjectName: resolvedSubjectName,
      classId: classRow.id,
      className: classRow.name,
      academicYearId: ayRow?.id ?? 1,
      academicYearName: ayRow?.name ?? '2026/2027',
      semester: payload.semester === 'Genap' ? 'Genap' : ayRow?.activeSemester || 'Ganjil',
      month: payload.month,
      year: payload.year,
      title: resolvedTitle,
      dateMode: mode,
      datesConfig,
      attendanceRecords: {}, // STRICT REQUIREMENT: default empty, never pre-fill 'H'
      paperConfig: {
        ...createDefaultSubjectPaperConfig(),
        ...(payload.paperConfig || {}),
      },
      notes: payload.notes ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const mapped = mapSubjectAttendanceDoc(inserted);
  await appendActivityLog({
    user,
    action: `Membuat dokumen Absensi Siswa Guru Mapel: ${mapped.title}`,
    module: 'Absensi Siswa Mapel',
    entity_type: 'subject_attendance_doc',
    entity_id: mapped.id,
    details: `${mapped.subjectName} - Kelas ${mapped.className} (${mapped.month}/${mapped.year})`,
  });

  return {
    requiresConfirmation: false as const,
    doc: mapped,
  };
}

export async function updateSubjectAttendanceDoc(
  user: { uid: string; dbUser: DbUserRecord },
  docId: number,
  payload: Partial<{
    teacherId: number | null;
    teacherName: string;
    teacherNip: string | null;
    subjectId: number | null;
    subjectCode: string | null;
    subjectName: string;
    classId: number;
    academicYearId: number;
    semester: 'Ganjil' | 'Genap';
    month: number;
    year: number;
    title: string;
    dateMode: DateConfigMode;
    datesConfig: SubjectAttendanceDateColumn[];
    attendanceRecords: Record<string, Record<string, AttendanceMark>>;
    paperConfig: Partial<SubjectAttendancePaperConfig>;
    notes: string | null;
  }>,
): Promise<SubjectAttendanceDocRecord> {
  const existingRows = await db.select().from(subjectAttendanceDocs).where(eq(subjectAttendanceDocs.id, docId)).limit(1);
  if (existingRows.length === 0) {
    throw new Error('Dokumen absensi guru mata pelajaran tidak ditemukan.');
  }
  const existing = mapSubjectAttendanceDoc(existingRows[0]);
  if (!canAccessSubjectDoc(user, existing)) {
    throw new Error('Anda tidak memiliki hak akses untuk mengubah dokumen absensi ini.');
  }

  let className = existing.className;
  if (payload.classId && payload.classId !== existing.classId) {
    const cls = (await db.select().from(classes).where(eq(classes.id, payload.classId)).limit(1))[0];
    if (cls) className = cls.name;
  }

  let teacherName = payload.teacherName ?? existing.teacherName;
  let teacherNip = payload.teacherNip !== undefined ? payload.teacherNip : existing.teacherNip;
  if (payload.teacherId !== undefined && payload.teacherId !== existing.teacherId && payload.teacherId !== null) {
    const tr = (await db.select().from(teachersStaff).where(eq(teachersStaff.id, payload.teacherId)).limit(1))[0];
    if (tr) {
      teacherName = tr.fullName;
      teacherNip = tr.nip;
    }
  }

  let subjectName = payload.subjectName ?? existing.subjectName;
  let subjectCode = payload.subjectCode !== undefined ? payload.subjectCode : existing.subjectCode;
  if (payload.subjectId !== undefined && payload.subjectId !== existing.subjectId && payload.subjectId !== null) {
    const sr = (await db.select().from(subjects).where(eq(subjects.id, payload.subjectId)).limit(1))[0];
    if (sr) {
      subjectName = sr.name;
      subjectCode = sr.code;
    }
  }

  // Merge attendance records carefully so date column changes NEVER wipe existing date marks unless explicitly overwritten
  const mergedRecords: Record<string, Record<string, AttendanceMark>> = { ...existing.attendanceRecords };
  if (payload.attendanceRecords && typeof payload.attendanceRecords === 'object') {
    for (const [stuKey, stuMap] of Object.entries(payload.attendanceRecords)) {
      if (!stuMap || typeof stuMap !== 'object') continue;
      const cleanMap: Record<string, AttendanceMark> = {};
      for (const [dKey, val] of Object.entries(stuMap)) {
        if (val === 'H' || val === 'S' || val === 'I' || val === 'A') {
          cleanMap[dKey] = val;
        }
      }
      mergedRecords[stuKey] = cleanMap;
    }
  }

  const now = getJakartaNowISO();
  const [updated] = await db
    .update(subjectAttendanceDocs)
    .set({
      teacherId: payload.teacherId !== undefined ? payload.teacherId : existing.teacherId,
      teacherName,
      teacherNip,
      subjectId: payload.subjectId !== undefined ? payload.subjectId : existing.subjectId,
      subjectCode,
      subjectName,
      classId: payload.classId ?? existing.classId,
      className,
      academicYearId: payload.academicYearId ?? existing.academicYearId,
      semester: payload.semester ?? existing.semester,
      month: payload.month ?? existing.month,
      year: payload.year ?? existing.year,
      title: payload.title !== undefined ? payload.title.trim() || existing.title : existing.title,
      dateMode: payload.dateMode ?? existing.dateMode,
      datesConfig: Array.isArray(payload.datesConfig) ? payload.datesConfig : existing.datesConfig,
      attendanceRecords: mergedRecords,
      paperConfig: payload.paperConfig
        ? { ...existing.paperConfig, ...payload.paperConfig }
        : existing.paperConfig,
      notes: payload.notes !== undefined ? payload.notes : existing.notes,
      updatedAt: now,
    })
    .where(eq(subjectAttendanceDocs.id, docId))
    .returning();

  return mapSubjectAttendanceDoc(updated);
}

export async function exportFullBackupPayload() {
  const settings = await getSettingsMap();
  const [
    ayRows, clsRows, teacherRows, subjRows, assignRows, stuRows, dailyRows,
    stmRows, sDocRows, sssRows, ctRows, csRows, holRows, archRows, inRows,
    outRows, ltRows, lhRows, legRows, kumerRows, colReqRows, colSubRows, sigSettings, ptList, userRows, logRows,
  ] = await Promise.all([
    db.select().from(academicYears),
    db.select().from(classes),
    db.select().from(teachersStaff),
    db.select().from(subjects),
    db.select().from(teacherSubjectAssignments),
    db.select().from(students),
    db.select().from(dailyAttendanceSessions),
    db.select().from(subjectTeacherMeetings),
    db.select().from(subjectAttendanceDocs),
    db.select().from(subjectStudentSessions),
    db.select().from(customTemplates),
    db.select().from(customSheets),
    db.select().from(holidays),
    db.select().from(archives),
    db.select().from(incomingLetters),
    db.select().from(outgoingLetters),
    db.select().from(letterTemplates),
    db.select().from(letterheads),
    db.select().from(legerSheets),
    db.select().from(kumerGradeSheets),
    db.select().from(fileCollectionRequests),
    db.select().from(fileCollectionSubmissions),
    getAllSignatureSettings(),
    getAllPrintTemplates(),
    db.select().from(users),
    db.select().from(activityLogs),
  ]);

  return {
    manifest: {
      app: 'SDN Duri Kosambi 04 Pagi',
      npsn: settings.npsn || '20202080',
      created_at: getJakartaNowISO(),
      file_count: stuRows.length + stmRows.length + sDocRows.length + archRows.length + kumerRows.length,
    },
    state: {
      settings,
      academicYears: ayRows.map(mapAcademicYearRow),
      classes: clsRows.map(mapClassRow),
      teachers: teacherRows.map(mapTeacherRow),
      subjects: subjRows.map(mapSubjectRow),
      assignments: assignRows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })),
      students: stuRows.map(mapStudentRow),
      dailyAttendance: dailyRows.map((d) => ({
        id: d.id,
        classId: d.classId,
        academicYearId: d.academicYearId,
        semester: d.semester,
        sessionDate: d.sessionDate,
        isHoliday: d.isHoliday,
        holidayNote: d.holidayNote,
        recordsMap: d.recordsMap,
        updatedAt: d.updatedAt,
      })),
      subjectTeacherMeetings: stmRows.map((m) => ({
        ...(m.data as unknown as SubjectTeacherMeetingRecord),
        id: m.id,
      })),
      subjectAttendanceDocs: sDocRows.map(mapSubjectAttendanceDoc),
      subjectStudentSessions: sssRows.map((s) => s.data),
      customTemplates: ctRows.map((t) => ({ ...(t.data as Record<string, unknown>), id: t.id })),
      customSheets: csRows.map((s) => ({ ...(s.data as Record<string, unknown>), id: s.id })),
      holidays: holRows.map((h) => ({ ...(h.data as Record<string, unknown>), id: h.id })),
      archives: archRows.map((a) => ({ ...(a.data as Record<string, unknown>), id: a.id })),
      incomingLetters: inRows.map((l) => ({ ...(l.data as Record<string, unknown>), id: l.id })),
      outgoingLetters: outRows.map((l) => ({ ...(l.data as Record<string, unknown>), id: l.id })),
      letterTemplates: ltRows.map((t) => ({ ...(t.data as Record<string, unknown>), id: t.id })),
      letterheads: lhRows.map((h) => ({ ...(h.data as Record<string, unknown>), id: h.id })),
      legerSheets: legRows.map((l) => ({ ...(l.data as Record<string, unknown>), id: l.id })),
      kumerGradeSheets: kumerRows,
      fileCollectionRequests: colReqRows,
      fileCollectionSubmissions: colSubRows,
      signatureSettings: sigSettings,
      printTemplates: ptList,
      users: userRows.map(mapDbUserToAuthUser),
      activityLogs: logRows.map((l) => ({ ...(l.data as Record<string, unknown>), id: l.id })),
    },
  };
}

async function resetAllSerialSequences(tx: typeof db) {
  const serialTables = [
    ['users', 'id'],
    ['academic_years', 'id'],
    ['classes', 'id'],
    ['subjects', 'id'],
    ['teachers_staff', 'id'],
    ['teacher_subject_assignments', 'id'],
    ['students', 'id'],
    ['subject_attendance_docs', 'id'],
    ['subject_teacher_meetings', 'id'],
    ['custom_templates', 'id'],
    ['custom_sheets', 'id'],
    ['holidays', 'id'],
    ['archives', 'id'],
    ['incoming_letters', 'id'],
    ['outgoing_letters', 'id'],
    ['letter_templates', 'id'],
    ['letterheads', 'id'],
    ['leger_sheets', 'id'],
    ['roles_permissions', 'role_id'],
    ['activity_logs', 'id'],
    ['backups', 'id'],
    ['private_draft_folders', 'id'],
    ['private_draft_files', 'id'],
    ['kumer_grade_sheets', 'id'],
    ['notifications', 'id'],
    ['file_collection_requests', 'id'],
    ['file_collection_submissions', 'id'],
  ];
  for (const [table, col] of serialTables) {
    await tx.execute(
      sql.raw(
        `SELECT setval(pg_get_serial_sequence('${table}', '${col}'), COALESCE(MAX(${col}), 1), MAX(${col}) IS NOT NULL) FROM ${table}`,
      ),
    );
  }
}

async function batchInsertRows<TTable extends Parameters<typeof db.insert>[0]>(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  table: TTable,
  rows: Array<Record<string, unknown>>,
  chunkSize = 100,
) {
  if (rows.length === 0) return;
  const withId = rows.filter((r) => 'id' in r && r.id !== undefined);
  const withoutId = rows.filter((r) => !('id' in r) || r.id === undefined);
  for (const group of [withId, withoutId]) {
    for (let i = 0; i < group.length; i += chunkSize) {
      const slice = group.slice(i, i + chunkSize);
      if (slice.length > 0) {
        await tx.insert(table).values(slice as never);
      }
    }
  }
}

export async function restoreFullBackupState(
  rawState: Partial<AppDatabaseState> & {
    subjectAttendanceDocs?: SubjectAttendanceDocRecord[];
    kumerGradeSheets?: Array<typeof kumerGradeSheets.$inferSelect>;
    fileCollectionRequests?: Array<typeof fileCollectionRequests.$inferSelect>;
    fileCollectionSubmissions?: Array<typeof fileCollectionSubmissions.$inferSelect>;
  },
) {
  await ensureDbReady();
  const now = getJakartaNowISO();
  if (!rawState.settings) {
    throw new Error('Struktur cadangan tidak lengkap (settings tidak ditemukan).');
  }

  // Clear tables cleanly and insert restored state inside a transaction, preserving all explicit IDs
  await db.transaction(async (tx) => {
    await ensureDefaultRolesInDb(tx as unknown as typeof db);

    await tx.delete(schoolSettings);
    const settingsRows = Object.entries(rawState.settings || {})
      .filter(([k]) => k !== 'internal_session_secret')
      .map(([k, v]) => ({ settingKey: k, settingValue: String(v ?? ''), updatedAt: now }));
    await batchInsertRows(tx, schoolSettings, settingsRows);

    if (Array.isArray(rawState.academicYears)) {
      await tx.delete(academicYears);
      await batchInsertRows(
        tx,
        academicYears,
        rawState.academicYears.map((a) => ({
          ...(Number.isInteger(Number(a.id)) && Number(a.id) > 0 ? { id: Number(a.id) } : {}),
          name: a.name,
          activeSemester: a.active_semester === 'Genap' ? 'Genap' : 'Ganjil',
          isActive: a.is_active ?? 0,
          startDate: a.start_date || null,
          endDate: a.end_date || null,
          updatedAt: a.updatedAt || now,
        })),
      );
    }

    if (Array.isArray(rawState.classes)) {
      await tx.delete(classes);
      await batchInsertRows(
        tx,
        classes,
        rawState.classes.map((c) => ({
          ...(Number.isInteger(Number(c.id)) && Number(c.id) > 0 ? { id: Number(c.id) } : {}),
          name: c.name,
          gradeLevel: Number(c.grade_level || 1),
          academicYearId: Number(c.academic_year_id || 1),
          academicYearName: String(c.academic_year_name || '2026/2027'),
          homeroomTeacher: c.homeroom_teacher || null,
          homeroomNip: c.homeroom_nip || null,
          isActive: c.is_active ?? 1,
          isArchived: c.is_archived ?? 0,
          updatedAt: c.updatedAt || now,
        })),
      );
    }

    if (Array.isArray(rawState.subjects)) {
      await tx.delete(subjects);
      await batchInsertRows(
        tx,
        subjects,
        rawState.subjects.map((s) => {
          const rec = s as unknown as Record<string, unknown>;
          return {
            ...(Number.isInteger(Number(s.id)) && Number(s.id) > 0 ? { id: Number(s.id) } : {}),
            code: s.code,
            name: s.name,
            category: s.category || 'Wajib',
            roleScope: String(rec.role_scope || rec.roleScope || 'all'),
            ownerUserId: rec.owner_user_id ? Number(rec.owner_user_id) : rec.ownerUserId ? Number(rec.ownerUserId) : null,
            isActive: s.is_active ?? 1,
            updatedAt: s.updatedAt || now,
          };
        }),
      );
    }

    if (Array.isArray(rawState.teachers)) {
      await tx.delete(teachersStaff);
      await batchInsertRows(
        tx,
        teachersStaff,
        rawState.teachers.map((t) => ({
          ...(Number.isInteger(Number(t.id)) && Number(t.id) > 0 ? { id: Number(t.id) } : {}),
          fullName: t.full_name,
          nip: t.nip || null,
          nuptk: t.nuptk || null,
          nrk: t.nrk || null,
          category: t.category || 'guru_kelas',
          position: t.position || null,
          employmentStatus: t.employment_status || null,
          subjectIds: Array.isArray(t.subject_ids) ? t.subject_ids.map(Number).filter(Number.isFinite) : [],
          assignedClassIds: Array.isArray(t.assigned_class_ids) ? t.assigned_class_ids.map(Number).filter(Number.isFinite) : [],
          notes: t.notes || null,
          email: t.email || null,
          phone: t.phone || null,
          userId: t.user_id || null,
          isActive: t.is_active ?? 1,
          createdAt: t.created_at || now,
          updatedAt: t.updatedAt || now,
        })),
      );
    }

    if (Array.isArray(rawState.assignments)) {
      await tx.delete(teacherSubjectAssignments);
      await batchInsertRows(
        tx,
        teacherSubjectAssignments,
        rawState.assignments.map((asg) => {
          const asgId = Number((asg as { id?: number }).id);
          return {
            ...(Number.isInteger(asgId) && asgId > 0 ? { id: asgId } : {}),
            data: asg as unknown as Record<string, unknown>,
            updatedAt: String((asg as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.students)) {
      await tx.delete(students);
      await batchInsertRows(
        tx,
        students,
        rawState.students.map((s) => ({
          ...(Number.isInteger(Number(s.id)) && Number(s.id) > 0 ? { id: Number(s.id) } : {}),
          nis: s.nis,
          nisn: s.nisn || null,
          fullName: s.full_name,
          gender: s.gender === 'P' ? 'P' : 'L',
          classId: s.class_id ?? null,
          className: s.class_name || null,
          academicYearId: Number(s.academic_year_id || 1),
          birthPlace: s.birth_place || null,
          birthDate: s.birth_date || null,
          parentName: s.parent_name || null,
          fatherName: s.father_name || null,
          motherName: s.mother_name || null,
          guardianName: s.guardian_name || null,
          parentPhone: s.parent_phone || null,
          address: s.address || null,
          status: s.status || 'aktif',
          updatedAt: s.updatedAt || now,
        })),
      );
    }

    if (Array.isArray(rawState.dailyAttendance)) {
      await tx.delete(dailyAttendanceSessions);
      const seenDaily = new Set<string>();
      const dailyRows = rawState.dailyAttendance
        .filter((d) => {
          if (!d?.id || seenDaily.has(d.id)) return false;
          seenDaily.add(d.id);
          return true;
        })
        .map((d) => ({
          id: d.id,
          classId: d.classId,
          academicYearId: d.academicYearId,
          semester: d.semester,
          sessionDate: d.sessionDate,
          isHoliday: d.isHoliday ?? 0,
          holidayNote: d.holidayNote ?? null,
          recordsMap: d.recordsMap || {},
          updatedAt: d.updatedAt || now,
        }));
      await batchInsertRows(tx, dailyAttendanceSessions, dailyRows);
    }

    if (Array.isArray(rawState.subjectTeacherMeetings)) {
      await tx.delete(subjectTeacherMeetings);
      await batchInsertRows(
        tx,
        subjectTeacherMeetings,
        rawState.subjectTeacherMeetings.map((m) => {
          const mid = Number((m as { id?: number }).id);
          return {
            ...(Number.isInteger(mid) && mid > 0 ? { id: mid } : {}),
            data: m as unknown as Record<string, unknown>,
            updatedAt: String((m as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.subjectAttendanceDocs)) {
      await tx.delete(subjectAttendanceDocs);
      await batchInsertRows(
        tx,
        subjectAttendanceDocs,
        rawState.subjectAttendanceDocs.map((sd) => ({
          ...(Number.isInteger(Number(sd.id)) && Number(sd.id) > 0 ? { id: Number(sd.id) } : {}),
          ownerUid: sd.ownerUid || 'restore',
          teacherId: sd.teacherId ?? null,
          teacherName: sd.teacherName,
          teacherNip: sd.teacherNip ?? null,
          subjectId: sd.subjectId ?? null,
          subjectCode: sd.subjectCode ?? null,
          subjectName: sd.subjectName,
          classId: sd.classId,
          className: sd.className,
          academicYearId: sd.academicYearId,
          academicYearName: sd.academicYearName,
          semester: sd.semester || 'Ganjil',
          month: sd.month,
          year: sd.year,
          title: sd.title,
          dateMode: sd.dateMode || 'auto',
          datesConfig: sd.datesConfig || [],
          attendanceRecords: sd.attendanceRecords || {},
          paperConfig: sd.paperConfig || createDefaultSubjectPaperConfig(),
          notes: sd.notes ?? null,
          createdAt: sd.createdAt || now,
          updatedAt: sd.updatedAt || now,
        })),
      );
    }

    if (Array.isArray(rawState.customTemplates)) {
      await tx.delete(customTemplates);
      await batchInsertRows(
        tx,
        customTemplates,
        rawState.customTemplates.map((ct) => {
          const ctid = Number((ct as { id?: number }).id);
          return {
            ...(Number.isInteger(ctid) && ctid > 0 ? { id: ctid } : {}),
            data: ct as unknown as Record<string, unknown>,
            updatedAt: String((ct as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.customSheets)) {
      await tx.delete(customSheets);
      await batchInsertRows(
        tx,
        customSheets,
        rawState.customSheets.map((cs) => {
          const csid = Number((cs as { id?: number }).id);
          return {
            ...(Number.isInteger(csid) && csid > 0 ? { id: csid } : {}),
            data: cs as unknown as Record<string, unknown>,
            updatedAt: String((cs as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.holidays)) {
      await tx.delete(holidays);
      await batchInsertRows(
        tx,
        holidays,
        rawState.holidays.map((h) => {
          const hid = Number((h as { id?: number }).id);
          return {
            ...(Number.isInteger(hid) && hid > 0 ? { id: hid } : {}),
            data: h as unknown as Record<string, unknown>,
            updatedAt: String((h as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.archives)) {
      await tx.delete(archives);
      await batchInsertRows(
        tx,
        archives,
        rawState.archives.map((a) => {
          const aid = Number((a as { id?: number }).id);
          return {
            ...(Number.isInteger(aid) && aid > 0 ? { id: aid } : {}),
            data: a as unknown as Record<string, unknown>,
            updatedAt: String((a as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.incomingLetters)) {
      await tx.delete(incomingLetters);
      await batchInsertRows(
        tx,
        incomingLetters,
        rawState.incomingLetters.map((il) => {
          const ilid = Number((il as { id?: number }).id);
          return {
            ...(Number.isInteger(ilid) && ilid > 0 ? { id: ilid } : {}),
            data: il as unknown as Record<string, unknown>,
            updatedAt: String((il as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.outgoingLetters)) {
      await tx.delete(outgoingLetters);
      await batchInsertRows(
        tx,
        outgoingLetters,
        rawState.outgoingLetters.map((ol) => {
          const olid = Number((ol as { id?: number }).id);
          return {
            ...(Number.isInteger(olid) && olid > 0 ? { id: olid } : {}),
            data: ol as unknown as Record<string, unknown>,
            updatedAt: String((ol as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.letterTemplates)) {
      await tx.delete(letterTemplates);
      await batchInsertRows(
        tx,
        letterTemplates,
        rawState.letterTemplates.map((lt) => {
          const ltid = Number((lt as { id?: number }).id);
          return {
            ...(Number.isInteger(ltid) && ltid > 0 ? { id: ltid } : {}),
            data: lt as unknown as Record<string, unknown>,
            updatedAt: now,
          };
        }),
      );
    }

    if (Array.isArray(rawState.letterheads)) {
      await tx.delete(letterheads);
      await batchInsertRows(
        tx,
        letterheads,
        rawState.letterheads.map((lh) => {
          const lhid = Number((lh as { id?: number }).id);
          return {
            ...(Number.isInteger(lhid) && lhid > 0 ? { id: lhid } : {}),
            data: lh as unknown as Record<string, unknown>,
            updatedAt: now,
          };
        }),
      );
    }

    if (Array.isArray(rawState.legerSheets)) {
      await tx.delete(legerSheets);
      await batchInsertRows(
        tx,
        legerSheets,
        rawState.legerSheets.map((ls) => {
          const lsid = Number((ls as { id?: number }).id);
          return {
            ...(Number.isInteger(lsid) && lsid > 0 ? { id: lsid } : {}),
            data: ls as unknown as Record<string, unknown>,
            updatedAt: String((ls as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    if (Array.isArray(rawState.kumerGradeSheets)) {
      await tx.delete(kumerGradeSheets);
      await batchInsertRows(
        tx,
        kumerGradeSheets,
        rawState.kumerGradeSheets.map((kg) => ({
          ...(Number.isInteger(Number(kg.id)) && Number(kg.id) > 0 ? { id: Number(kg.id) } : {}),
          academicYearId: Number(kg.academicYearId || 1),
          semester: kg.semester || 'Ganjil',
          classId: Number(kg.classId || 1),
          subjectKey: String(kg.subjectKey || ''),
          subjectName: String(kg.subjectName || ''),
          teacherUserId: kg.teacherUserId ?? null,
          teacherName: String(kg.teacherName || ''),
          teacherNip: String(kg.teacherNip || ''),
          teacherRoleLabel: String(kg.teacherRoleLabel || 'Wali Kelas'),
          data: (kg.data as Record<string, unknown>) || {},
          updatedAt: String(kg.updatedAt || now),
        })),
      );
    }

    if (Array.isArray(rawState.fileCollectionRequests)) {
      await tx.delete(fileCollectionRequests);
      await batchInsertRows(
        tx,
        fileCollectionRequests,
        rawState.fileCollectionRequests.map((reqRow) => ({
          ...(Number.isInteger(Number(reqRow.id)) && Number(reqRow.id) > 0 ? { id: Number(reqRow.id) } : {}),
          createdByUserId: Number(reqRow.createdByUserId || 1),
          createdByName: String(reqRow.createdByName || 'Administrator'),
          title: String(reqRow.title || ''),
          description: reqRow.description ?? null,
          category: String(reqRow.category || 'Administrasi Guru'),
          targetAudience: String(reqRow.targetAudience || 'all'),
          targetUserIds: Array.isArray(reqRow.targetUserIds) ? reqRow.targetUserIds.map(Number) : [],
          dueDate: reqRow.dueDate ?? null,
          status: String(reqRow.status || 'open'),
          createdAt: String(reqRow.createdAt || now),
          updatedAt: String(reqRow.updatedAt || now),
        })),
      );
    }

    if (Array.isArray(rawState.fileCollectionSubmissions)) {
      await tx.delete(fileCollectionSubmissions);
      await batchInsertRows(
        tx,
        fileCollectionSubmissions,
        rawState.fileCollectionSubmissions.map((sub) => ({
          ...(Number.isInteger(Number(sub.id)) && Number(sub.id) > 0 ? { id: Number(sub.id) } : {}),
          requestId: sub.requestId ?? null,
          senderUserId: Number(sub.senderUserId || 1),
          senderName: String(sub.senderName || ''),
          senderRoleLabel: String(sub.senderRoleLabel || ''),
          sourcePrivateFileId: sub.sourcePrivateFileId ?? null,
          title: String(sub.title || ''),
          category: String(sub.category || 'Administrasi Guru'),
          fileName: String(sub.fileName || ''),
          mimeType: sub.mimeType ?? null,
          fileSize: Number(sub.fileSize || 0),
          fileDataUrl: sub.fileDataUrl ?? null,
          notes: sub.notes ?? null,
          reviewStatus: String(sub.reviewStatus || 'submitted'),
          adminNote: sub.adminNote ?? null,
          archivedId: sub.archivedId ?? null,
          createdAt: String(sub.createdAt || now),
          updatedAt: String(sub.updatedAt || now),
        })),
      );
    }

    if (rawState.signatureSettings && typeof rawState.signatureSettings === 'object') {
      for (const scope of ['daily_student', 'subject_teacher'] as const) {
        const cfg = (rawState.signatureSettings as Record<string, unknown>)[scope];
        if (cfg && typeof cfg === 'object') {
          await tx
            .insert(signatureSettings)
            .values({ docScope: scope, data: cfg as Record<string, unknown>, updatedAt: now })
            .onConflictDoUpdate({
              target: signatureSettings.docScope,
              set: { data: cfg as Record<string, unknown>, updatedAt: now },
            });
        }
      }
    }

    if (Array.isArray(rawState.printTemplates)) {
      for (const pt of rawState.printTemplates) {
        if (!pt?.id) continue;
        await tx
          .insert(printTemplates)
          .values({
            id: pt.id,
            scopeKey: pt.scopeKey || 'subject_teacher',
            data: pt as unknown as Record<string, unknown>,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: printTemplates.id,
            set: {
              scopeKey: pt.scopeKey || 'subject_teacher',
              data: pt as unknown as Record<string, unknown>,
              updatedAt: now,
            },
          });
      }
    }

    if (Array.isArray(rawState.users) && rawState.users.length > 0) {
      const existingUsers = await tx.select().from(users);
      const existingHashByUsername = new Map<string, string>();
      const existingUidByUsername = new Map<string, string>();
      for (const eu of existingUsers) {
        if (eu.passwordHash) existingHashByUsername.set(eu.username.toLowerCase(), eu.passwordHash);
        if (eu.uid) existingUidByUsername.set(eu.username.toLowerCase(), eu.uid);
      }
      await tx.delete(users);
      const seenUids = new Set<string>();
      const userRows: Array<Record<string, unknown>> = [];
      for (const u of rawState.users) {
        const rawRec = u as unknown as Record<string, unknown>;
        const uname = String(u.username || '').trim();
        if (!uname) continue;
        const roleCode = String(u.roleCode || 'guru');
        const basePerms = Array.isArray(u.permissions) ? u.permissions.map(String) : [];
        const perms =
          roleCode === 'admin'
            ? [...ALL_PERMISSIONS]
            : Array.from(new Set([...basePerms, 'private_drafts.manage']));

        let candidateUid = String(rawRec.uid || existingUidByUsername.get(uname.toLowerCase()) || `local_${u.id}_${uname}`);
        if (seenUids.has(candidateUid)) {
          candidateUid = `${candidateUid}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        }
        seenUids.add(candidateUid);

        const uidNumber = Number(u.id);
        userRows.push({
          ...(Number.isInteger(uidNumber) && uidNumber > 0 ? { id: uidNumber } : {}),
          uid: candidateUid,
          username: uname,
          fullName: String(u.fullName || uname).trim(),
          email: String(u.email || '').trim().toLowerCase(),
          passwordHash:
            (typeof rawRec.passwordHash === 'string' && rawRec.passwordHash) ||
            existingHashByUsername.get(uname.toLowerCase()) ||
            null,
          nip: u.nip || null,
          position: u.position || null,
          roleId: Number(u.roleId || (roleCode === 'admin' ? 1 : 2)),
          roleCode,
          roleName: String(u.roleName || (roleCode === 'admin' ? 'Administrator' : 'Guru')),
          assignedClassIds: Array.isArray(u.assignedClassIds) ? u.assignedClassIds.map(Number).filter(Number.isFinite) : [],
          assignedSubjectIds: Array.isArray(u.assignedSubjectIds) ? u.assignedSubjectIds.map(Number).filter(Number.isFinite) : [],
          teacherStaffId: u.teacherStaffId ? Number(u.teacherStaffId) : null,
          avatarPath: u.avatarPath || null,
          permissions: perms,
          isActive: Number(rawRec.is_active ?? rawRec.isActive ?? 1) === 0 ? 0 : 1,
        });
      }
      await batchInsertRows(tx, users, userRows);
    }

    if (Array.isArray(rawState.activityLogs)) {
      await tx.delete(activityLogs);
      await batchInsertRows(
        tx,
        activityLogs,
        rawState.activityLogs.map((lg) => {
          const lgId = Number((lg as { id?: number }).id);
          return {
            ...(Number.isInteger(lgId) && lgId > 0 ? { id: lgId } : {}),
            data: lg as unknown as Record<string, unknown>,
            updatedAt: String((lg as { updatedAt?: string }).updatedAt || now),
          };
        }),
      );
    }

    await resetAllSerialSequences(tx as unknown as typeof db);
  });
}

export {
  academicYears,
  activityLogs,
  archives,
  backups,
  classes,
  customSheets,
  customTemplates,
  dailyAttendanceSessions,
  fileCollectionRequests,
  fileCollectionSubmissions,
  holidays,
  incomingLetters,
  kumerGradeSheets,
  legerSheets,
  letterheads,
  letterTemplates,
  notifications,
  outgoingLetters,
  printTemplates,
  privateDraftFiles,
  privateDraftFolders,
  rolesPermissions,
  schoolSettings,
  signatureSettings,
  students,
  subjectAttendanceDocs,
  subjects,
  subjectStudentSessions,
  subjectTeacherMeetings,
  teachersStaff,
  teacherSubjectAssignments,
  users,
};
