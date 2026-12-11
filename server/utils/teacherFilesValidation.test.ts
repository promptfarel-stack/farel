import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEACHER_IMPORTANT_FILE_CATEGORIES,
  validateTeacherFileUpload,
  canAccessPrivateDraftRecord,
  canInspectAllTeacherFiles,
} from './teacherFilesValidation';

test('TEACHER_IMPORTANT_FILE_CATEGORIES includes all 12 required categories', () => {
  assert.equal(TEACHER_IMPORTANT_FILE_CATEGORIES.length, 12);
  for (const required of [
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
  ]) {
    assert.ok((TEACHER_IMPORTANT_FILE_CATEGORIES as readonly string[]).includes(required));
  }
});

test('validateTeacherFileUpload enforces format whitelist and 10 MB size cap', () => {
  assert.equal(
    validateTeacherFileUpload({ originalname: 'modul-ajar-5a.pdf', size: 1024 * 500 }).ok,
    true,
  );
  assert.equal(
    validateTeacherFileUpload({ originalname: 'nilai-kelas.xlsx', size: 10 * 1024 * 1024 }).ok,
    true,
  );
  assert.equal(
    validateTeacherFileUpload({ originalname: 'foto-kegiatan.PNG', size: 512000 }).ok,
    true,
  );

  const invalidExt = validateTeacherFileUpload({ originalname: 'script.exe', size: 1024 });
  assert.equal(invalidExt.ok, false);
  assert.match(invalidExt.error || '', /tidak diizinkan/i);

  const tooBig = validateTeacherFileUpload({
    originalname: 'presentasi.pptx',
    size: 10 * 1024 * 1024 + 1,
  });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.error || '', /10 MB/i);
});

test('canAccessPrivateDraftRecord isolates private teacher files and enforces admin/share RBAC', () => {
  const teacherA = {
    uid: 'uid-a',
    userId: 101,
    roleCode: 'guru',
    permissions: ['private_drafts.manage'],
  };
  const teacherB = {
    uid: 'uid-b',
    userId: 102,
    roleCode: 'guru_mapel',
    permissions: ['private_drafts.manage'],
  };
  const admin = {
    uid: 'uid-admin',
    userId: 1,
    roleCode: 'admin',
    permissions: ['private_drafts.manage', 'private_drafts.inspect_all'],
  };

  const docOwnedByA = {
    ownerUid: 'uid-a',
    ownerUserId: 101,
    shares: [{ shared_with_user_id: 102, can_download: 0 }],
  };
  const privateDocOwnedByA = {
    ownerUid: 'uid-a',
    ownerUserId: 101,
    shares: [],
  };

  assert.equal(canAccessPrivateDraftRecord(teacherA, privateDocOwnedByA, 'write'), true);
  assert.equal(canAccessPrivateDraftRecord(teacherB, privateDocOwnedByA, 'read'), false);
  assert.equal(canAccessPrivateDraftRecord(teacherB, privateDocOwnedByA, 'download'), false);
  assert.equal(canAccessPrivateDraftRecord(teacherB, privateDocOwnedByA, 'write'), false);

  // Shared read-only allows read but blocks download and write
  assert.equal(canAccessPrivateDraftRecord(teacherB, docOwnedByA, 'read'), true);
  assert.equal(canAccessPrivateDraftRecord(teacherB, docOwnedByA, 'download'), false);
  assert.equal(canAccessPrivateDraftRecord(teacherB, docOwnedByA, 'write'), false);

  // Admin can inspect all teacher files
  assert.equal(canInspectAllTeacherFiles(admin), true);
  assert.equal(canAccessPrivateDraftRecord(admin, privateDocOwnedByA, 'read'), true);
  assert.equal(canAccessPrivateDraftRecord(teacherA, privateDocOwnedByA, 'read'), true);
});

test('canAccessPrivateDraftRecord enforces pending preview, accepted download, and declined revocation', () => {
  const recipient = {
    uid: 'uid-fitri',
    userId: 17,
    roleCode: 'guru',
    permissions: ['private_drafts.manage'],
  };

  const pendingShareDoc = {
    ownerUid: 'uid-arini',
    ownerUserId: 6,
    shares: [{ shared_with_user_id: 17, can_download: 1, status: 'pending' }],
  };
  assert.equal(canAccessPrivateDraftRecord(recipient, pendingShareDoc, 'read'), true);
  assert.equal(canAccessPrivateDraftRecord(recipient, pendingShareDoc, 'download'), false);

  const acceptedShareDoc = {
    ownerUid: 'uid-arini',
    ownerUserId: 6,
    shares: [{ shared_with_user_id: 17, can_download: 1, status: 'accepted' }],
  };
  assert.equal(canAccessPrivateDraftRecord(recipient, acceptedShareDoc, 'read'), true);
  assert.equal(canAccessPrivateDraftRecord(recipient, acceptedShareDoc, 'download'), true);

  const declinedShareDoc = {
    ownerUid: 'uid-arini',
    ownerUserId: 6,
    shares: [{ shared_with_user_id: 17, can_download: 1, status: 'declined' }],
  };
  assert.equal(canAccessPrivateDraftRecord(recipient, declinedShareDoc, 'read'), false);
  assert.equal(canAccessPrivateDraftRecord(recipient, declinedShareDoc, 'download'), false);
});

