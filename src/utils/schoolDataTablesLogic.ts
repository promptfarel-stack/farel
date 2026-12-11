export interface AutoStudentRecord {
  id: number;
  nis: string;
  nisn: string | null;
  full_name: string;
  gender: 'L' | 'P' | string;
  class_id: number | null;
  class_name: string | null;
  academic_year_id: number | null;
  academic_year_name?: string | null;
  homeroom_teacher?: string | null;
  homeroom_nip?: string | null;
  birth_place?: string | null;
  birth_date?: string | null;
  parent_name?: string | null;
  father_name?: string | null;
  mother_name?: string | null;
  guardian_name?: string | null;
  parent_phone?: string | null;
  address?: string | null;
  status: string;
}

export interface AutoTeacherRecord {
  id: number;
  full_name: string;
  nip: string | null;
  nuptk: string | null;
  nrk?: string | null;
  category: 'guru_kelas' | 'guru_mapel' | 'kepala_sekolah' | 'tendik' | string;
  role_label?: string;
  position: string | null;
  employment_status?: string | null;
  subject_ids?: number[];
  subject_names?: string[];
  subjects_text?: string;
  assigned_class_ids?: number[];
  class_names?: string[];
  classes_text?: string;
  homeroom_class_names?: string[];
  user_id?: number | null;
  user_role_code?: string | null;
  is_active: number;
}

export type TeacherRoleFilter =
  | ''
  | 'Guru'
  | 'Guru Mata Pelajaran'
  | 'Wali Kelas'
  | 'Kepala Sekolah';

export function resolveTeacherRoleLabel(t: {
  category?: string | null;
  position?: string | null;
  user_role_code?: string | null;
  homeroom_class_names?: string[];
}): string {
  const cat = String(t.category || '').toLowerCase();
  const pos = String(t.position || '').toLowerCase();
  const roleCode = String(t.user_role_code || '').toLowerCase();
  if (cat === 'kepala_sekolah' || roleCode === 'kepala_sekolah' || pos.includes('kepala sekolah')) {
    return 'Kepala Sekolah';
  }
  if (
    (t.homeroom_class_names && t.homeroom_class_names.length > 0) ||
    pos.includes('wali kelas') ||
    pos.includes('walikelas')
  ) {
    return 'Wali Kelas';
  }
  if (cat === 'guru_mapel' || roleCode === 'guru_mapel' || pos.includes('mapel') || pos.includes('mata pelajaran')) {
    return 'Guru Mata Pelajaran';
  }
  if (cat === 'guru_kelas' || roleCode === 'guru' || pos.includes('guru')) {
    return 'Guru';
  }
  return 'Tenaga Kependidikan';
}

export function isTeachingRoleRecord(t: {
  category?: string | null;
  position?: string | null;
  user_role_code?: string | null;
  homeroom_class_names?: string[];
}): boolean {
  const cat = String(t.category || '').toLowerCase();
  const pos = String(t.position || '').toLowerCase();
  const roleCode = String(t.user_role_code || '').toLowerCase();
  if (cat === 'kepala_sekolah' || cat === 'guru_kelas' || cat === 'guru_mapel') return true;
  if (roleCode === 'kepala_sekolah' || roleCode === 'guru' || roleCode === 'guru_mapel') return true;
  if (
    pos.includes('guru') ||
    pos.includes('wali kelas') ||
    pos.includes('walikelas') ||
    pos.includes('kepala sekolah')
  ) {
    return true;
  }
  if (t.homeroom_class_names && t.homeroom_class_names.length > 0) return true;
  return false;
}

