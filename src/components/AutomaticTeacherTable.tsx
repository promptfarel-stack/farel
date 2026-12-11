import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  CheckSquare,
  Download,
  FilePlus2,
  GraduationCap,
  Printer,
  RefreshCw,
  Search,
  Table2,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import {
  filterAndSortTeachers,
  resolveTeacherRoleLabel,
  type AutoTeacherRecord,
} from '../utils/schoolDataTablesLogic';

interface SubjectOption {
  id: number;
  code: string;
  name: string;
}

interface ClassOption {
  id: number;
  name: string;
}

interface AutomaticTeacherTableProps {
  mode?: 'standalone' | 'letter_composer';
  notify?: (type: 'success' | 'error' | 'info', text: string) => void;
  onInsertToTable?: (teachers: AutoTeacherRecord[]) => void;
  onInsertToBody?: (teachers: AutoTeacherRecord[]) => void;
}

function escapeHtml(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function triggerPrintableTableIframe(title: string, subtitle: string, headers: string[], rows: string[][]) {
  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: "Times New Roman", serif; margin: 14mm; color: #111827; font-size: 10.5pt; }
    h1 { font-size: 13pt; margin: 0 0 4px; text-align: center; text-transform: uppercase; }
    p.sub { font-size: 9.5pt; margin: 0 0 12px; text-align: center; color: #374151; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #1f2937; padding: 5px 7px; font-size: 9.5pt; text-align: left; }
    th { background: #f1f5f9; font-weight: bold; }
    td.num, th.num { text-align: center; width: 32px; }
    @page { size: A4 landscape; margin: 12mm; }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p class="sub">${escapeHtml(subtitle)}</p>
  <table>
    <thead>
      <tr>${headers.map((h, i) => `<th class="${i === 0 ? 'num' : ''}">${escapeHtml(h)}</th>`).join('')}</tr>
    </thead>
    <tbody>
      ${rows
        .map(
          (r) =>
            `<tr>${r.map((cell, i) => `<td class="${i === 0 ? 'num' : ''}">${escapeHtml(cell)}</td>`).join('')}</tr>`,
        )
        .join('')}
    </tbody>
  </table>
</body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  iframe.onload = () => {
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => iframe.remove(), 1200);
      }
    }, 150);
  };
  iframe.srcdoc = html;
}

