import { Router, type Request, type Response } from 'express';
import { eq, desc, sql } from '../../src/db/ormCompat.ts';
import multer from 'multer';
import { db, flushFirestoreWriteQueue, hydrateFirestoreIfBootstrapped, pushAllMemoryTablesToFirestore, syncStoreWithFirestore } from '../../src/db/index.ts';
import { firestoreAuthStorage } from '../../src/db/firestoreRest.ts';
import {
  findUserByCredentials,
  findUserById,
  GoogleUserNotRegisteredError,
  verifyRegisteredGoogleUser,
} from '../../src/db/users.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { requireAuth } from '../../src/middleware/auth.ts';
import { ALL_PERMISSIONS } from '../../src/lib/seedData.ts';
import {
  academicYears,
  activityLogs,
  appendActivityLog,
  ARCHIVE_CATEGORIES,
  archives,
  backups,
  classes,
  createSubjectAttendanceDoc,
  customSheets,
  customTemplates,
  dailyAttendanceSessions,
  DEFAULT_ROLES,
  ensureDatabaseSeeded,
  exportFullBackupPayload,
  fileCollectionRequests,
  fileCollectionSubmissions,
  getAllPrintTemplates,
  getAllSignatureSettings,
  getPublicSchoolInfo,
  getSettingsMap,
  getSubjectAttendanceDocWithStudents,
  holidays,
  incomingLetters,
  isPrivilegedRole,
  kumerGradeSheets,
  legerSheets,
  letterheads,
  letterTemplates,
  listSubjectAttendanceDocs,
  mapAcademicYearRow,
  mapClassRow,
  mapDbUserToAuthUser,
  mapStudentRow,
  mapSubjectAttendanceDoc,
  mapSubjectRow,
  mapTeacherRow,
  notifications,
  outgoingLetters,
  printTemplates,
  privateDraftFiles,
  privateDraftFolders,
  restoreFullBackupState,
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
  updateSubjectAttendanceDoc,
  users,
} from '../db/repository.ts';
import {
  buildAttendanceExcelBuffer,
  buildCustomAttendanceExcelBuffer,
  buildIndividualOrSemesterExcelBuffer,
  buildKumerGradeExcelBuffer,
  buildLegerExcelBuffer,
  buildStudentImportTemplateBuffer,
  buildStudentsExportBuffer,
  buildSubjectAttendanceExcelBuffer,
  buildSubjectStudentDocExcelBuffer,
  parseAndValidateStudentExcel,
  parseKumerImportExcel,
  parseLegerImportExcel,
} from '../services/excelService.ts';
import {
  generateDailyAttendanceConfigurablePdf,
  generateSubjectStudentDocPdf,
  generateSubjectTeacherMeetingsPdf,
} from '../services/attendancePdfRenderer.ts';
import {
  generateCustomAttendancePdf,
  generateIndividualOrSemesterPdf,
  generateKumerGradePdf,
  generateLegerPdf,
  generateOutgoingLetterPdf,
  generateSubjectAttendancePdf,
  type OutgoingLetterPdfInput,
} from '../services/pdfService.ts';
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
  computeSubjectTeacherRecap,
  detectDuplicateMeetings,
  getJakartaDayName,
  validateSubjectMeetingRow,
  type SubjectMeetingStatus,
  type SubjectTeacherMeetingRecord,
} from '../../src/utils/subjectTeacherLogic.ts';
import {
  DEFAULT_LEGER_SUBJECTS,
  EKSTRAKURIKULER_PREDIKAT_OPTIONS,
  sanitizeSubjectsConfig,
} from '../utils/legerCalculations.ts';
import {
  createSignedSessionToken,
  getJakartaDateISO,
  getJakartaNowISO,
  hashPassword,
  SESSION_TOKEN_PREFIX,
  validateGoogleLoginPolicy,
  verifyPassword,
  verifySignedSessionToken,
} from '../utils/domain.ts';
import { getSessionSecret } from '../utils/session.ts';
import { syncAllTeacherUsersToStaff, syncUserToTeacherStaff } from '../utils/teacherSync.ts';
import { importCloudSqlV3Backup, parseBackupBuffer } from '../utils/backupImporter.ts';
import type { SubjectAttendanceDocRecord } from '../../src/utils/subjectStudentAttendanceLogic.ts';
import {
  deduplicateStudents,
  isTeachingRoleRecord,
  resolveTeacherRoleLabel,
} from '../../src/utils/schoolDataTablesLogic.ts';
import {
  canAccessPrivateDraftRecord,
  canInspectAllTeacherFiles,
  canRespondToShare,
  TEACHER_IMPORTANT_FILE_CATEGORIES,
  validateTeacherFileUpload,
} from '../utils/teacherFilesValidation.ts';
import {
  canAccessKumerGrades,
  filterClassesForGradeScope,
  formatKumerRomanClassName,
  getSubjectsForGradeScope,
  KUMER_SCORE_COLUMNS,
  normalizeCustomSubjectInput,
  normalizeKumerPaperSize,
  resolveGradeTeacherScope,
  sanitizeKumerScoreMap,
  type GradeTeacherScope,
  type KumerScoreMap,
} from '../utils/kumerGradeLogic.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const backupUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
});

function matchHolidayDate(
  dateISO: string,
  classId: number | null,
  holList: Array<{ id: number; title: string; start_date: string; end_date: string; holiday_type: string; scope: string; class_ids: number[] }>,
) {
  return holList.find((h) => {
    if (dateISO < h.start_date || dateISO > h.end_date) return false;
    return h.scope === 'all' || !classId || (Array.isArray(h.class_ids) && h.class_ids.includes(classId));
  });
}

function isWeekendDate(year: number, month: number, day: number): boolean {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dow === 0 || dow === 6;
}

function toDataUrl(file: Express.Multer.File): string {
  const mime = file.mimetype || 'application/octet-stream';
  return `data:${mime};base64,${file.buffer.toString('base64')}`;
}

function sendDataUrlOrBuffer(res: Response, dataUrl: string | null | undefined, fileName: string, mimeType: string | null | undefined, inline: boolean) {
  if (!dataUrl) {
    res.status(404).json({ error: 'Berkas lampiran tidak tersedia.' });
    return;
  }
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    res.status(404).json({ error: 'Format lampiran tidak dikenali.' });
    return;
  }
  const buf = Buffer.from(match[2], 'base64');
  res.setHeader('Content-Type', mimeType || match[1] || 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(fileName || 'dokumen')}"`,
  );
  res.send(buf);
}

