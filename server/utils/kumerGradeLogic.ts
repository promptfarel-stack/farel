export type GradeTeacherScope = 'admin' | 'kepala_sekolah' | 'guru_mapel' | 'guru_kelas' | 'staf';

export interface GradeSubjectOption {
  id?: number;
  code: string;
  name: string;
  roleScope: 'guru_mapel' | 'guru_kelas' | 'both' | 'custom';
  isCustom?: boolean;
  ownerUserId?: number | null;
}

export const GURU_MAPEL_PRESET_SUBJECTS: readonly GradeSubjectOption[] = [
  { code: 'PAI', name: 'Pendidikan Agama Islam', roleScope: 'both' },
  { code: 'PJOK', name: 'Pendidikan Jasmani, Olahraga, dan Kesehatan', roleScope: 'guru_mapel' },
  { code: 'PAKDBP', name: 'Pendidikan Agama Kristen dan Budi Pekerti', roleScope: 'guru_mapel' },
];

export const WALI_KELAS_PRESET_SUBJECTS: readonly GradeSubjectOption[] = [
  { code: 'PAI', name: 'Pendidikan Agama Islam', roleScope: 'both' },
  { code: 'PPKN', name: 'Pendidikan Pancasila', roleScope: 'guru_kelas' },
  { code: 'BIND', name: 'Bahasa Indonesia', roleScope: 'guru_kelas' },
  { code: 'MTK', name: 'Matematika', roleScope: 'guru_kelas' },
  { code: 'IPAS', name: 'Ilmu Pengetahuan Alam dan Sosial', roleScope: 'guru_kelas' },
  { code: 'SM', name: 'Seni Musik', roleScope: 'guru_kelas' },
  { code: 'PLBJ', name: 'Pendidikan Lingkungan dan Budaya Jakarta', roleScope: 'guru_kelas' },
  { code: 'BING', name: 'Bahasa Inggris', roleScope: 'guru_kelas' },
  { code: 'SR', name: 'Seni Rupa', roleScope: 'guru_kelas' },
  { code: 'SBUD', name: 'Seni Budaya', roleScope: 'guru_kelas' },
];

export const ALL_PRESET_GRADE_SUBJECTS: readonly GradeSubjectOption[] = [
  GURU_MAPEL_PRESET_SUBJECTS[0],
  GURU_MAPEL_PRESET_SUBJECTS[1],
  GURU_MAPEL_PRESET_SUBJECTS[2],
  ...WALI_KELAS_PRESET_SUBJECTS.slice(1),
];

export function resolveGradeTeacherScope(input: {
  roleCode: string;
  username?: string | null;
  position?: string | null;
  assignedClassIds?: number[];
  teacherStaffCategory?: string | null;
}): GradeTeacherScope {
  const role = String(input.roleCode || '').toLowerCase();
  const cat = String(input.teacherStaffCategory || '').toLowerCase();
  const uname = String(input.username || '').toLowerCase();
  const pos = String(input.position || '').toLowerCase();
  const classCount = Array.isArray(input.assignedClassIds) ? input.assignedClassIds.length : 0;

  if (role === 'admin') return 'admin';
  if (role === 'guru_mapel' || cat === 'guru_mapel') return 'guru_mapel';
  if (
    (cat === 'tendik' || pos.includes('administrasi') || pos.includes('tata usaha')) &&
    classCount === 0
  ) {
    return 'staf';
  }
  if (
    role === 'guru' ||
    cat === 'guru_kelas' ||
    (role === 'kepala_sekolah' && classCount > 0 && /^kelas/i.test(uname)) ||
    pos.includes('wali kelas') ||
    pos.includes('walikelas')
  ) {
    return 'guru_kelas';
  }
  if (role === 'kepala_sekolah' || cat === 'kepala_sekolah') return 'kepala_sekolah';
  return 'staf';
}

export function canAccessKumerGrades(scope: GradeTeacherScope): boolean {
  return scope === 'guru_kelas' || scope === 'guru_mapel';
}

