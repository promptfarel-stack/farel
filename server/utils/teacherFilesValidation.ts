import path from 'node:path';

export const TEACHER_IMPORTANT_FILE_CATEGORIES = [
  'Administrasi Guru',
  'Perangkat Pembelajaran',
  'Modul Ajar',
  'RPP',
  'Silabus',
  'Program Semester',
  'Program Tahunan',
  'Materi Pembelajaran',
  'Soal dan Jawaban',
  'Daftar Nilai',
  'Dokumen Wali Kelas',
  'Dokumen Lainnya',
] as const;

export const ALLOWED_TEACHER_FILE_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.jpg',
  '.jpeg',
  '.png',
]);

export const MAX_TEACHER_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export function getTeacherFileExtension(fileName: string | null | undefined): string {
  if (!fileName) return '';
  return path.extname(String(fileName).trim()).toLowerCase();
}

export function validateTeacherFileUpload(file: {
  originalname: string;
  size: number;
  mimetype?: string;
}): { ok: boolean; error?: string; ext: string } {
  const ext = getTeacherFileExtension(file.originalname);
  if (!ext || !ALLOWED_TEACHER_FILE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      ext,
      error: `Format berkas "${ext || 'tidak dikenal'}" tidak diizinkan. Format yang didukung: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, JPG, JPEG, PNG.`,
    };
  }
  if (file.size > MAX_TEACHER_FILE_SIZE_BYTES) {
    return {
      ok: false,
      ext,
      error: 'Ukuran berkas melebihi batas maksimal 10 MB.',
    };
  }
  return { ok: true, ext };
}

export function canInspectAllTeacherFiles(user: {
  roleCode: string;
  permissions: string[];
}): boolean {
  return (
    user.roleCode === 'admin' ||
    user.permissions.includes('private_drafts.inspect_all') ||
    user.permissions.includes('users.manage')
  );
}

export type PrivateDraftShareStatus = 'pending' | 'accepted' | 'declined';

export function canAccessPrivateDraftRecord(
  actor: {
    uid: string;
    userId: number;
    roleCode: string;
    permissions: string[];
  },
  record: {
    ownerUid: string;
    ownerUserId?: number | null;
    shares?: Array<{
      shared_with_user_id: number;
      can_download?: number;
      status?: PrivateDraftShareStatus | string;
    }>;
  },
  action: 'read' | 'download' | 'write',
): boolean {
  const isOwner =
    record.ownerUid === actor.uid ||
    (record.ownerUserId !== undefined && record.ownerUserId !== null && Number(record.ownerUserId) === actor.userId);
  if (isOwner) return true;

  if (canInspectAllTeacherFiles(actor)) {
    return true;
  }

  if (action === 'write') {
    return false;
  }

  const share = (record.shares || []).find((s) => Number(s.shared_with_user_id) === actor.userId);
  if (!share) return false;

  const status = share.status || 'accepted';
  if (status === 'declined') {
    return false;
  }
  // Pending shares allow previewing ('read') so the recipient can inspect the file before accepting or declining,
  // but block full download until accepted.
  if (status === 'pending') {
    return action === 'read';
  }
  if (action === 'download' && share.can_download === 0) return false;
  return true;
}

export function canRespondToShare(
  actorUserId: number,
  shares: Array<{ shared_with_user_id: number; status?: string }> | undefined,
): boolean {
  return (shares || []).some((s) => Number(s.shared_with_user_id) === actorUserId);
}

