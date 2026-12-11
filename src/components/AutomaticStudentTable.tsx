import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  CheckSquare,
  Download,
  FilePlus2,
  Printer,
  RefreshCw,
  Search,
  Table2,
  Users,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import {
  filterAndSortStudents,
  type AutoStudentRecord,
} from '../utils/schoolDataTablesLogic';

interface AcademicYearOption {
  id: number;
  name: string;
  is_active?: number;
}

interface ClassOption {
  id: number;
  name: string;
  academic_year_id?: number;
  academic_year_name?: string;
  homeroom_teacher?: string | null;
  homeroom_nip?: string | null;
}

interface AutomaticStudentTableProps {
  mode?: 'standalone' | 'letter_composer';
  notify?: (type: 'success' | 'error' | 'info', text: string) => void;
  onInsertToTable?: (students: AutoStudentRecord[]) => void;
  onInsertToBody?: (students: AutoStudentRecord[]) => void;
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
    body { font-family: "Times New Roman", serif; margin: 16mm; color: #111827; font-size: 11pt; }
    h1 { font-size: 14pt; margin: 0 0 4px; text-align: center; text-transform: uppercase; }
    p.sub { font-size: 10pt; margin: 0 0 12px; text-align: center; color: #374151; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #1f2937; padding: 5px 7px; font-size: 10pt; text-align: left; }
    th { background: #f1f5f9; font-weight: bold; }
    td.num, th.num { text-align: center; width: 34px; }
    @page { size: A4 portrait; margin: 12mm; }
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

export const AutomaticStudentTable: React.FC<AutomaticStudentTableProps> = ({
  mode = 'standalone',
  notify,
  onInsertToTable,
  onInsertToBody,
}) => {
  const [rawStudents, setRawStudents] = useState<AutoStudentRecord[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [academicYears, setAcademicYears] = useState<AcademicYearOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState('');
  const [academicYearId, setAcademicYearId] = useState('');
  const [classId, setClassId] = useState('');
  const [rombelName, setRombelName] = useState('');
  const [homeroomFilter, setHomeroomFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('Aktif');
  const [sortBy, setSortBy] = useState<'full_name' | 'nis' | 'class_name'>('full_name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(mode === 'letter_composer' ? 15 : 25);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        items: AutoStudentRecord[];
        classes: ClassOption[];
        academicYears?: AcademicYearOption[];
      }>('/api/outgoing-letters/students-picker?status=all');
      setRawStudents(res.items || []);
      setClasses(res.classes || []);
      setAcademicYears(res.academicYears || []);
    } catch (err) {
      notify?.('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const homeroomOptions = useMemo(() => {
    const names = new Set<string>();
    for (const c of classes) {
      if (c.homeroom_teacher) names.add(c.homeroom_teacher);
    }
    for (const s of rawStudents) {
      if (s.homeroom_teacher) names.add(s.homeroom_teacher);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'id'));
  }, [classes, rawStudents]);

  const rombelOptions = useMemo(() => {
    const names = new Set<string>();
    for (const c of classes) {
      if (c.name) names.add(c.name);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));
  }, [classes]);

  const filteredStudents = useMemo(
    () =>
      filterAndSortStudents(rawStudents, {
        q,
        academicYearId,
        classId,
        rombelName,
        homeroomTeacher: homeroomFilter,
        status: statusFilter,
        sortBy,
        sortDir,
      }),
    [rawStudents, q, academicYearId, classId, rombelName, homeroomFilter, statusFilter, sortBy, sortDir],
  );

  useEffect(() => {
    setPage(1);
  }, [q, academicYearId, classId, rombelName, homeroomFilter, statusFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredStudents.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedStudents = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredStudents.slice(start, start + pageSize);
  }, [filteredStudents, safePage, pageSize]);

  const selectedStudents = useMemo(
    () => filteredStudents.filter((s) => selectedIds.includes(s.id)),
    [filteredStudents, selectedIds],
  );

  const toggleSort = (field: 'full_name' | 'nis' | 'class_name') => {
    if (sortBy === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir('asc');
    }
  };

  const handleSelectAllFiltered = () => {
    const allFilteredIds = filteredStudents.map((s) => s.id);
    const allSelected = allFilteredIds.length > 0 && allFilteredIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(allFilteredIds);
    }
  };

  const getRowsForExport = () => {
    const targetList = selectedStudents.length > 0 ? selectedStudents : filteredStudents;
    return targetList.map((s, idx) => [
      String(idx + 1),
      s.full_name,
      s.nisn ? `${s.nis} / ${s.nisn}` : s.nis || '-',
      s.class_name || '-',
      s.homeroom_teacher || '-',
    ]);
  };

  const handleExportCsv = () => {
    const rows = getRowsForExport();
    if (rows.length === 0) {
      notify?.('error', 'Tidak ada data siswa untuk diekspor.');
      return;
    }
    const clsName = classes.find((c) => String(c.id) === classId)?.name || rombelName || 'Semua_Kelas';
    downloadCsvFile(
      `tabel_siswa_otomatis_${clsName.replace(/\s+/g, '_')}.csv`,
      ['No.', 'Nama Lengkap Siswa', 'NIS/NISN', 'Kelas', 'Wali Kelas'],
      rows,
    );
    notify?.('success', `${rows.length} baris data siswa berhasil diekspor.`);
  };

  const handlePrintTable = () => {
    const rows = getRowsForExport();
    if (rows.length === 0) {
      notify?.('error', 'Tidak ada data siswa untuk dicetak.');
      return;
    }
    const clsName = classes.find((c) => String(c.id) === classId)?.name || rombelName || 'Semua Kelas';
    triggerPrintableTableIframe(
      'Daftar Data Siswa Otomatis — SDN Duri Kosambi 04 Pagi',
      `Filter: ${clsName} · Status: ${statusFilter || 'Semua'} · Jumlah: ${rows.length} siswa`,
      ['No.', 'Nama Lengkap Siswa', 'NIS/NISN', 'Kelas', 'Wali Kelas'],
      rows,
    );
  };

  const isEmbedded = mode === 'letter_composer';

  return (
    <div className="space-y-4 min-w-0">
      {/* Header & Summary */}
      <div className={`bg-white border border-slate-200 rounded-xl p-4 flex flex-col ${isEmbedded ? '' : 'lg:flex-row lg:items-center lg:justify-between'} gap-3`}>
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-[#0B4EA2] shrink-0" />
            <span>Tabel Data Nama-Nama Siswa Otomatis</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tersinkronisasi langsung dari database Data Siswa &amp; Wali Kelas. Pilih kelas/kriteria untuk menampilkan dan memasukkan daftar siswa ke surat.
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
            aria-label="Cari nama siswa"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Cari nama siswa, NIS, NISN, atau orang tua..."
            className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg bg-white"
          />
        </div>
        <select
          aria-label="Filter tahun ajaran siswa"
          value={academicYearId}
          onChange={(e) => setAcademicYearId(e.target.value)}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Tahun Ajaran</option>
          {academicYears.map((ay) => (
            <option key={ay.id} value={ay.id}>
              TA {ay.name} {ay.is_active === 1 ? '(Aktif)' : ''}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter kelas siswa"
          value={classId}
          onChange={(e) => {
            setClassId(e.target.value);
            if (e.target.value) setRombelName('');
          }}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Kelas</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              Kelas {c.name} {c.academic_year_name ? `(${c.academic_year_name})` : ''}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter rombel"
          value={rombelName}
          onChange={(e) => {
            setRombelName(e.target.value);
            if (e.target.value) setClassId('');
          }}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Rombel</option>
          {rombelOptions.map((r) => (
            <option key={r} value={r}>
              Rombel {r}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter wali kelas"
          value={homeroomFilter}
          onChange={(e) => setHomeroomFilter(e.target.value)}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Wali Kelas</option>
          {homeroomOptions.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter status siswa"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="w-full min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Status</option>
          <option value="Aktif">Status: Aktif</option>
          <option value="Pindah">Status: Pindah</option>
          <option value="Lulus">Status: Lulus</option>
          <option value="Nonaktif">Status: Nonaktif</option>
        </select>
        <div className={`${isEmbedded ? 'sm:col-span-2' : 'sm:col-span-2 lg:col-span-6'} flex flex-wrap items-center justify-between gap-2 pt-1`}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSelectAllFiltered}
              className="px-2.5 py-1 text-xs font-semibold bg-sky-50 text-[#0B4EA2] border border-sky-200 rounded-md flex items-center gap-1 cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              {filteredStudents.length > 0 && filteredStudents.every((s) => selectedIds.includes(s.id))
                ? 'Batalkan Semua Pilihan'
                : `Pilih Semua (${filteredStudents.length} siswa)`}
            </button>
            <span className="text-slate-600">
              Menampilkan <strong className="font-mono text-slate-900">{filteredStudents.length}</strong> siswa
              {selectedStudents.length > 0 && (
                <> · <strong className="font-mono text-[#0B4EA2]">{selectedStudents.length}</strong> dipilih</>
              )}
            </span>
          </div>

          {mode === 'letter_composer' && (
            <div className="flex flex-wrap items-center gap-2">
              {onInsertToBody && (
                <button
                  type="button"
                  disabled={filteredStudents.length === 0}
                  onClick={() =>
                    onInsertToBody(selectedStudents.length > 0 ? selectedStudents : paginatedStudents)
                  }
                  className="px-3 py-1.5 text-xs font-semibold bg-[#007D99] hover:bg-[#00667D] text-white rounded-lg flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  Masukkan ke Isi Surat ({selectedStudents.length > 0 ? selectedStudents.length : paginatedStudents.length})
                </button>
              )}
              {onInsertToTable && (
                <button
                  type="button"
                  disabled={filteredStudents.length === 0}
                  onClick={() =>
                    onInsertToTable(selectedStudents.length > 0 ? selectedStudents : filteredStudents.slice(0, 60))
                  }
                  className="px-3 py-1.5 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  <Table2 className="w-3.5 h-3.5" />
                  Masukkan ke Tabel Surat ({selectedStudents.length > 0 ? selectedStudents.length : Math.min(60, filteredStudents.length)})
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Memuat tabel data siswa otomatis...</div>
        ) : paginatedStudents.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Tidak ada data siswa yang cocok dengan filter yang dipilih.
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-700">
                <th className="py-2.5 px-3 w-9">
                  <input
                    type="checkbox"
                    aria-label="Pilih semua siswa di halaman ini"
                    checked={
                      paginatedStudents.length > 0 &&
                      paginatedStudents.every((s) => selectedIds.includes(s.id))
                    }
                    onChange={(e) => {
                      const pageIds = paginatedStudents.map((s) => s.id);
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
                    Nama Lengkap Siswa
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('nis')}
                    className="inline-flex items-center gap-1 hover:text-[#0B4EA2] cursor-pointer"
                  >
                    NIS/NISN
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('class_name')}
                    className="inline-flex items-center gap-1 hover:text-[#0B4EA2] cursor-pointer"
                  >
                    Kelas
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">Wali Kelas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedStudents.map((s, idx) => {
                const rowNo = (safePage - 1) * pageSize + idx + 1;
                const checked = selectedIds.includes(s.id);
                return (
                  <tr key={s.id} className={checked ? 'bg-sky-50/70' : 'hover:bg-slate-50/70'}>
                    <td className="py-2 px-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id),
                          )
                        }
                      />
                    </td>
                    <td className="py-2 px-3 text-center font-mono text-slate-600">{rowNo}</td>
                    <td className="py-2 px-3">
                      <div className="font-semibold text-slate-900">{s.full_name}</div>
                      {s.status !== 'Aktif' && (
                        <div className="text-[11px] text-amber-700 font-medium">Status: {s.status}</div>
                      )}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-700">
                      {s.nisn ? `${s.nis} / ${s.nisn}` : s.nis || '-'}
                    </td>
                    <td className="py-2 px-3 font-semibold text-slate-800">{s.class_name || '-'}</td>
                    <td className="py-2 px-3 text-slate-700">{s.homeroom_teacher || '-'}</td>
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