function downloadCsvFile(filename: string, headers: string[], rows: string[][]) {
  const esc = (v: string) => `"${String(v || '').replace(/"/g, '""')}"`;
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export const AutomaticTeacherTable: React.FC<AutomaticTeacherTableProps> = ({
  mode = 'standalone',
  notify,
  onInsertToTable,
  onInsertToBody,
}) => {
  const [rawTeachers, setRawTeachers] = useState<AutoTeacherRecord[]>([]);
  const [subjects, setSubjects] = useState<SubjectOption[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [classId, setClassId] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'inactive'>('active');
  const [sortBy, setSortBy] = useState<'full_name' | 'role_label'>('full_name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(mode === 'letter_composer' ? 15 : 25);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        items: AutoTeacherRecord[];
        subjects?: SubjectOption[];
        classes?: ClassOption[];
      }>('/api/outgoing-letters/teachers-picker?status=all&include_non_teachers=0');
      setRawTeachers(res.items || []);
      setSubjects(res.subjects || []);
      setClasses(res.classes || []);
    } catch (err) {
      notify?.('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredTeachers = useMemo(
    () =>
      filterAndSortTeachers(rawTeachers, {
        q,
        role: roleFilter,
        subjectId,
        classId,
        status: statusFilter,
        onlyTeachingStaff: true,
        sortBy,
        sortDir,
      }),
    [rawTeachers, q, roleFilter, subjectId, classId, statusFilter, sortBy, sortDir],
  );

  useEffect(() => {
    setPage(1);
  }, [q, roleFilter, subjectId, classId, statusFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredTeachers.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedTeachers = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredTeachers.slice(start, start + pageSize);
  }, [filteredTeachers, safePage, pageSize]);

  const selectedTeachers = useMemo(
    () => filteredTeachers.filter((t) => selectedIds.includes(t.id)),
    [filteredTeachers, selectedIds],
  );

  const toggleSort = (field: 'full_name' | 'role_label') => {
    if (sortBy === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir('asc');
    }
  };

  const handleSelectAllFiltered = () => {
    const ids = filteredTeachers.map((t) => t.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedIds.includes(id));
    setSelectedIds(allSelected ? [] : ids);
  };

  const getRowsForExport = () => {
    const targetList = selectedTeachers.length > 0 ? selectedTeachers : filteredTeachers;
    return targetList.map((t, idx) => [
      String(idx + 1),
      t.full_name,
      t.nip || t.nuptk || '-',
      t.role_label || resolveTeacherRoleLabel(t),
      t.subjects_text || '-',
      t.classes_text || '-',
    ]);
  };

  const handleExportCsv = () => {
    const rows = getRowsForExport();
    if (rows.length === 0) {
      notify?.('error', 'Tidak ada data guru untuk diekspor.');
      return;
    }
    downloadCsvFile(
      `tabel_guru_otomatis_${(roleFilter || 'semua').replace(/\s+/g, '_')}.csv`,
      ['No.', 'Nama Lengkap Guru', 'NIP/NUPTK', 'Jabatan', 'Mata Pelajaran', 'Kelas'],
      rows,
    );
    notify?.('success', `${rows.length} baris data guru berhasil diekspor.`);
  };

  const handlePrintTable = () => {
    const rows = getRowsForExport();
    if (rows.length === 0) {
      notify?.('error', 'Tidak ada data guru untuk dicetak.');
      return;
    }
    triggerPrintableTableIframe(
      'Daftar Data Guru Otomatis — SDN Duri Kosambi 04 Pagi',
      `Peran: ${roleFilter || 'Semua Guru'} · Jumlah: ${rows.length} guru`,
      ['No.', 'Nama Lengkap Guru', 'NIP/NUPTK', 'Jabatan', 'Mata Pelajaran', 'Kelas'],
      rows,
    );
  };

  const isEmbedded = mode === 'letter_composer';

  return (
    <div className="space-y-4 min-w-0">
      {/* Header */}
      <div className={`bg-white border border-slate-200 rounded-xl p-4 flex flex-col ${isEmbedded ? '' : 'lg:flex-row lg:items-center lg:justify-between'} gap-3`}>
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <GraduationCap className="w-4 h-4 text-[#007D99] shrink-0" />
            <span>Tabel Data Nama-Nama Guru Otomatis</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Menampilkan seluruh guru terdaftar beserta jabatan (Guru, Guru Mapel, Wali Kelas, Kepala Sekolah), mata pelajaran, dan kelas yang diampu tanpa akun non-guru.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={loadData}
            className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sinkronkan
          </button>
          <button
            type="button"
            onClick={handlePrintTable}
            className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Cetak Tabel
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            Ekspor CSV/Excel
          </button>
        </div>
      </div>

      {/* Filters */}
      <div
        className={`bg-white border border-slate-200 rounded-xl p-3.5 grid gap-2.5 text-xs ${
          isEmbedded ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-6'
        }`}
      >
        <div className="sm:col-span-2 relative min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            aria-label="Cari nama guru"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Cari nama guru, NIP, NUPTK, mapel, atau kelas..."
            className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg bg-white"
          />
        </div>
        <select
          aria-label="Filter jabatan guru"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Jabatan / Peran</option>
          <option value="Guru">Guru</option>
          <option value="Guru Mata Pelajaran">Guru Mata Pelajaran</option>
          <option value="Wali Kelas">Wali Kelas</option>
          <option value="Kepala Sekolah">Kepala Sekolah</option>
        </select>
        <select
          aria-label="Filter mata pelajaran"
          value={subjectId}
          onChange={(e) => setSubjectId(e.target.value)}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Mata Pelajaran</option>
          {subjects.map((sub) => (
            <option key={sub.id} value={sub.id}>
              {sub.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter kelas diampu"
          value={classId}
          onChange={(e) => setClassId(e.target.value)}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Kelas Diampu</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              Kelas {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter status akun guru"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'inactive')}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Status Akun</option>
          <option value="active">Status: Aktif</option>
          <option value="inactive">Status: Nonaktif</option>
        </select>

        <div className={`${isEmbedded ? 'sm:col-span-2' : 'sm:col-span-2 lg:col-span-6'} flex flex-wrap items-center justify-between gap-2 pt-1`}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSelectAllFiltered}
              className="px-2.5 py-1 text-xs font-semibold bg-teal-50 text-[#007D99] border border-teal-200 rounded-md flex items-center gap-1 cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              {filteredTeachers.length > 0 && filteredTeachers.every((t) => selectedIds.includes(t.id))
                ? 'Batalkan Semua Pilihan'
                : `Pilih Semua (${filteredTeachers.length} guru)`}
            </button>
            <span className="text-slate-600">
              Menampilkan <strong className="font-mono text-slate-900">{filteredTeachers.length}</strong> guru
              {selectedTeachers.length > 0 && (
                <> · <strong className="font-mono text-[#007D99]">{selectedTeachers.length}</strong> dipilih</>
              )}
            </span>
          </div>

          {mode === 'letter_composer' && (
            <div className="flex flex-wrap items-center gap-2">
              {onInsertToBody && (
                <button
                  type="button"
                  disabled={filteredTeachers.length === 0}
                  onClick={() =>
                    onInsertToBody(selectedTeachers.length > 0 ? selectedTeachers : paginatedTeachers)
                  }
                  className="px-3 py-1.5 text-xs font-semibold bg-[#007D99] hover:bg-[#00667D] text-white rounded-lg flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  Masukkan ke Isi Surat ({selectedTeachers.length > 0 ? selectedTeachers.length : paginatedTeachers.length})
                </button>
              )}
              {onInsertToTable && (
                <button
                  type="button"
                  disabled={filteredTeachers.length === 0}
                  onClick={() =>
                    onInsertToTable(selectedTeachers.length > 0 ? selectedTeachers : filteredTeachers.slice(0, 60))
                  }
                  className="px-3 py-1.5 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  <Table2 className="w-3.5 h-3.5" />
                  Masukkan ke Tabel Surat ({selectedTeachers.length > 0 ? selectedTeachers.length : Math.min(60, filteredTeachers.length)})
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Memuat tabel data guru otomatis...</div>
        ) : paginatedTeachers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Tidak ada data guru yang sesuai filter.
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-700">
                <th className="py-2.5 px-3 w-9">
                  <input
                    type="checkbox"
                    aria-label="Pilih semua guru di halaman ini"
                    checked={
                      paginatedTeachers.length > 0 &&
                      paginatedTeachers.every((t) => selectedIds.includes(t.id))
                    }
                    onChange={(e) => {
                      const pageIds = paginatedTeachers.map((t) => t.id);
                      setSelectedIds((prev) =>
                        e.target.checked
                          ? Array.from(new Set([...prev, ...pageIds]))
                          : prev.filter((id) => !pageIds.includes(id)),
                      );
                    }}
                  />
                </th>
                <th className="py-2.5 px-3 w-12 text-center">No.</th>
                <th className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('full_name')}
                    className="inline-flex items-center gap-1 hover:text-[#0B4EA2] cursor-pointer"
                  >
                    Nama Lengkap Guru
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">NIP/NUPTK</th>
                <th className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('role_label')}
                    className="inline-flex items-center gap-1 hover:text-[#0B4EA2] cursor-pointer"
                  >
                    Jabatan
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">Mata Pelajaran</th>
                <th className="py-2.5 px-3">Kelas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedTeachers.map((t, idx) => {
                const rowNo = (safePage - 1) * pageSize + idx + 1;
                const checked = selectedIds.includes(t.id);
                const roleLabel = t.role_label || resolveTeacherRoleLabel(t);
                return (
                  <tr key={t.id} className={checked ? 'bg-teal-50/60' : 'hover:bg-slate-50/70'}>
                    <td className="py-2 px-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id),
                          )
                        }
                      />
                    </td>
                    <td className="py-2 px-3 text-center font-mono text-slate-600">{rowNo}</td>
                    <td className="py-2 px-3">
                      <div className="font-semibold text-slate-900">{t.full_name}</div>
                      {t.position && t.position !== roleLabel && (
                        <div className="text-[11px] text-slate-500">{t.position}</div>
                      )}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-700">
                      {t.nip || t.nuptk || '-'}
                    </td>
                    <td className="py-2 px-3 font-semibold text-[#0B4EA2]">{roleLabel}</td>
                    <td className="py-2 px-3 text-slate-700">{t.subjects_text || '-'}</td>
                    <td className="py-2 px-3 text-slate-700">{t.classes_text || '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-4 py-2.5 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <span>Baris per halaman:</span>
          <select
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            className="px-2 py-1 border border-slate-300 rounded bg-white"
          >
            {[15, 25, 50, 100].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </div>
        {totalPages > 1 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 border rounded disabled:opacity-40 cursor-pointer"
            >
              Sebelumnya
            </button>
            <span className="font-mono">Hal {safePage}/{totalPages}</span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 border rounded disabled:opacity-40 cursor-pointer"
            >
              Berikutnya
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