export function createApiRouter(): Router {
  const router = Router();

  // --- AUTH STATUS (public info when unauthenticated; full user when authenticated) ---
  router.get('/auth/status', async (req: Request, res: Response) => {
    try {
      await ensureDatabaseSeeded();
      let settings = await getSettingsMap();
      const buildPublicFromSettings = (s: Record<string, string>) => ({
        googleLoginEnabled: s.google_login_enabled !== '0',
        school: {
          school_name: s.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
          npsn: s.npsn || '20202080',
          jenjang: s.jenjang || 'SD',
          status_sekolah: s.status_sekolah || 'Negeri',
          logo_path: s.logo_path || '/assets/logo-jaya-raya.jpg',
        },
      });
      const publicInfo = buildPublicFromSettings(settings);
      const allUsers = await db.select().from(users);
      const activeAdmins = allUsers.filter((u) => u.roleCode === 'admin' && u.isActive !== 0);
      const anyAdminHasPassword = activeAdmins.some((u) => Boolean(u.passwordHash));
      const needsAdminPasswordClaim = activeAdmins.length > 0 && !anyAdminHasPassword;
      const claimableAdminAccounts = needsAdminPasswordClaim
        ? activeAdmins.map((u) => ({ username: u.username, fullName: u.fullName, email: u.email }))
        : [];

      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        if (token) {
          if (token.startsWith(SESSION_TOKEN_PREFIX)) {
            const payload = verifySignedSessionToken(token, getSessionSecret());
            if (payload) {
              const dbUser = await findUserById(payload.userId);
              if (dbUser) {
                if (dbUser.isActive === 0) {
                  res.status(403).json({
                    authenticated: false,
                    authError: 'Akun Anda dinonaktifkan oleh administrator sekolah.',
                    error: 'Akun Anda dinonaktifkan oleh administrator sekolah.',
                    needsAdminPasswordClaim,
                    claimableAdminAccounts,
                    ...publicInfo,
                  });
                  return;
                }
                res.json({
                  authenticated: true,
                  ...publicInfo,
                  user: await buildAuthUserPayload(dbUser),
                  settings,
                });
                return;
              }
            }
          } else {
            try {
              const decoded = await adminAuth.verifyIdToken(token);
              const hydrateInfo = await hydrateFirestoreIfBootstrapped({
                token,
                uid: decoded.uid,
                email: decoded.email,
              });
              settings = await getSettingsMap();
              const policy = validateGoogleLoginPolicy({
                email: decoded.email || '',
                googleLoginEnabled: settings.google_login_enabled,
                allowedDomains: settings.google_allowed_domains,
                allowedEmails: settings.google_allowed_emails,
              });
              if (!policy.allowed) {
                res.status(403).json({
                  authenticated: false,
                  authError: policy.error,
                  error: policy.error,
                  needsAdminPasswordClaim,
                  claimableAdminAccounts,
                  ...publicInfo,
                });
                return;
              }
              const preAuthCtx = {
                token,
                uid: decoded.uid,
                email: decoded.email || '',
                isAdmin: hydrateInfo.isAdmin,
              };
              const dbUser = await firestoreAuthStorage.run(preAuthCtx, () =>
                verifyRegisteredGoogleUser(
                  decoded.uid,
                  decoded.email,
                  typeof decoded.name === 'string' ? decoded.name : null,
                ),
              );
              if (dbUser.isActive === 0) {
                res.status(403).json({
                  authenticated: false,
                  authError: 'Akun Anda dinonaktifkan oleh administrator sekolah.',
                  error: 'Akun Anda dinonaktifkan oleh administrator sekolah.',
                  needsAdminPasswordClaim,
                  claimableAdminAccounts,
                  ...publicInfo,
                });
                return;
              }
              const authCtx = {
                token,
                uid: decoded.uid,
                email: decoded.email || dbUser.email,
                isAdmin: dbUser.roleCode === 'admin',
              };
              if (!hydrateInfo.bootstrapped) {
                await syncStoreWithFirestore(authCtx);
                settings = await getSettingsMap();
              }
              const updatedPublicInfo = buildPublicFromSettings(settings);
              res.json({
                authenticated: true,
                ...updatedPublicInfo,
                user: await buildAuthUserPayload(dbUser),
                settings,
              });
              return;
            } catch (err) {
              if (err instanceof GoogleUserNotRegisteredError) {
                res.status(403).json({
                  authenticated: false,
                  authError: err.message,
                  error: err.message,
                  needsAdminPasswordClaim,
                  claimableAdminAccounts,
                  ...publicInfo,
                });
                return;
              }
              // Fall through as unauthenticated for invalid/expired token
            }
          }
        }
      }
      res.json({
        authenticated: false,
        needsAdminPasswordClaim,
        claimableAdminAccounts,
        ...publicInfo,
        user: null,
        settings: null,
      });
    } catch (err) {
      console.error('Error in /api/auth/status:', err);
      res.status(500).json({ error: 'Gagal memeriksa status autentikasi.' });
    }
  });

  // --- FIRST-RUN ADMIN PASSWORD ACTIVATION (only allowed when no admin has a password hash yet) ---
  router.post('/auth/claim-admin-password', async (req: Request, res: Response) => {
    try {
      await ensureDatabaseSeeded();
      const allUsers = await db.select().from(users);
      const activeAdmins = allUsers.filter((u) => u.roleCode === 'admin' && u.isActive !== 0);
      if (activeAdmins.some((u) => Boolean(u.passwordHash))) {
        res.status(403).json({
          error: 'Kata sandi administrator sudah aktif. Silakan masuk menggunakan Username & Kata Sandi.',
        });
        return;
      }

      const b = (req.body || {}) as Record<string, unknown>;
      const username = String(b.username || '').trim();
      const newPassword = String(b.newPassword || '');
      const requiredBootstrapPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE;
      if (requiredBootstrapPasscode && String(b.passcode || '') !== requiredBootstrapPasscode) {
        res.status(403).json({ error: 'Kode aktivasi bootstrap tidak sesuai.' });
        return;
      }

      if (!username || newPassword.length < 8) {
        res.status(400).json({ error: 'Pilih akun admin dan masukkan kata sandi minimal 8 karakter.' });
        return;
      }

      const targetAdmin = activeAdmins.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!targetAdmin) {
        res.status(404).json({ error: 'Akun administrator yang dipilih tidak ditemukan.' });
        return;
      }

      const passwordHash = hashPassword(newPassword);
      const [updatedUser] = await db
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, targetAdmin.id))
        .returning();

      const token = createSignedSessionToken(
        { userId: updatedUser.id, username: updatedUser.username },
        getSessionSecret(),
      );
      const settings = await getSettingsMap();
      await appendActivityLog({
        user: { dbUser: updatedUser },
        action: `Aktivasi awal kata sandi Administrator (@${updatedUser.username})`,
        module: 'Autentikasi',
      });

      res.json({
        ok: true,
        token,
        user: await buildAuthUserPayload(updatedUser),
        settings,
      });
    } catch (err) {
      console.error('Error in /api/auth/claim-admin-password:', err);
      res.status(500).json({ error: (err as Error).message || 'Gagal mengaktifkan kata sandi administrator.' });
    }
  });

  // --- USERNAME + PASSWORD LOGIN ---
  router.post('/auth/login', async (req: Request, res: Response) => {
    try {
      await ensureDatabaseSeeded();
      const b = (req.body || {}) as Record<string, unknown>;
      const usernameOrEmail = String(b.username || '').trim();
      const password = String(b.password || '');

      if (!usernameOrEmail || !password) {
        res.status(400).json({ error: 'Username/email dan kata sandi wajib diisi.' });
        return;
      }

      const dbUser = await findUserByCredentials(usernameOrEmail);
      if (!dbUser || !dbUser.passwordHash || !verifyPassword(password, dbUser.passwordHash)) {
        res.status(401).json({ error: 'Username/email atau kata sandi tidak sesuai.' });
        return;
      }

      if (dbUser.isActive === 0) {
        res.status(403).json({ error: 'Akun Anda dinonaktifkan oleh administrator sekolah.' });
        return;
      }

      const [updatedUser] = await db
        .update(users)
        .set({ updatedAt: new Date() })
        .where(eq(users.id, dbUser.id))
        .returning();

      const token = createSignedSessionToken(
        { userId: updatedUser.id, username: updatedUser.username },
        getSessionSecret(),
      );
      const settings = await getSettingsMap();
      await appendActivityLog({
        user: { dbUser: updatedUser },
        action: 'Masuk dengan username & kata sandi',
        module: 'Autentikasi',
      });

      res.json({
        ok: true,
        token,
        user: await buildAuthUserPayload(updatedUser),
        settings,
      });
    } catch (err) {
      console.error('Error in /api/auth/login:', err);
      res.status(500).json({ error: 'Gagal memproses login.' });
    }
  });

  // Require Firebase Authentication or signed session token on ALL API routes below this middleware
  router.use(requireAuth);
  router.use(async (_req, _res, next) => {
    try {
      await ensureDatabaseSeeded();
      next();
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/session-verify', async (req: Request, res: Response) => {
    const settings = await getSettingsMap();
    res.json({ ok: true, user: await buildAuthUserPayload(req.user!.dbUser), settings });
  });

  router.post('/auth/logout', async (req: Request, res: Response) => {
    await appendActivityLog({ user: req.user, action: 'Keluar dari sistem', module: 'Autentikasi' });
    await flushFirestoreWriteQueue();
    res.json({ ok: true });
  });

  // --- DASHBOARD ---
  router.get('/dashboard', async (_req: Request, res: Response) => {
    try {
      const [
        stuRows, clsRows, holRows, archRows, inRows, outRows, userRows, teacherRows,
        dailyRows, stmRows, logRows,
      ] = await Promise.all([
        db.select().from(students),
        db.select().from(classes),
        db.select().from(holidays),
        db.select().from(archives),
        db.select().from(incomingLetters),
        db.select().from(outgoingLetters),
        db.select().from(users),
        db.select().from(teachersStaff),
        db.select().from(dailyAttendanceSessions),
        db.select().from(subjectTeacherMeetings),
        db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(15),
      ]);

      const today = getJakartaDateISO();
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
      const isWeekendToday = dow === 0 || dow === 6;
      const holList = holRows.map((h) => ({ ...(h.data as Record<string, unknown>), id: h.id })) as Array<{
        id: number; title: string; start_date: string; end_date: string; holiday_type: string; scope: string; class_ids: number[];
      }>;
      const hol = matchHolidayDate(today, null, holList);
      const activeClasses = clsRows.filter((c) => c.isActive !== 0 && c.isArchived !== 1);
      const todaySessions = dailyRows.filter((s) => s.sessionDate === today);

      let todayHadir = 0, todaySakit = 0, todayIzin = 0, todayAlpha = 0;
      const filledClassIds = new Set<number>();
      for (const s of todaySessions) {
        filledClassIds.add(s.classId);
        for (const v of Object.values(s.recordsMap || {})) {
          if (v === 'H') todayHadir++;
          else if (v === 'S') todaySakit++;
          else if (v === 'I') todayIzin++;
          else if (v === 'A') todayAlpha++;
        }
      }

      const unfilledClassesToday = isWeekendToday || hol
        ? []
        : activeClasses.filter((c) => !filledClassIds.has(c.id)).map((c) => ({ id: c.id, name: c.name }));

      const meetings = stmRows.map((r) => ({ ...(r.data as unknown as SubjectTeacherMeetingRecord), id: r.id }));
      const recapMeetings = computeSubjectTeacherRecap(meetings, {});

      const attendanceByClass = activeClasses.slice(0, 8).map((c) => {
        const clsSess = dailyRows.filter((s) => s.classId === c.id);
        let hadir = 0, sakit = 0, izin = 0, alpha = 0;
        for (const sess of clsSess) {
          for (const v of Object.values(sess.recordsMap || {})) {
            if (v === 'H') hadir++;
            else if (v === 'S') sakit++;
            else if (v === 'I') izin++;
            else if (v === 'A') alpha++;
          }
        }
        return { class_name: c.name, hadir, sakit, izin, alpha };
      });

      const mSums = attendanceByClass.reduce(
        (acc, cur) => ({
          hadir: acc.hadir + cur.hadir,
          sakit: acc.sakit + cur.sakit,
          izin: acc.izin + cur.izin,
          alpha: acc.alpha + cur.alpha,
        }),
        { hadir: 0, sakit: 0, izin: 0, alpha: 0 },
      );

      res.json({
        todayISO: today,
        isWeekendToday,
        todayHoliday: hol ? { title: hol.title, holiday_type: hol.holiday_type } : null,
        stats: {
          totalArchives: archRows.length,
          totalIncoming: inRows.length,
          totalOutgoing: outRows.length,
          outgoingDraftCount: outRows.filter((l) => (l.data as { status?: string }).status === 'Draft').length,
          outgoingFinalCount: outRows.filter((l) => (l.data as { status?: string }).status !== 'Draft').length,
          totalStudents: stuRows.filter((s) => s.status.toLowerCase() === 'aktif').length,
          totalTeachersStaff: teacherRows.filter((t) => t.isActive !== 0).length,
          totalClasses: activeClasses.length,
          totalUsers: userRows.length,
          unfilledClassesCount: unfilledClassesToday.length,
          todayHadir,
          todaySakit,
          todayIzin,
          todayAlpha,
          subjectMeetingsCount: recapMeetings.summary.totalMeetings,
          subjectTotalJp: recapMeetings.summary.totalJp,
        },
        unfilledClassesToday,
        upcomingHolidays: holList.filter((h) => h.end_date >= today).slice(0, 5),
        charts: {
          lettersMonthly: {
            labels: ['Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'],
            incoming: [0, 0, 0, 0, 0, inRows.length],
            outgoing: [0, 0, 0, 0, 0, outRows.length],
          },
          archivesActivity: {
            labels: ['Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'],
            uploads: [0, 0, 0, 0, 0, archRows.length],
            byCategory: [{ category: 'Arsip Digital', count: archRows.length }],
          },
          attendanceStatusMonth: mSums,
          attendanceByClass,
        },
        recentActivities: logRows.map((l) => ({ ...(l.data as Record<string, unknown>), id: l.id })),
      });
    } catch (err) {
      console.error('Error loading dashboard:', err);
      res.status(500).json({ error: 'Gagal memuat data dashboard.' });
    }
  });

  // --- SETTINGS ---
  router.get('/settings', async (_req: Request, res: Response) => {
    const settings = await getSettingsMap();
    res.json({ settings });
  });

  router.put('/settings', async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const updates = (body.settings as Record<string, unknown>) || body;
      const now = getJakartaNowISO();
      await db.transaction(async (tx) => {
        for (const [k, v] of Object.entries(updates)) {
          const val = String(v ?? '');
          await tx
            .insert(schoolSettings)
            .values({ settingKey: k, settingValue: val, updatedAt: now })
            .onConflictDoUpdate({
              target: schoolSettings.settingKey,
              set: { settingValue: val, updatedAt: now },
            });
        }
      });
      await appendActivityLog({ user: req.user, action: 'Memperbarui pengaturan sekolah', module: 'Pengaturan' });
      const settings = await getSettingsMap();
      res.json({ ok: true, settings, message: 'Pengaturan sekolah berhasil disimpan.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/settings/asset', upload.single('file'), async (req: Request, res: Response) => {
    try {
      const assetKey = String(req.body.asset_key || '').trim();
      if (!assetKey || !req.file) {
        res.status(400).json({ error: 'File dan asset_key wajib diisi.' });
        return;
      }
      const dataUrl = toDataUrl(req.file);
      const now = getJakartaNowISO();
      await db
        .insert(schoolSettings)
        .values({ settingKey: assetKey, settingValue: dataUrl, updatedAt: now })
        .onConflictDoUpdate({
          target: schoolSettings.settingKey,
          set: { settingValue: dataUrl, updatedAt: now },
        });
      await appendActivityLog({ user: req.user, action: `Mengunggah aset visual (${assetKey})`, module: 'Pengaturan' });
      res.json({ ok: true, setting_key: assetKey, value: dataUrl, message: 'Aset visual berhasil disimpan.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- SIGNATURE SETTINGS ---
  router.get('/signature-settings/:scope', async (req: Request, res: Response) => {
    const scope = req.params.scope === 'daily_student' ? 'daily_student' : 'subject_teacher';
    const all = await getAllSignatureSettings();
    res.json({ setting: all[scope] });
  });

  router.put('/signature-settings/:scope', async (req: Request, res: Response) => {
    const scope = (req.params.scope === 'daily_student' ? 'daily_student' : 'subject_teacher') as SignatureDocScope;
    const all = await getAllSignatureSettings();
    const now = getJakartaNowISO();
    const next: SignatureConfig = {
      ...createDefaultSignatureConfig(scope),
      ...all[scope],
      ...(req.body as Partial<SignatureConfig>),
      docScope: scope,
      updatedByUid: req.user!.uid,
      updatedAt: now,
    };
    await db
      .insert(signatureSettings)
      .values({ docScope: scope, data: next as unknown as Record<string, unknown>, updatedAt: now })
      .onConflictDoUpdate({
        target: signatureSettings.docScope,
        set: { data: next as unknown as Record<string, unknown>, updatedAt: now },
      });
    res.json({ ok: true, setting: next, message: 'Pengaturan tanda tangan berhasil disimpan.' });
  });

  router.post('/signature-settings/:scope/reset', async (req: Request, res: Response) => {
    const scope = (req.params.scope === 'daily_student' ? 'daily_student' : 'subject_teacher') as SignatureDocScope;
    const now = getJakartaNowISO();
    const def: SignatureConfig = { ...createDefaultSignatureConfig(scope), updatedByUid: req.user!.uid, updatedAt: now };
    await db
      .insert(signatureSettings)
      .values({ docScope: scope, data: def as unknown as Record<string, unknown>, updatedAt: now })
      .onConflictDoUpdate({
        target: signatureSettings.docScope,
        set: { data: def as unknown as Record<string, unknown>, updatedAt: now },
      });
    res.json({ ok: true, setting: def, message: 'Pengaturan tanda tangan dikembalikan ke default.' });
  });

  // --- PRINT TEMPLATES ---
  router.get('/print-templates', async (req: Request, res: Response) => {
    const all = await getAllPrintTemplates();
    const scopeKey = req.query.scope ? String(req.query.scope) : '';
    const items = scopeKey ? all.filter((t) => t.scopeKey === scopeKey) : all;
    res.json({ items });
  });

  router.post('/print-templates', async (req: Request, res: Response) => {
    const b = req.body as Partial<PrintTemplateConfig>;
    const scopeKey = (b.scopeKey || 'subject_teacher') as PrintDocScope;
    const id = String(b.id || `tpl_${scopeKey}_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const now = getJakartaNowISO();
    const item: PrintTemplateConfig = {
      ...createDefaultPrintTemplate(scopeKey),
      ...b,
      id,
      scopeKey,
      name: String(b.name || 'Template Cetak Baru').trim(),
      updatedByUid: req.user!.uid,
      updatedAt: now,
    };
    await db
      .insert(printTemplates)
      .values({ id, scopeKey, data: item as unknown as Record<string, unknown>, updatedAt: now })
      .onConflictDoUpdate({
        target: printTemplates.id,
        set: { scopeKey, data: item as unknown as Record<string, unknown>, updatedAt: now },
      });
    res.json({ ok: true, item, message: 'Template cetak berhasil disimpan.' });
  });

  router.put('/print-templates/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    const all = await getAllPrintTemplates();
    const current = all.find((t) => t.id === id);
    const b = req.body as Partial<PrintTemplateConfig>;
    const scopeKey = (b.scopeKey || current?.scopeKey || 'subject_teacher') as PrintDocScope;
    const now = getJakartaNowISO();
    const updated: PrintTemplateConfig = {
      ...createDefaultPrintTemplate(scopeKey),
      ...(current || {}),
      ...b,
      id,
      scopeKey,
      updatedByUid: req.user!.uid,
      updatedAt: now,
    };
    await db
      .insert(printTemplates)
      .values({ id, scopeKey, data: updated as unknown as Record<string, unknown>, updatedAt: now })
      .onConflictDoUpdate({
        target: printTemplates.id,
        set: { scopeKey, data: updated as unknown as Record<string, unknown>, updatedAt: now },
      });
    res.json({ ok: true, item: updated, message: 'Pengaturan cetak berhasil disimpan.' });
  });

  router.post('/print-templates/:id/reset', async (req: Request, res: Response) => {
    const id = req.params.id;
    const all = await getAllPrintTemplates();
    const current = all.find((t) => t.id === id);
    const scope = (current?.scopeKey || id.replace(/^default_/, '') || 'subject_teacher') as PrintDocScope;
    const now = getJakartaNowISO();
    const resetItem = { ...createDefaultPrintTemplate(scope), id, updatedByUid: req.user!.uid, updatedAt: now };
    await db
      .insert(printTemplates)
      .values({ id, scopeKey: scope, data: resetItem as unknown as Record<string, unknown>, updatedAt: now })
      .onConflictDoUpdate({
        target: printTemplates.id,
        set: { scopeKey: scope, data: resetItem as unknown as Record<string, unknown>, updatedAt: now },
      });
    res.json({ ok: true, item: resetItem, message: 'Pengaturan cetak dikembalikan ke pengaturan awal.' });
  });

  router.delete('/print-templates/:id', async (req: Request, res: Response) => {
    await db.delete(printTemplates).where(eq(printTemplates.id, req.params.id));
    res.json({ ok: true, message: 'Template cetak dihapus.' });
  });

  router.get('/attendance/print-settings', async (_req: Request, res: Response) => {
    const all = await getAllPrintTemplates();
    const dailyTpl = all.find((t) => t.id === 'default_daily_student') || createDefaultPrintTemplate('daily_student');
    res.json({
      settings: {
        paper_size: dailyTpl.paperSize,
        orientation: dailyTpl.orientation,
        f4_width_mm: dailyTpl.f4WidthMm,
        f4_height_mm: dailyTpl.f4HeightMm,
        custom_width_mm: dailyTpl.customWidthMm,
        custom_height_mm: dailyTpl.customHeightMm,
        unit: dailyTpl.unit,
        fit_one_page: dailyTpl.fitOnePage,
        shrink_percent: dailyTpl.scalePercent,
        row_height_px: dailyTpl.rowHeightPx,
        font_size_pt: dailyTpl.fontSizePt,
        font_family: dailyTpl.fontFamily,
        line_height: dailyTpl.lineHeight,
        margin_top_mm: dailyTpl.marginTopMm,
        margin_bottom_mm: dailyTpl.marginBottomMm,
        margin_left_mm: dailyTpl.marginLeftMm,
        margin_right_mm: dailyTpl.marginRightMm,
        show_totals: dailyTpl.showTotals,
        show_signatures: dailyTpl.showSignatures,
        show_holidays_gray: dailyTpl.showHolidaysGray,
      },
    });
  });

  router.put('/attendance/print-settings', async (req: Request, res: Response) => {
    const all = await getAllPrintTemplates();
    const dailyTpl = all.find((t) => t.id === 'default_daily_student') || createDefaultPrintTemplate('daily_student');
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const updated: PrintTemplateConfig = {
      ...dailyTpl,
      paperSize: (b.paper_size as PrintTemplateConfig['paperSize']) || dailyTpl.paperSize,
      orientation: (b.orientation as PrintTemplateConfig['orientation']) || dailyTpl.orientation,
      f4WidthMm: Number(b.f4_width_mm ?? dailyTpl.f4WidthMm),
      f4HeightMm: Number(b.f4_height_mm ?? dailyTpl.f4HeightMm),
      customWidthMm: Number(b.custom_width_mm ?? dailyTpl.customWidthMm),
      customHeightMm: Number(b.custom_height_mm ?? dailyTpl.customHeightMm),
      unit: (b.unit as PrintTemplateConfig['unit']) || dailyTpl.unit,
      fitOnePage: Boolean(b.fit_one_page),
      scalePercent: Number(b.shrink_percent ?? dailyTpl.scalePercent),
      rowHeightPx: Number(b.row_height_px ?? dailyTpl.rowHeightPx),
      fontSizePt: Number(b.font_size_pt ?? dailyTpl.fontSizePt),
      fontFamily: (b.font_family as PrintTemplateConfig['fontFamily']) || dailyTpl.fontFamily,
      lineHeight: Number(b.line_height ?? dailyTpl.lineHeight),
      marginTopMm: Number(b.margin_top_mm ?? dailyTpl.marginTopMm),
      marginBottomMm: Number(b.margin_bottom_mm ?? dailyTpl.marginBottomMm),
      marginLeftMm: Number(b.margin_left_mm ?? dailyTpl.marginLeftMm),
      marginRightMm: Number(b.margin_right_mm ?? dailyTpl.marginRightMm),
      showTotals: b.show_totals !== false,
      showSignatures: b.show_signatures !== false,
      showHolidaysGray: b.show_holidays_gray !== false,
      updatedByUid: req.user!.uid,
      updatedAt: now,
    };
    await db
      .insert(printTemplates)
      .values({ id: updated.id, scopeKey: 'daily_student', data: updated as unknown as Record<string, unknown>, updatedAt: now })
      .onConflictDoUpdate({
        target: printTemplates.id,
        set: { data: updated as unknown as Record<string, unknown>, updatedAt: now },
      });
    res.json({ settings: b, message: 'Pengaturan cetak absensi berhasil disimpan.' });
  });

  // ============================================================================
  // REVISED SUBJECT TEACHER STUDENT ATTENDANCE DOCUMENTS (ABSENSI SISWA MAPEL)
  // ============================================================================
  router.get('/subject-student-docs', async (req: Request, res: Response) => {
    try {
      const docs = await listSubjectAttendanceDocs(req.user!, {
        teacherId: req.query.teacher_id ? Number(req.query.teacher_id) : null,
        subjectId: req.query.subject_id ? Number(req.query.subject_id) : null,
        classId: req.query.class_id ? Number(req.query.class_id) : null,
        month: req.query.month ? Number(req.query.month) : null,
        year: req.query.year ? Number(req.query.year) : null,
        academicYearId: req.query.academic_year_id ? Number(req.query.academic_year_id) : null,
      });
      res.json({ items: docs });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/subject-student-docs', async (req: Request, res: Response) => {
    try {
      const b = req.body as Record<string, unknown>;
      const result = await createSubjectAttendanceDoc(req.user!, {
        teacherId: b.teacher_id ? Number(b.teacher_id) : b.teacherId ? Number(b.teacherId) : null,
        teacherName: b.teacher_name ? String(b.teacher_name) : b.teacherName ? String(b.teacherName) : undefined,
        teacherNip: b.teacher_nip !== undefined ? (b.teacher_nip as string | null) : (b.teacherNip as string | null | undefined),
        subjectId: b.subject_id ? Number(b.subject_id) : b.subjectId ? Number(b.subjectId) : null,
        subjectName: b.subject_name ? String(b.subject_name) : b.subjectName ? String(b.subjectName) : undefined,
        subjectCode: b.subject_code ? String(b.subject_code) : b.subjectCode ? String(b.subjectCode) : null,
        classId: Number(b.class_id || b.classId),
        academicYearId: Number(b.academic_year_id || b.academicYearId || 1),
        semester: b.semester === 'Genap' ? 'Genap' : 'Ganjil',
        month: Number(b.month || new Date().getMonth() + 1),
        year: Number(b.year || new Date().getFullYear()),
        title: b.title ? String(b.title) : undefined,
        dateMode: (b.dateMode || b.date_mode) as 'auto' | 'manual' | 'custom' | undefined,
        excludeWeekends: Boolean(b.excludeWeekends ?? b.exclude_weekends),
        datesConfig: Array.isArray(b.datesConfig) ? b.datesConfig : undefined,
        paperConfig: (b.paperConfig || b.paper_config) as Record<string, unknown> | undefined,
        notes: b.notes ? String(b.notes) : null,
        allowDuplicate: Boolean(b.allowDuplicate ?? b.allow_duplicate),
      });
      if (result.requiresConfirmation) {
        res.json(result);
        return;
      }
      const full = await getSubjectAttendanceDocWithStudents(result.doc.id);
      res.status(201).json({
        ok: true,
        requiresConfirmation: false,
        doc: full?.doc || result.doc,
        students: full?.students || [],
        message: 'Dokumen daftar hadir guru mata pelajaran berhasil dibuat (kolom kehadiran kosong secara default).',
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/subject-student-docs/:id', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const result = await getSubjectAttendanceDocWithStudents(id);
      if (!result) {
        res.status(404).json({ error: 'Dokumen daftar hadir tidak ditemukan.' });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put('/subject-student-docs/:id', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const updated = await updateSubjectAttendanceDoc(req.user!, id, req.body);
      const full = await getSubjectAttendanceDocWithStudents(updated.id);
      res.json({
        ok: true,
        doc: full?.doc || updated,
        students: full?.students || [],
        message: 'Dokumen absensi guru mata pelajaran berhasil disimpan.',
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/subject-student-docs/:id/duplicate', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const source = await getSubjectAttendanceDocWithStudents(id);
      if (!source) {
        res.status(404).json({ error: 'Dokumen sumber tidak ditemukan.' });
        return;
      }
      const created = await createSubjectAttendanceDoc(req.user!, {
        teacherId: source.doc.teacherId,
        teacherName: source.doc.teacherName,
        teacherNip: source.doc.teacherNip,
        subjectId: source.doc.subjectId,
        subjectName: source.doc.subjectName,
        subjectCode: source.doc.subjectCode,
        classId: source.doc.classId,
        academicYearId: source.doc.academicYearId,
        semester: source.doc.semester,
        month: source.doc.month,
        year: source.doc.year,
        title: `${source.doc.title} (Salinan)`,
        dateMode: source.doc.dateMode,
        datesConfig: source.doc.datesConfig,
        paperConfig: source.doc.paperConfig,
        notes: source.doc.notes,
        allowDuplicate: true,
      });
      res.status(201).json({
        ok: true,
        doc: !created.requiresConfirmation ? created.doc : null,
        message: 'Salinan dokumen berhasil dibuat dengan kolom kehadiran kosong.',
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.delete('/subject-student-docs/:id', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = (await db.select().from(subjectAttendanceDocs).where(eq(subjectAttendanceDocs.id, id)).limit(1))[0];
      if (!existing) {
        res.status(404).json({ error: 'Dokumen tidak ditemukan.' });
        return;
      }
      const doc = mapSubjectAttendanceDoc(existing);
      if (!isPrivilegedRole(req.user!.dbUser.roleCode) && doc.ownerUid !== req.user!.uid && doc.ownerUid !== 'seed') {
        res.status(403).json({ error: 'Anda tidak memiliki hak akses untuk menghapus dokumen ini.' });
        return;
      }
      await db.delete(subjectAttendanceDocs).where(eq(subjectAttendanceDocs.id, id));
      await appendActivityLog({
        user: req.user,
        action: `Menghapus dokumen Absensi Siswa Mapel: ${doc.title}`,
        module: 'Absensi Siswa Mapel',
      });
      res.json({ ok: true, message: 'Dokumen absensi berhasil dihapus.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/subject-student-docs/:id/export-pdf', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const full = await getSubjectAttendanceDocWithStudents(id);
      if (!full) {
        res.status(404).json({ error: 'Dokumen tidak ditemukan.' });
        return;
      }
      const settings = await getSettingsMap();
      const sigSettings = await getAllSignatureSettings();
      const pdfBuf = await generateSubjectStudentDocPdf({
        academicYearName: full.doc.academicYearName,
        semester: full.doc.semester,
        className: full.doc.className,
        subjectName: full.doc.subjectName,
        subjectCode: full.doc.subjectCode,
        teacherName: full.doc.teacherName,
        teacherNip: full.doc.teacherNip,
        month: full.doc.month,
        year: full.doc.year,
        datesConfig: full.doc.datesConfig,
        students: full.students,
        attendanceRecords: full.doc.attendanceRecords,
        paperConfig: full.doc.paperConfig,
        signatureConfig: sigSettings.subject_teacher,
        settings,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="Daftar_Hadir_${full.doc.subjectName.replace(/\s+/g, '_')}_${full.doc.className}.pdf"`,
      );
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/subject-student-docs/:id/export-excel', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const full = await getSubjectAttendanceDocWithStudents(id);
      if (!full) {
        res.status(404).json({ error: 'Dokumen tidak ditemukan.' });
        return;
      }
      const settings = await getSettingsMap();
      const xlsxBuf = await buildSubjectStudentDocExcelBuffer({
        academicYearName: full.doc.academicYearName,
        semester: full.doc.semester,
        className: full.doc.className,
        subjectName: full.doc.subjectName,
        teacherName: full.doc.teacherName,
        teacherNip: full.doc.teacherNip,
        month: full.doc.month,
        year: full.doc.year,
        datesConfig: full.doc.datesConfig,
        students: full.students,
        attendanceRecords: full.doc.attendanceRecords,
        paperConfig: full.doc.paperConfig,
        settings,
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="Daftar_Hadir_${full.doc.subjectName.replace(/\s+/g, '_')}_${full.doc.className}.xlsx"`,
      );
      res.send(xlsxBuf);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ============================================================================
  // SUBJECT TEACHER MEETINGS (REKAP PERTEMUAN GURU MAPEL)
  // ============================================================================
  router.get('/subject-teacher-meetings', async (req: Request, res: Response) => {
    const rows = await db.select().from(subjectTeacherMeetings);
    const list = rows.map((r) => ({ ...(r.data as unknown as SubjectTeacherMeetingRecord), id: r.id }));
    const recap = computeSubjectTeacherRecap(list, {
      teacherId: req.query.teacher_id ? Number(req.query.teacher_id) : null,
      subjectId: req.query.subject_id ? Number(req.query.subject_id) : null,
      classId: req.query.class_id ? Number(req.query.class_id) : null,
      month: req.query.month ? Number(req.query.month) : null,
      year: req.query.year ? Number(req.query.year) : null,
      academicYearId: req.query.academic_year_id ? Number(req.query.academic_year_id) : null,
      dateFrom: req.query.date_from ? String(req.query.date_from) : null,
      dateTo: req.query.date_to ? String(req.query.date_to) : null,
      dayName: req.query.day_name ? String(req.query.day_name) : null,
      status: req.query.status ? (String(req.query.status) as SubjectMeetingStatus) : null,
    });
    res.json(recap);
  });

  router.post('/subject-teacher-meetings/batch', async (req: Request, res: Response) => {
    try {
      const b = req.body as Record<string, unknown>;
      const rowsInput = Array.isArray(b.rows) ? (b.rows as Array<Record<string, unknown>>) : [];
      const allowDuplicate = Boolean(b.allow_duplicate);
      if (rowsInput.length === 0) {
        res.status(400).json({ error: 'Minimal satu baris pertemuan wajib diisi.' });
        return;
      }

      const [teacherRows, subjectRows, classRows, ayRows, existingRows] = await Promise.all([
        db.select().from(teachersStaff),
        db.select().from(subjects),
        db.select().from(classes),
        db.select().from(academicYears),
        db.select().from(subjectTeacherMeetings),
      ]);

      const now = getJakartaNowISO();
      const actorName = req.user!.dbUser.fullName;
      const actorUid = req.user!.uid;
      const prepared: SubjectTeacherMeetingRecord[] = [];
      let tempId = 10000;

      for (let i = 0; i < rowsInput.length; i++) {
        const r = rowsInput[i];
        const teacher = teacherRows.find((t) => t.id === Number(r.teacher_id));
        const subject = subjectRows.find((s) => s.id === Number(r.subject_id));
        const cls = classRows.find((c) => c.id === Number(r.class_id));
        const sessionDate = String(r.session_date || '').trim();
        const dayName = getJakartaDayName(sessionDate);
        const validation = validateSubjectMeetingRow({
          teacherId: teacher?.id,
          subjectId: subject?.id,
          classId: cls?.id,
          sessionDate,
          dayName,
          teachingHour: String(r.teaching_hour || ''),
          jpCount: Number(r.jp_count ?? 0),
          startTime: String(r.start_time || ''),
          endTime: String(r.end_time || ''),
          status: String(r.status || ''),
          substituteTeacherName: r.substitute_teacher_name ? String(r.substitute_teacher_name) : null,
          notes: r.notes ? String(r.notes) : null,
        });
        if (!validation.valid) {
          res.status(400).json({ error: `Baris #${i + 1}: ${validation.errors.join(' ')}` });
          return;
        }
        const [yStr, mStr] = sessionDate.split('-');
        prepared.push({
          id: tempId++,
          teacherId: teacher!.id,
          teacherName: teacher!.fullName,
          teacherNip: teacher!.nip || null,
          subjectId: subject!.id,
          subjectName: subject!.name,
          classId: cls!.id,
          className: cls!.name,
          academicYearId: Number(r.academic_year_id || ayRows.find((a) => a.isActive === 1)?.id || 1),
          semester: r.semester === 'Genap' ? 'Genap' : 'Ganjil',
          sessionDate,
          month: Number(mStr),
          year: Number(yStr),
          dayName,
          teachingHour: String(r.teaching_hour).trim(),
          jpCount: Number(r.jp_count),
          startTime: String(r.start_time || '07:00').trim(),
          endTime: String(r.end_time || '08:10').trim(),
          status: r.status as SubjectMeetingStatus,
          substituteTeacherName: r.substitute_teacher_name ? String(r.substitute_teacher_name).trim() : null,
          substituteTeacherNip: r.substitute_teacher_nip ? String(r.substitute_teacher_nip).trim() : null,
          isPlannedOnly: r.is_planned_only ? 1 : 0,
          notes: r.notes ? String(r.notes).trim() : null,
          editHistory: [{ editedAt: now, editedByName: actorName, action: 'Dibuat', summary: `Pertemuan kelas ${cls!.name}` }],
          createdByUid: actorUid,
          createdByName: actorName,
          updatedByUid: actorUid,
          updatedByName: actorName,
          createdAt: now,
          updatedAt: now,
        });
      }

      const existingList = existingRows.map((r) => ({ ...(r.data as unknown as SubjectTeacherMeetingRecord), id: r.id }));
      const duplicates = detectDuplicateMeetings(prepared, existingList);
      if (duplicates.length > 0 && !allowDuplicate) {
        res.json({
          requiresConfirmation: true,
          warnings: duplicates,
          message: duplicates.map((d) => d.message).join(' '),
        });
        return;
      }

      const insertedItems: SubjectTeacherMeetingRecord[] = [];
      await db.transaction(async (tx) => {
        for (const item of prepared) {
          const [ins] = await tx
            .insert(subjectTeacherMeetings)
            .values({ data: item as unknown as Record<string, unknown>, updatedAt: now })
            .returning();
          insertedItems.push({ ...item, id: ins.id });
        }
      });
      await appendActivityLog({
        user: req.user,
        action: `Menyimpan ${insertedItems.length} pertemuan Guru Mata Pelajaran`,
        module: 'Absensi Guru Mapel',
      });
      res.json({ ok: true, items: insertedItems, message: `${insertedItems.length} catatan pertemuan berhasil disimpan.` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put('/subject-teacher-meetings/:id', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const rows = await db.select().from(subjectTeacherMeetings).where(eq(subjectTeacherMeetings.id, id)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Data pertemuan tidak ditemukan.' });
        return;
      }
      const existing = { ...(rows[0].data as unknown as SubjectTeacherMeetingRecord), id: rows[0].id };
      const r = req.body as Record<string, unknown>;
      const [teacherRows, subjectRows, classRows] = await Promise.all([
        db.select().from(teachersStaff),
        db.select().from(subjects),
        db.select().from(classes),
      ]);
      const teacher = teacherRows.find((t) => t.id === Number(r.teacher_id ?? existing.teacherId));
      const subject = subjectRows.find((s) => s.id === Number(r.subject_id ?? existing.subjectId));
      const cls = classRows.find((c) => c.id === Number(r.class_id ?? existing.classId));
      const sessionDate = String(r.session_date ?? existing.sessionDate).trim();
      const dayName = getJakartaDayName(sessionDate);
      const validation = validateSubjectMeetingRow({
        teacherId: teacher?.id,
        subjectId: subject?.id,
        classId: cls?.id,
        sessionDate,
        dayName,
        teachingHour: String(r.teaching_hour ?? existing.teachingHour),
        jpCount: Number(r.jp_count ?? existing.jpCount),
        startTime: String(r.start_time ?? existing.startTime),
        endTime: String(r.end_time ?? existing.endTime),
        status: String(r.status ?? existing.status),
        substituteTeacherName: r.substitute_teacher_name !== undefined ? (r.substitute_teacher_name as string | null) : existing.substituteTeacherName,
        notes: r.notes !== undefined ? (r.notes as string | null) : existing.notes,
      });
      if (!validation.valid) {
        res.status(400).json({ error: validation.errors.join(' ') });
        return;
      }
      const now = getJakartaNowISO();
      const [yStr, mStr] = sessionDate.split('-');
      const updated: SubjectTeacherMeetingRecord = {
        ...existing,
        teacherId: teacher!.id,
        teacherName: teacher!.fullName,
        teacherNip: teacher!.nip || null,
        subjectId: subject!.id,
        subjectName: subject!.name,
        classId: cls!.id,
        className: cls!.name,
        academicYearId: Number(r.academic_year_id ?? existing.academicYearId),
        semester: r.semester === 'Genap' ? 'Genap' : r.semester === 'Ganjil' ? 'Ganjil' : existing.semester,
        sessionDate,
        month: Number(mStr),
        year: Number(yStr),
        dayName,
        teachingHour: String(r.teaching_hour ?? existing.teachingHour).trim(),
        jpCount: Number(r.jp_count ?? existing.jpCount),
        startTime: String(r.start_time ?? existing.startTime).trim(),
        endTime: String(r.end_time ?? existing.endTime).trim(),
        status: (r.status ?? existing.status) as SubjectMeetingStatus,
        substituteTeacherName: r.substitute_teacher_name !== undefined ? (r.substitute_teacher_name ? String(r.substitute_teacher_name) : null) : existing.substituteTeacherName,
        notes: r.notes !== undefined ? (r.notes ? String(r.notes) : null) : existing.notes,
        editHistory: [
          ...(existing.editHistory || []),
          { editedAt: now, editedByName: req.user!.dbUser.fullName, action: 'Diubah', summary: `Status: ${r.status ?? existing.status}` },
        ],
        updatedByUid: req.user!.uid,
        updatedByName: req.user!.dbUser.fullName,
        updatedAt: now,
      };
      await db
        .update(subjectTeacherMeetings)
        .set({ data: updated as unknown as Record<string, unknown>, updatedAt: now })
        .where(eq(subjectTeacherMeetings.id, id));
      res.json({ ok: true, item: updated, message: 'Catatan pertemuan berhasil diperbarui.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete('/subject-teacher-meetings/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    await db.delete(subjectTeacherMeetings).where(eq(subjectTeacherMeetings.id, id));
    res.json({ ok: true, message: 'Catatan pertemuan berhasil dihapus.' });
  });

  router.get('/subject-teacher-meetings/export-pdf', async (req: Request, res: Response) => {
    try {
      const [rows, teachers, subjectsList, ays, settings, sigs, pts] = await Promise.all([
        db.select().from(subjectTeacherMeetings),
        db.select().from(teachersStaff),
        db.select().from(subjects),
        db.select().from(academicYears),
        getSettingsMap(),
        getAllSignatureSettings(),
        getAllPrintTemplates(),
      ]);
      const meetingsList = rows.map((r) => ({ ...(r.data as unknown as SubjectTeacherMeetingRecord), id: r.id }));
      const teacherId = req.query.teacher_id ? Number(req.query.teacher_id) : null;
      const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;
      const classId = req.query.class_id ? Number(req.query.class_id) : null;
      const month = req.query.month ? Number(req.query.month) : null;
      const year = req.query.year ? Number(req.query.year) : null;
      const templateId = req.query.template_id ? String(req.query.template_id) : 'default_subject_teacher';

      const recap = computeSubjectTeacherRecap(meetingsList, { teacherId, subjectId, classId, month, year });
      const teacher = teacherId ? teachers.find((t) => t.id === teacherId) : undefined;
      const subj = subjectId ? subjectsList.find((s) => s.id === subjectId) : undefined;
      const activeAy = ays.find((a) => a.isActive === 1) || ays[0];
      const tpl = pts.find((t) => t.id === templateId) || pts.find((t) => t.scopeKey === 'subject_teacher') || createDefaultPrintTemplate('subject_teacher');
      const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

      const buf = await generateSubjectTeacherMeetingsPdf({
        meetings: recap.items,
        academicYearName: activeAy?.name || '2026/2027',
        teacherName: teacher?.fullName,
        teacherNip: teacher?.nip,
        subjectName: subj?.name,
        monthLabel: month ? monthNames[month - 1] : 'Semua Bulan',
        yearLabel: year ? String(year) : String(new Date().getFullYear()),
        template: tpl,
        signatureConfig: sigs.subject_teacher,
        settings,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Guru_Mapel.pdf"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- ACADEMIC YEARS, CLASSES, STUDENTS ---
  router.get('/students/academic-years', async (_req: Request, res: Response) => {
    const rows = await db.select().from(academicYears);
    res.json({ academic_years: rows.map(mapAcademicYearRow) });
  });

  router.post('/students/academic-years', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const name = String(b.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Nama tahun ajaran wajib diisi.' });
      return;
    }
    const now = getJakartaNowISO();
    const isActive = b.is_active ? 1 : 0;
    const ins = await db.transaction(async (tx) => {
      if (isActive) {
        await tx.update(academicYears).set({ isActive: 0, updatedAt: now });
      }
      const [createdAy] = await tx
        .insert(academicYears)
        .values({
          name,
          activeSemester: b.active_semester === 'Genap' ? 'Genap' : 'Ganjil',
          isActive,
          updatedAt: now,
        })
        .returning();

      if (b.auto_create_classes) {
        for (let g = 1; g <= 6; g++) {
          for (const sec of ['A', 'B', 'C', 'D']) {
            await tx.insert(classes).values({
              name: `${g}${sec}`,
              gradeLevel: g,
              academicYearId: createdAy.id,
              academicYearName: createdAy.name,
              homeroomTeacher: `Wali Kelas ${g}${sec}`,
              homeroomNip: null,
              isActive: 1,
              isArchived: 0,
              updatedAt: now,
            });
          }
        }
      }
      return createdAy;
    });
    res.json({ ok: true, academic_year: mapAcademicYearRow(ins) });
  });

  router.put('/students/academic-years/:id/activate', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    await db.update(academicYears).set({ isActive: 0, updatedAt: now });
    const updateData: { isActive: number; activeSemester?: string; updatedAt: string } = { isActive: 1, updatedAt: now };
    if (b.active_semester === 'Ganjil' || b.active_semester === 'Genap') {
      updateData.activeSemester = b.active_semester;
    }
    await db.update(academicYears).set(updateData).where(eq(academicYears.id, id));
    res.json({ ok: true });
  });

  router.get('/students/classes', async (req: Request, res: Response) => {
    const includeArchived = req.query.include_archived === '1';
    const [clsRows, stuRows] = await Promise.all([db.select().from(classes), db.select().from(students)]);
    const out = clsRows
      .filter((c) => includeArchived || c.isArchived !== 1)
      .map((c) => ({
        ...mapClassRow(c),
        student_count: stuRows.filter((s) => s.classId === c.id && s.status.toLowerCase() === 'aktif').length,
      }));
    res.json({ classes: out });
  });

  router.post('/students/classes', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const name = String(b.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Nama kelas wajib diisi.' });
      return;
    }
    const ayId = Number(b.academic_year_id || 1);
    const ay = (await db.select().from(academicYears).where(eq(academicYears.id, ayId)).limit(1))[0];
    const now = getJakartaNowISO();
    const [ins] = await db
      .insert(classes)
      .values({
        name,
        gradeLevel: Number(b.grade_level || 1),
        academicYearId: ayId,
        academicYearName: ay?.name || '2026/2027',
        homeroomTeacher: b.homeroom_teacher ? String(b.homeroom_teacher) : null,
        homeroomNip: b.homeroom_nip ? String(b.homeroom_nip) : null,
        isActive: 1,
        isArchived: 0,
        updatedAt: now,
      })
      .returning();
    res.json({ ok: true, item: mapClassRow(ins) });
  });

  router.put('/students/classes/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(classes).where(eq(classes.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Kelas tidak ditemukan.' });
      return;
    }
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const [upd] = await db
      .update(classes)
      .set({
        name: b.name !== undefined ? String(b.name).trim() : existing.name,
        gradeLevel: b.grade_level !== undefined ? Number(b.grade_level) : existing.gradeLevel,
        homeroomTeacher: b.homeroom_teacher !== undefined ? (b.homeroom_teacher as string | null) : existing.homeroomTeacher,
        homeroomNip: b.homeroom_nip !== undefined ? (b.homeroom_nip as string | null) : existing.homeroomNip,
        isArchived: b.is_archived !== undefined ? Number(b.is_archived) : existing.isArchived,
        updatedAt: now,
      })
      .where(eq(classes.id, id))
      .returning();
    res.json({ ok: true, item: mapClassRow(upd) });
  });

  router.delete('/students/classes/:id', async (req: Request, res: Response) => {
    await db.delete(classes).where(eq(classes.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  router.get('/students/import-template', async (_req: Request, res: Response) => {
    const buf = await buildStudentImportTemplateBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="template_impor_siswa_sddk04.xlsx"');
    res.send(buf);
  });

  router.get('/students/export-excel', async (req: Request, res: Response) => {
    const [stuRows, clsRows, ayRows, settings] = await Promise.all([
      db.select().from(students),
      db.select().from(classes),
      db.select().from(academicYears),
      getSettingsMap(),
    ]);
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const ayId = req.query.academic_year_id ? Number(req.query.academic_year_id) : null;
    const status = String(req.query.status || '').toLowerCase();
    const filtered = stuRows
      .filter((s) => {
        if (classId && s.classId !== classId) return false;
        if (ayId && s.academicYearId !== ayId) return false;
        if (status && s.status.toLowerCase() !== status) return false;
        return true;
      })
      .map((s) => ({
        nis: s.nis,
        nisn: s.nisn,
        full_name: s.fullName,
        gender: s.gender,
        birth_place: s.birthPlace,
        birth_date: s.birthDate,
        class_name: s.className || clsRows.find((c) => c.id === s.classId)?.name || '-',
        academic_year_name: ayRows.find((a) => a.id === s.academicYearId)?.name || '-',
        parent_name: s.parentName,
        parent_phone: s.parentPhone,
        address: s.address,
        status: s.status,
      }));
    const buf = await buildStudentsExportBuffer(filtered, settings, status || 'Semua Siswa');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="data_siswa_sddk04.xlsx"');
    res.send(buf);
  });

  router.post('/students/import-preview', upload.single('file'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file Excel terlebih dahulu.' });
        return;
      }
      const [stuRows, ayRows, clsRows] = await Promise.all([
        db.select().from(students),
        db.select().from(academicYears),
        db.select().from(classes),
      ]);
      const result = await parseAndValidateStudentExcel(req.file.buffer, {
        existingNis: new Set(stuRows.map((s) => s.nis.toLowerCase())),
        existingNisn: new Set(stuRows.map((s) => s.nisn).filter((v): v is string => Boolean(v))),
        academicYears: ayRows.map(mapAcademicYearRow),
        classes: clsRows.map(mapClassRow),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/students/import-commit', async (req: Request, res: Response) => {
    try {
      const b = req.body as { rows?: Array<Record<string, unknown>> };
      const rows = Array.isArray(b.rows) ? b.rows : [];
      const now = getJakartaNowISO();
      const allClasses = await db.select().from(classes);
      const classByName = new Map(allClasses.map((c) => [c.name.toLowerCase(), c.id]));
      let inserted = 0;
      await db.transaction(async (tx) => {
        for (const r of rows) {
          if (r.valid === false) continue;
          let classId = r.class_id ? Number(r.class_id) : null;
          const className = r.class_name ? String(r.class_name).trim() : null;
          const ayId = Number(r.academic_year_id || 1);
          if (!classId && className) {
            classId = classByName.get(className.toLowerCase()) ?? null;
          }
          await tx.insert(students).values({
            nis: String(r.nis || '').trim(),
            nisn: r.nisn ? String(r.nisn).trim() : null,
            fullName: String(r.full_name || '').trim(),
            gender: r.gender === 'P' ? 'P' : 'L',
            classId,
            className,
            academicYearId: ayId,
            birthPlace: r.birth_place ? String(r.birth_place) : null,
            birthDate: r.birth_date ? String(r.birth_date) : null,
            parentName: r.parent_name ? String(r.parent_name) : null,
            parentPhone: r.parent_phone ? String(r.parent_phone) : null,
            address: r.address ? String(r.address) : null,
            status: 'aktif',
            updatedAt: now,
          });
          inserted++;
        }
      });
      res.json({ ok: true, inserted, message: `${inserted} data siswa berhasil diimpor ke database.` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/students', async (req: Request, res: Response) => {
    const rows = await db.select().from(students);
    const q = String(req.query.q || '').toLowerCase();
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const ayId = req.query.academic_year_id ? Number(req.query.academic_year_id) : null;
    const status = String(req.query.status || '').trim().toLowerCase();
    const filtered = rows
      .filter((s) => {
        if (classId && s.classId !== classId) return false;
        if (ayId && s.academicYearId !== ayId) return false;
        if (status && s.status.toLowerCase() !== status) return false;
        if (q && !s.fullName.toLowerCase().includes(q) && !s.nis.toLowerCase().includes(q) && !(s.nisn || '').includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'))
      .map(mapStudentRow);

    const limitParam = req.query.limit ? Number(req.query.limit) : 0;
    const pageParam = Math.max(1, Number(req.query.page || 1));
    if (Number.isFinite(limitParam) && limitParam > 0) {
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / limitParam));
      const safePage = Math.min(pageParam, totalPages);
      const start = (safePage - 1) * limitParam;
      res.json({ items: filtered.slice(start, start + limitParam), total, totalPages });
      return;
    }
    res.json({ items: filtered, total: filtered.length, totalPages: 1 });
  });

  router.post('/students', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const fullName = String(b.full_name || '').trim();
    const nis = String(b.nis || '').trim();
    if (!fullName || !nis) {
      res.status(400).json({ error: 'Nama siswa dan NIS wajib diisi.' });
      return;
    }
    const cls = b.class_id
      ? (await db.select().from(classes).where(eq(classes.id, Number(b.class_id))).limit(1))[0]
      : undefined;
    const now = getJakartaNowISO();
    const [ins] = await db
      .insert(students)
      .values({
        nis,
        nisn: b.nisn ? String(b.nisn).trim() : null,
        fullName,
        gender: b.gender === 'P' ? 'P' : 'L',
        classId: cls ? cls.id : null,
        className: cls ? cls.name : null,
        academicYearId: Number(b.academic_year_id || 1),
        birthPlace: b.birth_place ? String(b.birth_place) : null,
        birthDate: b.birth_date ? String(b.birth_date) : null,
        parentName: b.parent_name ? String(b.parent_name) : null,
        fatherName: b.father_name ? String(b.father_name) : null,
        motherName: b.mother_name ? String(b.mother_name) : null,
        guardianName: b.guardian_name ? String(b.guardian_name) : null,
        parentPhone: b.parent_phone ? String(b.parent_phone) : null,
        address: b.address ? String(b.address) : null,
        status: String(b.status || 'aktif'),
        updatedAt: now,
      })
      .returning();
    res.json({ ok: true, item: mapStudentRow(ins) });
  });

  router.put('/students/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(students).where(eq(students.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Siswa tidak ditemukan.' });
      return;
    }
    const b = req.body as Record<string, unknown>;
    const cls = b.class_id ? (await db.select().from(classes).where(eq(classes.id, Number(b.class_id))).limit(1))[0] : undefined;
    const now = getJakartaNowISO();
    const [upd] = await db
      .update(students)
      .set({
        nis: b.nis !== undefined ? String(b.nis).trim() : existing.nis,
        nisn: b.nisn !== undefined ? (b.nisn ? String(b.nisn).trim() : null) : existing.nisn,
        fullName: b.full_name !== undefined ? String(b.full_name).trim() : existing.fullName,
        gender: b.gender !== undefined ? (b.gender === 'P' ? 'P' : 'L') : existing.gender,
        classId: cls ? cls.id : b.class_id === null ? null : existing.classId,
        className: cls ? cls.name : b.class_id === null ? null : existing.className,
        birthPlace: b.birth_place !== undefined ? (b.birth_place as string | null) : existing.birthPlace,
        birthDate: b.birth_date !== undefined ? (b.birth_date as string | null) : existing.birthDate,
        parentName: b.parent_name !== undefined ? (b.parent_name as string | null) : existing.parentName,
        parentPhone: b.parent_phone !== undefined ? (b.parent_phone as string | null) : existing.parentPhone,
        address: b.address !== undefined ? (b.address as string | null) : existing.address,
        status: b.status !== undefined ? String(b.status) : existing.status,
        updatedAt: now,
      })
      .where(eq(students.id, id))
      .returning();
    res.json({ ok: true, item: mapStudentRow(upd) });
  });

  router.delete('/students/:id', async (req: Request, res: Response) => {
    await db.delete(students).where(eq(students.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  router.post('/students/roster-action', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const actionType = String(b.action_type || b.action || '');
    const stuId = Number(b.student_id);
    const stu = (await db.select().from(students).where(eq(students.id, stuId)).limit(1))[0];
    if (!stu) {
      res.status(404).json({ error: 'Siswa tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    if (actionType === 'remove_from_class') {
      await db.update(students).set({ classId: null, className: null, updatedAt: now }).where(eq(students.id, stuId));
    } else if (b.target_class_id) {
      const cls = (await db.select().from(classes).where(eq(classes.id, Number(b.target_class_id))).limit(1))[0];
      await db.update(students).set({ classId: cls?.id ?? stu.classId, className: cls?.name ?? stu.className, updatedAt: now }).where(eq(students.id, stuId));
    }
    res.json({ ok: true, message: 'Perubahan anggota kelas berhasil disimpan.' });
  });

  router.post('/students/bulk-action', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const ids = Array.isArray(b.student_ids) ? b.student_ids.map(Number) : [];
    const action = String(b.action || b.action_type || '');
    const now = getJakartaNowISO();
    const targetCls =
      (action === 'move_class' || action === 'assign_class') && b.target_class_id
        ? (await db.select().from(classes).where(eq(classes.id, Number(b.target_class_id))).limit(1))[0]
        : undefined;
    await db.transaction(async (tx) => {
      for (const id of ids) {
        if (action === 'set_status' && b.status) {
          await tx.update(students).set({ status: String(b.status), updatedAt: now }).where(eq(students.id, id));
        } else if ((action === 'move_class' || action === 'assign_class') && targetCls) {
          await tx.update(students).set({ classId: targetCls.id, className: targetCls.name, updatedAt: now }).where(eq(students.id, id));
        }
      }
    });
    res.json({ ok: true, message: `${ids.length} siswa berhasil diperbarui.` });
  });

  // --- MASTER DATA ---
  router.get('/master/teachers', async (req: Request, res: Response) => {
    const rows = await db.select().from(teachersStaff);
    const q = String(req.query.q || '').toLowerCase();
    const cat = String(req.query.category || '');
    const activeOnly = req.query.active_only === '1';
    const items = rows
      .map(mapTeacherRow)
      .filter((t) => {
        if (cat && t.category !== cat) return false;
        if (activeOnly && t.is_active !== 1) return false;
        if (q && !t.full_name.toLowerCase().includes(q) && !(t.nip || '').includes(q) && !(t.nuptk || '').includes(q)) return false;
        return true;
      });
    res.json({ items });
  });

  router.post('/master/teachers', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const fullName = String(b.full_name || '').trim();
    if (!fullName) {
      res.status(400).json({ error: 'Nama guru wajib diisi.' });
      return;
    }
    const now = getJakartaNowISO();
    const [ins] = await db
      .insert(teachersStaff)
      .values({
        fullName,
        nip: b.nip ? String(b.nip).trim() : null,
        nuptk: b.nuptk ? String(b.nuptk).trim() : null,
        nrk: b.nrk ? String(b.nrk).trim() : null,
        category: String(b.category || 'guru_mapel'),
        position: b.position ? String(b.position).trim() : null,
        employmentStatus: b.employment_status ? String(b.employment_status).trim() : 'PNS',
        subjectIds: Array.isArray(b.subject_ids) ? b.subject_ids.map(Number) : [],
        assignedClassIds: Array.isArray(b.assigned_class_ids) ? b.assigned_class_ids.map(Number) : [],
        notes: b.notes ? String(b.notes).trim() : null,
        email: b.email ? String(b.email).trim() : null,
        phone: b.phone ? String(b.phone).trim() : null,
        isActive: b.is_active === false || b.is_active === 0 ? 0 : 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    res.json({ ok: true, item: mapTeacherRow(ins), message: 'Data guru berhasil ditambahkan.' });
  });

  router.put('/master/teachers/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(teachersStaff).where(eq(teachersStaff.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Data guru tidak ditemukan.' });
      return;
    }
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const [upd] = await db
      .update(teachersStaff)
      .set({
        fullName: b.full_name !== undefined ? String(b.full_name).trim() : existing.fullName,
        nip: b.nip !== undefined ? (b.nip ? String(b.nip).trim() : null) : existing.nip,
        nuptk: b.nuptk !== undefined ? (b.nuptk ? String(b.nuptk).trim() : null) : existing.nuptk,
        nrk: b.nrk !== undefined ? (b.nrk ? String(b.nrk).trim() : null) : existing.nrk,
        category: b.category ? String(b.category) : existing.category,
        position: b.position !== undefined ? (b.position ? String(b.position).trim() : null) : existing.position,
        employmentStatus: b.employment_status !== undefined ? (b.employment_status as string | null) : existing.employmentStatus,
        subjectIds: Array.isArray(b.subject_ids) ? b.subject_ids.map(Number) : existing.subjectIds,
        assignedClassIds: Array.isArray(b.assigned_class_ids) ? b.assigned_class_ids.map(Number) : existing.assignedClassIds,
        notes: b.notes !== undefined ? (b.notes as string | null) : existing.notes,
        email: b.email !== undefined ? (b.email as string | null) : existing.email,
        phone: b.phone !== undefined ? (b.phone as string | null) : existing.phone,
        isActive: b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.isActive,
        updatedAt: now,
      })
      .where(eq(teachersStaff.id, id))
      .returning();
    res.json({ ok: true, item: mapTeacherRow(upd), message: 'Data guru berhasil diperbarui.' });
  });

  router.delete('/master/teachers/:id', async (req: Request, res: Response) => {
    await db.delete(teachersStaff).where(eq(teachersStaff.id, Number(req.params.id)));
    res.json({ ok: true, message: 'Data guru dihapus.' });
  });

  router.put('/master/classes/:id/homeroom', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const [upd] = await db
      .update(classes)
      .set({
        homeroomTeacher: b.homeroom_teacher ? String(b.homeroom_teacher) : null,
        homeroomNip: b.homeroom_nip ? String(b.homeroom_nip) : null,
        updatedAt: now,
      })
      .where(eq(classes.id, id))
      .returning();
    if (!upd) {
      res.status(404).json({ error: 'Kelas tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, item: mapClassRow(upd), message: 'Wali kelas berhasil diperbarui.' });
  });

  router.get('/master/subjects', async (_req: Request, res: Response) => {
    const rows = await db.select().from(subjects);
    res.json({ items: rows.map(mapSubjectRow) });
  });

  router.post('/master/subjects', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const code = String(b.code || '').trim().toUpperCase();
    const name = String(b.name || '').trim();
    if (!code || !name) {
      res.status(400).json({ error: 'Kode dan nama mata pelajaran wajib diisi.' });
      return;
    }
    const now = getJakartaNowISO();
    const [ins] = await db
      .insert(subjects)
      .values({ code, name, category: String(b.category || 'Wajib'), isActive: b.is_active === false ? 0 : 1, updatedAt: now })
      .returning();
    res.json({ ok: true, item: mapSubjectRow(ins) });
  });

  router.put('/master/subjects/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(subjects).where(eq(subjects.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Mata pelajaran tidak ditemukan.' });
      return;
    }
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const [upd] = await db
      .update(subjects)
      .set({
        code: b.code ? String(b.code).trim().toUpperCase() : existing.code,
        name: b.name ? String(b.name).trim() : existing.name,
        category: b.category ? String(b.category) : existing.category,
        isActive: b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.isActive,
        updatedAt: now,
      })
      .where(eq(subjects.id, id))
      .returning();
    res.json({ ok: true, item: mapSubjectRow(upd) });
  });

  router.delete('/master/subjects/:id', async (req: Request, res: Response) => {
    await db.delete(subjects).where(eq(subjects.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  router.get('/master/assignments', async (req: Request, res: Response) => {
    const rows = await db.select().from(teacherSubjectAssignments);
    const teacherId = req.query.teacher_id ? Number(req.query.teacher_id) : null;
    const items = rows
      .map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id }))
      .filter((a: Record<string, unknown>) => !teacherId || Number(a.teacher_id) === teacherId);
    res.json({ items });
  });

  router.get('/master/assignments/weekly', async (_req: Request, res: Response) => {
    const rows = await db.select().from(teacherSubjectAssignments);
    const byDay: Record<string, unknown[]> = { Senin: [], Selasa: [], Rabu: [], Kamis: [], Jumat: [], Sabtu: [] };
    for (const r of rows) {
      const a = { ...(r.data as Record<string, unknown>), id: r.id } as Record<string, unknown>;
      const d = String(a.day_of_week || 'Senin');
      if (!byDay[d]) byDay[d] = [];
      byDay[d].push(a);
    }
    res.json({ byDay });
  });

  router.post('/master/assignments', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const [teacherRows, subjectRows, ayRows, classRows] = await Promise.all([
      db.select().from(teachersStaff),
      db.select().from(subjects),
      db.select().from(academicYears),
      db.select().from(classes),
    ]);
    const teacher = teacherRows.find((t) => t.id === Number(b.teacher_id));
    const subject = subjectRows.find((s) => s.id === Number(b.subject_id));
    const ay = ayRows.find((a) => a.id === Number(b.academic_year_id)) || ayRows[0];
    const classIds = Array.isArray(b.class_ids) ? b.class_ids.map(Number) : b.class_id ? [Number(b.class_id)] : [];
    const now = getJakartaNowISO();
    const created: Array<Record<string, unknown>> = [];
    await db.transaction(async (tx) => {
      for (const cid of classIds) {
        const cls = classRows.find((c) => c.id === cid);
        const itemData = {
          teacher_id: teacher?.id || Number(b.teacher_id),
          teacher_name: teacher?.fullName || '',
          teacher_nip: teacher?.nip || null,
          subject_id: subject?.id || Number(b.subject_id),
          subject_code: subject?.code || '',
          subject_name: subject?.name || '',
          class_id: cid,
          class_name: cls?.name || '',
          academic_year_id: ay?.id || 1,
          academic_year_name: ay?.name || '2026/2027',
          semester: b.semester === 'Genap' ? 'Genap' : 'Ganjil',
          day_of_week: b.day_of_week ? String(b.day_of_week) : null,
          time_slot: b.time_slot ? String(b.time_slot) : null,
          start_period: b.start_period ? Number(b.start_period) : null,
          end_period: b.end_period ? Number(b.end_period) : null,
          start_time: b.start_time ? String(b.start_time) : null,
          end_time: b.end_time ? String(b.end_time) : null,
          notes: b.notes ? String(b.notes) : null,
          is_active: 1,
          updatedAt: now,
        };
        const [ins] = await tx.insert(teacherSubjectAssignments).values({ data: itemData, updatedAt: now }).returning();
        created.push({ ...itemData, id: ins.id });
      }
    });
    res.json({ ok: true, items: created, conflicts: [] });
  });

  router.delete('/master/assignments/:id', async (req: Request, res: Response) => {
    await db.delete(teacherSubjectAssignments).where(eq(teacherSubjectAssignments.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  router.get('/master/parents-overview', async (req: Request, res: Response) => {
    const stuRows = await db.select().from(students);
    const q = String(req.query.q || '').toLowerCase();
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const items = stuRows
      .filter((s) => (!classId || s.classId === classId) && (!q || s.fullName.toLowerCase().includes(q) || (s.parentName || '').toLowerCase().includes(q)))
      .map((s) => ({
        student_id: s.id,
        nis: s.nis,
        student_name: s.fullName,
        class_id: s.classId,
        class_name: s.className,
        parent_name: s.parentName,
        father_name: s.fatherName || s.parentName,
        mother_name: s.motherName || null,
        guardian_name: s.guardianName || null,
        parent_phone: s.parentPhone,
        address: s.address,
      }));
    res.json({ items });
  });

  router.get('/master/holidays', async (req: Request, res: Response) => {
    const rows = await db.select().from(holidays);
    const year = req.query.year ? String(req.query.year) : '';
    const items = rows
      .map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id }))
      .filter((h: Record<string, unknown>) => !year || String(h.start_date || '').startsWith(year) || String(h.end_date || '').startsWith(year));
    res.json({ items });
  });

  router.post('/master/holidays', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const data = {
      title: String(b.title || '').trim(),
      start_date: String(b.start_date || ''),
      end_date: String(b.end_date || b.start_date || ''),
      holiday_type: String(b.holiday_type || 'Libur Nasional'),
      scope: b.scope === 'classes' ? 'classes' : 'all',
      class_ids: Array.isArray(b.class_ids) ? b.class_ids.map(Number) : [],
      description: b.description ? String(b.description) : null,
      updatedAt: now,
    };
    const [ins] = await db.insert(holidays).values({ data, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...data, id: ins.id }, message: 'Hari libur berhasil ditambahkan.' });
  });

  router.put('/master/holidays/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(holidays).where(eq(holidays.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Jadwal libur tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    const merged = { ...(existing.data as Record<string, unknown>), ...(req.body as Record<string, unknown>), id, updatedAt: now };
    await db.update(holidays).set({ data: merged, updatedAt: now }).where(eq(holidays.id, id));
    res.json({ ok: true, item: merged, message: 'Hari libur diperbarui.' });
  });

  router.delete('/master/holidays/:id', async (req: Request, res: Response) => {
    await db.delete(holidays).where(eq(holidays.id, Number(req.params.id)));
    res.json({ ok: true, message: 'Jadwal libur dihapus.' });
  });

  router.get('/master/letterheads', async (_req: Request, res: Response) => {
    const rows = await db.select().from(letterheads);
    res.json({ items: rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })) });
  });

  router.post('/master/letterheads', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const data = {
      code: String(b.code || `KOP_${Date.now()}`),
      name: String(b.name || 'Kop Surat Baru'),
      is_default: b.is_default ? 1 : 0,
      mode: b.mode === 'custom_image' ? 'custom_image' : 'template',
      line1: String(b.line1 || ''),
      line2: String(b.line2 || ''),
      line3: String(b.line3 || ''),
      address_line1: String(b.address_line1 || ''),
      address_line2: String(b.address_line2 || ''),
      postal_code: b.postal_code ? String(b.postal_code) : null,
      phone: b.phone ? String(b.phone) : null,
      email: b.email ? String(b.email) : null,
      show_npsn: b.show_npsn ? 1 : 0,
      show_postal_right: b.show_postal_right ? 1 : 0,
      left_logo_path: b.left_logo_path ? String(b.left_logo_path) : '/assets/logo-jaya-raya.jpg',
      right_logo_path: b.right_logo_path ? String(b.right_logo_path) : null,
      show_right_logo: b.show_right_logo ? 1 : 0,
      custom_image_path: b.custom_image_path ? String(b.custom_image_path) : null,
      rule_style: (b.rule_style as string) || 'double',
      font_family: (b.font_family as string) || 'times',
      config: (b.config as Record<string, unknown>) || {},
      is_active: 1,
      updatedAt: now,
    };
    const [ins] = await db.insert(letterheads).values({ data, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...data, id: ins.id }, message: 'Kop surat baru berhasil dibuat.' });
  });

  router.put('/master/letterheads/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(letterheads).where(eq(letterheads.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Kop surat tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    const merged = { ...(existing.data as Record<string, unknown>), ...(req.body as Record<string, unknown>), id, updatedAt: now };
    await db.update(letterheads).set({ data: merged, updatedAt: now }).where(eq(letterheads.id, id));
    res.json({ ok: true, item: merged, message: 'Kop surat berhasil disimpan.' });
  });

  router.post('/master/letterheads/:id/upload-logo', upload.single('file'), async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const slot = String(req.body.slot || 'left');
    const existing = (await db.select().from(letterheads).where(eq(letterheads.id, id)).limit(1))[0];
    if (!existing || !req.file) {
      res.status(400).json({ error: 'Kop surat atau file logo tidak valid.' });
      return;
    }
    const dataUrl = toDataUrl(req.file);
    const now = getJakartaNowISO();
    const prevData = existing.data as Record<string, unknown>;
    const updated = {
      ...prevData,
      left_logo_path: slot === 'left' ? dataUrl : prevData.left_logo_path,
      right_logo_path: slot === 'right' ? dataUrl : prevData.right_logo_path,
      custom_image_path: slot === 'custom' ? dataUrl : prevData.custom_image_path,
      updatedAt: now,
    };
    await db.update(letterheads).set({ data: updated, updatedAt: now }).where(eq(letterheads.id, id));
    res.json({ ok: true, path: dataUrl, message: 'Logo kop surat berhasil diunggah.' });
  });

  router.delete('/master/letterheads/:id', async (req: Request, res: Response) => {
    await db.delete(letterheads).where(eq(letterheads.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  // --- DAILY ATTENDANCE (PRESERVED HOMEROOM WORKFLOW) ---
  router.get('/attendance/monthly', async (req: Request, res: Response) => {
    const classId = Number(req.query.class_id);
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const year = Number(req.query.year || new Date().getFullYear());
    const month = Number(req.query.month || new Date().getMonth() + 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;

    const [clsRows, ayRows, stuRows, sessRows, holRows] = await Promise.all([
      db.select().from(classes),
      db.select().from(academicYears),
      db.select().from(students),
      db.select().from(dailyAttendanceSessions),
      db.select().from(holidays),
    ]);

    const cls = clsRows.find((c) => c.id === classId);
    const ay = ayRows.find((a) => a.id === ayId);
    const classStudents = stuRows
      .filter((s) => s.classId === classId && s.status.toLowerCase() === 'aktif')
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'));
    const holList = holRows.map((h) => ({ ...(h.data as Record<string, unknown>), id: h.id })) as Array<{
      id: number; title: string; start_date: string; end_date: string; holiday_type: string; scope: string; class_ids: number[];
    }>;

    const sessions = sessRows.filter(
      (s) => s.classId === classId && s.academicYearId === ayId && s.semester === semester && s.sessionDate.startsWith(monthPrefix),
    );
    const holidaysMap: Record<number, { is_holiday: boolean; notes: string | null }> = {};
    for (let d = 1; d <= daysInMonth; d++) {
      const dISO = `${monthPrefix}-${String(d).padStart(2, '0')}`;
      const sess = sessions.find((s) => s.sessionDate === dISO);
      const calHol = matchHolidayDate(dISO, classId, holList);
      if (sess?.isHoliday || calHol || isWeekendDate(year, month, d)) {
        holidaysMap[d] = {
          is_holiday: true,
          notes: sess?.holidayNote || calHol?.title || (isWeekendDate(year, month, d) ? 'Akhir Pekan' : 'Libur'),
        };
      }
    }

    const rows = classStudents.map((st) => {
      const dayMap: Record<number, 'H' | 'S' | 'I' | 'A' | 'LIBUR' | null> = {};
      let hadir = 0, sakit = 0, izin = 0, alpha = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const dISO = `${monthPrefix}-${String(d).padStart(2, '0')}`;
        const sess = sessions.find((s) => s.sessionDate === dISO);
        const mark = holidaysMap[d]?.is_holiday ? 'LIBUR' : sess?.recordsMap?.[String(st.id)] || null;
        dayMap[d] = mark;
        if (mark === 'H') hadir++;
        else if (mark === 'S') sakit++;
        else if (mark === 'I') izin++;
        else if (mark === 'A') alpha++;
      }
      const totalRecorded = hadir + sakit + izin + alpha;
      return {
        student_id: st.id,
        nis: st.nis,
        full_name: st.fullName,
        gender: st.gender,
        dayMap,
        hadir,
        sakit,
        izin,
        alpha,
        totalRecorded,
        attendanceRate: totalRecorded > 0 ? Math.round((hadir / totalRecorded) * 100) : 100,
      };
    });

    const romanMap = ['I', 'II', 'III', 'IV', 'V', 'VI'];
    const romanPrefix = cls ? romanMap[(cls.gradeLevel || 1) - 1] || String(cls.gradeLevel) : '';
    const secSuffix = cls?.name?.replace(/^\d+/, '') || '';

    res.json({
      classInfo: cls
        ? {
            id: cls.id,
            name: cls.name,
            roman_name: `${romanPrefix}${secSuffix ? ` ${secSuffix}` : ''}`,
            homeroom_teacher: cls.homeroomTeacher || '',
            homeroom_nip: cls.homeroomNip || '',
          }
        : null,
      academicYearName: ay?.name || '2026/2027',
      daysInMonth,
      holidays: holidaysMap,
      rows,
      students: rows,
    });
  });

  const saveMonthlyHandler = async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const bClassId = Number(b.class_id);
    const bAyId = Number(b.academic_year_id || 1);
    const bSem = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const bYear = Number(b.year);
    const bMonth = Number(b.month);
    const daysPayload = Array.isArray(b.days) ? (b.days as Array<Record<string, unknown>>) : [];
    const monthPrefix = `${bYear}-${String(bMonth).padStart(2, '0')}`;
    const now = getJakartaNowISO();

    await db.transaction(async (tx) => {
      if (b.homeroom_teacher !== undefined || b.homeroom_nip !== undefined) {
        const existingCls = (await tx.select().from(classes).where(eq(classes.id, bClassId)).limit(1))[0];
        if (existingCls) {
          await tx
            .update(classes)
            .set({
              homeroomTeacher: String(b.homeroom_teacher ?? existingCls.homeroomTeacher ?? ''),
              homeroomNip: String(b.homeroom_nip ?? existingCls.homeroomNip ?? ''),
              updatedAt: now,
            })
            .where(eq(classes.id, bClassId));
        }
      }

      for (const d of daysPayload) {
        const dayNum = Number(d.day);
        const sessionDate = `${monthPrefix}-${String(dayNum).padStart(2, '0')}`;
        const docId = `${bClassId}_${bAyId}_${bSem}_${sessionDate}`;
        const recordsMap: Record<string, 'H' | 'S' | 'I' | 'A'> = {};
        const list = (Array.isArray(d.records) ? d.records : Array.isArray(d.entries) ? d.entries : []) as Array<{
          student_id: number;
          status: 'H' | 'S' | 'I' | 'A' | null;
        }>;
        for (const entry of list) {
          if (entry.status) recordsMap[String(entry.student_id)] = entry.status;
        }
        await tx
          .insert(dailyAttendanceSessions)
          .values({
            id: docId,
            classId: bClassId,
            academicYearId: bAyId,
            semester: bSem,
            sessionDate,
            isHoliday: d.is_holiday ? 1 : 0,
            holidayNote: d.holiday_note ? String(d.holiday_note) : null,
            recordsMap,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: dailyAttendanceSessions.id,
            set: {
              isHoliday: d.is_holiday ? 1 : 0,
              holidayNote: d.holiday_note ? String(d.holiday_note) : null,
              recordsMap,
              updatedAt: now,
            },
          });
      }
    });
    await appendActivityLog({ user: req.user, action: 'Menyimpan absensi harian kelas', module: 'Absensi Harian' });
    res.json({ ok: true, message: 'Absensi harian berhasil disimpan permanen.' });
  };

  router.put('/attendance/monthly', saveMonthlyHandler);
  router.post('/attendance/monthly', saveMonthlyHandler);

  router.post('/attendance/daily/reset', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const resetDate = String(b.session_date || b.date || '');
    const docId = `${b.class_id}_${b.academic_year_id}_${b.semester}_${resetDate}`;
    await db.delete(dailyAttendanceSessions).where(eq(dailyAttendanceSessions.id, docId));
    await appendActivityLog({ user: req.user, action: `Mereset absensi harian tanggal ${resetDate}`, module: 'Absensi Harian' });
    res.json({ ok: true, message: 'Absensi tanggal tersebut berhasil direset.' });
  });

  router.get('/attendance/summary-classes', async (req: Request, res: Response) => {
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const year = Number(req.query.year || new Date().getFullYear());
    const month = Number(req.query.month || new Date().getMonth() + 1);
    const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;

    const [clsRows, stuRows, sessRows] = await Promise.all([
      db.select().from(classes),
      db.select().from(students),
      db.select().from(dailyAttendanceSessions),
    ]);

    const summaries = clsRows
      .filter((c) => c.academicYearId === ayId && c.isArchived !== 1)
      .map((c) => {
        const clsStudents = stuRows.filter((s) => s.classId === c.id && s.status.toLowerCase() === 'aktif');
        const clsSessions = sessRows.filter(
          (s) => s.classId === c.id && s.academicYearId === ayId && s.semester === semester && s.sessionDate.startsWith(monthPrefix),
        );
        let hadir = 0, sakit = 0, izin = 0, alpha = 0;
        for (const sess of clsSessions) {
          for (const st of Object.values(sess.recordsMap || {})) {
            if (st === 'H') hadir++;
            else if (st === 'S') sakit++;
            else if (st === 'I') izin++;
            else if (st === 'A') alpha++;
          }
        }
        const total = hadir + sakit + izin + alpha;
        return {
          class_id: c.id,
          class_name: c.name,
          homeroom_teacher: c.homeroomTeacher,
          student_count: clsStudents.length,
          hadir,
          sakit,
          izin,
          alpha,
          attendanceRate: total > 0 ? Math.round((hadir / total) * 100) : 100,
        };
      });
    res.json({ summaries });
  });

  router.get('/attendance/individual', async (req: Request, res: Response) => {
    const stuId = Number(req.query.student_id);
    const ayId = Number(req.query.academic_year_id || 1);
    const format = req.query.format ? String(req.query.format) : '';
    const [stuRows, ayRows, sessRows, settings] = await Promise.all([
      db.select().from(students),
      db.select().from(academicYears),
      db.select().from(dailyAttendanceSessions),
      getSettingsMap(),
    ]);
    const stu = stuRows.find((s) => s.id === stuId);
    const ay = ayRows.find((a) => a.id === ayId);
    const sessions = sessRows.filter((s) => s.recordsMap?.[String(stuId)] || s.classId === stu?.classId);
    let hadir = 0, sakit = 0, izin = 0, alpha = 0, holidayDays = 0;
    const byMonth = new Map<string, { hadir: number; sakit: number; izin: number; alpha: number }>();
    const entries = sessions.map((s) => {
      const st = s.isHoliday ? ('LIBUR' as const) : (s.recordsMap?.[String(stuId)] || null);
      const ym = s.sessionDate.slice(0, 7);
      if (!byMonth.has(ym)) byMonth.set(ym, { hadir: 0, sakit: 0, izin: 0, alpha: 0 });
      const bm = byMonth.get(ym)!;
      if (st === 'LIBUR') holidayDays++;
      else if (st === 'H') { hadir++; bm.hadir++; }
      else if (st === 'S') { sakit++; bm.sakit++; }
      else if (st === 'I') { izin++; bm.izin++; }
      else if (st === 'A') { alpha++; bm.alpha++; }
      return { dateISO: s.sessionDate, semester: s.semester, status: st, note: s.holidayNote || '' };
    });
    const effectiveRecordedDays = hadir + sakit + izin + alpha;
    const attendanceRate = effectiveRecordedDays > 0 ? Math.round((hadir / effectiveRecordedDays) * 100) : 100;

    if (format === 'pdf' || format === 'excel') {
      const headers = ['No', 'Tanggal', 'Semester', 'Status', 'Keterangan'];
      const rowsData = entries.map((e, i) => [i + 1, e.dateISO, e.semester, e.status || '-', e.note || '-']);
      const title = `REKAP KEHADIRAN INDIVIDU - ${stu?.fullName || '-'}`;
      const subtitle = `NIS: ${stu?.nis || '-'} · Kelas: ${stu?.className || '-'} · TA ${ay?.name || '2026/2027'}`;
      if (format === 'pdf') {
        const pdfBuf = await generateIndividualOrSemesterPdf({ title, subtitle, headers, rows: rowsData }, settings);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="rekap_individu_${stu?.nis || stuId}.pdf"`);
        res.send(pdfBuf);
        return;
      }
      const xBuf = await buildIndividualOrSemesterExcelBuffer({ title, subtitle, headers, rows: rowsData, settings });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="rekap_individu_${stu?.nis || stuId}.xlsx"`);
      res.send(xBuf);
      return;
    }

    res.json({
      student: {
        id: stuId,
        nis: stu?.nis || '-',
        nisn: stu?.nisn || null,
        full_name: stu?.fullName || '-',
        gender: stu?.gender || 'L',
        class_id: stu?.classId || null,
        class_name: stu?.className || '-',
      },
      academicYearName: ay?.name || '2026/2027',
      semester: req.query.semester || 'Semua',
      summary: {
        effectiveRecordedDays,
        holidayDays,
        unfilledDays: 0,
        hadir,
        sakit,
        izin,
        alpha,
        attendanceRate,
        monthlyBreakdown: Array.from(byMonth.entries()).map(([ym, c]) => {
          const eff = c.hadir + c.sakit + c.izin + c.alpha;
          return { ym, ...c, effectiveDays: eff, attendanceRate: eff > 0 ? Math.round((c.hadir / eff) * 100) : 100 };
        }),
      },
      entries,
    });
  });

  router.get('/attendance/semester-summary', async (req: Request, res: Response) => {
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classIdFilter = req.query.class_id ? Number(req.query.class_id) : null;
    const format = req.query.format ? String(req.query.format) : '';
    const [clsRows, stuRows, sessRows, ayRows, settings] = await Promise.all([
      db.select().from(classes),
      db.select().from(students),
      db.select().from(dailyAttendanceSessions),
      db.select().from(academicYears),
      getSettingsMap(),
    ]);
    const ay = ayRows.find((a) => a.id === ayId);
    const classSummaries = clsRows
      .filter((c) => c.academicYearId === ayId && (!classIdFilter || c.id === classIdFilter))
      .map((c) => {
        const clsStudents = stuRows.filter((s) => s.classId === c.id && s.status.toLowerCase() === 'aktif');
        const clsSessions = sessRows.filter((s) => s.classId === c.id && s.academicYearId === ayId && s.semester === semester);
        let hadir = 0, sakit = 0, izin = 0, alpha = 0;
        for (const sess of clsSessions) {
          for (const st of Object.values(sess.recordsMap || {})) {
            if (st === 'H') hadir++;
            else if (st === 'S') sakit++;
            else if (st === 'I') izin++;
            else if (st === 'A') alpha++;
          }
        }
        const totalRecorded = hadir + sakit + izin + alpha;
        return {
          class_id: c.id,
          class_name: c.name,
          student_count: clsStudents.length,
          hadir,
          sakit,
          izin,
          alpha,
          totalRecorded,
          attendanceRate: totalRecorded > 0 ? Math.round((hadir / totalRecorded) * 100) : 100,
        };
      });

    const studentRows = classIdFilter
      ? stuRows
          .filter((s) => s.classId === classIdFilter && s.status.toLowerCase() === 'aktif')
          .map((st) => {
            const clsSessions = sessRows.filter((s) => s.classId === classIdFilter && s.academicYearId === ayId && s.semester === semester);
            let hadir = 0, sakit = 0, izin = 0, alpha = 0;
            for (const sess of clsSessions) {
              const mark = sess.recordsMap?.[String(st.id)];
              if (mark === 'H') hadir++;
              else if (mark === 'S') sakit++;
              else if (mark === 'I') izin++;
              else if (mark === 'A') alpha++;
            }
            const totalRecorded = hadir + sakit + izin + alpha;
            return {
              student_id: st.id,
              nis: st.nis,
              full_name: st.fullName,
              hadir,
              sakit,
              izin,
              alpha,
              totalRecorded,
              attendanceRate: totalRecorded > 0 ? Math.round((hadir / totalRecorded) * 100) : 100,
            };
          })
      : [];

    if (format === 'pdf' || format === 'excel') {
      const headers = classIdFilter
        ? ['No', 'NIS', 'Nama Siswa', 'Hadir', 'Sakit', 'Izin', 'Alpha', '% Kehadiran']
        : ['No', 'Kelas', 'Jml Siswa', 'Hadir', 'Sakit', 'Izin', 'Alpha', '% Kehadiran'];
      const rowsData = classIdFilter
        ? studentRows.map((r, i) => [i + 1, r.nis, r.full_name, r.hadir, r.sakit, r.izin, r.alpha, `${r.attendanceRate}%`])
        : classSummaries.map((c, i) => [i + 1, c.class_name, c.student_count, c.hadir, c.sakit, c.izin, c.alpha, `${c.attendanceRate}%`]);
      const title = `REKAP ABSENSI SEMESTER ${semester.toUpperCase()}`;
      const subtitle = `Tahun Pelajaran ${ay?.name || '2026/2027'}`;
      if (format === 'pdf') {
        const buf = await generateIndividualOrSemesterPdf({ title, subtitle, headers, rows: rowsData }, settings);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="rekap_semester_${semester}.pdf"`);
        res.send(buf);
        return;
      }
      const xBuf = await buildIndividualOrSemesterExcelBuffer({ title, subtitle, headers, rows: rowsData, settings });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="rekap_semester_${semester}.xlsx"`);
      res.send(xBuf);
      return;
    }

    res.json({ classSummaries, classRows: classSummaries, studentRows });
  });

  router.get('/attendance/export-pdf', async (req: Request, res: Response) => {
    const classId = Number(req.query.class_id);
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const year = Number(req.query.year || new Date().getFullYear());
    const month = Number(req.query.month || new Date().getMonth() + 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;

    const [clsRows, ayRows, stuRows, sessRows, holRows, settings, sigs, pts] = await Promise.all([
      db.select().from(classes),
      db.select().from(academicYears),
      db.select().from(students),
      db.select().from(dailyAttendanceSessions),
      db.select().from(holidays),
      getSettingsMap(),
      getAllSignatureSettings(),
      getAllPrintTemplates(),
    ]);
    const cls = clsRows.find((c) => c.id === classId);
    const ay = ayRows.find((a) => a.id === ayId);
    const clsStudents = stuRows.filter((s) => s.classId === classId && s.status.toLowerCase() === 'aktif');
    const holList = holRows.map((h) => ({ ...(h.data as Record<string, unknown>), id: h.id })) as Array<{
      id: number; title: string; start_date: string; end_date: string; holiday_type: string; scope: string; class_ids: number[];
    }>;
    const sessions = sessRows.filter((s) => s.classId === classId && s.academicYearId === ayId && s.semester === semester && s.sessionDate.startsWith(monthPrefix));
    const holidaysMap: Record<number, { is_holiday: boolean; notes?: string }> = {};
    for (let d = 1; d <= daysInMonth; d++) {
      const dISO = `${monthPrefix}-${String(d).padStart(2, '0')}`;
      const sess = sessions.find((s) => s.sessionDate === dISO);
      const hol = matchHolidayDate(dISO, classId, holList);
      if (isWeekendDate(year, month, d) || sess?.isHoliday || hol) {
        holidaysMap[d] = { is_holiday: true, notes: hol?.title || sess?.holidayNote || 'Libur' };
      }
    }
    const rows = clsStudents.map((st) => {
      const dayMap: Record<number, string> = {};
      let sakit = 0, izin = 0, alpha = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const dISO = `${monthPrefix}-${String(d).padStart(2, '0')}`;
        const sess = sessions.find((s) => s.sessionDate === dISO);
        const m = holidaysMap[d]?.is_holiday ? 'LIBUR' : sess?.recordsMap?.[String(st.id)] || '';
        dayMap[d] = m;
        if (m === 'S') sakit++;
        else if (m === 'I') izin++;
        else if (m === 'A') alpha++;
      }
      return { nis: st.nis, full_name: st.fullName, dayMap, sakit, izin, alpha };
    });
    const tpl = pts.find((t) => t.id === 'default_daily_student') || createDefaultPrintTemplate('daily_student');
    const buf = await generateDailyAttendanceConfigurablePdf({
      academicYearName: ay?.name || '2026/2027',
      className: cls?.name || '-',
      homeroomTeacher: cls?.homeroomTeacher || '',
      homeroomNip: cls?.homeroomNip || '',
      year,
      month,
      daysInMonth,
      holidays: holidaysMap,
      rows,
      template: tpl,
      signatureConfig: sigs.daily_student,
      settings,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Daftar_Hadir_Kelas_${cls?.name || 'Siswa'}.pdf"`);
    res.send(buf);
  });

  router.get('/attendance/export-excel', async (req: Request, res: Response) => {
    const mode = (req.query.mode ? String(req.query.mode) : 'monthly') as Parameters<typeof buildAttendanceExcelBuffer>[0]['mode'];
    const classId = Number(req.query.class_id);
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const year = Number(req.query.year || new Date().getFullYear());
    const month = Number(req.query.month || new Date().getMonth() + 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
    const [clsRows, ayRows, stuRows, sessRows, settings] = await Promise.all([
      db.select().from(classes),
      db.select().from(academicYears),
      db.select().from(students),
      db.select().from(dailyAttendanceSessions),
      getSettingsMap(),
    ]);
    const cls = clsRows.find((c) => c.id === classId);
    const ay = ayRows.find((a) => a.id === ayId);
    const clsStudents = stuRows.filter((s) => s.classId === classId && s.status.toLowerCase() === 'aktif');
    const sessions = sessRows.filter((s) => s.classId === classId && s.academicYearId === ayId && s.semester === semester && s.sessionDate.startsWith(monthPrefix));
    const rows = clsStudents.map((st) => {
      const dayMap: Record<number, 'H' | 'S' | 'I' | 'A' | 'LIBUR' | null> = {};
      let hadir = 0, sakit = 0, izin = 0, alpha = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const dISO = `${monthPrefix}-${String(d).padStart(2, '0')}`;
        const sess = sessions.find((s) => s.sessionDate === dISO);
        const m = sess?.recordsMap?.[String(st.id)] || null;
        if (m) dayMap[d] = m;
        if (m === 'H') hadir++;
        else if (m === 'S') sakit++;
        else if (m === 'I') izin++;
        else if (m === 'A') alpha++;
      }
      return { nis: st.nis, full_name: st.fullName, dayMap, hadir, sakit, izin, alpha, totalRecorded: hadir + sakit + izin + alpha };
    });
    const buf = await buildAttendanceExcelBuffer({
      mode,
      settings,
      className: cls?.name || '-',
      homeroomTeacher: cls?.homeroomTeacher || '',
      homeroomNip: cls?.homeroomNip || '',
      academicYearName: ay?.name || '2026/2027',
      semester,
      year,
      month,
      daysInMonth,
      dateISO: req.query.date ? String(req.query.date) : undefined,
      startDateISO: req.query.start_date ? String(req.query.start_date) : undefined,
      endDateISO: req.query.end_date ? String(req.query.end_date) : undefined,
      rows,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Daftar_Hadir_Kelas_${cls?.name || 'Siswa'}.xlsx"`);
    res.send(buf);
  });

  // --- LEGACY SUBJECT ATTENDANCE OPTIONS (NO DEFAULT 'H' PRE-FILL!) ---
  router.get('/subject-attendance/options', async (_req: Request, res: Response) => {
    const [ayRows, clsRows, subjRows, teacherRows, assignRows] = await Promise.all([
      db.select().from(academicYears),
      db.select().from(classes),
      db.select().from(subjects),
      db.select().from(teachersStaff),
      db.select().from(teacherSubjectAssignments),
    ]);
    res.json({
      academic_years: ayRows.map(mapAcademicYearRow),
      classes: clsRows.filter((c) => c.isArchived !== 1).map(mapClassRow),
      subjects: subjRows.map(mapSubjectRow),
      teachers: teacherRows.map(mapTeacherRow),
      assignments: assignRows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })),
      myAssignments: [],
    });
  });

  // --- CUSTOM ATTENDANCE ---
  router.get('/custom-attendance/students-source', async (req: Request, res: Response) => {
    const rawIds = String(req.query.class_ids || '');
    const classIds = rawIds.split(',').map((s) => Number(s.trim())).filter(Number.isFinite);
    const stuRows = await db.select().from(students);
    const filtered = stuRows
      .filter((s) => s.status.toLowerCase() === 'aktif' && (classIds.length === 0 || (s.classId !== null && classIds.includes(s.classId))))
      .map((s) => ({
        student_id: s.id,
        nis: s.nis,
        nisn: s.nisn,
        full_name: s.fullName,
        gender: s.gender,
        class_id: s.classId,
        class_name: s.className,
      }));
    res.json({ students: filtered });
  });

  router.get('/custom-attendance/templates', async (_req: Request, res: Response) => {
    const rows = await db.select().from(customTemplates);
    res.json({ items: rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })) });
  });

  router.post('/custom-attendance/templates', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const data = {
      code: String(b.code || `CUST_${Date.now()}`),
      name: String(b.name || 'Template Baru'),
      activity_type: String(b.activity_type || 'Kegiatan Sekolah'),
      description: b.description ? String(b.description) : null,
      columns: Array.isArray(b.columns) ? b.columns : [],
      default_row_height: Number(b.default_row_height || 24),
      is_active: 1,
      updatedAt: now,
    };
    const [ins] = await db.insert(customTemplates).values({ data, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...data, id: ins.id }, message: 'Template daftar hadir berhasil disimpan.' });
  });

  router.get('/custom-attendance/sheets', async (_req: Request, res: Response) => {
    const rows = await db.select().from(customSheets).orderBy(desc(customSheets.id));
    res.json({ items: rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })) });
  });

  router.post('/custom-attendance/sheets', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const data = {
      template_id: b.template_id ? Number(b.template_id) : null,
      title: String(b.title || 'Daftar Hadir Kegiatan'),
      activity_type: String(b.activity_type || 'Kegiatan Sekolah'),
      activity_date: String(b.activity_date || getJakartaDateISO()),
      location: b.location ? String(b.location) : null,
      subject_name: b.subject_name ? String(b.subject_name) : null,
      examiner_name: b.examiner_name ? String(b.examiner_name) : null,
      academic_year_id: b.academic_year_id ? Number(b.academic_year_id) : 1,
      semester: String(b.semester || 'Ganjil'),
      class_ids: Array.isArray(b.class_ids) ? b.class_ids.map(Number) : [],
      columns: b.columns || [],
      rows: b.rows || [],
      entry_mode: b.entry_mode === 'manual' ? 'manual' : 'auto',
      use_letterhead: b.use_letterhead ? 1 : 0,
      letterhead_id: b.letterhead_id ? Number(b.letterhead_id) : null,
      paper_size: b.paper_size === 'A4' ? 'A4' : 'F4',
      orientation: b.orientation === 'portrait' ? 'portrait' : 'landscape',
      start_time: b.start_time ? String(b.start_time) : null,
      end_time: b.end_time ? String(b.end_time) : null,
      show_signature_column: b.show_signature_column === 0 ? 0 : 1,
      notes: b.notes ? String(b.notes) : null,
      created_by_name: req.user!.dbUser.fullName,
      created_at: now,
      updated_at: now,
    };
    const [ins] = await db.insert(customSheets).values({ data, updatedAt: now }).returning();
    res.json({ ok: true, id: ins.id, item: { ...data, id: ins.id }, message: 'Daftar hadir khusus berhasil dibuat.' });
  });

  router.put('/custom-attendance/sheets/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(customSheets).where(eq(customSheets.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Lembar daftar hadir tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    const merged = { ...(existing.data as Record<string, unknown>), ...(req.body as Record<string, unknown>), id, updated_at: now };
    await db.update(customSheets).set({ data: merged, updatedAt: now }).where(eq(customSheets.id, id));
    res.json({ ok: true, item: merged, message: 'Lembar daftar hadir berhasil disimpan.' });
  });

  router.post('/custom-attendance/sheets/:id/duplicate', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(customSheets).where(eq(customSheets.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Lembar tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    const src = existing.data as Record<string, unknown>;
    const copyData = { ...src, title: `${String(src.title || 'Daftar Hadir')} (Salinan)`, created_at: now, updated_at: now };
    const [ins] = await db.insert(customSheets).values({ data: copyData, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...copyData, id: ins.id }, message: 'Salinan lembar daftar hadir dibuat.' });
  });

  router.delete('/custom-attendance/sheets/:id', async (req: Request, res: Response) => {
    await db.delete(customSheets).where(eq(customSheets.id, Number(req.params.id)));
    res.json({ ok: true, message: 'Lembar daftar hadir dihapus.' });
  });

  router.get('/custom-attendance/sheets/:id/export-pdf', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(customSheets).where(eq(customSheets.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Lembar tidak ditemukan.' });
      return;
    }
    const settings = await getSettingsMap();
    const sheet = existing.data as Parameters<typeof generateCustomAttendancePdf>[0];
    const buf = await generateCustomAttendancePdf(sheet, settings);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${String(sheet.title || 'Daftar_Hadir').replace(/\s+/g, '_')}.pdf"`);
    res.send(buf);
  });

  router.get('/custom-attendance/sheets/:id/export-excel', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(customSheets).where(eq(customSheets.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Lembar tidak ditemukan.' });
      return;
    }
    const settings = await getSettingsMap();
    const sheet = existing.data as Parameters<typeof buildCustomAttendanceExcelBuffer>[0]['sheet'];
    const buf = await buildCustomAttendanceExcelBuffer({ sheet, settings });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${String(sheet.title || 'Daftar_Hadir').replace(/\s+/g, '_')}.xlsx"`);
    res.send(buf);
  });

  // --- ARCHIVES ---
  router.get('/archives/categories', (_req: Request, res: Response) => {
    res.json({ categories: ARCHIVE_CATEGORIES });
  });

  router.get('/archives', async (req: Request, res: Response) => {
    const rows = await db.select().from(archives).orderBy(desc(archives.id));
    const q = String(req.query.q || '').toLowerCase();
    const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
    const fileType = String(req.query.file_type || '').trim().toLowerCase();
    const dateFrom = String(req.query.date_from || '').trim();
    const dateTo = String(req.query.date_to || '').trim();
    const sort = String(req.query.sort || 'newest');

    const mapped = rows
      .map((r) => {
        const d = (r.data || {}) as Record<string, unknown>;
        const { file_data_url: rawUrl, ...rest } = d;
        return { ...rest, has_file: Boolean(rawUrl), id: r.id } as Record<string, unknown>;
      })
      .filter((a) => {
        if (categoryId && Number(a.category_id) !== categoryId) return false;
        if (fileType) {
          const mime = String(a.mime_type || '').toLowerCase();
          const fname = String(a.file_name || '').toLowerCase();
          if (fileType === 'pdf' && !mime.includes('pdf') && !fname.endsWith('.pdf')) return false;
          if (fileType === 'image' && !mime.startsWith('image/')) return false;
          if (fileType === 'word' && !mime.includes('word') && !fname.endsWith('.doc') && !fname.endsWith('.docx')) return false;
          if (fileType === 'excel' && !mime.includes('sheet') && !mime.includes('excel') && !fname.endsWith('.xls') && !fname.endsWith('.xlsx')) return false;
        }
        const docDate = String(a.document_date || '');
        if (dateFrom && docDate < dateFrom) return false;
        if (dateTo && docDate > dateTo) return false;
        if (q && !String(a.title || '').toLowerCase().includes(q) && !String(a.document_number || '').toLowerCase().includes(q)) return false;
        return true;
      });

    if (sort === 'oldest') {
      mapped.sort((a, b) => Number(a.id) - Number(b.id));
    } else if (sort === 'title_asc') {
      mapped.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'id'));
    }

    const limitParam = req.query.limit ? Number(req.query.limit) : 0;
    const pageParam = Math.max(1, Number(req.query.page || 1));
    if (Number.isFinite(limitParam) && limitParam > 0) {
      const total = mapped.length;
      const totalPages = Math.max(1, Math.ceil(total / limitParam));
      const safePage = Math.min(pageParam, totalPages);
      const start = (safePage - 1) * limitParam;
      res.json({ items: mapped.slice(start, start + limitParam), total, totalPages });
      return;
    }
    res.json({ items: mapped, total: mapped.length, totalPages: 1 });
  });

  router.post('/archives', upload.array('files', 10), async (req: Request, res: Response) => {
    const files = (req.files as Express.Multer.File[]) || [];
    const now = getJakartaNowISO();
    const catId = req.body.category_id ? Number(req.body.category_id) : null;
    const catObj = ARCHIVE_CATEGORIES.find((c) => c.id === catId);
    const tags = String(req.body.tags || '').split(',').map((t) => t.trim()).filter(Boolean);

    const created: Array<Record<string, unknown>> = [];
    const targets = files.length > 0 ? files : [null];
    await db.transaction(async (tx) => {
      for (const f of targets) {
        const data = {
          title: String(req.body.title || f?.originalname || 'Arsip Baru'),
          document_number: req.body.document_number ? String(req.body.document_number) : null,
          category_id: catId,
          category_name: catObj?.name || String(req.body.category || 'Lainnya'),
          subcategory: req.body.subcategory ? String(req.body.subcategory) : null,
          document_date: String(req.body.document_date || getJakartaDateISO()),
          tags,
          description: req.body.description ? String(req.body.description) : null,
          file_name: f?.originalname || null,
          mime_type: f?.mimetype || null,
          file_size: f?.size || 0,
          file_data_url: f ? toDataUrl(f) : null,
          uploaded_by_name: req.user!.dbUser.fullName,
          created_at: now,
        };
        const [ins] = await tx.insert(archives).values({ data, updatedAt: now }).returning();
        const { file_data_url: _omit, ...summary } = data;
        created.push({ ...summary, has_file: Boolean(data.file_data_url), id: ins.id });
      }
    });
    res.json({ ok: true, items: created, message: `${created.length} dokumen arsip berhasil disimpan.` });
  });

  router.put('/archives/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(archives).where(eq(archives.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Arsip tidak ditemukan.' });
      return;
    }
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const catId = b.category_id ? Number(b.category_id) : null;
    const catObj = ARCHIVE_CATEGORIES.find((c) => c.id === catId);
    const prev = existing.data as Record<string, unknown>;
    const updated = {
      ...prev,
      title: b.title !== undefined ? String(b.title) : prev.title,
      document_number: b.document_number !== undefined ? (b.document_number as string | null) : prev.document_number,
      category_id: catId ?? prev.category_id,
      category_name: catObj?.name || prev.category_name,
      subcategory: b.subcategory !== undefined ? (b.subcategory as string | null) : prev.subcategory,
      document_date: b.document_date !== undefined ? String(b.document_date) : prev.document_date,
      tags: typeof b.tags === 'string' ? b.tags.split(',').map((t) => t.trim()).filter(Boolean) : prev.tags,
      description: b.description !== undefined ? (b.description as string | null) : prev.description,
    };
    await db.update(archives).set({ data: updated, updatedAt: now }).where(eq(archives.id, id));
    res.json({ ok: true, item: { ...updated, id }, message: 'Metadata arsip berhasil diperbarui.' });
  });

  router.post('/archives/:id/replace-file', upload.single('file'), async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(archives).where(eq(archives.id, id)).limit(1))[0];
    if (!existing || !req.file) {
      res.status(400).json({ error: 'Arsip atau file pengganti tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    const updated = {
      ...(existing.data as Record<string, unknown>),
      file_name: req.file.originalname,
      mime_type: req.file.mimetype,
      file_size: req.file.size,
      file_data_url: toDataUrl(req.file),
    };
    await db.update(archives).set({ data: updated, updatedAt: now }).where(eq(archives.id, id));
    res.json({ ok: true, message: 'Berkas arsip berhasil diganti.' });
  });

  router.get('/archives/:id/file', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(archives).where(eq(archives.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Arsip tidak ditemukan.' });
      return;
    }
    const d = existing.data as Record<string, unknown>;
    sendDataUrlOrBuffer(
      res,
      d.file_data_url as string | null,
      String(d.file_name || 'arsip'),
      d.mime_type as string | null,
      req.query.preview === '1',
    );
  });

  router.delete('/archives/:id', async (req: Request, res: Response) => {
    await db.delete(archives).where(eq(archives.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  // --- INCOMING LETTERS ---
  router.get('/incoming-letters/next-agenda', async (_req: Request, res: Response) => {
    const rows = await db.select().from(incomingLetters);
    res.json({ agenda_number: `AGD-${String(rows.length + 1).padStart(3, '0')}/${new Date().getFullYear()}` });
  });

  router.get('/incoming-letters', async (req: Request, res: Response) => {
    const rows = await db.select().from(incomingLetters).orderBy(desc(incomingLetters.id));
    const q = String(req.query.q || '').toLowerCase();
    const statusFilter = String(req.query.status || '');
    const items = rows
      .map((r) => {
        const d = (r.data || {}) as Record<string, unknown>;
        const { file_data_url: rawUrl, ...rest } = d;
        return { ...rest, has_file: Boolean(rawUrl), id: r.id };
      })
      .filter((l: Record<string, unknown>) => {
        if (statusFilter && String(l.status || '') !== statusFilter) return false;
        if (q && !String(l.subject || '').toLowerCase().includes(q) && !String(l.letter_number || '').toLowerCase().includes(q)) return false;
        return true;
      });
    res.json({ items, total: items.length, totalPages: 1 });
  });

  router.post('/incoming-letters', upload.single('file'), async (req: Request, res: Response) => {
    const now = getJakartaNowISO();
    const data = {
      agenda_number: String(req.body.agenda_number || `AGD-${Date.now()}`),
      letter_number: String(req.body.letter_number || '-'),
      letter_date: String(req.body.letter_date || getJakartaDateISO()),
      received_date: String(req.body.received_date || getJakartaDateISO()),
      origin: String(req.body.origin || ''),
      sender: String(req.body.sender || req.body.sender_name || ''),
      sender_name: String(req.body.sender || req.body.sender_name || ''),
      subject: String(req.body.subject || ''),
      category: String(req.body.category || 'Dinas'),
      summary: String(req.body.summary || ''),
      recipient: String(req.body.recipient || 'Kepala Sekolah'),
      follow_up_notes: String(req.body.follow_up_notes || ''),
      status: String(req.body.status || 'Baru diterima'),
      file_name: req.file?.originalname || null,
      mime_type: req.file?.mimetype || null,
      file_data_url: req.file ? toDataUrl(req.file) : null,
      created_by_name: req.user!.dbUser.fullName,
      created_at: now,
      history: [{ id: 1, action: 'Dicatat', notes: 'Surat masuk dicatat', changed_by_name: req.user!.dbUser.fullName, created_at: now }],
    };
    const [ins] = await db.insert(incomingLetters).values({ data, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...data, id: ins.id } });
  });

  router.put('/incoming-letters/:id', upload.single('file'), async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(incomingLetters).where(eq(incomingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat masuk tidak ditemukan.' });
      return;
    }
    const prev = existing.data as Record<string, unknown>;
    const now = getJakartaNowISO();
    const prevHist = Array.isArray(prev.history) ? prev.history : [];
    const updated = {
      ...prev,
      ...req.body,
      file_name: req.file ? req.file.originalname : prev.file_name,
      mime_type: req.file ? req.file.mimetype : prev.mime_type,
      file_data_url: req.file ? toDataUrl(req.file) : prev.file_data_url,
      history: [
        ...prevHist,
        { id: prevHist.length + 1, action: `Status: ${req.body.status || prev.status}`, notes: String(req.body.follow_up_notes || 'Pembaruan surat masuk'), changed_by_name: req.user!.dbUser.fullName, created_at: now },
      ],
    };
    await db.update(incomingLetters).set({ data: updated, updatedAt: now }).where(eq(incomingLetters.id, id));
    res.json({ ok: true, item: { ...updated, id } });
  });

  router.get('/incoming-letters/:id/history', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(incomingLetters).where(eq(incomingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat tidak ditemukan.' });
      return;
    }
    const d = existing.data as { history?: unknown[] };
    res.json({ history: d.history || [] });
  });

  router.get('/incoming-letters/:id/file', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(incomingLetters).where(eq(incomingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat tidak ditemukan.' });
      return;
    }
    const d = existing.data as Record<string, unknown>;
    sendDataUrlOrBuffer(
      res,
      d.file_data_url as string | null,
      String(d.file_name || 'lampiran_surat_masuk'),
      d.mime_type as string | null,
      req.query.preview === '1',
    );
  });

  router.delete('/incoming-letters/:id', async (req: Request, res: Response) => {
    await db.delete(incomingLetters).where(eq(incomingLetters.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  // --- OUTGOING LETTERS ---
  router.get('/outgoing-letters/templates', async (_req: Request, res: Response) => {
    const rows = await db.select().from(letterTemplates);
    const items = rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id }));
    res.json({ items, templates: items });
  });

  router.get('/outgoing-letters/next-number', async (req: Request, res: Response) => {
    const rows = await db.select().from(outgoingLetters);
    const seq = String(rows.length + 1).padStart(3, '0');
    const code = String(req.query.code || 'SDDK04');
    const romanMonths = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
    const roman = romanMonths[new Date().getMonth()] || 'XII';
    const nextNum = `${seq}/${code}/${roman}/${new Date().getFullYear()}`;
    res.json({ letter_number: nextNum, next_number: nextNum });
  });

  router.get('/outgoing-letters/number-history', async (_req: Request, res: Response) => {
    const rows = await db.select().from(outgoingLetters).orderBy(desc(outgoingLetters.id));
    const items = rows.map((r) => {
      const d = r.data as Record<string, unknown>;
      return { id: r.id, letter_number: d.letter_number, subject: d.subject, letter_date: d.letter_date, status: d.status };
    });
    res.json({ items });
  });

  router.get('/outgoing-letters/students-picker', async (req: Request, res: Response) => {
    const [stuRows, clsRows, ayRows] = await Promise.all([
      db.select().from(students),
      db.select().from(classes),
      db.select().from(academicYears),
    ]);
    const clsMap = new Map(clsRows.map((c) => [c.id, c]));
    const ayMap = new Map(ayRows.map((a) => [a.id, a]));

    const statusParam = req.query.status !== undefined ? String(req.query.status).trim() : 'Aktif';
    const classIdParam = String(req.query.class_id || '').trim();
    const ayIdParam = String(req.query.academic_year_id || '').trim();
    const homeroomParam = String(req.query.homeroom_teacher || '').trim().toLowerCase();
    const rombelParam = String(req.query.rombel || '').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();

    const mappedAll = stuRows.map((s) => {
      const base = mapStudentRow(s);
      const cls = s.classId ? clsMap.get(s.classId) : undefined;
      const ay = s.academicYearId ? ayMap.get(s.academicYearId) : undefined;
      return {
        ...base,
        class_name: base.class_name || cls?.name || null,
        academic_year_name: ay?.name || cls?.academicYearName || null,
        homeroom_teacher: cls?.homeroomTeacher || null,
        homeroom_nip: cls?.homeroomNip || null,
      };
    });

    const deduped = deduplicateStudents(mappedAll)
      .filter((s) => {
        if (statusParam && statusParam.toLowerCase() !== 'all' && s.status.toLowerCase() !== statusParam.toLowerCase()) {
          return false;
        }
        if (classIdParam && String(s.class_id || '') !== classIdParam) return false;
        if (ayIdParam && String(s.academic_year_id || '') !== ayIdParam) return false;
        if (rombelParam && (s.class_name || '').toLowerCase() !== rombelParam) return false;
        if (homeroomParam && !(s.homeroom_teacher || '').toLowerCase().includes(homeroomParam)) return false;
        if (q) {
          const hay = [
            s.full_name,
            s.nis,
            s.nisn || '',
            s.class_name || '',
            s.homeroom_teacher || '',
            s.parent_name || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'id'));

    const mappedClasses = clsRows
      .filter((c) => c.isArchived !== 1)
      .sort((a, b) => a.gradeLevel - b.gradeLevel || a.name.localeCompare(b.name, 'id', { numeric: true }))
      .map(mapClassRow);
    const mappedAys = ayRows.map(mapAcademicYearRow);

    res.json({
      items: deduped,
      students: deduped,
      classes: mappedClasses,
      academicYears: mappedAys,
    });
  });

  router.get('/outgoing-letters/teachers-picker', async (req: Request, res: Response) => {
    const [tRows, uRows, sRows, clsRows, assignRows] = await Promise.all([
      db.select().from(teachersStaff),
      db.select().from(users),
      db.select().from(subjects),
      db.select().from(classes),
      db.select().from(teacherSubjectAssignments),
    ]);

    const userById = new Map(uRows.map((u) => [u.id, u]));
    const subjById = new Map(sRows.map((s) => [s.id, s]));
    const clsById = new Map(clsRows.map((c) => [c.id, c]));

    const statusParam = req.query.status !== undefined ? String(req.query.status).trim() : 'active';
    const roleParam = String(req.query.role || '').trim();
    const subjectIdParam = String(req.query.subject_id || '').trim();
    const classIdParam = String(req.query.class_id || '').trim();
    const includeNonTeachers = req.query.include_non_teachers === '1';
    const q = String(req.query.q || '').trim().toLowerCase();

    const seenKeys = new Set<string>();
    const enriched = tRows
      .map((t) => {
        const base = mapTeacherRow(t);
        const linkedUser = t.userId ? userById.get(t.userId) : undefined;
        const userAssignments = assignRows
          .map((a) => (a.data || {}) as Record<string, unknown>)
          .filter((a) => Number(a.teacher_id) === t.id && Number(a.is_active ?? 1) !== 0);

        const subjectIdSet = new Set<number>([
          ...(base.subject_ids || []),
          ...(linkedUser?.assignedSubjectIds || []),
          ...userAssignments.map((a) => Number(a.subject_id)).filter((n) => Number.isFinite(n) && n > 0),
        ]);
        const classIdSet = new Set<number>([
          ...(base.assigned_class_ids || []),
          ...(linkedUser?.assignedClassIds || []),
          ...userAssignments.map((a) => Number(a.class_id)).filter((n) => Number.isFinite(n) && n > 0),
        ]);

        const homeroomClasses = clsRows.filter(
          (c) =>
            c.isArchived !== 1 &&
            ((c.homeroomTeacher && c.homeroomTeacher.trim().toLowerCase() === t.fullName.trim().toLowerCase()) ||
              (t.nip && c.homeroomNip && c.homeroomNip.trim() === t.nip.trim())),
        );
        for (const hc of homeroomClasses) classIdSet.add(hc.id);

        const subjectIds = Array.from(subjectIdSet);
        const assignedClassIds = Array.from(classIdSet);
        const subjectNames = subjectIds.map((id) => subjById.get(id)?.name).filter((x): x is string => Boolean(x));
        const classNames = assignedClassIds.map((id) => clsById.get(id)?.name).filter((x): x is string => Boolean(x));
        const homeroomClassNames = homeroomClasses.map((hc) => hc.name);

        const roleLabel = resolveTeacherRoleLabel({
          category: base.category,
          position: base.position,
          user_role_code: linkedUser?.roleCode || null,
          homeroom_class_names: homeroomClassNames,
        });

        return {
          ...base,
          subject_ids: subjectIds,
          assigned_class_ids: assignedClassIds,
          subject_names: subjectNames,
          subjects_text: subjectNames.join(', '),
          class_names: classNames,
          classes_text: homeroomClassNames.length > 0 ? homeroomClassNames.join(', ') : classNames.join(', '),
          homeroom_class_names: homeroomClassNames,
          user_role_code: linkedUser?.roleCode || null,
          role_label: roleLabel,
        };
      })
      .filter((t) => {
        const key = t.nip ? `nip:${t.nip.trim()}` : `name:${t.full_name.trim().toLowerCase()}`;
        if (seenKeys.has(key)) return false;
        seenKeys.add(key);

        if (!includeNonTeachers && !isTeachingRoleRecord(t)) return false;
        if (statusParam === 'active' && t.is_active === 0) return false;
        if (statusParam === 'inactive' && t.is_active !== 0) return false;

        if (roleParam) {
          const target = roleParam.toLowerCase();
          const rl = (t.role_label || '').toLowerCase();
          const matchRole =
            rl === target ||
            (target === 'guru' && (t.role_label === 'Guru' || t.role_label === 'Wali Kelas' || t.category === 'guru_kelas')) ||
            (target === 'wali kelas' && (t.homeroom_class_names.length > 0 || (t.position || '').toLowerCase().includes('wali'))) ||
            (target === 'guru mata pelajaran' && (t.category === 'guru_mapel' || t.role_label === 'Guru Mata Pelajaran')) ||
            (target === 'kepala sekolah' && t.role_label === 'Kepala Sekolah');
          if (!matchRole) return false;
        }
        if (subjectIdParam && !t.subject_ids.includes(Number(subjectIdParam))) return false;
        if (classIdParam && !t.assigned_class_ids.includes(Number(classIdParam))) return false;
        if (q) {
          const hay = [
            t.full_name,
            t.nip || '',
            t.nuptk || '',
            t.nrk || '',
            t.position || '',
            t.role_label || '',
            t.subjects_text || '',
            t.classes_text || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'id'));

    res.json({
      items: enriched,
      teachers: enriched,
      subjects: sRows.map(mapSubjectRow),
      classes: clsRows.filter((c) => c.isArchived !== 1).map(mapClassRow),
    });
  });

  router.get('/outgoing-letters', async (_req: Request, res: Response) => {
    const rows = await db.select().from(outgoingLetters).orderBy(desc(outgoingLetters.id));
    res.json({ items: rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })), totalPages: 1 });
  });

  router.get('/outgoing-letters/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }
    const d = existing.data as Record<string, unknown>;
    res.json({
      item: { ...d, id: existing.id },
      attachments: Array.isArray(d.attachments) ? d.attachments : [],
    });
  });

  async function computeNextAutoLetterNumber(code: string, dateStr: string): Promise<string> {
    const rows = await db.select().from(outgoingLetters);
    const seq = String(rows.length + 1).padStart(3, '0');
    const romanMonths = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
    const parsedDate = /^(\d{4})-(\d{2})/.exec(dateStr || '');
    const mIdx = parsedDate ? Math.max(0, Math.min(11, Number(parsedDate[2]) - 1)) : new Date().getMonth();
    const yr = parsedDate ? parsedDate[1] : String(new Date().getFullYear());
    const roman = romanMonths[mIdx] || 'XII';
    return `${seq}/${code || 'SDDK04'}/${roman}/${yr}`;
  }

  router.post('/outgoing-letters', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const settings = await getSettingsMap();
    const now = getJakartaNowISO();
    const code = String(b.letter_code || settings.letter_default_code || 'SDDK04');
    const letterDate = String(b.letter_date || getJakartaDateISO());
    const numberingMode = b.numbering_mode === 'manual' ? 'manual' : 'auto';
    let letterNumber = b.letter_number ? String(b.letter_number) : null;
    if (!letterNumber && numberingMode === 'auto' && b.assign_number_now) {
      letterNumber = await computeNextAutoLetterNumber(code, letterDate);
    }

    const data = {
      letter_type: String(b.letter_type || 'Surat Umum'),
      template_id: b.template_id ? Number(b.template_id) : null,
      letterhead_id: b.letterhead_id !== undefined && b.letterhead_id !== null ? Number(b.letterhead_id) : 1,
      layout_style: b.layout_style === 'official_memo' ? 'official_memo' : 'centered_title',
      paper_size: b.paper_size || 'A4',
      kop_first_page_only: b.kop_first_page_only ? 1 : 0,
      page_config: b.page_config || null,
      signers: b.signers || null,
      sp_meta: b.sp_meta || null,
      table_data: b.table_data || null,
      subject: String(b.subject || 'Surat Resmi'),
      letter_date: letterDate,
      letter_number: letterNumber,
      numbering_mode: numberingMode,
      letter_code: code,
      nature: b.nature ? String(b.nature) : 'Biasa',
      attachment_text: b.attachment_text ? String(b.attachment_text) : '-',
      recipient_name: b.recipient_name ? String(b.recipient_name) : null,
      recipient_address: b.recipient_address ? String(b.recipient_address) : null,
      opening_salutation: b.opening_salutation ? String(b.opening_salutation) : null,
      body_html: String(b.body_html || ''),
      closing_text: b.closing_text ? String(b.closing_text) : null,
      signer_name: String(b.signer_name || settings.signer_name || 'SUKAESIH, S.Pd'),
      signer_title: String(b.signer_title || settings.signer_title || 'Kepala Sekolah'),
      signer_nip: b.signer_nip ? String(b.signer_nip) : settings.signer_nip || null,
      cc_list: b.cc_list ? String(b.cc_list) : null,
      include_digital_signature: b.include_digital_signature ? 1 : 0,
      include_stamp: b.include_stamp ? 1 : 0,
      status: String(b.status || 'Draft'),
      requires_approval: b.requires_approval ? 1 : 0,
      created_by_name: req.user!.dbUser.fullName,
      created_at: now,
      revisions: [
        {
          id: 1,
          revision_number: 1,
          action: 'Dibuat',
          action_label: 'Dibuat',
          summary: 'Surat keluar dibuat',
          changed_by_name: req.user!.dbUser.fullName,
          changed_at: now,
          edited_by_name: req.user!.dbUser.fullName,
          created_at: now,
        },
      ],
    };
    const [ins] = await db.insert(outgoingLetters).values({ data, updatedAt: now }).returning();
    res.json({
      ok: true,
      id: ins.id,
      letter_number: letterNumber,
      message: letterNumber ? `Surat berhasil disimpan (${letterNumber}).` : 'Surat keluar berhasil disimpan sebagai Draft.',
      item: { ...data, id: ins.id },
    });
  });

  router.put('/outgoing-letters/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }
    const prev = existing.data as Record<string, unknown>;
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const prevRev = Array.isArray(prev.revisions) ? prev.revisions : [];
    let letterNumber = (b.letter_number !== undefined ? (b.letter_number ? String(b.letter_number) : null) : prev.letter_number) as string | null;
    if (!letterNumber && b.assign_number_now && (b.numbering_mode || prev.numbering_mode) !== 'manual') {
      letterNumber = await computeNextAutoLetterNumber(
        String(b.letter_code || prev.letter_code || 'SDDK04'),
        String(b.letter_date || prev.letter_date || getJakartaDateISO()),
      );
    }
    const nextRevNum = prevRev.length + 1;
    const updated = {
      ...prev,
      ...b,
      id,
      letter_number: letterNumber,
      revisions: b.is_autosave
        ? prevRev
        : [
            ...prevRev,
            {
              id: nextRevNum,
              revision_number: nextRevNum,
              action: 'Diubah',
              action_label: b.status === 'Diterbitkan' ? 'Diterbitkan' : 'Diubah',
              summary: 'Surat keluar diperbarui',
              changed_by_name: req.user!.dbUser.fullName,
              changed_at: now,
              edited_by_name: req.user!.dbUser.fullName,
              created_at: now,
            },
          ],
    };
    await db.update(outgoingLetters).set({ data: updated, updatedAt: now }).where(eq(outgoingLetters.id, id));
    res.json({
      ok: true,
      letter_number: letterNumber,
      message: letterNumber ? `Surat diperbarui (${letterNumber}).` : 'Draft surat berhasil diperbarui.',
      item: updated,
    });
  });

  router.post('/outgoing-letters/:id/copy', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }
    const src = existing.data as Record<string, unknown>;
    const now = getJakartaNowISO();
    const copyData = { ...src, subject: `${String(src.subject || 'Surat')} (Salinan)`, status: 'Draft', letter_number: null, created_at: now };
    const [ins] = await db.insert(outgoingLetters).values({ data: copyData, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...copyData, id: ins.id }, message: 'Salinan surat keluar dibuat sebagai Draft.' });
  });

  router.get('/outgoing-letters/:id/revisions', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1))[0];
    const revs = existing
      ? ((existing.data as { revisions?: Array<Record<string, unknown>> }).revisions || []).map((r, idx) => ({
          id: r.id || idx + 1,
          revision_number: r.revision_number || idx + 1,
          action_label: r.action_label || r.action || 'Diubah',
          changed_by_name: r.changed_by_name || r.edited_by_name || 'Sistem',
          changed_at: r.changed_at || r.created_at || '-',
        }))
      : [];
    res.json({ items: revs });
  });

  router.get('/outgoing-letters/:id/pdf', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }
    const [lhRows, settings] = await Promise.all([db.select().from(letterheads), getSettingsMap()]);
    const letter = existing.data as Record<string, unknown>;
    const lhs = lhRows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id }));
    const lh = lhs.find((h) => h.id === letter.letterhead_id) || lhs[0] || null;
    const pdfBuf = await generateOutgoingLetterPdf({ ...letter, letterhead: lh } as unknown as OutgoingLetterPdfInput, settings);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Surat_${id}.pdf"`);
    res.send(pdfBuf);
  });

  router.delete('/outgoing-letters/:id', async (req: Request, res: Response) => {
    await db.delete(outgoingLetters).where(eq(outgoingLetters.id, Number(req.params.id)));
    res.json({ ok: true });
  });

  // --- LEGER NILAI ---
  router.get('/leger/options', async (_req: Request, res: Response) => {
    const [ayRows, clsRows, subjRows] = await Promise.all([
      db.select().from(academicYears),
      db.select().from(classes),
      db.select().from(subjects),
    ]);
    res.json({
      academic_years: ayRows.map(mapAcademicYearRow),
      classes: clsRows.filter((c) => c.isArchived !== 1).map(mapClassRow),
      master_subjects: subjRows.map(mapSubjectRow),
      default_subjects: DEFAULT_LEGER_SUBJECTS,
      ekskul_predicates: [...EKSTRAKURIKULER_PREDIKAT_OPTIONS],
    });
  });

  async function resolveOrCreateLegerSheet(ayId: number, semester: 'Ganjil' | 'Genap', classId: number) {
    const [allSheets, clsRows, ayRows, stuRows] = await Promise.all([
      db.select().from(legerSheets),
      db.select().from(classes),
      db.select().from(academicYears),
      db.select().from(students),
    ]);
    const cls = clsRows.find((c) => c.id === classId);
    const ay = ayRows.find((a) => a.id === ayId) || ayRows[0];
    let row = allSheets.find((r) => {
      const d = r.data as Record<string, unknown>;
      return Number(d.academic_year_id) === ayId && d.semester === semester && Number(d.class_id) === classId;
    });
    const now = getJakartaNowISO();
    if (!row) {
      const sheetData = {
        academic_year_id: ayId,
        semester,
        class_id: classId,
        homeroom_teacher: cls?.homeroomTeacher || '',
        homeroom_nip: cls?.homeroomNip || '',
        document_year: String(new Date().getFullYear()),
        subjects_config: DEFAULT_LEGER_SUBJECTS,
        ekskul_name: 'PRAMUKA',
        status: 'Draft',
        notes: '',
        entries: {},
        updatedAt: now,
      };
      [row] = await db.insert(legerSheets).values({ data: sheetData, updatedAt: now }).returning();
    }
    const d = row.data as Record<string, unknown>;
    const entriesMap = (d.entries as Record<string, Record<string, unknown>>) || {};
    const clsStudents = stuRows
      .filter((s) => s.classId === classId && s.status.toLowerCase() === 'aktif')
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'));
    const subjectsCfg = sanitizeSubjectsConfig(d.subjects_config);

    return {
      rowId: row.id,
      rawData: d,
      sheet: {
        id: row.id,
        academic_year_id: ayId,
        academic_year_name: ay?.name || '2026/2027',
        semester,
        class_id: classId,
        class_name: cls?.name || '-',
        homeroom_teacher: String(d.homeroom_teacher || cls?.homeroomTeacher || ''),
        homeroom_nip: String(d.homeroom_nip || cls?.homeroomNip || ''),
        document_year: String(d.document_year || new Date().getFullYear()),
        subjects_config: subjectsCfg,
        ekskul_name: String(d.ekskul_name || 'PRAMUKA'),
        status: String(d.status || 'Draft'),
        notes: String(d.notes || ''),
        updated_at: row.updatedAt,
      },
      entries: clsStudents.map((st) => {
        const e = entriesMap[String(st.id)] || {};
        const scores = (e.scores as Record<string, number | null>) || {};
        const vals = Object.values(scores).filter((v): v is number => typeof v === 'number');
        const total = vals.reduce((a, b) => a + b, 0);
        return {
          student_id: st.id,
          nis: st.nis,
          nisn: st.nisn,
          full_name: st.fullName,
          gender: st.gender,
          scores,
          total_score: Math.round(total * 100) / 100,
          average_score: vals.length > 0 ? Math.round((total / vals.length) * 100) / 100 : 0,
          filled_count: vals.length,
          sick_count: Number(e.sick_count || 0),
          permit_count: Number(e.permit_count || 0),
          alpha_count: Number(e.alpha_count || 0),
          attendance_override: Boolean(e.attendance_override),
          extracurricular_name: String(e.extracurricular_name || d.ekskul_name || 'PRAMUKA'),
          extracurricular_predicate: String(e.extracurricular_predicate || ''),
          notes: String(e.notes || ''),
        };
      }),
    };
  }

  router.get('/leger/sheet', async (req: Request, res: Response) => {
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classId = Number(req.query.class_id || 1);
    const result = await resolveOrCreateLegerSheet(ayId, semester, classId);
    res.json({ sheet: result.sheet, entries: result.entries });
  });

  router.put('/leger/sheet/setup', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const ayId = Number(b.academic_year_id || 1);
    const semester = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classId = Number(b.class_id || 1);
    const result = await resolveOrCreateLegerSheet(ayId, semester, classId);
    const now = getJakartaNowISO();
    const updated = {
      ...result.rawData,
      homeroom_teacher: b.homeroom_teacher !== undefined ? String(b.homeroom_teacher) : result.rawData.homeroom_teacher,
      homeroom_nip: b.homeroom_nip !== undefined ? String(b.homeroom_nip) : result.rawData.homeroom_nip,
      document_year: b.document_year !== undefined ? String(b.document_year) : result.rawData.document_year,
      subjects_config: b.subjects_config ? sanitizeSubjectsConfig(b.subjects_config) : result.rawData.subjects_config,
      ekskul_name: b.ekskul_name !== undefined ? String(b.ekskul_name) : result.rawData.ekskul_name,
      status: b.status !== undefined ? String(b.status) : result.rawData.status,
      notes: b.notes !== undefined ? String(b.notes) : result.rawData.notes,
      updatedAt: now,
    };
    await db.update(legerSheets).set({ data: updated, updatedAt: now }).where(eq(legerSheets.id, result.rowId));
    const refreshed = await resolveOrCreateLegerSheet(ayId, semester, classId);
    res.json({ sheet: refreshed.sheet, entries: refreshed.entries, message: 'Pengaturan leger berhasil disimpan.' });
  });

  router.put('/leger/entries', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const ayId = Number(b.academic_year_id || 1);
    const semester = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classId = Number(b.class_id || 1);
    const resolved = await resolveOrCreateLegerSheet(ayId, semester, classId);
    const entriesMap: Record<string, unknown> = { ...((resolved.rawData.entries as Record<string, unknown>) || {}) };
    if (Array.isArray(b.entries)) {
      for (const entry of b.entries as Array<Record<string, unknown>>) {
        entriesMap[String(entry.student_id)] = {
          scores: entry.scores || {},
          sick_count: Number(entry.sick_count || 0),
          permit_count: Number(entry.permit_count || 0),
          alpha_count: Number(entry.alpha_count || 0),
          attendance_override: Boolean(entry.attendance_override),
          extracurricular_name: String(entry.extracurricular_name || resolved.sheet.ekskul_name),
          extracurricular_predicate: String(entry.extracurricular_predicate || ''),
          notes: String(entry.notes || ''),
        };
      }
    }
    const now = getJakartaNowISO();
    const updated = { ...resolved.rawData, entries: entriesMap, updatedAt: now };
    await db.update(legerSheets).set({ data: updated, updatedAt: now }).where(eq(legerSheets.id, resolved.rowId));
    res.json({ ok: true, message: 'Leger nilai berhasil disimpan.' });
  });

  router.post('/leger/import-excel', upload.single('file'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file Excel leger.' });
        return;
      }
      const ayId = Number(req.body.academic_year_id || 1);
      const semester = req.body.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(req.body.class_id || 1);
      const resolved = await resolveOrCreateLegerSheet(ayId, semester, classId);
      const parsed = await parseLegerImportExcel(req.file.buffer, resolved.sheet.subjects_config);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error || 'Format file Excel tidak valid.' });
        return;
      }
      const entriesMap: Record<string, Record<string, unknown>> = { ...((resolved.rawData.entries as Record<string, Record<string, unknown>>) || {}) };
      const skipped: string[] = [];
      let matched = 0;
      for (const r of parsed.rows) {
        const stu = resolved.entries.find(
          (st) => (r.nis && st.nis === r.nis) || (r.nisn && st.nisn === r.nisn) || st.full_name.toLowerCase() === r.full_name.toLowerCase(),
        );
        if (!stu) {
          skipped.push(`Baris ${r.rowNumber}: ${r.full_name || r.nis}`);
          continue;
        }
        entriesMap[String(stu.student_id)] = {
          ...(entriesMap[String(stu.student_id)] || {}),
          scores: { ...((entriesMap[String(stu.student_id)]?.scores as Record<string, number | null>) || {}), ...r.scores },
          sick_count: r.sick_count ?? stu.sick_count,
          permit_count: r.permit_count ?? stu.permit_count,
          alpha_count: r.alpha_count ?? stu.alpha_count,
          extracurricular_predicate: r.extracurricular_predicate ?? stu.extracurricular_predicate,
        };
        matched++;
      }
      const now = getJakartaNowISO();
      await db.update(legerSheets).set({ data: { ...resolved.rawData, entries: entriesMap, updatedAt: now }, updatedAt: now }).where(eq(legerSheets.id, resolved.rowId));
      res.json({ ok: true, message: `${matched} baris nilai siswa diimpor ke leger.`, skipped_rows: skipped });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/leger/export-pdf', async (req: Request, res: Response) => {
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classId = Number(req.query.class_id || 1);
    const [resolved, settings] = await Promise.all([resolveOrCreateLegerSheet(ayId, semester, classId), getSettingsMap()]);
    const buf = await generateLegerPdf({
      academicYearName: resolved.sheet.academic_year_name,
      semester: resolved.sheet.semester,
      className: resolved.sheet.class_name,
      homeroomTeacher: resolved.sheet.homeroom_teacher,
      homeroomNip: resolved.sheet.homeroom_nip,
      documentYear: resolved.sheet.document_year,
      ekskulName: resolved.sheet.ekskul_name,
      subjectsConfig: resolved.sheet.subjects_config,
      rows: resolved.entries,
    }, settings);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Leger_Kelas_${resolved.sheet.class_name}.pdf"`);
    res.send(buf);
  });

  router.get('/leger/export-excel', async (req: Request, res: Response) => {
    const ayId = Number(req.query.academic_year_id || 1);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classId = Number(req.query.class_id || 1);
    const [resolved, settings] = await Promise.all([resolveOrCreateLegerSheet(ayId, semester, classId), getSettingsMap()]);
    const buf = await buildLegerExcelBuffer({
      academicYearName: resolved.sheet.academic_year_name,
      semester: resolved.sheet.semester,
      className: resolved.sheet.class_name,
      homeroomTeacher: resolved.sheet.homeroom_teacher,
      homeroomNip: resolved.sheet.homeroom_nip,
      documentYear: resolved.sheet.document_year,
      ekskulName: resolved.sheet.ekskul_name,
      subjectsConfig: resolved.sheet.subjects_config,
      rows: resolved.entries,
      settings,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Leger_Kelas_${resolved.sheet.class_name}.xlsx"`);
    res.send(buf);
  });

  // --- PRIVATE DRAFTS / FILE PENTING GURU ---
  router.get('/private-drafts/owners', async (req: Request, res: Response) => {
    const actor = {
      roleCode: req.user!.dbUser.roleCode,
      permissions: req.user!.dbUser.permissions || [],
    };
    if (!canInspectAllTeacherFiles(actor)) {
      res.json({
        canInspectAll: false,
        owners: [
          {
            id: req.user!.dbUser.id,
            uid: req.user!.uid,
            full_name: req.user!.dbUser.fullName,
            role_name: req.user!.dbUser.roleName,
            position: req.user!.dbUser.position,
          },
        ],
      });
      return;
    }
    const [allUsers, allStaff] = await Promise.all([
      db.select().from(users),
      db.select().from(teachersStaff),
    ]);
    const activeTeachersAndStaff = allUsers
      .filter((u) => u.isActive !== 0)
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'))
      .map((u) => {
        const st =
          (u.teacherStaffId ? allStaff.find((t) => t.id === u.teacherStaffId) : undefined) ||
          allStaff.find((t) => t.userId === u.id);
        const uScope = resolveGradeTeacherScope({
          roleCode: u.roleCode,
          username: u.username,
          position: u.position || st?.position || null,
          assignedClassIds: u.assignedClassIds || st?.assignedClassIds || [],
          teacherStaffCategory: st?.category || null,
        });
        return {
          id: u.id,
          uid: u.uid,
          full_name: u.fullName,
          role_name: mapScopeToRoleLabel(uScope, u.roleName),
          role_code: u.roleCode,
          position: u.position,
        };
      });
    res.json({ canInspectAll: true, owners: activeTeachersAndStaff });
  });

  async function resolveTargetOwnerForPrivateDrafts(req: Request): Promise<{
    allowed: boolean;
    targetUid: string;
    targetUserId: number;
    targetFullName: string;
    isAdminInspection: boolean;
  }> {
    const requestedOwnerId = req.query.owner_user_id ? Number(req.query.owner_user_id) : null;
    if (!requestedOwnerId || requestedOwnerId === req.user!.dbUser.id) {
      return {
        allowed: true,
        targetUid: req.user!.uid,
        targetUserId: req.user!.dbUser.id,
        targetFullName: req.user!.dbUser.fullName,
        isAdminInspection: false,
      };
    }
    const actor = {
      roleCode: req.user!.dbUser.roleCode,
      permissions: req.user!.dbUser.permissions || [],
    };
    if (!canInspectAllTeacherFiles(actor)) {
      return {
        allowed: false,
        targetUid: req.user!.uid,
        targetUserId: req.user!.dbUser.id,
        targetFullName: req.user!.dbUser.fullName,
        isAdminInspection: false,
      };
    }
    const target = (await db.select().from(users).where(eq(users.id, requestedOwnerId)).limit(1))[0];
    if (!target) {
      return {
        allowed: true,
        targetUid: req.user!.uid,
        targetUserId: req.user!.dbUser.id,
        targetFullName: req.user!.dbUser.fullName,
        isAdminInspection: false,
      };
    }
    return {
      allowed: true,
      targetUid: target.uid,
      targetUserId: target.id,
      targetFullName: target.fullName,
      isAdminInspection: true,
    };
  }

  router.get('/private-drafts/folders', async (req: Request, res: Response) => {
    const target = await resolveTargetOwnerForPrivateDrafts(req);
    if (!target.allowed) {
      res.status(403).json({ error: 'Anda tidak memiliki hak akses untuk melihat folder guru lain.' });
      return;
    }
    const [folderRows, fileRows] = await Promise.all([
      db.select().from(privateDraftFolders).where(eq(privateDraftFolders.ownerUid, target.targetUid)),
      db.select().from(privateDraftFiles).where(eq(privateDraftFiles.ownerUid, target.targetUid)),
    ]);
    const items = folderRows.map((r) => {
      const count = fileRows.filter((f) => Number((f.data as Record<string, unknown>).folder_id) === r.id).length;
      return { ...(r.data as Record<string, unknown>), id: r.id, item_count: count };
    });
    res.json({ items, folders: items });
  });

  router.post('/private-drafts/folders', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const data = {
      owner_user_id: req.user!.dbUser.id,
      parent_id: b.parent_id ? Number(b.parent_id) : null,
      name: String(b.name || 'Folder Baru'),
      category: String(b.category || 'Administrasi Guru'),
      color: String(b.color || '#0B4EA2'),
      created_at: now,
      updated_at: now,
    };
    const [ins] = await db.insert(privateDraftFolders).values({ ownerUid: req.user!.uid, data, updatedAt: now }).returning();
    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `Membuat folder "${data.name}"`,
    });
    res.json({ ok: true, item: { ...data, id: ins.id } });
  });

  router.put('/private-drafts/folders/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFolders).where(eq(privateDraftFolders.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Folder tidak ditemukan.' });
      return;
    }
    const canWrite = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      { ownerUid: existing.ownerUid, ownerUserId: Number((existing.data as Record<string, unknown>).owner_user_id || 0) },
      'write',
    );
    if (!canWrite) {
      res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat mengubah folder milik sendiri.' });
      return;
    }
    const now = getJakartaNowISO();
    const updated = { ...(existing.data as Record<string, unknown>), ...(req.body as Record<string, unknown>), updated_at: now };
    await db.update(privateDraftFolders).set({ data: updated, updatedAt: now }).where(eq(privateDraftFolders.id, id));
    res.json({ ok: true, item: { ...updated, id } });
  });

  router.delete('/private-drafts/folders/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFolders).where(eq(privateDraftFolders.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Folder tidak ditemukan.' });
      return;
    }
    const canWrite = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      { ownerUid: existing.ownerUid, ownerUserId: Number((existing.data as Record<string, unknown>).owner_user_id || 0) },
      'write',
    );
    if (!canWrite) {
      res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat menghapus folder milik sendiri.' });
      return;
    }
    await db.delete(privateDraftFolders).where(eq(privateDraftFolders.id, id));
    res.json({ ok: true });
  });

  router.get('/private-drafts/files', async (req: Request, res: Response) => {
    const target = await resolveTargetOwnerForPrivateDrafts(req);
    if (!target.allowed) {
      res.status(403).json({ error: 'Anda tidak memiliki hak akses untuk melihat berkas guru lain.' });
      return;
    }
    const rows = await db
      .select()
      .from(privateDraftFiles)
      .where(eq(privateDraftFiles.ownerUid, target.targetUid))
      .orderBy(desc(privateDraftFiles.id));
    const folderIdParam = String(req.query.folder_id || '').trim();
    const categoryParam = String(req.query.category || '').trim();
    const formatParam = String(req.query.format || '').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();

    const items = rows
      .map((r) => {
        const d = (r.data || {}) as Record<string, unknown>;
        const { file_data_url: rawUrl, ...rest } = d;
        return { ...rest, has_file: Boolean(rawUrl), id: r.id, shares: r.shares || [] };
      })
      .filter((f: Record<string, unknown>) => {
        if (folderIdParam === 'root' && f.folder_id) return false;
        if (folderIdParam && folderIdParam !== 'all' && folderIdParam !== 'root' && Number(f.folder_id) !== Number(folderIdParam)) {
          return false;
        }
        if (categoryParam && String(f.category || '') !== categoryParam) return false;
        if (formatParam) {
          const fname = String(f.file_name || '').toLowerCase();
          if (formatParam === 'note' && f.item_type !== 'note') return false;
          if (formatParam !== 'note' && !fname.endsWith(`.${formatParam}`)) return false;
        }
        if (q) {
          const hay = [f.title, f.file_name, f.category, f.notes, f.owner_name].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    res.json({ items, files: items, categories: [...TEACHER_IMPORTANT_FILE_CATEGORIES] });
  });

  router.get('/private-drafts/shared-with-me', async (req: Request, res: Response) => {
    const rows = await db.select().from(privateDraftFiles);
    const myId = req.user!.dbUser.id;
    const shared = rows
      .filter((r) => {
        if (r.ownerUid === req.user!.uid) return false;
        const matchShare = (r.shares || []).find((s) => Number(s.shared_with_user_id) === myId);
        if (!matchShare) return false;
        const st = String(matchShare.status || 'accepted');
        return st !== 'declined';
      })
      .map((r) => {
        const matchShare = (r.shares || []).find((s) => Number(s.shared_with_user_id) === myId);
        const shareStatus = (matchShare?.status ? String(matchShare.status) : 'accepted') as
          | 'pending'
          | 'accepted'
          | 'declined';
        const d = (r.data || {}) as Record<string, unknown>;
        const { file_data_url: rawUrl, ...rest } = d;
        return {
          ...rest,
          has_file: Boolean(rawUrl),
          id: r.id,
          is_shared: true,
          share_status: shareStatus,
          share_message: matchShare?.message ? String(matchShare.message) : null,
          can_download: matchShare?.can_download ?? 1,
          shares: r.shares || [],
        };
      })
      .sort((a, b) => {
        if (a.share_status === 'pending' && b.share_status !== 'pending') return -1;
        if (a.share_status !== 'pending' && b.share_status === 'pending') return 1;
        return b.id - a.id;
      });
    const pendingCount = shared.filter((s) => s.share_status === 'pending').length;
    res.json({ items: shared, files: shared, pending_count: pendingCount });
  });

  router.get('/private-drafts/share-candidates', async (req: Request, res: Response) => {
    const [allUsers, allStaff] = await Promise.all([
      db.select().from(users),
      db.select().from(teachersStaff),
    ]);
    const candidates = allUsers
      .filter((u) => u.isActive !== 0 && u.id !== req.user!.dbUser.id)
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'))
      .map((u) => {
        const st =
          (u.teacherStaffId ? allStaff.find((t) => t.id === u.teacherStaffId) : undefined) ||
          allStaff.find((t) => t.userId === u.id);
        const uScope = resolveGradeTeacherScope({
          roleCode: u.roleCode,
          username: u.username,
          position: u.position || st?.position || null,
          assignedClassIds: u.assignedClassIds || st?.assignedClassIds || [],
          teacherStaffCategory: st?.category || null,
        });
        return {
          id: u.id,
          full_name: u.fullName,
          username: u.username,
          role_name: mapScopeToRoleLabel(uScope, u.roleName),
        };
      });
    res.json({ users: candidates });
  });

  router.post('/private-drafts/notes', async (req: Request, res: Response) => {
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const data = {
      owner_user_id: req.user!.dbUser.id,
      owner_name: req.user!.dbUser.fullName,
      folder_id: b.folder_id ? Number(b.folder_id) : null,
      title: String(b.title || 'Catatan Kerja Guru'),
      category: String(b.category || 'Administrasi Guru'),
      item_type: 'note',
      file_name: null,
      mime_type: null,
      file_size: 0,
      notes: b.notes ? String(b.notes) : null,
      note_content: b.content ? String(b.content) : b.note_content ? String(b.note_content) : null,
      created_at: now,
      updated_at: now,
    };
    const [ins] = await db.insert(privateDraftFiles).values({ ownerUid: req.user!.uid, data, shares: [], updatedAt: now }).returning();
    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `Menyimpan catatan "${data.title}" (${data.category})`,
    });
    res.json({ ok: true, item: { ...data, id: ins.id } });
  });

  router.post('/private-drafts/files', upload.single('file'), async (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: 'Pilih file dokumen terlebih dahulu.' });
      return;
    }
    const validation = validateTeacherFileUpload(req.file);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const now = getJakartaNowISO();
    const data = {
      owner_user_id: req.user!.dbUser.id,
      owner_name: req.user!.dbUser.fullName,
      folder_id: req.body.folder_id ? Number(req.body.folder_id) : null,
      title: String(req.body.title || req.file.originalname || 'Dokumen Guru'),
      category: String(req.body.category || 'Administrasi Guru'),
      item_type: 'file',
      file_name: req.file.originalname || null,
      file_extension: validation.ext.replace('.', '').toUpperCase(),
      mime_type: req.file.mimetype || null,
      file_size: req.file.size || 0,
      file_data_url: toDataUrl(req.file),
      notes: req.body.notes ? String(req.body.notes) : null,
      created_at: now,
      updated_at: now,
    };
    const [ins] = await db.insert(privateDraftFiles).values({ ownerUid: req.user!.uid, data, shares: [], updatedAt: now }).returning();
    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `Mengunggah file "${data.file_name}" kategori ${data.category}`,
    });
    res.json({ ok: true, item: { ...data, id: ins.id } });
  });

  router.get('/private-drafts/files/:id/content', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const d = existing.data as Record<string, unknown>;
    const isDownload = req.query.download === '1';
    const mappedShares = (existing.shares || []).map((s) => ({
      shared_with_user_id: Number(s.shared_with_user_id || 0),
      can_download: s.can_download !== undefined ? Number(s.can_download) : undefined,
      status: s.status ? String(s.status) : undefined,
    }));
    const allowed = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      {
        ownerUid: existing.ownerUid,
        ownerUserId: Number(d.owner_user_id || 0),
        shares: mappedShares,
      },
      isDownload ? 'download' : 'read',
    );
    if (!allowed) {
      const myPending = mappedShares.find(
        (s) => s.shared_with_user_id === req.user!.dbUser.id && s.status === 'pending',
      );
      res.status(403).json({
        error: myPending
          ? 'Terima file terlebih dahulu sebelum mengunduh berkas ini.'
          : 'Akses ditolak: Anda tidak memiliki izin membuka berkas ini.',
      });
      return;
    }

    if (d.item_type === 'note') {
      res.json({ item: { ...d, id: existing.id } });
      return;
    }
    if (isDownload) {
      await appendActivityLog({
        user: req.user,
        module: 'File Penting Guru',
        action: `Mengunduh file "${String(d.file_name || d.title)}"`,
      });
    }
    sendDataUrlOrBuffer(res, d.file_data_url as string | null, String(d.file_name || 'dokumen'), d.mime_type as string | null, !isDownload);
  });

  router.put('/private-drafts/files/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const prev = existing.data as Record<string, unknown>;
    const allowed = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      { ownerUid: existing.ownerUid, ownerUserId: Number(prev.owner_user_id || 0) },
      'write',
    );
    if (!allowed) {
      res.status(403).json({ error: 'Akses ditolak: Anda tidak dapat mengubah berkas milik guru lain.' });
      return;
    }
    const b = req.body as Record<string, unknown>;
    const now = getJakartaNowISO();
    const updated = {
      ...prev,
      title: b.title !== undefined ? String(b.title) : prev.title,
      category: b.category !== undefined ? String(b.category) : prev.category,
      folder_id: b.folder_id !== undefined ? (b.folder_id ? Number(b.folder_id) : null) : prev.folder_id,
      notes: b.notes !== undefined ? (b.notes ? String(b.notes) : null) : prev.notes,
      note_content: b.content !== undefined ? String(b.content) : b.note_content !== undefined ? String(b.note_content) : prev.note_content,
      updated_at: now,
    };
    await db.update(privateDraftFiles).set({ data: updated, updatedAt: now }).where(eq(privateDraftFiles.id, id));
    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `Memperbarui berkas "${String(updated.title)}"`,
    });
    res.json({ ok: true, item: { ...updated, id } });
  });

  router.delete('/private-drafts/files/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const prev = existing.data as Record<string, unknown>;
    const allowed = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      { ownerUid: existing.ownerUid, ownerUserId: Number(prev.owner_user_id || 0) },
      'write',
    );
    if (!allowed) {
      res.status(403).json({ error: 'Akses ditolak: Anda tidak dapat menghapus berkas milik guru lain.' });
      return;
    }
    await db.delete(privateDraftFiles).where(eq(privateDraftFiles.id, id));
    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `Menghapus berkas "${String(prev.title || prev.file_name || id)}"`,
    });
    res.json({ ok: true });
  });

  router.get('/private-drafts/files/:id/shares', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const allowed = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      {
        ownerUid: existing.ownerUid,
        ownerUserId: Number((existing.data as Record<string, unknown>).owner_user_id || 0),
        shares: (existing.shares || []).map((s) => ({
          shared_with_user_id: Number(s.shared_with_user_id || 0),
          can_download: s.can_download !== undefined ? Number(s.can_download) : undefined,
          status: s.status ? String(s.status) : undefined,
        })),
      },
      'read',
    );
    if (!allowed) {
      res.status(403).json({ error: 'Akses ditolak.' });
      return;
    }
    res.json({ shares: existing.shares || [] });
  });

  router.post('/private-drafts/files/:id/shares', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const existingData = existing.data as Record<string, unknown>;
    const allowed = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      { ownerUid: existing.ownerUid, ownerUserId: Number(existingData.owner_user_id || 0) },
      'write',
    );
    if (!allowed) {
      res.status(403).json({ error: 'Akses ditolak.' });
      return;
    }
    const targetUserId = Number(req.body.shared_with_user_id || req.body.user_id);
    const targetUser = (await db.select().from(users).where(eq(users.id, targetUserId)).limit(1))[0];
    if (!targetUser) {
      res.status(404).json({ error: 'Pengguna tujuan tidak ditemukan.' });
      return;
    }
    const now = getJakartaNowISO();
    const shareMessage = req.body.message ? String(req.body.message).trim() : null;
    const currentShares = existing.shares || [];
    const nextShares = [
      ...currentShares.filter((s) => Number(s.shared_with_user_id) !== targetUserId),
      {
        id: Date.now(),
        shared_with_user_id: targetUser.id,
        full_name: targetUser.fullName,
        username: targetUser.username,
        role_name: targetUser.roleName,
        can_download: req.body.can_download === 0 || req.body.can_download === false ? 0 : 1,
        status: 'pending',
        message: shareMessage,
        created_at: now,
        responded_at: null,
      },
    ];
    await db.update(privateDraftFiles).set({ shares: nextShares, updatedAt: now }).where(eq(privateDraftFiles.id, id));

    const fileTitle = String(existingData.title || existingData.file_name || 'Dokumen');
    await db.insert(notifications).values({
      recipientUserId: targetUser.id,
      senderUserId: req.user!.dbUser.id,
      senderName: req.user!.dbUser.fullName,
      type: 'file_share_request',
      title: 'File Baru Dibagikan ke Anda',
      message: `${req.user!.dbUser.fullName} mengirim file "${fileTitle}" kepada Anda.${shareMessage ? ` Pesan: "${shareMessage}".` : ''} Silakan tinjau untuk menerima atau menolak.`,
      linkModule: 'teacher-files',
      entityId: id,
      isRead: 0,
      createdAt: now,
    });

    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `Mengirim permintaan berbagi file "${fileTitle}" ke ${targetUser.fullName}`,
    });

    res.json({
      ok: true,
      shares: nextShares,
      message: `Permintaan berbagi dikirim ke ${targetUser.fullName} (menunggu persetujuan penerima).`,
    });
  });

  router.post('/private-drafts/files/:id/respond', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const decision = req.body?.decision === 'decline' ? 'declined' : req.body?.decision === 'accept' ? 'accepted' : null;
    if (!decision) {
      res.status(400).json({ error: 'Keputusan harus bernilai "accept" atau "decline".' });
      return;
    }
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const currentShares = (existing.shares || []).map((s) => ({
      ...s,
      shared_with_user_id: Number(s.shared_with_user_id || 0),
    }));
    if (!canRespondToShare(req.user!.dbUser.id, currentShares)) {
      res.status(403).json({ error: 'Anda tidak terdaftar sebagai penerima file ini.' });
      return;
    }

    const now = getJakartaNowISO();
    const nextShares = currentShares.map((s) =>
      s.shared_with_user_id === req.user!.dbUser.id
        ? { ...s, status: decision, responded_at: now }
        : s,
    );
    await db.update(privateDraftFiles).set({ shares: nextShares, updatedAt: now }).where(eq(privateDraftFiles.id, id));

    const existingData = existing.data as Record<string, unknown>;
    const fileTitle = String(existingData.title || existingData.file_name || 'Dokumen');
    const ownerUserId = Number(existingData.owner_user_id || 0);
    if (ownerUserId > 0 && ownerUserId !== req.user!.dbUser.id) {
      await db.insert(notifications).values({
        recipientUserId: ownerUserId,
        senderUserId: req.user!.dbUser.id,
        senderName: req.user!.dbUser.fullName,
        type: 'file_share_response',
        title: decision === 'accepted' ? 'File Dibagikan Diterima' : 'File Dibagikan Ditolak',
        message: `${req.user!.dbUser.fullName} telah ${decision === 'accepted' ? 'menerima' : 'menolak'} file "${fileTitle}" yang Anda bagikan.`,
        linkModule: 'teacher-files',
        entityId: id,
        isRead: 0,
        createdAt: now,
      });
    }

    await appendActivityLog({
      user: req.user,
      module: 'File Penting Guru',
      action: `${decision === 'accepted' ? 'Menerima' : 'Menolak'} file dibagikan "${fileTitle}"`,
    });

    res.json({
      ok: true,
      status: decision,
      message:
        decision === 'accepted'
          ? `File "${fileTitle}" diterima dan kini tersedia di daftar file dibagikan.`
          : `File "${fileTitle}" ditolak.`,
    });
  });

  router.delete('/private-drafts/files/:id/shares/:userId', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const targetUid = Number(req.params.userId);
    const existing = (await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, id)).limit(1))[0];
    if (!existing) {
      res.status(404).json({ error: 'Berkas tidak ditemukan.' });
      return;
    }
    const allowed = canAccessPrivateDraftRecord(
      {
        uid: req.user!.uid,
        userId: req.user!.dbUser.id,
        roleCode: req.user!.dbUser.roleCode,
        permissions: req.user!.dbUser.permissions || [],
      },
      { ownerUid: existing.ownerUid, ownerUserId: Number((existing.data as Record<string, unknown>).owner_user_id || 0) },
      'write',
    );
    if (!allowed) {
      res.status(403).json({ error: 'Akses ditolak.' });
      return;
    }
    const nextShares = (existing.shares || []).filter((s) => Number(s.shared_with_user_id) !== targetUid);
    await db.update(privateDraftFiles).set({ shares: nextShares, updatedAt: getJakartaNowISO() }).where(eq(privateDraftFiles.id, id));
    res.json({ ok: true });
  });

  // --- USERS & ROLES ---
  router.get('/users/roles-permissions', async (_req: Request, res: Response) => {
    const roleRows = await db.select().from(rolesPermissions);
    const roles = (roleRows.length > 0 ? roleRows : DEFAULT_ROLES.map((r, i) => ({ roleId: i + 1, ...r }))).map((r) => ({
      id: r.roleId,
      code: r.code,
      name: r.name,
      description: r.description,
    }));
    const permissions = ALL_PERMISSIONS.map((code, i) => ({
      id: i + 1,
      code,
      name: code,
      module: code.split('.')[0],
    }));
    const rolePermissions = roleRows.flatMap((r) =>
      (r.permissionCodes || []).map((code) => {
        const perm = permissions.find((p) => p.code === code);
        return perm ? { role_id: r.roleId, permission_id: perm.id } : null;
      }).filter((x): x is { role_id: number; permission_id: number } => Boolean(x)),
    );
    res.json({ roles, permissions, rolePermissions });
  });

  router.put('/users/roles/:id/permissions', async (req: Request, res: Response) => {
    const roleId = Number(req.params.id);
    const b = req.body as Record<string, unknown>;
    const permIds = Array.isArray(b.permission_ids) ? b.permission_ids.map(Number) : [];
    const codes = Array.isArray(b.permission_codes)
      ? b.permission_codes.map(String)
      : permIds.map((pid) => ALL_PERMISSIONS[pid - 1]).filter(Boolean);
    await db
      .update(rolesPermissions)
      .set({ permissionCodes: codes, updatedAt: getJakartaNowISO() })
      .where(eq(rolesPermissions.roleId, roleId));
    res.json({ ok: true, message: 'Hak akses peran berhasil diperbarui.' });
  });

  router.get('/users', async (_req: Request, res: Response) => {
    const rows = await db.select().from(users);
    const mapped = rows.map((u) => ({
      id: u.id,
      username: u.username,
      full_name: u.fullName,
      email: u.email,
      nip: u.nip,
      position: u.position,
      role_id: u.roleId,
      role_code: u.roleCode,
      role_name: u.roleName,
      assigned_class_ids: u.assignedClassIds || [],
      assigned_subject_ids: u.assignedSubjectIds || [],
      teacher_staff_id: u.teacherStaffId,
      has_password: Boolean(u.passwordHash),
      is_active: u.isActive,
      last_login_at: u.updatedAt ? u.updatedAt.toISOString().slice(0, 16).replace('T', ' ') : null,
    }));
    res.json({ items: mapped, users: mapped });
  });

  router.post('/users/sync-teachers', async (req: Request, res: Response) => {
    const current = req.user!.dbUser;
    if (current.roleCode !== 'admin' && !current.permissions.includes('users.manage')) {
      res.status(403).json({ error: 'Anda tidak memiliki izin menyinkronkan data guru.' });
      return;
    }
    const synced = await syncAllTeacherUsersToStaff();
    await appendActivityLog({
      user: req.user,
      action: `Menyinkronkan ${synced} akun guru/staf ke Data Guru`,
      module: 'Manajemen Pengguna',
    });
    res.json({ ok: true, synced, message: `${synced} data guru/staf dari Manajemen Pengguna berhasil disinkronkan ke Data Guru.` });
  });

  router.post('/users', async (req: Request, res: Response) => {
    try {
      const current = req.user!.dbUser;
      if (current.roleCode !== 'admin' && !current.permissions.includes('users.manage')) {
        res.status(403).json({ error: 'Anda tidak memiliki izin menambahkan pengguna.' });
        return;
      }
      const b = req.body as Record<string, unknown>;
      const cleanUsername = String(b.username || '').trim();
      const fullName = String(b.full_name || '').trim();
      if (!cleanUsername || !fullName) {
        res.status(400).json({ error: 'Username dan Nama Lengkap wajib diisi.' });
        return;
      }

      const existingUser = await db
        .select()
        .from(users)
        .where(sql`lower(${users.username}) = ${cleanUsername.toLowerCase()}`)
        .limit(1);
      if (existingUser.length > 0) {
        res.status(400).json({ error: `Username "${cleanUsername}" sudah digunakan.` });
        return;
      }

      const cleanEmail = b.email ? String(b.email).trim().toLowerCase() : '';
      if (cleanEmail) {
        const existingEmail = await db
          .select()
          .from(users)
          .where(sql`COALESCE(trim(${users.email}), '') <> '' AND lower(${users.email}) = ${cleanEmail}`)
          .limit(1);
        if (existingEmail.length > 0) {
          res.status(400).json({ error: `Email Google "${cleanEmail}" sudah terdaftar pada akun lain.` });
          return;
        }
      }

      const rawPassword = typeof b.password === 'string' ? b.password : '';
      const passwordHash = rawPassword ? hashPassword(rawPassword) : null;
      if (!passwordHash && !cleanEmail) {
        res.status(400).json({ error: 'Isi minimal Kata Sandi atau Email Akun Google agar pengguna dapat login.' });
        return;
      }

      const roleRows = await db.select().from(rolesPermissions);
      const matchedRole =
        (b.role_id ? roleRows.find((r) => r.roleId === Number(b.role_id)) : undefined) ||
        (b.role_code ? roleRows.find((r) => r.code === String(b.role_code)) : undefined) ||
        roleRows.find((r) => r.code === 'guru_mapel') ||
        roleRows[0];
      const roleCode = matchedRole?.code || String(b.role_code || 'guru_mapel');

      const [ins] = await db
        .insert(users)
        .values({
          uid: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          username: cleanUsername,
          fullName,
          email: cleanEmail,
          passwordHash,
          nip: b.nip ? String(b.nip).trim() : null,
          position: b.position ? String(b.position).trim() : null,
          roleId: matchedRole?.roleId || (roleCode === 'admin' ? 1 : 2),
          roleCode,
          roleName: matchedRole?.name || (roleCode === 'admin' ? 'Administrator' : 'Guru'),
          assignedClassIds: Array.isArray(b.assigned_class_ids) ? b.assigned_class_ids.map(Number) : [],
          assignedSubjectIds: Array.isArray(b.assigned_subject_ids) ? b.assigned_subject_ids.map(Number) : [],
          permissions: matchedRole?.permissionCodes || [...ALL_PERMISSIONS],
          isActive: 1,
        })
        .returning();

      await syncUserToTeacherStaff(ins);
      await flushFirestoreWriteQueue();
      const refreshed = (await findUserById(ins.id)) || ins;
      await appendActivityLog({
        user: req.user,
        action: `Mendaftarkan akun pengguna ${refreshed.fullName} (@${refreshed.username})`,
        module: 'Manajemen Pengguna',
        entity_type: 'user',
        entity_id: refreshed.id,
      });
      res.json({
        ok: true,
        item: mapDbUserToAuthUser(refreshed),
        message: 'Akun pengguna berhasil didaftarkan dan otomatis disinkronkan ke Data Guru.',
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/users/:id', async (req: Request, res: Response) => {
    try {
      const current = req.user!.dbUser;
      if (current.roleCode !== 'admin' && !current.permissions.includes('users.manage')) {
        res.status(403).json({ error: 'Anda tidak memiliki izin mengubah akun pengguna.' });
        return;
      }
      const id = Number(req.params.id);
      const existing = (await db.select().from(users).where(eq(users.id, id)).limit(1))[0];
      if (!existing) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
        return;
      }
      const b = req.body as Record<string, unknown>;
      const roleRows = await db.select().from(rolesPermissions);
      const matchedRole =
        (b.role_id ? roleRows.find((r) => r.roleId === Number(b.role_id)) : undefined) ||
        (b.role_code ? roleRows.find((r) => r.code === String(b.role_code)) : undefined);
      const roleCode = matchedRole?.code || (b.role_code ? String(b.role_code) : existing.roleCode);

      const cleanEmail = b.email !== undefined ? String(b.email || '').trim().toLowerCase() : existing.email;
      if (cleanEmail && cleanEmail !== existing.email.toLowerCase()) {
        const dupEmail = await db
          .select()
          .from(users)
          .where(sql`id <> ${id} AND COALESCE(trim(${users.email}), '') <> '' AND lower(${users.email}) = ${cleanEmail}`)
          .limit(1);
        if (dupEmail.length > 0) {
          res.status(400).json({ error: `Email Google "${cleanEmail}" sudah terdaftar pada akun lain.` });
          return;
        }
      }

      const rawPassword = typeof b.password === 'string' ? b.password : '';
      const nextPasswordHash = rawPassword ? hashPassword(rawPassword) : existing.passwordHash;

      const [upd] = await db
        .update(users)
        .set({
          fullName: b.full_name !== undefined ? String(b.full_name).trim() : existing.fullName,
          email: cleanEmail,
          passwordHash: nextPasswordHash,
          nip: b.nip !== undefined ? (b.nip ? String(b.nip).trim() : null) : existing.nip,
          position: b.position !== undefined ? (b.position ? String(b.position).trim() : null) : existing.position,
          roleId: matchedRole?.roleId || existing.roleId,
          roleCode,
          roleName: matchedRole?.name || existing.roleName,
          assignedClassIds: Array.isArray(b.assigned_class_ids) ? b.assigned_class_ids.map(Number) : existing.assignedClassIds,
          assignedSubjectIds: Array.isArray(b.assigned_subject_ids) ? b.assigned_subject_ids.map(Number) : existing.assignedSubjectIds,
          permissions: matchedRole?.permissionCodes || existing.permissions,
          isActive: b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.isActive,
          updatedAt: new Date(),
        })
        .where(eq(users.id, id))
        .returning();

      await syncUserToTeacherStaff(upd);
      await flushFirestoreWriteQueue();
      const refreshed = (await findUserById(upd.id)) || upd;
      await appendActivityLog({
        user: req.user,
        action: `Memperbarui akun pengguna ${refreshed.fullName} (@${refreshed.username})`,
        module: 'Manajemen Pengguna',
        entity_type: 'user',
        entity_id: refreshed.id,
      });
      res.json({ ok: true, item: mapDbUserToAuthUser(refreshed), message: 'Data pengguna berhasil diperbarui dan disinkronkan ke Data Guru.' });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // --- ACTIVITY LOGS & SEARCH ---
  router.get('/activity-logs', async (req: Request, res: Response) => {
    const limitNum = Math.min(200, Number(req.query.limit || 50));
    const rows = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(limitNum);
    res.json({ items: rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })) });
  });

  router.get('/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').toLowerCase();
    const [stuRows, archRows, inRows, outRows] = await Promise.all([
      db.select().from(students),
      db.select().from(archives),
      db.select().from(incomingLetters),
      db.select().from(outgoingLetters),
    ]);
    const matchedStudents = stuRows
      .filter((s) => s.fullName.toLowerCase().includes(q) || s.nis.includes(q) || (s.nisn || '').includes(q))
      .slice(0, 10)
      .map((s) => ({ id: s.id, nis: s.nis, nisn: s.nisn, full_name: s.fullName, status: s.status, class_name: s.className }));
    const matchedArchives = archRows
      .filter((a) => String((a.data as { title?: string }).title || '').toLowerCase().includes(q))
      .slice(0, 10)
      .map((a) => {
        const d = a.data as Record<string, unknown>;
        return { id: a.id, title: d.title, document_number: d.document_number, document_date: d.document_date, category_name: d.category_name };
      });
    const matchedIn = inRows
      .filter((l) => {
        const d = l.data as Record<string, unknown>;
        return String(d.subject || '').toLowerCase().includes(q) || String(d.letter_number || '').toLowerCase().includes(q);
      })
      .slice(0, 10)
      .map((l) => {
        const d = l.data as Record<string, unknown>;
        return { id: l.id, agenda_number: d.agenda_number, letter_number: d.letter_number, subject: d.subject, origin: d.origin, received_date: d.received_date, status: d.status };
      });
    const matchedOut = outRows
      .filter((l) => {
        const d = l.data as Record<string, unknown>;
        return String(d.subject || '').toLowerCase().includes(q) || String(d.letter_number || '').toLowerCase().includes(q);
      })
      .slice(0, 10)
      .map((l) => {
        const d = l.data as Record<string, unknown>;
        return { id: l.id, letter_number: d.letter_number, letter_type: d.letter_type, subject: d.subject, recipient_name: d.recipient_name, letter_date: d.letter_date, status: d.status };
      });

    res.json({
      archives: matchedArchives,
      incoming_letters: matchedIn,
      outgoing_letters: matchedOut,
      students: matchedStudents,
      total: matchedArchives.length + matchedIn.length + matchedOut.length + matchedStudents.length,
    });
  });

  // --- BACKUPS & RESTORE ---
  router.get('/backups', async (_req: Request, res: Response) => {
    const rows = await db.select().from(backups).orderBy(desc(backups.id));
    res.json({ items: rows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id })) });
  });

  router.post('/backups', async (req: Request, res: Response) => {
    const now = getJakartaNowISO();
    const payload = await exportFullBackupPayload();
    const payloadStr = JSON.stringify(payload);
    const meta = {
      file_name: `backup_sddk04_${now.slice(0, 10)}.json`,
      file_size: payloadStr.length,
      checksum_sha256: `pg-${payloadStr.length}-${payload.manifest.file_count}`,
      backup_type: 'Cloud SQL Snapshot',
      notes: req.body?.notes ? String(req.body.notes) : 'Cadangan database sekolah',
      created_by_name: req.user!.dbUser.fullName,
      created_at: now,
    };
    const [ins] = await db.insert(backups).values({ data: meta, updatedAt: now }).returning();
    res.json({ ok: true, item: { ...meta, id: ins.id }, message: 'Cadangan database berhasil dibuat.' });
  });

  router.get('/backups/:id/download', async (_req: Request, res: Response) => {
    const payload = await exportFullBackupPayload();
    const json = JSON.stringify(payload, null, 2);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="backup_sddk04_${getJakartaDateISO()}.json"`);
    res.send(json);
  });

  router.post('/backups/validate', backupUpload.single('file'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file backup terlebih dahulu.' });
        return;
      }
      const pkg = parseBackupBuffer(req.file.buffer);
      res.json({
        valid: true,
        format: pkg.format,
        manifest: pkg.manifest,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Format file backup tidak valid.' });
    }
  });

  router.post('/backups/restore', backupUpload.single('file'), async (req: Request, res: Response) => {
    try {
      const current = req.user!.dbUser;
      if (current.roleCode !== 'admin' && !current.permissions.includes('backups.manage')) {
        res.status(403).json({ error: 'Anda tidak memiliki izin memulihkan database.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file backup untuk dipulihkan.' });
        return;
      }
      const pkg = parseBackupBuffer(req.file.buffer);
      if (pkg.format === 'cloudsql-json-v3') {
        const stats = await importCloudSqlV3Backup(pkg);
        await appendActivityLog({
          user: req.user,
          action: `Memulihkan database penuh dari backup ZIP/V3 (${stats.studentsImported} siswa, ${stats.usersImported} pengguna, ${stats.teachersSynced} guru tersinkron)`,
          module: 'Backup & Restore',
        });
        const authCtx = firestoreAuthStorage.getStore();
        if (authCtx?.token) {
          await pushAllMemoryTablesToFirestore(authCtx);
        }
        res.json({
          ok: true,
          stats,
          message: `Pemulihan database berhasil (${stats.studentsImported} siswa, ${stats.classesImported} kelas, ${stats.usersImported} pengguna, dan ${stats.teachersSynced} guru/staf disinkronkan).`,
        });
        return;
      }

      if (!pkg.v1State) {
        res.status(400).json({ error: 'Struktur file backup tidak valid.' });
        return;
      }
      await restoreFullBackupState(pkg.v1State as Parameters<typeof restoreFullBackupState>[0]);
      await syncAllTeacherUsersToStaff();
      await appendActivityLog({ user: req.user, action: 'Memulihkan database penuh dari file backup JSON', module: 'Backup & Restore' });
      const authCtx = firestoreAuthStorage.getStore();
      if (authCtx?.token) {
        await pushAllMemoryTablesToFirestore(authCtx);
      }
      res.json({ ok: true, message: 'Pemulihan seluruh database berhasil dan tersimpan permanen.' });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ============================================================================
  // DAFTAR NILAI KURIKULUM MERDEKA (KUMER) & MAPEL BERBASIS PERAN + MAPEL KUSTOM
  // ============================================================================
  async function resolveActorGradeContext(dbUser: {
    id: number;
    roleCode: string;
    username: string;
    position?: string | null;
    assignedClassIds?: number[];
    teacherStaffId?: number | null;
  }): Promise<{ scope: GradeTeacherScope; assignedClassIds: number[] }> {
    const allStaff = await db.select().from(teachersStaff);
    const matchedStaff =
      (dbUser.teacherStaffId ? allStaff.find((t) => t.id === dbUser.teacherStaffId) : undefined) ||
      allStaff.find((t) => t.userId === dbUser.id);
    const effectiveAssignedClassIds =
      Array.isArray(dbUser.assignedClassIds) && dbUser.assignedClassIds.length > 0
        ? dbUser.assignedClassIds
        : matchedStaff?.assignedClassIds || [];
    const scope = resolveGradeTeacherScope({
      roleCode: dbUser.roleCode,
      username: dbUser.username,
      position: dbUser.position || matchedStaff?.position || null,
      assignedClassIds: effectiveAssignedClassIds,
      teacherStaffCategory: matchedStaff?.category || null,
    });
    return { scope, assignedClassIds: effectiveAssignedClassIds };
  }

  async function resolveActorTeacherScope(dbUser: {
    id: number;
    roleCode: string;
    username: string;
    position?: string | null;
    assignedClassIds?: number[];
    teacherStaffId?: number | null;
  }): Promise<GradeTeacherScope> {
    const ctx = await resolveActorGradeContext(dbUser);
    return ctx.scope;
  }

  async function buildAuthUserPayload(dbUser: Parameters<typeof mapDbUserToAuthUser>[0]) {
    const mapped = mapDbUserToAuthUser(dbUser);
    const ctx = await resolveActorGradeContext(dbUser);
    return {
      ...mapped,
      assignedClassIds: ctx.assignedClassIds.length > 0 ? ctx.assignedClassIds : mapped.assignedClassIds,
      grade_teacher_scope: ctx.scope,
      can_access_kumer_grades: canAccessKumerGrades(ctx.scope),
    };
  }

  async function assertKumerClassAccess(params: {
    scope: GradeTeacherScope;
    assignedClassIds: number[];
    requestedClassId: number;
  }): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    if (!canAccessKumerGrades(params.scope)) {
      return {
        ok: false,
        status: 403,
        error: 'Fitur Daftar Nilai Kurikulum Merdeka hanya dapat diakses oleh Guru Wali Kelas dan Guru Mata Pelajaran.',
      };
    }
    const clsRows = await db.select().from(classes);
    const activeCls = clsRows.filter((c) => c.isArchived !== 1);
    const allowedCls = filterClassesForGradeScope({
      classes: activeCls,
      scope: params.scope,
      assignedClassIds: params.assignedClassIds,
    });
    if (allowedCls.length === 0) {
      return {
        ok: false,
        status: 403,
        error: 'Akun Anda belum memiliki kelas ampu untuk Daftar Nilai Kurikulum Merdeka.',
      };
    }
    if (!allowedCls.some((c) => c.id === params.requestedClassId)) {
      return {
        ok: false,
        status: 403,
        error: 'Anda hanya dapat membuka dan mengisi Daftar Nilai Kurikulum Merdeka untuk kelas yang Anda ampu.',
      };
    }
    return { ok: true };
  }

  function isAdminCollectorActor(dbUser: {
    roleCode: string;
    username: string;
    permissions?: string[];
    assignedClassIds?: number[];
  }): boolean {
    if (dbUser.roleCode === 'admin') return true;
    const perms = dbUser.permissions || [];
    if (perms.includes('users.manage')) return true;
    const isHomeroomQuirk = /^kelas/i.test(dbUser.username || '') && (dbUser.assignedClassIds || []).length > 0;
    if (isHomeroomQuirk) return false;
    if (dbUser.roleCode === 'staf' && perms.includes('archives.manage')) return true;
    if (dbUser.roleCode === 'kepala_sekolah') return true;
    return false;
  }

  router.get('/grades/options', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const [gradeCtx, ayRows, clsRows, subjRows, studentRows] = await Promise.all([
        resolveActorGradeContext(actor),
        db.select().from(academicYears),
        db.select().from(classes),
        db.select().from(subjects),
        db.select().from(students),
      ]);
      const teacherScope = gradeCtx.scope;
      if (!canAccessKumerGrades(teacherScope)) {
        res.status(403).json({
          error: 'Fitur Daftar Nilai Kurikulum Merdeka hanya dapat diakses oleh Guru Wali Kelas dan Guru Mata Pelajaran.',
        });
        return;
      }

      const activeStudentCountByClass = new Map<number, number>();
      for (const s of studentRows) {
        if (!s.classId || (s.status && s.status.trim().toLowerCase() !== 'aktif')) continue;
        activeStudentCountByClass.set(s.classId, (activeStudentCountByClass.get(s.classId) || 0) + 1);
      }

      const activeClasses = clsRows
        .filter((c) => c.isArchived !== 1)
        .sort((a, b) => a.gradeLevel - b.gradeLevel || a.name.localeCompare(b.name, 'id', { numeric: true }))
        .map((c) => ({
          ...mapClassRow(c),
          student_count: activeStudentCountByClass.get(c.id) ?? 0,
        }));

      const allowedClasses = filterClassesForGradeScope({
        classes: activeClasses,
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
      });

      const subjectsList = getSubjectsForGradeScope({
        scope: teacherScope,
        userId: actor.id,
        customSubjects: subjRows,
      });

      const assignedIds = gradeCtx.assignedClassIds;
      const defaultClassId =
        allowedClasses.find((c) => assignedIds.includes(c.id))?.id || allowedClasses[0]?.id || 0;

      res.json({
        teacher_scope: teacherScope,
        assigned_class_ids: assignedIds,
        default_class_id: defaultClassId,
        academic_years: ayRows.map(mapAcademicYearRow),
        classes: allowedClasses,
        subjects: subjectsList,
        kumer_columns: KUMER_SCORE_COLUMNS,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/grades/subjects', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const normalized = normalizeCustomSubjectInput({
        name: String(req.body?.name || ''),
        code: req.body?.code ? String(req.body.code) : undefined,
      });
      if (!normalized.valid) {
        res.status(400).json({ error: normalized.error });
        return;
      }
      const [teacherScope, subjRows] = await Promise.all([
        resolveActorTeacherScope(actor),
        db.select().from(subjects),
      ]);
      if (!canAccessKumerGrades(teacherScope)) {
        res.status(403).json({
          error: 'Fitur Daftar Nilai Kurikulum Merdeka hanya dapat diakses oleh Guru Wali Kelas dan Guru Mata Pelajaran.',
        });
        return;
      }
      const visible = getSubjectsForGradeScope({
        scope: teacherScope,
        userId: actor.id,
        customSubjects: subjRows,
      });
      const dup = visible.find(
        (s) =>
          s.code.toUpperCase() === normalized.code.toUpperCase() ||
          s.name.trim().toLowerCase() === normalized.name.trim().toLowerCase(),
      );
      if (dup) {
        res.status(400).json({
          error: `Mata pelajaran "${normalized.name}" atau kode "${normalized.code}" sudah tersedia pada daftar Anda.`,
        });
        return;
      }

      const now = getJakartaNowISO();
      const [ins] = await db
        .insert(subjects)
        .values({
          code: normalized.code,
          name: normalized.name,
          category: 'Kustom Guru',
          roleScope: 'custom',
          ownerUserId: actor.id,
          isActive: 1,
          updatedAt: now,
        })
        .returning();

      await appendActivityLog({
        user: req.user,
        module: 'Daftar Nilai Kumer',
        action: `Menambahkan mata pelajaran sendiri: ${ins.name} (${ins.code})`,
      });

      res.status(201).json({
        ok: true,
        subject: {
          id: ins.id,
          code: ins.code,
          name: ins.name,
          roleScope: 'custom',
          isCustom: true,
          ownerUserId: ins.ownerUserId,
        },
        message: `Mata pelajaran "${ins.name}" berhasil ditambahkan.`,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete('/grades/subjects/:id', async (req: Request, res: Response) => {
    try {
      const actorScope = await resolveActorTeacherScope(req.user!.dbUser);
      if (!canAccessKumerGrades(actorScope)) {
        res.status(403).json({
          error: 'Fitur Daftar Nilai Kurikulum Merdeka hanya dapat diakses oleh Guru Wali Kelas dan Guru Mata Pelajaran.',
        });
        return;
      }
      const id = Number(req.params.id);
      const existing = (await db.select().from(subjects).where(eq(subjects.id, id)).limit(1))[0];
      if (!existing) {
        res.status(404).json({ error: 'Mata pelajaran tidak ditemukan.' });
        return;
      }
      const isAdmin = isAdminCollectorActor(req.user!.dbUser);
      if (existing.roleScope !== 'custom' && !isAdmin) {
        res.status(403).json({ error: 'Mata pelajaran bawaan hanya dapat dihapus oleh Administrator.' });
        return;
      }
      if (existing.ownerUserId && existing.ownerUserId !== req.user!.dbUser.id && !isAdmin) {
        res.status(403).json({ error: 'Anda hanya dapat menghapus mata pelajaran yang Anda buat sendiri.' });
        return;
      }
      await db.delete(subjects).where(eq(subjects.id, id));
      res.json({ ok: true, message: `Mata pelajaran "${existing.name}" berhasil dihapus.` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  async function resolveOrCreateKumerSheet(params: {
    ayId: number;
    semester: 'Ganjil' | 'Genap';
    classId: number;
    subjectKey: string;
    subjectName: string;
    actorUser: {
      id: number;
      fullName: string;
      nip: string | null;
    };
    teacherScope: GradeTeacherScope;
  }) {
    const [allSheets, clsRows, ayRows, stuRows] = await Promise.all([
      db.select().from(kumerGradeSheets),
      db.select().from(classes),
      db.select().from(academicYears),
      db.select().from(students),
    ]);

    const cls = clsRows.find((c) => c.id === params.classId) || clsRows[0];
    const ay = ayRows.find((a) => a.id === params.ayId) || ayRows.find((a) => a.isActive === 1) || ayRows[0];
    const cleanKey = (params.subjectKey || 'MAPEL').trim().toUpperCase();
    const cleanSubjectName = (params.subjectName || cleanKey).trim();

    let row = allSheets.find(
      (s) =>
        s.academicYearId === (ay?.id || params.ayId) &&
        s.semester === params.semester &&
        s.classId === (cls?.id || params.classId) &&
        s.subjectKey.toUpperCase() === cleanKey,
    );

    const now = getJakartaNowISO();
    if (!row) {
      let defaultTeacherName = '';
      let defaultTeacherNip = '';
      let defaultRoleLabel = 'Wali Kelas';

      if (params.teacherScope === 'guru_mapel') {
        defaultTeacherName = params.actorUser.fullName;
        defaultTeacherNip = params.actorUser.nip || '';
        defaultRoleLabel = 'Guru Mata Pelajaran';
      } else if (cls?.homeroomTeacher && !/^wali kelas\s+/i.test(cls.homeroomTeacher.trim())) {
        defaultTeacherName = cls.homeroomTeacher.trim();
        defaultTeacherNip = cls.homeroomNip || '';
        defaultRoleLabel = 'Wali Kelas';
      } else if (params.teacherScope === 'guru_kelas') {
        defaultTeacherName = params.actorUser.fullName;
        defaultTeacherNip = params.actorUser.nip || '';
        defaultRoleLabel = 'Wali Kelas';
      }

      [row] = await db
        .insert(kumerGradeSheets)
        .values({
          academicYearId: ay?.id || params.ayId,
          semester: params.semester,
          classId: cls?.id || params.classId,
          subjectKey: cleanKey,
          subjectName: cleanSubjectName,
          teacherUserId: params.actorUser.id,
          teacherName: defaultTeacherName,
          teacherNip: defaultTeacherNip,
          teacherRoleLabel: defaultRoleLabel,
          data: {
            document_date: '',
            notes: '',
            entries: {},
          },
          updatedAt: now,
        })
        .returning();
    } else if (cleanSubjectName && row.subjectName !== cleanSubjectName) {
      [row] = await db
        .update(kumerGradeSheets)
        .set({ subjectName: cleanSubjectName, updatedAt: now })
        .where(eq(kumerGradeSheets.id, row.id))
        .returning();
    }

    const clsStudents = stuRows
      .filter((s) => s.classId === (cls?.id || params.classId) && s.status.toLowerCase() === 'aktif')
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'));

    const d = (row.data || {}) as Record<string, unknown>;
    const rawEntries = (d.entries && typeof d.entries === 'object' ? d.entries : {}) as Record<string, unknown>;

    return {
      row,
      rawData: d,
      sheet: {
        id: row.id,
        academic_year_id: row.academicYearId,
        academic_year_name: ay?.name || '2026/2027',
        semester: (row.semester === 'Genap' ? 'Genap' : 'Ganjil') as 'Ganjil' | 'Genap',
        class_id: row.classId,
        class_name: cls?.name || '-',
        roman_class_name: formatKumerRomanClassName(cls?.name || '-'),
        subject_key: row.subjectKey,
        subject_name: row.subjectName,
        teacher_user_id: row.teacherUserId ?? null,
        teacher_name: row.teacherName || '',
        teacher_nip: row.teacherNip || '',
        teacher_role_label: row.teacherRoleLabel || 'Wali Kelas',
        document_date: String(d.document_date || ''),
        notes: String(d.notes || ''),
        updated_at: row.updatedAt,
      },
      entries: clsStudents.map((st) => ({
        student_id: st.id,
        nis: st.nis,
        nisn: st.nisn,
        full_name: st.fullName,
        gender: st.gender,
        scores: sanitizeKumerScoreMap(rawEntries[String(st.id)]),
      })),
    };
  }

  router.get('/grades/sheet', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const gradeCtx = await resolveActorGradeContext(actor);
      const teacherScope = gradeCtx.scope;
      const ayId = Number(req.query.academic_year_id || 1);
      const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(req.query.class_id || 0);
      const accessCheck = await assertKumerClassAccess({
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
        requestedClassId: classId,
      });
      if (!accessCheck.ok) {
        res.status(accessCheck.status).json({ error: accessCheck.error });
        return;
      }
      const subjectKey = String(req.query.subject_key || 'PAI');
      const subjectName = String(req.query.subject_name || 'Pendidikan Agama Islam');
      const resolved = await resolveOrCreateKumerSheet({
        ayId,
        semester,
        classId,
        subjectKey,
        subjectName,
        actorUser: actor,
        teacherScope,
      });
      res.json({ sheet: resolved.sheet, entries: resolved.entries });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put('/grades/sheet/meta', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const gradeCtx = await resolveActorGradeContext(actor);
      const teacherScope = gradeCtx.scope;
      const b = req.body as Record<string, unknown>;
      const ayId = Number(b.academic_year_id || 1);
      const semester = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(b.class_id || 0);
      const accessCheck = await assertKumerClassAccess({
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
        requestedClassId: classId,
      });
      if (!accessCheck.ok) {
        res.status(accessCheck.status).json({ error: accessCheck.error });
        return;
      }
      const subjectKey = String(b.subject_key || 'PAI');
      const subjectName = String(b.subject_name || subjectKey);
      const resolved = await resolveOrCreateKumerSheet({
        ayId,
        semester,
        classId,
        subjectKey,
        subjectName,
        actorUser: actor,
        teacherScope,
      });
      const now = getJakartaNowISO();
      const nextData = {
        ...resolved.rawData,
        document_date: b.document_date !== undefined ? String(b.document_date) : resolved.rawData.document_date || '',
        notes: b.notes !== undefined ? String(b.notes) : resolved.rawData.notes || '',
      };
      await db
        .update(kumerGradeSheets)
        .set({
          teacherName: b.teacher_name !== undefined ? String(b.teacher_name) : resolved.row.teacherName,
          teacherNip: b.teacher_nip !== undefined ? String(b.teacher_nip) : resolved.row.teacherNip,
          teacherRoleLabel: b.teacher_role_label !== undefined ? String(b.teacher_role_label) : resolved.row.teacherRoleLabel,
          data: nextData,
          updatedAt: now,
        })
        .where(eq(kumerGradeSheets.id, resolved.row.id));

      const refreshed = await resolveOrCreateKumerSheet({
        ayId,
        semester,
        classId,
        subjectKey,
        subjectName,
        actorUser: actor,
        teacherScope,
      });
      res.json({ ok: true, sheet: refreshed.sheet, entries: refreshed.entries, message: 'Identitas format nilai berhasil disimpan.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put('/grades/entries', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const gradeCtx = await resolveActorGradeContext(actor);
      const teacherScope = gradeCtx.scope;
      const b = req.body as Record<string, unknown>;
      const ayId = Number(b.academic_year_id || 1);
      const semester = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(b.class_id || 0);
      const accessCheck = await assertKumerClassAccess({
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
        requestedClassId: classId,
      });
      if (!accessCheck.ok) {
        res.status(accessCheck.status).json({ error: accessCheck.error });
        return;
      }
      const subjectKey = String(b.subject_key || 'PAI');
      const subjectName = String(b.subject_name || subjectKey);
      const resolved = await resolveOrCreateKumerSheet({
        ayId,
        semester,
        classId,
        subjectKey,
        subjectName,
        actorUser: actor,
        teacherScope,
      });
      const entriesMap: Record<string, KumerScoreMap> = {
        ...((resolved.rawData.entries as Record<string, KumerScoreMap>) || {}),
      };
      if (Array.isArray(b.entries)) {
        for (const item of b.entries as Array<Record<string, unknown>>) {
          const sid = Number(item.student_id);
          if (!Number.isFinite(sid) || sid <= 0) continue;
          entriesMap[String(sid)] = sanitizeKumerScoreMap(item.scores);
        }
      }
      const now = getJakartaNowISO();
      await db
        .update(kumerGradeSheets)
        .set({
          data: {
            ...resolved.rawData,
            entries: entriesMap,
          },
          updatedAt: now,
        })
        .where(eq(kumerGradeSheets.id, resolved.row.id));

      await appendActivityLog({
        user: req.user,
        module: 'Daftar Nilai Kumer',
        action: `Menyimpan nilai ${resolved.sheet.subject_name} kelas ${resolved.sheet.class_name}`,
      });

      res.json({ ok: true, message: 'Daftar nilai Kurikulum Merdeka berhasil disimpan.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/grades/export-pdf', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const gradeCtx = await resolveActorGradeContext(actor);
      const teacherScope = gradeCtx.scope;
      const ayId = Number(req.query.academic_year_id || 1);
      const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(req.query.class_id || 0);
      const accessCheck = await assertKumerClassAccess({
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
        requestedClassId: classId,
      });
      if (!accessCheck.ok) {
        res.status(accessCheck.status).json({ error: accessCheck.error });
        return;
      }
      const subjectKey = String(req.query.subject_key || 'PAI');
      const subjectName = String(req.query.subject_name || subjectKey);
      const paperSize = normalizeKumerPaperSize(req.query.paper_size as string);
      const [resolved, settings] = await Promise.all([
        resolveOrCreateKumerSheet({
          ayId,
          semester,
          classId,
          subjectKey,
          subjectName,
          actorUser: actor,
          teacherScope,
        }),
        getSettingsMap(),
      ]);

      const buf = await generateKumerGradePdf(
        {
          academicYearName: resolved.sheet.academic_year_name,
          semester: resolved.sheet.semester,
          className: resolved.sheet.class_name,
          subjectName: resolved.sheet.subject_name,
          teacherName: resolved.sheet.teacher_name,
          teacherNip: resolved.sheet.teacher_nip,
          teacherRoleLabel: resolved.sheet.teacher_role_label,
          documentDate: resolved.sheet.document_date || undefined,
          paperSize,
          rows: resolved.entries,
        },
        settings,
      );
      const inline = req.query.inline === '1';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="Daftar_Nilai_Kumer_${resolved.sheet.subject_key}_${resolved.sheet.class_name}_Portrait_${paperSize}.pdf"`,
      );
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/grades/export-excel', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const gradeCtx = await resolveActorGradeContext(actor);
      const teacherScope = gradeCtx.scope;
      const ayId = Number(req.query.academic_year_id || 1);
      const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(req.query.class_id || 0);
      const accessCheck = await assertKumerClassAccess({
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
        requestedClassId: classId,
      });
      if (!accessCheck.ok) {
        res.status(accessCheck.status).json({ error: accessCheck.error });
        return;
      }
      const subjectKey = String(req.query.subject_key || 'PAI');
      const subjectName = String(req.query.subject_name || subjectKey);
      const paperSize = normalizeKumerPaperSize(req.query.paper_size as string);
      const [resolved, settings] = await Promise.all([
        resolveOrCreateKumerSheet({
          ayId,
          semester,
          classId,
          subjectKey,
          subjectName,
          actorUser: actor,
          teacherScope,
        }),
        getSettingsMap(),
      ]);

      const buf = await buildKumerGradeExcelBuffer({
        academicYearName: resolved.sheet.academic_year_name,
        semester: resolved.sheet.semester,
        className: resolved.sheet.class_name,
        subjectName: resolved.sheet.subject_name,
        teacherName: resolved.sheet.teacher_name,
        teacherNip: resolved.sheet.teacher_nip,
        teacherRoleLabel: resolved.sheet.teacher_role_label,
        documentDate: resolved.sheet.document_date || undefined,
        paperSize,
        rows: resolved.entries,
        settings,
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="Daftar_Nilai_Kumer_${resolved.sheet.subject_key}_${resolved.sheet.class_name}_Portrait_${paperSize}.xlsx"`,
      );
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/grades/import-excel', upload.single('file'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file Excel Daftar Nilai Kumer (.xlsx).' });
        return;
      }
      const actor = req.user!.dbUser;
      const gradeCtx = await resolveActorGradeContext(actor);
      const teacherScope = gradeCtx.scope;
      const ayId = Number(req.body.academic_year_id || 1);
      const semester = req.body.semester === 'Genap' ? 'Genap' : 'Ganjil';
      const classId = Number(req.body.class_id || 0);
      const accessCheck = await assertKumerClassAccess({
        scope: teacherScope,
        assignedClassIds: gradeCtx.assignedClassIds,
        requestedClassId: classId,
      });
      if (!accessCheck.ok) {
        res.status(accessCheck.status).json({ error: accessCheck.error });
        return;
      }
      const subjectKey = String(req.body.subject_key || 'PAI');
      const subjectName = String(req.body.subject_name || subjectKey);
      const resolved = await resolveOrCreateKumerSheet({
        ayId,
        semester,
        classId,
        subjectKey,
        subjectName,
        actorUser: actor,
        teacherScope,
      });

      const parsed = await parseKumerImportExcel(req.file.buffer);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error || 'Format Excel tidak valid.' });
        return;
      }

      const entriesMap: Record<string, KumerScoreMap> = {
        ...((resolved.rawData.entries as Record<string, KumerScoreMap>) || {}),
      };
      const skipped: string[] = [];
      let matched = 0;
      for (const r of parsed.rows) {
        const stu = resolved.entries.find(
          (st) => (r.nis && st.nis === r.nis) || (r.full_name && st.full_name.toLowerCase() === r.full_name.toLowerCase()),
        );
        if (!stu) {
          skipped.push(`Baris ${r.rowNumber}: ${r.full_name || r.nis}`);
          continue;
        }
        entriesMap[String(stu.student_id)] = {
          ...(entriesMap[String(stu.student_id)] || {}),
          ...r.scores,
        };
        matched++;
      }

      const now = getJakartaNowISO();
      await db
        .update(kumerGradeSheets)
        .set({
          data: {
            ...resolved.rawData,
            entries: entriesMap,
          },
          updatedAt: now,
        })
        .where(eq(kumerGradeSheets.id, resolved.row.id));

      res.json({
        ok: true,
        matched,
        skipped_rows: skipped,
        message: `${matched} baris nilai siswa berhasil diimpor.`,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ============================================================================
  // NOTIFIKASI PENGGUNA (CONSENT BERBAGI FILE & PENGUMPULAN FILE)
  // ============================================================================
  router.get('/notifications', async (req: Request, res: Response) => {
    try {
      const myId = req.user!.dbUser.id;
      const rows = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientUserId, myId))
        .orderBy(desc(notifications.id))
        .limit(40);
      const items = rows.map((n) => ({
        id: n.id,
        recipient_user_id: n.recipientUserId,
        sender_user_id: n.senderUserId,
        sender_name: n.senderName,
        type: n.type,
        title: n.title,
        message: n.message,
        link_module: n.linkModule,
        entity_id: n.entityId,
        is_read: n.isRead,
        created_at: n.createdAt,
      }));
      const unreadCount = items.filter((i) => i.is_read === 0).length;
      res.json({ items, unread_count: unreadCount });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/notifications/:id/read', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = (await db.select().from(notifications).where(eq(notifications.id, id)).limit(1))[0];
      if (!existing || existing.recipientUserId !== req.user!.dbUser.id) {
        res.status(404).json({ error: 'Notifikasi tidak ditemukan.' });
        return;
      }
      await db.update(notifications).set({ isRead: 1 }).where(eq(notifications.id, id));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/notifications/read-all', async (req: Request, res: Response) => {
    try {
      await db
        .update(notifications)
        .set({ isRead: 1 })
        .where(eq(notifications.recipientUserId, req.user!.dbUser.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ============================================================================
  // PENGUMPULAN FILE KE ADMIN / ADMINISTRATOR
  // ============================================================================
  function mapScopeToRoleLabel(scope: GradeTeacherScope, roleName: string): string {
    if (scope === 'admin') return 'Administrator';
    if (scope === 'kepala_sekolah') return 'Kepala Sekolah';
    if (scope === 'guru_kelas') return 'Guru Wali Kelas';
    if (scope === 'guru_mapel') return 'Guru Mata Pelajaran';
    return roleName || 'Staf Administrasi';
  }

  function requestMatchesTeacherScope(
    reqRow: typeof fileCollectionRequests.$inferSelect,
    userId: number,
    scope: GradeTeacherScope,
  ): boolean {
    if (reqRow.targetAudience === 'all') return true;
    if (reqRow.targetAudience === 'selected') {
      return Array.isArray(reqRow.targetUserIds) && reqRow.targetUserIds.includes(userId);
    }
    return reqRow.targetAudience === scope;
  }

  router.get('/file-collections/meta', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const isCollector = isAdminCollectorActor(actor);
      const scope = await resolveActorTeacherScope(actor);
      const [allUsers, allStaff] = await Promise.all([
        db.select().from(users),
        db.select().from(teachersStaff),
      ]);

      const userDirectory = allUsers
        .filter((u) => u.isActive !== 0)
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'))
        .map((u) => {
          const st =
            (u.teacherStaffId ? allStaff.find((t) => t.id === u.teacherStaffId) : undefined) ||
            allStaff.find((t) => t.userId === u.id);
          const uScope = resolveGradeTeacherScope({
            roleCode: u.roleCode,
            username: u.username,
            position: u.position || st?.position || null,
            assignedClassIds: u.assignedClassIds || st?.assignedClassIds || [],
            teacherStaffCategory: st?.category || null,
          });
          return {
            id: u.id,
            full_name: u.fullName,
            username: u.username,
            role_label: mapScopeToRoleLabel(uScope, u.roleName),
            scope: uScope,
          };
        });

      res.json({
        is_admin_collector: isCollector,
        my_scope: scope,
        my_role_label: mapScopeToRoleLabel(scope, actor.roleName),
        categories: [...TEACHER_IMPORTANT_FILE_CATEGORIES],
        users: userDirectory,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/file-collections/requests', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const isCollector = isAdminCollectorActor(actor);
      const scope = await resolveActorTeacherScope(actor);
      const [reqRows, subRows] = await Promise.all([
        db.select().from(fileCollectionRequests).orderBy(desc(fileCollectionRequests.id)),
        db.select().from(fileCollectionSubmissions),
      ]);

      const filtered = reqRows.filter((r) => isCollector || requestMatchesTeacherScope(r, actor.id, scope));
      const items = filtered.map((r) => ({
        id: r.id,
        created_by_user_id: r.createdByUserId,
        created_by_name: r.createdByName,
        title: r.title,
        description: r.description,
        category: r.category,
        target_audience: r.targetAudience,
        target_user_ids: r.targetUserIds || [],
        due_date: r.dueDate,
        status: r.status,
        submission_count: subRows.filter((s) => s.requestId === r.id).length,
        my_submission_count: subRows.filter((s) => s.requestId === r.id && s.senderUserId === actor.id).length,
        created_at: r.createdAt,
        updated_at: r.updatedAt,
      }));
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/file-collections/requests', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      if (!isAdminCollectorActor(actor)) {
        res.status(403).json({ error: 'Hanya Admin / Administrator yang dapat membuat permintaan pengumpulan file.' });
        return;
      }
      const b = req.body as Record<string, unknown>;
      const title = String(b.title || '').trim();
      if (!title) {
        res.status(400).json({ error: 'Judul permintaan pengumpulan file wajib diisi.' });
        return;
      }
      const targetAudience = ['all', 'guru_kelas', 'guru_mapel', 'staf', 'selected'].includes(String(b.target_audience || 'all'))
        ? String(b.target_audience || 'all')
        : 'all';
      const targetUserIds = Array.isArray(b.target_user_ids) ? b.target_user_ids.map(Number).filter(Number.isFinite) : [];
      const now = getJakartaNowISO();

      const [ins] = await db
        .insert(fileCollectionRequests)
        .values({
          createdByUserId: actor.id,
          createdByName: actor.fullName,
          title,
          description: b.description ? String(b.description).trim() : null,
          category: String(b.category || 'Administrasi Guru'),
          targetAudience,
          targetUserIds,
          dueDate: b.due_date ? String(b.due_date).trim() : null,
          status: 'open',
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Notify targeted active users
      const [allUsers, allStaff] = await Promise.all([
        db.select().from(users),
        db.select().from(teachersStaff),
      ]);

      await db.transaction(async (tx) => {
        for (const u of allUsers) {
          if (u.isActive === 0 || u.id === actor.id) continue;
          const st =
            (u.teacherStaffId ? allStaff.find((t) => t.id === u.teacherStaffId) : undefined) ||
            allStaff.find((t) => t.userId === u.id);
          const uScope = resolveGradeTeacherScope({
            roleCode: u.roleCode,
            username: u.username,
            position: u.position || st?.position || null,
            assignedClassIds: u.assignedClassIds || st?.assignedClassIds || [],
            teacherStaffCategory: st?.category || null,
          });
          if (!requestMatchesTeacherScope(ins, u.id, uScope)) continue;
          await tx.insert(notifications).values({
            recipientUserId: u.id,
            senderUserId: actor.id,
            senderName: actor.fullName,
            type: 'file_collection_request',
            title: 'Permintaan Pengumpulan File dari Admin',
            message: `${actor.fullName} meminta pengumpulan file "${ins.title}"${ins.dueDate ? ` (batas waktu ${ins.dueDate})` : ''}.`,
            linkModule: 'file-collections',
            entityId: ins.id,
            isRead: 0,
            createdAt: now,
          });
        }
      });

      await appendActivityLog({
        user: req.user,
        module: 'Pengumpulan File',
        action: `Membuat permintaan pengumpulan file "${ins.title}"`,
      });

      res.status(201).json({
        ok: true,
        item: {
          id: ins.id,
          created_by_user_id: ins.createdByUserId,
          created_by_name: ins.createdByName,
          title: ins.title,
          description: ins.description,
          category: ins.category,
          target_audience: ins.targetAudience,
          target_user_ids: ins.targetUserIds,
          due_date: ins.dueDate,
          status: ins.status,
          submission_count: 0,
          my_submission_count: 0,
          created_at: ins.createdAt,
          updated_at: ins.updatedAt,
        },
        message: 'Permintaan pengumpulan file dibuat dan notifikasi dikirim ke guru terkait.',
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put('/file-collections/requests/:id', async (req: Request, res: Response) => {
    try {
      if (!isAdminCollectorActor(req.user!.dbUser)) {
        res.status(403).json({ error: 'Akses ditolak.' });
        return;
      }
      const id = Number(req.params.id);
      const existing = (await db.select().from(fileCollectionRequests).where(eq(fileCollectionRequests.id, id)).limit(1))[0];
      if (!existing) {
        res.status(404).json({ error: 'Permintaan pengumpulan tidak ditemukan.' });
        return;
      }
      const b = req.body as Record<string, unknown>;
      const now = getJakartaNowISO();
      const [upd] = await db
        .update(fileCollectionRequests)
        .set({
          title: b.title !== undefined ? String(b.title).trim() : existing.title,
          description: b.description !== undefined ? (b.description ? String(b.description) : null) : existing.description,
          category: b.category !== undefined ? String(b.category) : existing.category,
          dueDate: b.due_date !== undefined ? (b.due_date ? String(b.due_date) : null) : existing.dueDate,
          status: b.status === 'closed' || b.status === 'open' ? String(b.status) : existing.status,
          updatedAt: now,
        })
        .where(eq(fileCollectionRequests.id, id))
        .returning();
      res.json({ ok: true, item: upd, message: 'Permintaan pengumpulan file diperbarui.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete('/file-collections/requests/:id', async (req: Request, res: Response) => {
    try {
      if (!isAdminCollectorActor(req.user!.dbUser)) {
        res.status(403).json({ error: 'Akses ditolak.' });
        return;
      }
      const id = Number(req.params.id);
      await db.update(fileCollectionSubmissions).set({ requestId: null }).where(eq(fileCollectionSubmissions.requestId, id));
      await db.delete(fileCollectionRequests).where(eq(fileCollectionRequests.id, id));
      res.json({ ok: true, message: 'Permintaan pengumpulan dihapus.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/file-collections/submissions', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const isCollector = isAdminCollectorActor(actor);
      const [subRows, reqRows] = await Promise.all([
        db.select().from(fileCollectionSubmissions).orderBy(desc(fileCollectionSubmissions.id)),
        db.select().from(fileCollectionRequests),
      ]);
      const reqMap = new Map(reqRows.map((r) => [r.id, r.title]));

      const requestIdFilter = req.query.request_id ? Number(req.query.request_id) : null;
      const senderFilter = req.query.sender_user_id ? Number(req.query.sender_user_id) : null;
      const statusFilter = String(req.query.review_status || '').trim();
      const q = String(req.query.q || '').trim().toLowerCase();

      const items = subRows
        .filter((s) => {
          if (!isCollector && s.senderUserId !== actor.id) return false;
          if (requestIdFilter && s.requestId !== requestIdFilter) return false;
          if (senderFilter && s.senderUserId !== senderFilter) return false;
          if (statusFilter && s.reviewStatus !== statusFilter) return false;
          if (q) {
            const hay = [s.title, s.fileName, s.senderName, s.senderRoleLabel, s.category, s.notes || '']
              .join(' ')
              .toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .map((s) => ({
          id: s.id,
          request_id: s.requestId,
          request_title: s.requestId ? reqMap.get(s.requestId) || null : null,
          sender_user_id: s.senderUserId,
          sender_name: s.senderName,
          sender_role_label: s.senderRoleLabel,
          source_private_file_id: s.sourcePrivateFileId,
          title: s.title,
          category: s.category,
          file_name: s.fileName,
          mime_type: s.mimeType,
          file_size: s.fileSize,
          notes: s.notes,
          review_status: s.reviewStatus,
          admin_note: s.adminNote,
          archived_id: s.archivedId,
          created_at: s.createdAt,
          updated_at: s.updatedAt,
        }));

      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/file-collections/submissions', upload.single('file'), async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      const scope = await resolveActorTeacherScope(actor);
      const roleLabel = mapScopeToRoleLabel(scope, actor.roleName);
      const b = (req.body || {}) as Record<string, unknown>;
      const requestId = b.request_id ? Number(b.request_id) : null;
      const sourcePrivateFileId = b.source_private_file_id ? Number(b.source_private_file_id) : null;

      let fileName = '';
      let mimeType: string | null = null;
      let fileSize = 0;
      let fileDataUrl: string | null = null;
      let defaultTitle = '';
      let defaultCategory = String(b.category || 'Administrasi Guru');

      if (req.file) {
        const validation = validateTeacherFileUpload(req.file);
        if (!validation.ok) {
          res.status(400).json({ error: validation.error });
          return;
        }
        fileName = req.file.originalname;
        mimeType = req.file.mimetype || null;
        fileSize = req.file.size || 0;
        fileDataUrl = toDataUrl(req.file);
        defaultTitle = req.file.originalname;
      } else if (sourcePrivateFileId) {
        const privRow = (
          await db.select().from(privateDraftFiles).where(eq(privateDraftFiles.id, sourcePrivateFileId)).limit(1)
        )[0];
        if (!privRow) {
          res.status(404).json({ error: 'Berkas dari File Penting Guru tidak ditemukan.' });
          return;
        }
        const pd = privRow.data as Record<string, unknown>;
        const isOwner = privRow.ownerUid === req.user!.uid || Number(pd.owner_user_id || 0) === actor.id;
        if (!isOwner) {
          res.status(403).json({ error: 'Anda hanya dapat mengumpulkan berkas milik Anda sendiri.' });
          return;
        }
        defaultTitle = String(pd.title || pd.file_name || 'Dokumen Guru');
        defaultCategory = String(b.category || pd.category || 'Administrasi Guru');
        if (pd.item_type === 'note') {
          const text = String(pd.note_content || '');
          const buf = Buffer.from(text, 'utf8');
          fileName = `${defaultTitle.replace(/[^a-zA-Z0-9_-]+/g, '_')}.txt`;
          mimeType = 'text/plain; charset=utf-8';
          fileSize = buf.byteLength;
          fileDataUrl = `data:text/plain;base64,${buf.toString('base64')}`;
        } else {
          fileName = String(pd.file_name || `${defaultTitle}.bin`);
          mimeType = pd.mime_type ? String(pd.mime_type) : null;
          fileSize = Number(pd.file_size || 0);
          fileDataUrl = pd.file_data_url ? String(pd.file_data_url) : null;
        }
      } else {
        res.status(400).json({ error: 'Unggah file atau pilih dokumen dari File Penting Guru terlebih dahulu.' });
        return;
      }

      const now = getJakartaNowISO();
      const finalTitle = String(b.title || defaultTitle || fileName).trim();
      const [ins] = await db
        .insert(fileCollectionSubmissions)
        .values({
          requestId,
          senderUserId: actor.id,
          senderName: actor.fullName,
          senderRoleLabel: roleLabel,
          sourcePrivateFileId,
          title: finalTitle,
          category: defaultCategory,
          fileName,
          mimeType,
          fileSize,
          fileDataUrl,
          notes: b.notes ? String(b.notes).trim() : null,
          reviewStatus: 'submitted',
          adminNote: null,
          archivedId: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Notify active administrators
      const allUsers = await db.select().from(users);
      await db.transaction(async (tx) => {
        for (const u of allUsers) {
          if (u.isActive === 0 || u.id === actor.id) continue;
          if (isAdminCollectorActor(u)) {
            await tx.insert(notifications).values({
              recipientUserId: u.id,
              senderUserId: actor.id,
              senderName: actor.fullName,
              type: 'file_collection_submitted',
              title: 'File Baru Dikumpulkan ke Admin',
              message: `${actor.fullName} (${roleLabel}) mengumpulkan file "${finalTitle}".`,
              linkModule: 'file-collections',
              entityId: ins.id,
              isRead: 0,
              createdAt: now,
            });
          }
        }
      });

      await appendActivityLog({
        user: req.user,
        module: 'Pengumpulan File',
        action: `Mengumpulkan file "${finalTitle}" ke Admin`,
      });

      res.status(201).json({
        ok: true,
        item: {
          id: ins.id,
          request_id: ins.requestId,
          sender_user_id: ins.senderUserId,
          sender_name: ins.senderName,
          sender_role_label: ins.senderRoleLabel,
          title: ins.title,
          category: ins.category,
          file_name: ins.fileName,
          file_size: ins.fileSize,
          review_status: ins.reviewStatus,
          created_at: ins.createdAt,
        },
        message: `File "${finalTitle}" berhasil dikumpulkan ke Administrator.`,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/file-collections/submissions/:id/content', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const sub = (await db.select().from(fileCollectionSubmissions).where(eq(fileCollectionSubmissions.id, id)).limit(1))[0];
      if (!sub) {
        res.status(404).json({ error: 'Berkas pengumpulan tidak ditemukan.' });
        return;
      }
      const isCollector = isAdminCollectorActor(req.user!.dbUser);
      if (!isCollector && sub.senderUserId !== req.user!.dbUser.id) {
        res.status(403).json({ error: 'Anda tidak memiliki izin membuka berkas ini.' });
        return;
      }
      const inline = req.query.download !== '1';
      sendDataUrlOrBuffer(res, sub.fileDataUrl, sub.fileName, sub.mimeType, inline);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put('/file-collections/submissions/:id/review', async (req: Request, res: Response) => {
    try {
      const actor = req.user!.dbUser;
      if (!isAdminCollectorActor(actor)) {
        res.status(403).json({ error: 'Hanya Admin / Administrator yang dapat memeriksa atau mengarsipkan pengumpulan file.' });
        return;
      }
      const id = Number(req.params.id);
      const existing = (await db.select().from(fileCollectionSubmissions).where(eq(fileCollectionSubmissions.id, id)).limit(1))[0];
      if (!existing) {
        res.status(404).json({ error: 'Berkas pengumpulan tidak ditemukan.' });
        return;
      }
      const b = (req.body || {}) as Record<string, unknown>;
      const now = getJakartaNowISO();
      let archivedId = existing.archivedId;
      let nextStatus = b.review_status ? String(b.review_status) : existing.reviewStatus;

      if (b.archive_to_school && !archivedId) {
        const archiveData = {
          title: existing.title,
          document_number: null,
          category_id: 7,
          category_name: existing.category || 'Lainnya',
          subcategory: `Pengumpulan: ${existing.senderRoleLabel}`,
          document_date: existing.createdAt.slice(0, 10) || getJakartaDateISO(),
          tags: ['pengumpulan-guru', existing.senderName],
          description: existing.notes || `Dikumpulkan oleh ${existing.senderName} (${existing.senderRoleLabel})`,
          file_name: existing.fileName,
          mime_type: existing.mimeType,
          file_size: existing.fileSize,
          file_data_url: existing.fileDataUrl,
          uploaded_by_name: `${existing.senderName} (diarsipkan oleh ${actor.fullName})`,
          created_at: now,
        };
        const [archIns] = await db.insert(archives).values({ data: archiveData, updatedAt: now }).returning();
        archivedId = archIns.id;
        nextStatus = 'archived';
      } else if (!['submitted', 'reviewed', 'archived'].includes(nextStatus)) {
        nextStatus = 'reviewed';
      }

      const adminNote = b.admin_note !== undefined ? (b.admin_note ? String(b.admin_note).trim() : null) : existing.adminNote;
      const [upd] = await db
        .update(fileCollectionSubmissions)
        .set({
          reviewStatus: nextStatus,
          adminNote,
          archivedId,
          updatedAt: now,
        })
        .where(eq(fileCollectionSubmissions.id, id))
        .returning();

      if (existing.senderUserId !== actor.id) {
        await db.insert(notifications).values({
          recipientUserId: existing.senderUserId,
          senderUserId: actor.id,
          senderName: actor.fullName,
          type: 'file_collection_reviewed',
          title: nextStatus === 'archived' ? 'File Diarsipkan oleh Admin' : 'File Ditinjau oleh Admin',
          message: `File "${existing.title}" yang Anda kumpulkan berstatus ${nextStatus === 'archived' ? 'Diarsipkan di Arsip Sekolah' : 'Sudah Ditinjau'}.${adminNote ? ` Catatan: ${adminNote}` : ''}`,
          linkModule: 'file-collections',
          entityId: existing.id,
          isRead: 0,
          createdAt: now,
        });
      }

      res.json({
        ok: true,
        item: {
          id: upd.id,
          review_status: upd.reviewStatus,
          admin_note: upd.adminNote,
          archived_id: upd.archivedId,
        },
        message:
          nextStatus === 'archived'
            ? 'File berhasil disimpan ke Manajemen Arsip Sekolah.'
            : 'Status pengumpulan file berhasil diperbarui.',
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete('/file-collections/submissions/:id', async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = (await db.select().from(fileCollectionSubmissions).where(eq(fileCollectionSubmissions.id, id)).limit(1))[0];
      if (!existing) {
        res.status(404).json({ error: 'Berkas pengumpulan tidak ditemukan.' });
        return;
      }
      const isCollector = isAdminCollectorActor(req.user!.dbUser);
      if (!isCollector && existing.senderUserId !== req.user!.dbUser.id) {
        res.status(403).json({ error: 'Anda tidak berhak menghapus berkas pengumpulan ini.' });
        return;
      }
      await db.delete(fileCollectionSubmissions).where(eq(fileCollectionSubmissions.id, id));
      res.json({ ok: true, message: 'Berkas pengumpulan dihapus.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