export function filterClassesForGradeScope<T extends { id: number }>(params: {
  classes: T[];
  scope: GradeTeacherScope;
  assignedClassIds?: number[];
}): T[] {
  const { classes, scope } = params;
  const assigned = Array.isArray(params.assignedClassIds)
    ? params.assignedClassIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (scope === 'guru_kelas') {
    if (assigned.length === 0) return [];
    const allowed = new Set(assigned);
    return classes.filter((c) => allowed.has(c.id));
  }
  if (scope === 'guru_mapel') {
    if (assigned.length === 0) return classes;
    const allowed = new Set(assigned);
    return classes.filter((c) => allowed.has(c.id));
  }
  return [];
}

export type KumerPaperSize = 'A4' | 'F4';

export function normalizeKumerPaperSize(raw?: string | null): KumerPaperSize {
  return String(raw || '').trim().toUpperCase() === 'F4' ? 'F4' : 'A4';
}

export interface KumerPortraitLayoutPlan {
  paperSize: KumerPaperSize;
  paperLabel: string;
  pageWidthPt: number;
  pageHeightPt: number;
  marginLR: number;
  marginTB: number;
  tableWidthPt: number;
  colNoW: number;
  colNisW: number;
  colNameW: number;
  colSasW: number;
  scoreColW: number;
  headerHeightPt: number;
  rowHeightPt: number;
  fontSizePt: number;
  signatureReservePt: number;
}

export function computeKumerPortraitLayout(params: {
  paperSize?: string | null;
  rowCount: number;
}): KumerPortraitLayoutPlan {
  const paperSize = normalizeKumerPaperSize(params.paperSize);
  const pageWidthPt = paperSize === 'F4' ? 609.45 : 595.28; // Portrait 215x330mm vs 210x297mm
  const pageHeightPt = paperSize === 'F4' ? 935.43 : 841.89;
  const paperLabel = paperSize === 'F4' ? 'Portrait F4 (215 x 330 mm)' : 'Portrait A4 (210 x 297 mm)';
  const marginLR = 16;
  const marginTB = 18;
  const tableWidthPt = pageWidthPt - marginLR * 2;

  const colNoW = 20;
  const colNisW = 30;
  const colNameW = paperSize === 'F4' ? 124 : 114;
  const colSasW = 29;
  const scoreColW = (tableWidthPt - colNoW - colNisW - colNameW - colSasW) / 25;

  const titleBlockPt = 62;
  const headerHeightPt = 44;
  const signatureReservePt = 84;
  const rows = Math.max(1, params.rowCount);
  const availableRowsH = pageHeightPt - marginTB * 2 - titleBlockPt - headerHeightPt - signatureReservePt;
  const rawRowH = availableRowsH / rows;
  const rowHeightPt = Math.max(12.2, Math.min(18, rawRowH));
  const fontSizePt = Math.max(5.8, Math.min(7.5, rowHeightPt * 0.44));

  return {
    paperSize,
    paperLabel,
    pageWidthPt,
    pageHeightPt,
    marginLR,
    marginTB,
    tableWidthPt,
    colNoW,
    colNisW,
    colNameW,
    colSasW,
    scoreColW,
    headerHeightPt,
    rowHeightPt,
    fontSizePt,
    signatureReservePt,
  };
}