export function deduplicateStudents<T extends { id: number; nis?: string | null; full_name: string; class_id?: number | null }>(
  list: T[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of list) {
    const key = item.nis
      ? `nis:${item.nis.trim().toLowerCase()}`
      : `name:${item.full_name.trim().toLowerCase()}|cls:${item.class_id ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function filterAndSortStudents(
  list: AutoStudentRecord[],
  filters: {
    q?: string;
    academicYearId?: string;
    classId?: string;
    rombelName?: string;
    homeroomTeacher?: string;
    status?: string;
    sortBy?: 'full_name' | 'nis' | 'class_name';
    sortDir?: 'asc' | 'desc';
  },
): AutoStudentRecord[] {
  const q = (filters.q || '').trim().toLowerCase();
  const filtered = deduplicateStudents(list).filter((s) => {
    if (filters.status && (s.status || '').toLowerCase() !== filters.status.toLowerCase()) return false;
    if (filters.academicYearId && String(s.academic_year_id || '') !== String(filters.academicYearId)) return false;
    if (filters.classId && String(s.class_id || '') !== String(filters.classId)) return false;
    if (filters.rombelName && (s.class_name || '').toLowerCase() !== filters.rombelName.toLowerCase()) return false;
    if (
      filters.homeroomTeacher &&
      !(s.homeroom_teacher || '').toLowerCase().includes(filters.homeroomTeacher.toLowerCase())
    ) {
      return false;
    }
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
  });

  const dir = filters.sortDir === 'desc' ? -1 : 1;
  const sortBy = filters.sortBy || 'full_name';
  return [...filtered].sort((a, b) => {
    if (sortBy === 'nis') {
      return dir * String(a.nis || '').localeCompare(String(b.nis || ''), 'id', { numeric: true });
    }
    if (sortBy === 'class_name') {
      const cmp = String(a.class_name || '').localeCompare(String(b.class_name || ''), 'id', { numeric: true });
      return cmp !== 0 ? dir * cmp : a.full_name.localeCompare(b.full_name, 'id');
    }
    return dir * a.full_name.localeCompare(b.full_name, 'id');
  });
}

export function filterAndSortTeachers(
  list: AutoTeacherRecord[],
  filters: {
    q?: string;
    role?: string;
    subjectId?: string;
    classId?: string;
    status?: '' | 'active' | 'inactive';
    onlyTeachingStaff?: boolean;
    sortBy?: 'full_name' | 'role_label';
    sortDir?: 'asc' | 'desc';
  },
): AutoTeacherRecord[] {
  const q = (filters.q || '').trim().toLowerCase();
  const seenNames = new Set<string>();
  const deduped: AutoTeacherRecord[] = [];
  for (const t of list) {
    const key = t.nip ? `nip:${t.nip.trim()}` : `name:${t.full_name.trim().toLowerCase()}`;
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    deduped.push(t);
  }

  const filtered = deduped.filter((t) => {
    if (filters.onlyTeachingStaff !== false && !isTeachingRoleRecord(t)) return false;
    if (filters.status === 'active' && t.is_active === 0) return false;
    if (filters.status === 'inactive' && t.is_active !== 0) return false;

    const roleLabel = t.role_label || resolveTeacherRoleLabel(t);
    if (filters.role) {
      const target = filters.role.toLowerCase();
      const matchesRole =
        roleLabel.toLowerCase() === target ||
        (target === 'guru' && (roleLabel === 'Guru' || roleLabel === 'Wali Kelas' || t.category === 'guru_kelas')) ||
        (target === 'wali kelas' && ((t.homeroom_class_names?.length || 0) > 0 || (t.position || '').toLowerCase().includes('wali'))) ||
        (target === 'guru mata pelajaran' && (t.category === 'guru_mapel' || roleLabel === 'Guru Mata Pelajaran')) ||
        (target === 'kepala sekolah' && roleLabel === 'Kepala Sekolah');
      if (!matchesRole) return false;
    }

    if (filters.subjectId) {
      const sid = Number(filters.subjectId);
      if (!(t.subject_ids || []).includes(sid)) return false;
    }

    if (filters.classId) {
      const cid = Number(filters.classId);
      if (!(t.assigned_class_ids || []).includes(cid)) return false;
    }

    if (q) {
      const hay = [
        t.full_name,
        t.nip || '',
        t.nuptk || '',
        t.nrk || '',
        t.position || '',
        roleLabel,
        t.subjects_text || '',
        t.classes_text || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const dir = filters.sortDir === 'desc' ? -1 : 1;
  const sortBy = filters.sortBy || 'full_name';
  return [...filtered].sort((a, b) => {
    if (sortBy === 'role_label') {
      const ra = a.role_label || resolveTeacherRoleLabel(a);
      const rb = b.role_label || resolveTeacherRoleLabel(b);
      const cmp = ra.localeCompare(rb, 'id');
      return cmp !== 0 ? dir * cmp : a.full_name.localeCompare(b.full_name, 'id');
    }
    return dir * a.full_name.localeCompare(b.full_name, 'id');
  });
}
