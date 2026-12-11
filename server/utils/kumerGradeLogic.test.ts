import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canAccessKumerGrades,
  computeKumerPortraitLayout,
  computeKumerStudentSummary,
  filterClassesForGradeScope,
  formatKumerRomanClassName,
  formatKumerSemesterRoman,
  getSubjectsForGradeScope,
  GURU_MAPEL_PRESET_SUBJECTS,
  KUMER_SCORE_COLUMNS,
  normalizeCustomSubjectInput,
  normalizeKumerPaperSize,
  parseKumerScoreValue,
  resolveGradeTeacherScope,
  WALI_KELAS_PRESET_SUBJECTS,
} from './kumerGradeLogic.ts';

test('resolveGradeTeacherScope differentiates Guru Mapel, Wali Kelas, Kepsek, and Admin accurately', () => {
  assert.equal(resolveGradeTeacherScope({ roleCode: 'admin', username: 'admin' }), 'admin');
  assert.equal(
    resolveGradeTeacherScope({ roleCode: 'guru_mapel', username: 'GURUMAPEL3', teacherStaffCategory: 'guru_mapel' }),
    'guru_mapel',
  );
  assert.equal(
    resolveGradeTeacherScope({ roleCode: 'guru', username: 'guru_1', teacherStaffCategory: 'guru_kelas' }),
    'guru_kelas',
  );
  // Legacy kelas* accounts with assigned classes should resolve as guru_kelas
  assert.equal(
    resolveGradeTeacherScope({
      roleCode: 'kepala_sekolah',
      username: 'kelas1c',
      assignedClassIds: [13],
      teacherStaffCategory: 'guru_kelas',
    }),
    'guru_kelas',
  );
  assert.equal(
    resolveGradeTeacherScope({
      roleCode: 'kepala_sekolah',
      username: 'Kepsek',
      assignedClassIds: [],
      teacherStaffCategory: 'kepala_sekolah',
    }),
    'kepala_sekolah',
  );
});

test('getSubjectsForGradeScope restricts Guru Mapel to PAI, PJOK, PAKDBP and Wali Kelas to homeroom subjects plus custom additions', () => {
  assert.deepEqual(
    GURU_MAPEL_PRESET_SUBJECTS.map((s) => s.code),
    ['PAI', 'PJOK', 'PAKDBP'],
  );
  assert.equal(WALI_KELAS_PRESET_SUBJECTS.some((s) => s.code === 'PJOK'), false);
  assert.equal(WALI_KELAS_PRESET_SUBJECTS.some((s) => s.code === 'PAKDBP'), false);
  for (const name of [
    'Pendidikan Agama Islam',
    'Pendidikan Pancasila',
    'Bahasa Indonesia',
    'Matematika',
    'Ilmu Pengetahuan Alam dan Sosial',
    'Seni Musik',
    'Pendidikan Lingkungan dan Budaya Jakarta',
    'Bahasa Inggris',
    'Seni Rupa',
    'Seni Budaya',
  ]) {
    assert.ok(WALI_KELAS_PRESET_SUBJECTS.some((s) => s.name === name), `Missing ${name}`);
  }

  const customSubjects = [
    { id: 101, code: 'BTQ', name: 'Baca Tulis Al-Quran', roleScope: 'custom', ownerUserId: 26, isActive: 1 },
    { id: 102, code: 'KOD', name: 'Koding Dasar', roleScope: 'custom', ownerUserId: 6, isActive: 1 },
  ];

  // Guru Mapel (userId 26) sees PAI, PJOK, PAKDBP + their own BTQ, NOT user 6's KOD
  const mapelList = getSubjectsForGradeScope({ scope: 'guru_mapel', userId: 26, customSubjects });
  assert.deepEqual(
    mapelList.map((s) => s.code),
    ['PAI', 'PJOK', 'PAKDBP', 'BTQ'],
  );

  // Guru Wali Kelas (userId 6) sees the 10 wali kelas subjects + their own KOD, NOT BTQ
  const waliList = getSubjectsForGradeScope({ scope: 'guru_kelas', userId: 6, customSubjects });
  assert.equal(waliList.some((s) => s.code === 'KOD'), true);
  assert.equal(waliList.some((s) => s.code === 'BTQ'), false);
  assert.equal(waliList.some((s) => s.code === 'PJOK'), false);

  // Admin sees all presets + all custom subjects
  const adminList = getSubjectsForGradeScope({ scope: 'admin', userId: 1, customSubjects });
  assert.equal(adminList.some((s) => s.code === 'PJOK'), true);
  assert.equal(adminList.some((s) => s.code === 'PAKDBP'), true);
  assert.equal(adminList.some((s) => s.code === 'BIND'), true);
  assert.equal(adminList.some((s) => s.code === 'BTQ'), true);
  assert.equal(adminList.some((s) => s.code === 'KOD'), true);
});

test('normalizeCustomSubjectInput validates and auto-generates clean codes', () => {
  const autoCode = normalizeCustomSubjectInput({ name: 'Bahasa Arab' });
  assert.equal(autoCode.valid, true);
  assert.equal(autoCode.code, 'BA');
  assert.equal(autoCode.name, 'Bahasa Arab');

  const explicit = normalizeCustomSubjectInput({ name: 'Prakarya', code: 'prk 1' });
  assert.equal(explicit.valid, true);
  assert.equal(explicit.code, 'PRK1');

  const tooShort = normalizeCustomSubjectInput({ name: 'A' });
  assert.equal(tooShort.valid, false);
});