export function getSubjectsForGradeScope(params: {
  scope: GradeTeacherScope;
  userId: number;
  customSubjects?: Array<{
    id: number;
    code: string;
    name: string;
    roleScope?: string | null;
    ownerUserId?: number | null;
    isActive?: number;
  }>;
}): GradeSubjectOption[] {
  const baseList: GradeSubjectOption[] =
    params.scope === 'guru_mapel'
      ? [...GURU_MAPEL_PRESET_SUBJECTS]
      : params.scope === 'guru_kelas'
        ? [...WALI_KELAS_PRESET_SUBJECTS]
        : [...ALL_PRESET_GRADE_SUBJECTS];

  const seenCodes = new Set(baseList.map((s) => s.code.toUpperCase()));
  const seenNames = new Set(baseList.map((s) => s.name.trim().toLowerCase()));

  const result: GradeSubjectOption[] = [...baseList];

  for (const cs of params.customSubjects || []) {
    if (cs.isActive === 0) continue;
    // If custom subject has an ownerUserId, show it to its creator or to Admin/Kepsek
    if (
      cs.ownerUserId !== null &&
      cs.ownerUserId !== undefined &&
      Number(cs.ownerUserId) !== params.userId &&
      params.scope !== 'admin' &&
      params.scope !== 'kepala_sekolah'
    ) {
      continue;
    }
    // If it's a school-wide DB subject (ownerUserId == null) while user is guru_mapel or guru_kelas,
    // strictly respect role presets unless explicitly tagged for that role
    if (cs.ownerUserId === null || cs.ownerUserId === undefined) {
      const csRole = String(cs.roleScope || 'all');
      if (params.scope === 'guru_mapel' && csRole !== 'guru_mapel' && csRole !== 'both') continue;
      if (params.scope === 'guru_kelas' && csRole !== 'guru_kelas' && csRole !== 'both') continue;
    }

    const codeUpper = cs.code.trim().toUpperCase();
    const nameLower = cs.name.trim().toLowerCase();
    if (seenCodes.has(codeUpper) || seenNames.has(nameLower)) continue;
    seenCodes.add(codeUpper);
    seenNames.add(nameLower);

    result.push({
      id: cs.id,
      code: codeUpper,
      name: cs.name.trim(),
      roleScope: 'custom',
      isCustom: true,
      ownerUserId: cs.ownerUserId ?? null,
    });
  }

  return result;
}

export function normalizeCustomSubjectInput(input: {
  name: string;
  code?: string;
}): { valid: boolean; error?: string; code: string; name: string } {
  const name = String(input.name || '').trim();
  if (name.length < 2) {
    return { valid: false, error: 'Nama mata pelajaran minimal 2 karakter.', code: '', name: '' };
  }
  if (name.length > 80) {
    return { valid: false, error: 'Nama mata pelajaran maksimal 80 karakter.', code: '', name: '' };
  }

  let code = String(input.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);

  if (!code) {
    const words = name
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 1) {
      code = words[0].slice(0, 6);
    } else {
      code = words.map((w) => w[0]).join('').slice(0, 8);
    }
    if (!code) code = 'MAPEL';
  }

  return { valid: true, code, name };
}

export const KUMER_LM_COUNT = 5;
export const KUMER_TP_PER_LM = 4;

export interface KumerScoreColumnDef {
  key: string;
  section: 'formatif' | 'sumatif_lm' | 'sas';
  lmIndex?: number; // 1..5
  tpIndex?: number; // 1..4
  label: string;
}

export const KUMER_SCORE_COLUMNS: readonly KumerScoreColumnDef[] = (() => {
  const cols: KumerScoreColumnDef[] = [];
  for (let lm = 1; lm <= KUMER_LM_COUNT; lm++) {
    for (let tp = 1; tp <= KUMER_TP_PER_LM; tp++) {
      cols.push({
        key: `lm${lm}_tp${tp}`,
        section: 'formatif',
        lmIndex: lm,
        tpIndex: tp,
        label: `TP${tp}`,
      });
    }
  }
  for (let lm = 1; lm <= KUMER_LM_COUNT; lm++) {
    cols.push({
      key: `sum_lm${lm}`,
      section: 'sumatif_lm',
      lmIndex: lm,
      label: `LM${lm}`,
    });
  }
  cols.push({
    key: 'sas',
    section: 'sas',
    label: 'SAS',
  });
  return cols;
})();

export type KumerScoreMap = Record<string, number | null>;

