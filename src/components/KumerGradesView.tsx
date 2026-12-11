import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  FileSpreadsheet,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  apiFetch,
  downloadFileAuthenticated,
  fetchPreviewBlobUrl,
} from '../api/client';
import type {
  AcademicYear,
  AuthUser,
  KumerGradeEntryRow,
  KumerGradeSheetData,
  KumerPaperSize,
  KumerSubjectOption,
  SchoolClass,
  SchoolSettings,
} from '../types';

interface KumerGradesViewProps {
  user: AuthUser;
  settings: SchoolSettings;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}

interface ScoreColumnMeta {
  key: string;
  section: 'formatif' | 'sumatif_lm' | 'sas';
  lmIndex?: number;
  tpIndex?: number;
  label: string;
}

const KUMER_COLUMNS: ScoreColumnMeta[] = (() => {
  const cols: ScoreColumnMeta[] = [];
  for (let lm = 1; lm <= 5; lm++) {
    for (let tp = 1; tp <= 4; tp++) {
      cols.push({
        key: `lm${lm}_tp${tp}`,
        section: 'formatif',
        lmIndex: lm,
        tpIndex: tp,
        label: `TP${tp}`,
      });
    }
  }
  for (let lm = 1; lm <= 5; lm++) {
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

function parseCellScore(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-') return { valid: true, value: null };
  const norm = trimmed.replace(/\s+/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(norm)) return { valid: false, value: null };
  const num = Number(norm);
  if (!Number.isFinite(num) || num < 0 || num > 100) return { valid: false, value: null };
  return { valid: true, value: Math.round(num * 100) / 100 };
}

function computePreviewAverage(scores: Record<string, number | null>): number | null {
  const formVals: number[] = [];
  const sumVals: number[] = [];
  for (const c of KUMER_COLUMNS) {
    const v = scores[c.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (c.section === 'formatif') formVals.push(v);
    else if (c.section === 'sumatif_lm') sumVals.push(v);
  }
  const sas = typeof scores.sas === 'number' && Number.isFinite(scores.sas) ? scores.sas : null;
  const formAvg = formVals.length ? formVals.reduce((a, b) => a + b, 0) / formVals.length : null;
  const sumAvg = sumVals.length ? sumVals.reduce((a, b) => a + b, 0) / sumVals.length : null;
  const parts: number[] = [];
  if (sumAvg !== null) parts.push(sumAvg);
  if (sas !== null) parts.push(sas);
  if (parts.length === 0 && formAvg !== null) parts.push(formAvg);
  if (parts.length === 0) return null;
  return Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) / 100;
}

function formatSemesterRoman(sem: string): string {
  return sem === 'Genap' ? 'II' : 'I';
}

function formatScopeBadge(scope: string): { label: string; desc: string } {
  if (scope === 'guru_mapel') {
    return {
      label: 'Mode Guru Mata Pelajaran',
      desc: 'Menampilkan mata pelajaran wajib PAI, PJOK, PAKDBP dan mata pelajaran tambahan Anda.',
    };
  }
  if (scope === 'guru_kelas') {
    return {
      label: 'Mode Guru Wali Kelas',
      desc: 'Menampilkan mata pelajaran wali kelas SD Kurikulum Merdeka dan mata pelajaran tambahan Anda.',
    };
  }
  return {
    label: 'Mode Administrator / Kepala Sekolah',
    desc: 'Menampilkan seluruh mata pelajaran kelas dan mata pelajaran khusus guru.',
  };
}

export const KumerGradesView: React.FC<KumerGradesViewProps> = ({ user, settings, notify }) => {
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [importing, setImporting] = useState(false);

  const [teacherScope, setTeacherScope] = useState<string>('guru_kelas');
  const [academicYears, setAcademicYears] = useState<AcademicYear[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [subjects, setSubjects] = useState<KumerSubjectOption[]>([]);

  const [selectedAyId, setSelectedAyId] = useState<number>(1);
  const [selectedSemester, setSelectedSemester] = useState<'Ganjil' | 'Genap'>('Ganjil');
  const [selectedClassId, setSelectedClassId] = useState<number>(0);
  const [selectedSubjectKey, setSelectedSubjectKey] = useState<string>('PAI');
  const [paperSize, setPaperSize] = useState<KumerPaperSize>('A4');

  const [sheet, setSheet] = useState<KumerGradeSheetData | null>(null);
  const [entries, setEntries] = useState<KumerGradeEntryRow[]>([]);
  const [draftScores, setDraftScores] = useState<Record<number, Record<string, string>>>({});
  const [dirty, setDirty] = useState(false);

  // Editable sheet metadata (signatures / date)
  const [metaForm, setMetaForm] = useState({
    teacher_name: '',
    teacher_nip: '',
    teacher_role_label: 'Wali Kelas',
    document_date: '',
  });

  // Add custom subject modal
  const [showAddSubjectModal, setShowAddSubjectModal] = useState(false);
  const [newSubjectForm, setNewSubjectForm] = useState({ name: '', code: '' });
  const [addingSubject, setAddingSubject] = useState(false);

  // Delete custom subject confirm modal
  const [deleteSubjectTarget, setDeleteSubjectTarget] = useState<KumerSubjectOption | null>(null);

  // PDF Preview Modal
  const [previewPdfUrl, setPreviewPdfUrl] = useState<string>('');
  const [loadingPdf, setLoadingPdf] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cellRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const activeSubject = useMemo(
    () => subjects.find((s) => s.code === selectedSubjectKey) || subjects[0] || null,
    [subjects, selectedSubjectKey],
  );

  const loadOptions = useCallback(async () => {
    setLoadingOptions(true);
    try {
      const res = await apiFetch<{
        teacher_scope: string;
        assigned_class_ids: number[];
        default_class_id: number;
        academic_years: AcademicYear[];
        classes: SchoolClass[];
        subjects: KumerSubjectOption[];
      }>('/api/grades/options');

      setTeacherScope(res.teacher_scope || 'guru_kelas');
      setAcademicYears(res.academic_years || []);
      setClasses(res.classes || []);
      setSubjects(res.subjects || []);

      const activeAy = res.academic_years.find((a) => a.is_active === 1) || res.academic_years[0];
      if (activeAy) {
        setSelectedAyId(activeAy.id);
        setSelectedSemester(activeAy.active_semester === 'Genap' ? 'Genap' : 'Ganjil');
      }
      if (res.default_class_id) {
        setSelectedClassId(res.default_class_id);
      } else if (res.classes[0]) {
        setSelectedClassId(res.classes[0].id);
      }
      if (res.subjects.length > 0) {
        setSelectedSubjectKey((prev) =>
          res.subjects.some((s) => s.code === prev) ? prev : res.subjects[0].code,
        );
      }
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoadingOptions(false);
    }
  }, [notify]);

  useEffect(() => {
    loadOptions();
  }, [loadOptions]);

  const loadSheet = useCallback(async () => {
    if (!selectedAyId || !selectedClassId || !activeSubject) return;
    setLoadingSheet(true);
    try {
      const qs = new URLSearchParams({
        academic_year_id: String(selectedAyId),
        semester: selectedSemester,
        class_id: String(selectedClassId),
        subject_key: activeSubject.code,
        subject_name: activeSubject.name,
      });
      const res = await apiFetch<{ sheet: KumerGradeSheetData; entries: KumerGradeEntryRow[] }>(
        `/api/grades/sheet?${qs.toString()}`,
      );
      setSheet(res.sheet);
      setEntries(res.entries);

      const nextDraft: Record<number, Record<string, string>> = {};
      for (const row of res.entries) {
        const map: Record<string, string> = {};
        for (const col of KUMER_COLUMNS) {
          const val = row.scores[col.key];
          map[col.key] = typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
        }
        nextDraft[row.student_id] = map;
      }
      setDraftScores(nextDraft);
      setMetaForm({
        teacher_name: res.sheet.teacher_name || '',
        teacher_nip: res.sheet.teacher_nip || '',
        teacher_role_label: res.sheet.teacher_role_label || 'Wali Kelas',
        document_date: res.sheet.document_date || '',
      });
      setDirty(false);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoadingSheet(false);
    }
  }, [selectedAyId, selectedSemester, selectedClassId, activeSubject, notify]);

  useEffect(() => {
    if (!loadingOptions && activeSubject) {
      loadSheet();
    }
  }, [loadingOptions, activeSubject, loadSheet]);

  useEffect(() => {
    return () => {
      if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl);
    };
  }, [previewPdfUrl]);

  const handleCellChange = (studentId: number, colKey: string, val: string) => {
    setDraftScores((prev) => ({
      ...prev,
      [studentId]: {
        ...(prev[studentId] || {}),
        [colKey]: val,
      },
    }));
    setDirty(true);
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    colIdx: number,
  ) => {
    let nextRow = rowIdx;
    let nextCol = colIdx;
    if (e.key === 'ArrowRight') nextCol += 1;
    else if (e.key === 'ArrowLeft') nextCol -= 1;
    else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      nextRow += 1;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      nextRow -= 1;
    } else {
      return;
    }

    if (nextRow < 0 || nextRow >= entries.length) return;
    if (nextCol < 0 || nextCol >= KUMER_COLUMNS.length) return;
    const targetStudent = entries[nextRow];
    const targetCol = KUMER_COLUMNS[nextCol];
    if (!targetStudent || !targetCol) return;
    const targetEl = cellRefs.current[`${targetStudent.student_id}:${targetCol.key}`];
    if (targetEl) {
      e.preventDefault();
      targetEl.focus();
      targetEl.select();
    }
  };

  const handleCellPaste = (
    e: React.ClipboardEvent<HTMLInputElement>,
    startRowIdx: number,
    startColIdx: number,
  ) => {
    const text = e.clipboardData.getData('text');
    if (!text || (!text.includes('\t') && !text.includes('\n'))) return;
    e.preventDefault();

    const pastedRows = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .filter((line, i, arr) => i < arr.length - 1 || line.length > 0);

    setDraftScores((prev) => {
      const next = { ...prev };
      pastedRows.forEach((line, rOffset) => {
        const stu = entries[startRowIdx + rOffset];
        if (!stu) return;
        const cells = line.split('\t');
        const updatedRow = { ...(next[stu.student_id] || {}) };
        cells.forEach((rawVal, cOffset) => {
          const col = KUMER_COLUMNS[startColIdx + cOffset];
          if (!col) return;
          updatedRow[col.key] = rawVal.trim();
        });
        next[stu.student_id] = updatedRow;
      });
      return next;
    });
    setDirty(true);
    notify('info', 'Data nilai dari clipboard ditempelkan ke tabel.');
  };

  const buildPayloadEntries = (): {
    valid: boolean;
    error?: string;
    payload: Array<{ student_id: number; scores: Record<string, number | null> }>;
  } => {
    const payload: Array<{ student_id: number; scores: Record<string, number | null> }> = [];
    for (const stu of entries) {
      const rowDraft = draftScores[stu.student_id] || {};
      const scores: Record<string, number | null> = {};
      for (const col of KUMER_COLUMNS) {
        const raw = rowDraft[col.key] ?? '';
        const parsed = parseCellScore(raw);
        if (!parsed.valid) {
          return {
            valid: false,
            error: `Nilai ${stu.full_name} pada kolom ${col.key.toUpperCase()} tidak valid ("${raw}"). Gunakan angka 0–100.`,
            payload: [],
          };
        }
        if (parsed.value !== null) {
          scores[col.key] = parsed.value;
        }
      }
      payload.push({ student_id: stu.student_id, scores });
    }
    return { valid: true, payload };
  };

  const handleSaveScores = async (): Promise<boolean> => {
    if (!activeSubject) return false;
    const built = buildPayloadEntries();
    if (!built.valid) {
      notify('error', built.error || 'Terdapat nilai tidak valid.');
      return false;
    }
    setSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/grades/entries', {
        method: 'PUT',
        body: JSON.stringify({
          academic_year_id: selectedAyId,
          semester: selectedSemester,
          class_id: selectedClassId,
          subject_key: activeSubject.code,
          subject_name: activeSubject.name,
          entries: built.payload,
        }),
      });
      setDirty(false);
      notify('success', res.message || 'Daftar nilai berhasil disimpan.');
      await loadSheet();
      return true;
    } catch (err) {
      notify('error', (err as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubject) return;
    setSavingMeta(true);
    try {
      const res = await apiFetch<{ sheet: KumerGradeSheetData; message: string }>('/api/grades/sheet/meta', {
        method: 'PUT',
        body: JSON.stringify({
          academic_year_id: selectedAyId,
          semester: selectedSemester,
          class_id: selectedClassId,
          subject_key: activeSubject.code,
          subject_name: activeSubject.name,
          ...metaForm,
        }),
      });
      setSheet(res.sheet);
      notify('success', res.message || 'Identitas format nilai diperbarui.');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubjectForm.name.trim()) return;
    setAddingSubject(true);
    try {
      const res = await apiFetch<{ subject: KumerSubjectOption; message: string }>('/api/grades/subjects', {
        method: 'POST',
        body: JSON.stringify({
          name: newSubjectForm.name.trim(),
          code: newSubjectForm.code.trim() || undefined,
        }),
      });
      setSubjects((prev) => [...prev, res.subject]);
      setSelectedSubjectKey(res.subject.code);
      setNewSubjectForm({ name: '', code: '' });
      setShowAddSubjectModal(false);
      notify('success', res.message);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setAddingSubject(false);
    }
  };

  const handleDeleteCustomSubject = async () => {
    if (!deleteSubjectTarget?.id) return;
    try {
      const res = await apiFetch<{ message: string }>(`/api/grades/subjects/${deleteSubjectTarget.id}`, {
        method: 'DELETE',
      });
      const remaining = subjects.filter((s) => s.id !== deleteSubjectTarget.id);
      setSubjects(remaining);
      if (remaining[0]) setSelectedSubjectKey(remaining[0].code);
      setDeleteSubjectTarget(null);
      notify('success', res.message || 'Mata pelajaran berhasil dihapus.');
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const buildQueryString = (overridePaperSize?: KumerPaperSize) => {
    const chosenPaper = overridePaperSize || paperSize;
    const qs = new URLSearchParams({
      academic_year_id: String(selectedAyId),
      semester: selectedSemester,
      class_id: String(selectedClassId),
      subject_key: activeSubject?.code || 'PAI',
      subject_name: activeSubject?.name || 'Pendidikan Agama Islam',
      paper_size: chosenPaper,
    });
    return qs.toString();
  };

  const handleOpenPdfPreview = async (overridePaperSize?: KumerPaperSize) => {
    if (dirty) {
      const ok = await handleSaveScores();
      if (!ok) return;
    }
    const targetPaper = overridePaperSize || paperSize;
    setLoadingPdf(true);
    try {
      if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl);
      const url = await fetchPreviewBlobUrl(`/api/grades/export-pdf?${buildQueryString(targetPaper)}&inline=1`);
      setPreviewPdfUrl(url);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoadingPdf(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (dirty) {
      const ok = await handleSaveScores();
      if (!ok) return;
    }
    try {
      await downloadFileAuthenticated(
        `/api/grades/export-pdf?${buildQueryString()}`,
        `Daftar_Nilai_Kumer_${activeSubject?.code || 'MAPEL'}_${sheet?.class_name || 'Kelas'}_Portrait_${paperSize}.pdf`,
      );
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleExportExcel = async () => {
    if (dirty) {
      const ok = await handleSaveScores();
      if (!ok) return;
    }
    try {
      await downloadFileAuthenticated(
        `/api/grades/export-excel?${buildQueryString()}`,
        `Daftar_Nilai_Kumer_${activeSubject?.code || 'MAPEL'}_${sheet?.class_name || 'Kelas'}_Portrait_${paperSize}.xlsx`,
      );
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeSubject) return;
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('academic_year_id', String(selectedAyId));
      fd.append('semester', selectedSemester);
      fd.append('class_id', String(selectedClassId));
      fd.append('subject_key', activeSubject.code);
      fd.append('subject_name', activeSubject.name);
      const res = await apiFetch<{ message: string }>('/api/grades/import-excel', {
        method: 'POST',
        body: fd,
      });
      notify('success', res.message || 'Impor Excel berhasil.');
      await loadSheet();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const scopeInfo = formatScopeBadge(teacherScope);
  const canDeleteSelectedSubject = Boolean(
    activeSubject?.isCustom &&
      activeSubject.id &&
      (user.roleCode === 'admin' || activeSubject.ownerUserId === user.id),
  );

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <BookOpen className="w-5 h-5 text-[#0B4EA2]" />
            <h2 className="text-xl font-bold text-slate-900">
              Daftar Nilai Kurikulum Merdeka
            </h2>
            <span className="px-2.5 py-0.5 text-[11px] font-semibold bg-sky-50 text-[#0B4EA2] border border-sky-200 rounded-md">
              {scopeInfo.label}
            </span>
          </div>
          <p className="text-xs text-slate-600">
            Format penilaian otomatis (Formatif LM 1–5 / TP 1–4, Sumatif Lingkup Materi LM1–LM5, dan Sumatif Akhir Semester) sesuai standar SDN Duri Kosambi 04 Pagi. {scopeInfo.desc}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => setShowAddSubjectModal(true)}
            className="px-3 py-2 text-xs font-semibold bg-white border border-[#0B4EA2] text-[#0B4EA2] hover:bg-sky-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            Tambah Mata Pelajaran
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="px-3 py-2 text-xs font-semibold bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 shrink-0" />
            {importing ? 'Mengimpor...' : 'Import Excel'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={handleImportExcel}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3 py-2 text-xs font-semibold bg-[#007D99] hover:bg-[#00667D] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
            Export Excel
          </button>
          <button
            type="button"
            onClick={() => handleOpenPdfPreview()}
            disabled={loadingPdf || classes.length === 0}
            className="px-3 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Printer className="w-3.5 h-3.5 shrink-0" />
            {loadingPdf ? 'Menyiapkan PDF...' : `Pratinjau & Cetak Portrait (${paperSize})`}
          </button>
          <button
            type="button"
            onClick={handleSaveScores}
            disabled={saving || classes.length === 0}
            className="px-3.5 py-2 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5 shrink-0" />
            {saving ? 'Menyimpan...' : dirty ? 'Simpan Nilai *' : 'Simpan Nilai'}
          </button>
        </div>
      </div>

      {/* Filter Selectors */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div>
          <label htmlFor="kumer-ay" className="block text-xs font-semibold text-slate-700 mb-1">
            Tahun Pelajaran
          </label>
          <select
            id="kumer-ay"
            value={selectedAyId}
            onChange={(e) => setSelectedAyId(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            {academicYears.map((ay) => (
              <option key={ay.id} value={ay.id}>
                {ay.name} {ay.is_active === 1 ? '(Aktif)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kumer-semester" className="block text-xs font-semibold text-slate-700 mb-1">
            Semester
          </label>
          <select
            id="kumer-semester"
            value={selectedSemester}
            onChange={(e) => setSelectedSemester(e.target.value === 'Genap' ? 'Genap' : 'Ganjil')}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="Ganjil">Semester I (Ganjil)</option>
            <option value="Genap">Semester II (Genap)</option>
          </select>
        </div>

        <div>
          <label htmlFor="kumer-class" className="block text-xs font-semibold text-slate-700 mb-1">
            {teacherScope === 'guru_kelas' ? 'Kelas Wali (Pegangan Anda)' : 'Kelas Ampu'}
          </label>
          <select
            id="kumer-class"
            value={selectedClassId}
            disabled={classes.length <= 1}
            onChange={(e) => setSelectedClassId(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-50 disabled:text-slate-700"
          >
            {classes.length === 0 ? (
              <option value={0}>Belum ada kelas ampu</option>
            ) : (
              classes.map((c) => (
                <option key={c.id} value={c.id}>
                  Kelas {c.name} ({c.student_count ?? 0} Siswa)
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label htmlFor="kumer-subject" className="block text-xs font-semibold text-slate-700 mb-1">
            Mata Pelajaran ({subjects.length} tersedia)
          </label>
          <div className="flex gap-1.5">
            <select
              id="kumer-subject"
              value={activeSubject?.code || ''}
              onChange={(e) => setSelectedSubjectKey(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              {subjects.map((subj) => (
                <option key={subj.code} value={subj.code}>
                  {subj.name} ({subj.code}){subj.isCustom ? ' ★ Tambahan' : ''}
                </option>
              ))}
            </select>
            {canDeleteSelectedSubject && (
              <button
                type="button"
                title={`Hapus mata pelajaran ${activeSubject?.name}`}
                aria-label={`Hapus mata pelajaran ${activeSubject?.name}`}
                onClick={() => activeSubject && setDeleteSubjectTarget(activeSubject)}
                className="px-2.5 py-2 border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 rounded-lg cursor-pointer shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="kumer-paper-size" className="block text-xs font-semibold text-slate-700 mb-1">
            Ukuran Kertas Cetak (Portrait)
          </label>
          <select
            id="kumer-paper-size"
            value={paperSize}
            onChange={(e) => setPaperSize(e.target.value === 'F4' ? 'F4' : 'A4')}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-medium"
          >
            <option value="A4">Portrait A4 (21 × 29,7 cm)</option>
            <option value="F4">Portrait F4 (21,5 × 33 cm)</option>
          </select>
        </div>
      </div>

      {/* Document Header Preview + Spreadsheet */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* Sheet Header mimicking the official PDF */}
        <div className="p-5 border-b border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <div className="text-sm font-bold tracking-wide text-slate-900 uppercase">
                DAFTAR NILAI KURIKULUM MERDEKA — {settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI'}
              </div>
              <div className="text-xs text-slate-600 mt-1 flex flex-wrap gap-x-6 gap-y-1">
                <span>
                  <strong>KELAS / SEMESTER:</strong> {sheet?.roman_class_name || '-'} /{' '}
                  {formatSemesterRoman(selectedSemester)} ({selectedSemester})
                </span>
                <span>
                  <strong>MATA PELAJARAN:</strong> {activeSubject?.name || '-'}
                </span>
                <span>
                  <strong>TAHUN PELAJARAN:</strong> {sheet?.academic_year_name || '-'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs">
              {dirty && (
                <span className="px-2.5 py-1 bg-amber-50 border border-amber-200 text-amber-800 rounded font-semibold">
                  Perubahan belum disimpan
                </span>
              )}
              <button
                type="button"
                onClick={loadSheet}
                disabled={loadingSheet}
                className="px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingSheet ? 'animate-spin' : ''}`} />
                Muat Ulang
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Tips cepat: Gunakan tombol panah / Enter untuk berpindah antar sel nilai, atau salin-tempel (Paste) langsung dari Excel/Google Sheets. Kosongkan sel untuk nilai yang belum diambil (rentang 0–100).
          </p>
        </div>

        {/* Spreadsheet Table */}
        {loadingSheet || loadingOptions ? (
          <div className="p-12 text-center text-sm text-slate-500">
            Menyiapkan format Daftar Nilai Kurikulum Merdeka...
          </div>
        ) : classes.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            Akun Anda belum ditetapkan kelas ampu di Manajemen Pengguna. Hubungi Administrator sekolah jika kelas pegangan Anda belum terhubung.
          </div>
        ) : entries.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            Belum ada siswa aktif pada kelas ini. Tambahkan siswa di menu Data Siswa terlebih dahulu.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                {/* Row 1 */}
                <tr className="bg-[#0B4EA2] text-white text-center font-bold">
                  <th
                    rowSpan={3}
                    className="sticky left-0 z-20 bg-[#0B4EA2] border border-slate-300 px-2 py-2 min-w-[44px]"
                  >
                    NO.
                    <br />
                    URUT
                  </th>
                  <th
                    rowSpan={3}
                    className="sticky left-[44px] z-20 bg-[#0B4EA2] border border-slate-300 px-2 py-2 min-w-[82px]"
                  >
                    NO.
                    <br />
                    INDUK
                  </th>
                  <th
                    rowSpan={3}
                    className="sticky left-[126px] z-20 bg-[#0B4EA2] border border-slate-300 px-3 py-2 min-w-[200px] text-left shadow-[2px_0_4px_-2px_rgba(0,0,0,0.2)]"
                  >
                    NAMA PESERTA DIDIK
                  </th>
                  <th colSpan={20} className="border border-slate-300 py-1.5 bg-[#0B4EA2]">
                    FORMATIF
                  </th>
                  <th colSpan={5} rowSpan={2} className="border border-slate-300 py-1.5 px-2 bg-[#007D99]">
                    SUMATIF
                    <br />
                    LINGKUP MATERI
                  </th>
                  <th rowSpan={3} className="border border-slate-300 px-2 py-2 min-w-[78px] bg-[#00667D]">
                    SUMATIF
                    <br />
                    AKHIR
                    <br />
                    SEMESTER
                  </th>
                  <th rowSpan={3} className="border border-slate-300 px-2 py-2 min-w-[58px] bg-slate-800">
                    Rata²
                  </th>
                </tr>

                {/* Row 2 */}
                <tr className="bg-sky-50 text-slate-800 text-center font-bold">
                  {[1, 2, 3, 4, 5].map((lm) => (
                    <th key={lm} colSpan={4} className="border border-slate-300 py-1 px-1 whitespace-nowrap">
                      Lingkup Materi {lm}
                    </th>
                  ))}
                </tr>

                {/* Row 3 */}
                <tr className="bg-slate-100 text-slate-700 text-center font-semibold">
                  {[1, 2, 3, 4, 5].map((lm) =>
                    [1, 2, 3, 4].map((tp) => (
                      <th key={`lm${lm}-tp${tp}`} className="border border-slate-300 py-1 px-1 min-w-[46px]">
                        TP{tp}
                      </th>
                    )),
                  )}
                  {[1, 2, 3, 4, 5].map((lm) => (
                    <th key={`sum-lm${lm}`} className="border border-slate-300 py-1 px-1 min-w-[48px] bg-teal-50 text-teal-900">
                      LM{lm}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entries.map((stu, rIdx) => {
                  const rowDraft = draftScores[stu.student_id] || {};
                  const numericMap: Record<string, number | null> = {};
                  let rowInvalid = false;
                  for (const c of KUMER_COLUMNS) {
                    const p = parseCellScore(rowDraft[c.key] ?? '');
                    if (!p.valid) rowInvalid = true;
                    numericMap[c.key] = p.valid ? p.value : null;
                  }
                  const avg = computePreviewAverage(numericMap);
                  const rowBg = rIdx % 2 === 0 ? 'bg-white' : 'bg-slate-50/60';

                  return (
                    <tr key={stu.student_id} className={`${rowBg} hover:bg-sky-50/40`}>
                      <td
                        className={`sticky left-0 z-10 ${rowBg} border border-slate-200 px-2 py-1 text-center font-mono text-slate-600 tabular-nums`}
                      >
                        {rIdx + 1}
                      </td>
                      <td
                        className={`sticky left-[44px] z-10 ${rowBg} border border-slate-200 px-2 py-1 text-center font-mono text-slate-700 tabular-nums`}
                      >
                        {stu.nis}
                      </td>
                      <td
                        className={`sticky left-[126px] z-10 ${rowBg} border border-slate-200 px-3 py-1 font-medium text-slate-900 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]`}
                      >
                        {stu.full_name}
                      </td>

                      {KUMER_COLUMNS.map((col, cIdx) => {
                        const valStr = rowDraft[col.key] ?? '';
                        const parsed = parseCellScore(valStr);
                        const isInvalid = !parsed.valid;
                        return (
                          <td
                            key={col.key}
                            className={`border border-slate-200 p-0 ${
                              col.section === 'sumatif_lm'
                                ? 'bg-teal-50/30'
                                : col.section === 'sas'
                                  ? 'bg-sky-50/40'
                                  : ''
                            }`}
                          >
                            <input
                              ref={(el) => {
                                cellRefs.current[`${stu.student_id}:${col.key}`] = el;
                              }}
                              type="text"
                              inputMode="decimal"
                              aria-label={`${stu.full_name} ${col.key}`}
                              value={valStr}
                              onChange={(e) => handleCellChange(stu.student_id, col.key, e.target.value)}
                              onKeyDown={(e) => handleCellKeyDown(e, rIdx, cIdx)}
                              onPaste={(e) => handleCellPaste(e, rIdx, cIdx)}
                              className={`w-full h-7 px-1 text-center font-mono text-xs tabular-nums focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#0B4EA2] bg-transparent ${
                                isInvalid ? 'bg-red-100 text-red-700 font-bold' : 'text-slate-900'
                              }`}
                            />
                          </td>
                        );
                      })}

                      <td
                        className={`border border-slate-200 px-2 py-1 text-center font-mono font-bold tabular-nums ${
                          rowInvalid ? 'text-red-600' : 'text-[#0B4EA2]'
                        }`}
                      >
                        {avg !== null ? avg.toFixed(1) : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer Legend & Signature Meta Editor */}
        <form
          onSubmit={handleSaveMeta}
          className="p-5 bg-slate-50 border-t border-slate-200 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600">
            <div>
              <strong>Keterangan:</strong> TP = Tujuan Pembelajaran · LM = Lingkup Materi
            </div>
            <div className="text-[11px] text-slate-500">
              Identitas di bawah akan otomatis dicetak pada bagian tanda tangan PDF &amp; Excel.
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label htmlFor="meta-role" className="block text-[11px] font-semibold text-slate-700 mb-1">
                Jabatan Penandatangan
              </label>
              <select
                id="meta-role"
                value={metaForm.teacher_role_label}
                onChange={(e) => setMetaForm({ ...metaForm, teacher_role_label: e.target.value })}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="Wali Kelas">Wali Kelas</option>
                <option value="Guru Mata Pelajaran">Guru Mata Pelajaran</option>
              </select>
            </div>
            <div>
              <label htmlFor="meta-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                Nama Guru / Wali Kelas
              </label>
              <input
                id="meta-name"
                type="text"
                value={metaForm.teacher_name}
                onChange={(e) => setMetaForm({ ...metaForm, teacher_name: e.target.value })}
                placeholder="Nama lengkap beserta gelar"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label htmlFor="meta-nip" className="block text-[11px] font-semibold text-slate-700 mb-1">
                NIP Guru
              </label>
              <input
                id="meta-nip"
                type="text"
                value={metaForm.teacher_nip}
                onChange={(e) => setMetaForm({ ...metaForm, teacher_nip: e.target.value })}
                placeholder="Kosongkan jika belum ada"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
              />
            </div>
            <div>
              <label htmlFor="meta-date" className="block text-[11px] font-semibold text-slate-700 mb-1">
                Tanggal Dokumen (Opsional)
              </label>
              <input
                id="meta-date"
                type="text"
                value={metaForm.document_date}
                onChange={(e) => setMetaForm({ ...metaForm, document_date: e.target.value })}
                placeholder="mis. Jakarta, 19 Desember 2026"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <button
                type="submit"
                disabled={savingMeta}
                className="w-full px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 rounded-lg cursor-pointer disabled:opacity-50"
              >
                {savingMeta ? 'Menyimpan...' : 'Simpan Identitas Cetak'}
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-slate-700">
            <div>
              <div className="text-slate-500">Mengetahui,</div>
              <div className="font-semibold">Kepala sekolah</div>
              <div className="mt-4 font-bold">{settings.signer_name || 'SUKAESIH, S.Pd'}</div>
              <div className="font-mono text-[11px] text-slate-500">
                NIP. {settings.signer_nip || '197001051996062001'}
              </div>
            </div>
            <div className="sm:text-right">
              <div className="text-slate-500">{metaForm.document_date || 'Jakarta, ........................'}</div>
              <div className="font-semibold">{metaForm.teacher_role_label}</div>
              <div className="mt-4 font-bold">{metaForm.teacher_name || '............................................'}</div>
              <div className="font-mono text-[11px] text-slate-500">
                NIP. {metaForm.teacher_nip || '................................'}
              </div>
            </div>
          </div>
        </form>
      </div>

      {/* Add Custom Subject Modal */}
      {showAddSubjectModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Tambah Mata Pelajaran Sendiri</h3>
              <button
                type="button"
                aria-label="Tutup modal tambah mata pelajaran"
                onClick={() => setShowAddSubjectModal(false)}
                className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Tambahkan mata pelajaran khusus apabila belum tersedia pada daftar otomatis Anda. Mata pelajaran baru langsung dapat digunakan untuk pengisian nilai dan cetak PDF/Excel.
            </p>
            <form onSubmit={handleAddSubject} className="space-y-3">
              <div>
                <label htmlFor="custom-subj-name" className="block text-xs font-semibold text-slate-700 mb-1">
                  Nama Mata Pelajaran *
                </label>
                <input
                  id="custom-subj-name"
                  type="text"
                  required
                  value={newSubjectForm.name}
                  onChange={(e) => setNewSubjectForm({ ...newSubjectForm, name: e.target.value })}
                  placeholder="Contoh: Koding dan Kecerdasan Artifisial / Bahasa Sunda"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="custom-subj-code" className="block text-xs font-semibold text-slate-700 mb-1">
                  Kode Singkat (Opsional)
                </label>
                <input
                  id="custom-subj-code"
                  type="text"
                  value={newSubjectForm.code}
                  onChange={(e) => setNewSubjectForm({ ...newSubjectForm, code: e.target.value.toUpperCase() })}
                  placeholder="Otomatis dari singkatan nama jika dikosongkan"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono uppercase"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddSubjectModal(false)}
                  className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={addingSubject}
                  className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {addingSubject ? 'Menambahkan...' : 'Simpan Mata Pelajaran'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Custom Subject Confirm Modal */}
      {deleteSubjectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <h3 className="font-bold text-slate-900">Hapus Mata Pelajaran Tambahan</h3>
            <p className="text-sm text-slate-600">
              Hapus mata pelajaran <strong>{deleteSubjectTarget.name}</strong> ({deleteSubjectTarget.code}) dari daftar mata pelajaran Anda?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteSubjectTarget(null)}
                className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleDeleteCustomSubject}
                className="px-4 py-2 text-sm font-semibold bg-red-600 text-white rounded-lg cursor-pointer"
              >
                Hapus
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PDF Preview Modal */}
      {previewPdfUrl && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  Pratinjau Cetak Daftar Nilai Kurikulum Merdeka (Portrait {paperSize})
                </h3>
                <p className="text-xs text-slate-500">
                  {activeSubject?.name} · Kelas {sheet?.class_name} · {sheet?.academic_year_name} ({selectedSemester})
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="kumer-preview-paper" className="sr-only">
                  Ukuran Kertas Pratinjau PDF
                </label>
                <select
                  id="kumer-preview-paper"
                  value={paperSize}
                  onChange={(e) => {
                    const nextSize: KumerPaperSize = e.target.value === 'F4' ? 'F4' : 'A4';
                    setPaperSize(nextSize);
                    void handleOpenPdfPreview(nextSize);
                  }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="A4">Portrait A4 (21 × 29,7 cm)</option>
                  <option value="F4">Portrait F4 (21,5 × 33 cm)</option>
                </select>
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="px-3 py-1.5 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh PDF ({paperSize})
                </button>
                <button
                  type="button"
                  aria-label="Tutup pratinjau PDF"
                  onClick={() => {
                    URL.revokeObjectURL(previewPdfUrl);
                    setPreviewPdfUrl('');
                  }}
                  className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 bg-slate-100 p-4">
              <iframe
                src={previewPdfUrl}
                title="Pratinjau Daftar Nilai Kumer PDF"
                className="w-full h-[74vh] bg-white rounded border border-slate-300"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
