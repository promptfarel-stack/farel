import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AutoStudentRecord,
  AutoTeacherRecord,
  deduplicateStudents,
  filterAndSortStudents,
  filterAndSortTeachers,
  isTeachingRoleRecord,
  resolveTeacherRoleLabel,
} from './schoolDataTablesLogic';

const sampleStudents: AutoStudentRecord[] = [
  {
    id: 1,
    nis: '2402',
    nisn: '01202',
    full_name: 'Zaki Pratama',
    gender: 'L',
    class_id: 5,
    class_name: '5A',
    academic_year_id: 2,
    academic_year_name: '2025/2026',
    homeroom_teacher: 'Ibu Sari',
    status: 'Aktif',
  },
  {
    id: 2,
    nis: '2401',
    nisn: '01201',
    full_name: 'Alya Putri',
    gender: 'P',
    class_id: 5,
    class_name: '5A',
    academic_year_id: 2,
    academic_year_name: '2025/2026',
    homeroom_teacher: 'Ibu Sari',
    status: 'Aktif',
  },
  {
    id: 3,
    nis: '2401', // duplicate NIS
    nisn: '01201',
    full_name: 'Alya Putri Duplikat',
    gender: 'P',
    class_id: 5,
    class_name: '5A',
    academic_year_id: 2,
    academic_year_name: '2025/2026',
    homeroom_teacher: 'Ibu Sari',
    status: 'Aktif',
  },
  {
    id: 4,
    nis: '2410',
    nisn: '01210',
    full_name: 'Bima Sakti',
    gender: 'L',
    class_id: 6,
    class_name: '5B',
    academic_year_id: 2,
    academic_year_name: '2025/2026',
    homeroom_teacher: 'Pak Budi',
    status: 'Lulus',
  },
];

const sampleTeachers: AutoTeacherRecord[] = [
  {
    id: 10,
    full_name: 'Dra. Sri Wahyuni',
    nip: '19680101',
    nuptk: null,
    category: 'kepala_sekolah',
    position: 'Kepala Sekolah',
    is_active: 1,
    subject_ids: [],
    assigned_class_ids: [],
    homeroom_class_names: [],
  },
  {
    id: 11,
    full_name: 'Sari Dewi, S.Pd',
    nip: '19840101',
    nuptk: null,
    category: 'guru_kelas',
    position: 'Guru Kelas 5A',
    is_active: 1,
    subject_ids: [1, 2],
    subjects_text: 'Matematika, Bahasa Indonesia',
    assigned_class_ids: [5],
    classes_text: '5A',
    homeroom_class_names: ['5A'],
  },
  {
    id: 12,
    full_name: 'Andi Wijaya, S.Pd',
    nip: '19900303',
    nuptk: null,
    category: 'guru_mapel',
    position: 'Guru PJOK',
    is_active: 1,
    subject_ids: [4],
    subjects_text: 'PJOK',
    assigned_class_ids: [5, 6],
    classes_text: '5A, 5B',
    homeroom_class_names: [],
  },
  {
    id: 13,
    full_name: 'Rudi Staf TU',
    nip: '19950505',
    nuptk: null,
    category: 'tendik',
    position: 'Operator Sekolah',
    user_role_code: 'operator',
    is_active: 1,
    subject_ids: [],
    assigned_class_ids: [],
    homeroom_class_names: [],
  },
];

test('deduplicateStudents eliminates duplicate NIS and duplicate name+class entries', () => {
  const deduped = deduplicateStudents(sampleStudents);
  assert.equal(deduped.length, 3);
  assert.deepEqual(
    deduped.map((s) => s.id),
    [1, 2, 4],
  );
});

test('filterAndSortStudents filters by class, homeroom, status, query and sorts accurately', () => {
  const byClass5A = filterAndSortStudents(sampleStudents, {
    classId: '5',
    status: 'Aktif',
    sortBy: 'full_name',
    sortDir: 'asc',
  });
  assert.deepEqual(
    byClass5A.map((s) => s.full_name),
    ['Alya Putri', 'Zaki Pratama'],
  );

  const byNisDesc = filterAndSortStudents(sampleStudents, {
    classId: '5',
    sortBy: 'nis',
    sortDir: 'desc',
  });
  assert.deepEqual(
    byNisDesc.map((s) => s.nis),
    ['2402', '2401'],
  );

  const bySearch = filterAndSortStudents(sampleStudents, {
    q: 'Bima',
  });
  assert.equal(bySearch.length, 1);
  assert.equal(bySearch[0].class_name, '5B');
});

test('teacher role detection & filtering exclude non-teaching staff by default', () => {
  assert.equal(isTeachingRoleRecord(sampleTeachers[3]), false);
  assert.equal(resolveTeacherRoleLabel(sampleTeachers[0]), 'Kepala Sekolah');
  assert.equal(resolveTeacherRoleLabel(sampleTeachers[1]), 'Wali Kelas');
  assert.equal(resolveTeacherRoleLabel(sampleTeachers[2]), 'Guru Mata Pelajaran');
  assert.equal(
    resolveTeacherRoleLabel({ category: 'guru_kelas', position: 'WALIKELAS 1C' }),
    'Wali Kelas',
  );

  const onlyTeachers = filterAndSortTeachers(sampleTeachers, { status: 'active' });
  assert.equal(onlyTeachers.length, 3);
  assert.equal(onlyTeachers.some((t) => t.id === 13), false);

  const mapelOnly = filterAndSortTeachers(sampleTeachers, {
    role: 'Guru Mata Pelajaran',
    subjectId: '4',
  });
  assert.equal(mapelOnly.length, 1);
  assert.equal(mapelOnly[0].full_name, 'Andi Wijaya, S.Pd');

  const waliOnly = filterAndSortTeachers(sampleTeachers, {
    role: 'Wali Kelas',
    classId: '5',
  });
  assert.equal(waliOnly.length, 1);
  assert.equal(waliOnly[0].full_name, 'Sari Dewi, S.Pd');
});