export function parseKumerScoreValue(raw: unknown): { valid: boolean; value: number | null; error?: string } {
  if (raw === null || raw === undefined) return { valid: true, value: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { valid: false, value: null, error: 'Nilai tidak valid.' };
    if (raw < 0 || raw > 100) return { valid: false, value: null, error: 'Nilai harus 0–100.' };
    return { valid: true, value: Math.round(raw * 100) / 100 };
  }
  const clean = String(raw).trim();
  if (!clean || clean === '-') return { valid: true, value: null };
  const norm = clean.replace(/\s+/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(norm)) {
    return { valid: false, value: null, error: `Format nilai "${clean}" tidak valid.` };
  }
  const num = Number(norm);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return { valid: false, value: null, error: `Nilai "${clean}" harus antara 0 sampai 100.` };
  }
  return { valid: true, value: Math.round(num * 100) / 100 };
}

export function sanitizeKumerScoreMap(raw: unknown): KumerScoreMap {
  const out: KumerScoreMap = {};
  if (!raw || typeof raw !== 'object') return out;
  const obj = raw as Record<string, unknown>;
  for (const col of KUMER_SCORE_COLUMNS) {
    if (col.key in obj) {
      const parsed = parseKumerScoreValue(obj[col.key]);
      if (parsed.valid && parsed.value !== null) {
        out[col.key] = parsed.value;
      }
    }
  }
  return out;
}

export interface KumerStudentSummary {
  formatifFilled: number;
  formatifAvg: number | null;
  sumatifLmFilled: number;
  sumatifLmAvg: number | null;
  sas: number | null;
  nilaiAkhirPreview: number | null;
}

export function computeKumerStudentSummary(scores: KumerScoreMap): KumerStudentSummary {
  const formVals: number[] = [];
  const sumVals: number[] = [];

  for (const col of KUMER_SCORE_COLUMNS) {
    const val = scores[col.key];
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    if (col.section === 'formatif') formVals.push(val);
    else if (col.section === 'sumatif_lm') sumVals.push(val);
  }

  const sas = typeof scores.sas === 'number' && Number.isFinite(scores.sas) ? scores.sas : null;
  const formatifAvg =
    formVals.length > 0
      ? Math.round((formVals.reduce((a, b) => a + b, 0) / formVals.length) * 100) / 100
      : null;
  const sumatifLmAvg =
    sumVals.length > 0
      ? Math.round((sumVals.reduce((a, b) => a + b, 0) / sumVals.length) * 100) / 100
      : null;

  // Compute preview final grade from available components (Sumatif LM & SAS, falling back to formatif if only formatif filled)
  const parts: number[] = [];
  if (sumatifLmAvg !== null) parts.push(sumatifLmAvg);
  if (sas !== null) parts.push(sas);
  if (parts.length === 0 && formatifAvg !== null) parts.push(formatifAvg);

  const nilaiAkhirPreview =
    parts.length > 0 ? Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) / 100 : null;

  return {
    formatifFilled: formVals.length,
    formatifAvg,
    sumatifLmFilled: sumVals.length,
    sumatifLmAvg,
    sas,
    nilaiAkhirPreview,
  };
}

const ROMAN_GRADE_MAP: Record<string, string> = {
  '1': 'I',
  '2': 'II',
  '3': 'III',
  '4': 'IV',
  '5': 'V',
  '6': 'VI',
};

export function formatKumerRomanClassName(className: string | null | undefined): string {
  const raw = String(className || '').trim().toUpperCase();
  if (!raw) return '-';
  const match = /^([1-6])\s*([A-Z0-9]*)$/.exec(raw);
  if (!match) return raw;
  const roman = ROMAN_GRADE_MAP[match[1]] || match[1];
  return match[2] ? `${roman} ${match[2]}` : roman;
}

export function formatKumerSemesterRoman(semester: string | null | undefined): string {
  return String(semester || '').toLowerCase() === 'genap' ? 'II' : 'I';
}