test('Kumer 26-column score definitions, parsing, and student summary work accurately', () => {
  // 20 formatif (5 LM x 4 TP) + 5 sumatif LM + 1 SAS = 26 columns
  assert.equal(KUMER_SCORE_COLUMNS.length, 26);
  assert.equal(KUMER_SCORE_COLUMNS.filter((c) => c.section === 'formatif').length, 20);
  assert.equal(KUMER_SCORE_COLUMNS.filter((c) => c.section === 'sumatif_lm').length, 5);
  assert.equal(KUMER_SCORE_COLUMNS.filter((c) => c.section === 'sas').length, 1);

  assert.deepEqual(parseKumerScoreValue('87,5'), { valid: true, value: 87.5 });
  assert.deepEqual(parseKumerScoreValue(''), { valid: true, value: null });
  assert.equal(parseKumerScoreValue('105').valid, false);

  const summary = computeKumerStudentSummary({
    lm1_tp1: 80,
    lm1_tp2: 90,
    sum_lm1: 86,
    sum_lm2: 90,
    sas: 92,
  });
  assert.equal(summary.formatifFilled, 2);
  assert.equal(summary.formatifAvg, 85);
  assert.equal(summary.sumatifLmFilled, 2);
  assert.equal(summary.sumatifLmAvg, 88);
  assert.equal(summary.sas, 92);
  assert.equal(summary.nilaiAkhirPreview, 90);
});

test('Roman class and semester formatters match PDF header convention', () => {
  assert.equal(formatKumerRomanClassName('3A'), 'III A');
  assert.equal(formatKumerRomanClassName('6B'), 'VI B');
  assert.equal(formatKumerRomanClassName('1C'), 'I C');
  assert.equal(formatKumerSemesterRoman('Ganjil'), 'I');
  assert.equal(formatKumerSemesterRoman('Genap'), 'II');
});

test('canAccessKumerGrades and filterClassesForGradeScope restrict access strictly to Wali Kelas and Guru Mapel', () => {
  assert.equal(canAccessKumerGrades('guru_kelas'), true);
  assert.equal(canAccessKumerGrades('guru_mapel'), true);
  assert.equal(canAccessKumerGrades('admin'), false);
  assert.equal(canAccessKumerGrades('kepala_sekolah'), false);
  assert.equal(canAccessKumerGrades('staf'), false);

  // Tendik (Tenaga Administrasi without assigned classes) resolves as staf, not guru_kelas
  assert.equal(
    resolveGradeTeacherScope({
      roleCode: 'guru',
      username: 'admin3',
      position: 'Tenaga Administrasi',
      assignedClassIds: [],
      teacherStaffCategory: 'tendik',
    }),
    'staf',
  );

  const sampleClasses = [
    { id: 1, name: '1A' },
    { id: 13, name: '1C' },
    { id: 7, name: '4A' },
    { id: 8, name: '4B' },
  ];

  // Guru Wali Kelas only holds their own assigned class(es)
  assert.deepEqual(
    filterClassesForGradeScope({ classes: sampleClasses, scope: 'guru_kelas', assignedClassIds: [13] }).map((c) => c.id),
    [13],
  );
  assert.deepEqual(
    filterClassesForGradeScope({ classes: sampleClasses, scope: 'guru_kelas', assignedClassIds: [] }),
    [],
  );

  // Guru Mapel holds their assigned classes (or all classes if unassigned)
  assert.deepEqual(
    filterClassesForGradeScope({ classes: sampleClasses, scope: 'guru_mapel', assignedClassIds: [7, 8] }).map((c) => c.id),
    [7, 8],
  );
  assert.equal(
    filterClassesForGradeScope({ classes: sampleClasses, scope: 'guru_mapel', assignedClassIds: [] }).length,
    4,
  );
  assert.deepEqual(
    filterClassesForGradeScope({ classes: sampleClasses, scope: 'admin', assignedClassIds: [1, 13] }),
    [],
  );
});

test('computeKumerPortraitLayout calculates Portrait A4 and F4 dimensions accurately without exceeding page bounds', () => {
  assert.equal(normalizeKumerPaperSize('a4'), 'A4');
  assert.equal(normalizeKumerPaperSize('f4'), 'F4');
  assert.equal(normalizeKumerPaperSize('unknown'), 'A4');

  const a4 = computeKumerPortraitLayout({ paperSize: 'A4', rowCount: 32 });
  assert.equal(a4.paperSize, 'A4');
  assert.ok(a4.pageHeightPt > a4.pageWidthPt, 'A4 must be portrait');
  const a4Sum = a4.colNoW + a4.colNisW + a4.colNameW + a4.colSasW + a4.scoreColW * 25;
  assert.ok(Math.abs(a4Sum - a4.tableWidthPt) < 0.01);
  assert.ok(a4.scoreColW >= 14, 'Score column must remain readable on A4 Portrait');

  const f4 = computeKumerPortraitLayout({ paperSize: 'F4', rowCount: 32 });
  assert.equal(f4.paperSize, 'F4');
  assert.ok(f4.pageHeightPt > f4.pageWidthPt, 'F4 must be portrait');
  assert.ok(f4.pageHeightPt > a4.pageHeightPt, 'F4 Portrait is taller than A4 Portrait');
  const f4Sum = f4.colNoW + f4.colNisW + f4.colNameW + f4.colSasW + f4.scoreColW * 25;
  assert.ok(Math.abs(f4Sum - f4.tableWidthPt) < 0.01);
});
