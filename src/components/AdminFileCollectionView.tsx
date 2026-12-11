import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ClipboardList,
  Download,
  Eye,
  FileCheck2,
  FolderKey,
  Plus,
  Search,
  Send,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react';
import {
  apiFetch,
  downloadFileAuthenticated,
  fetchPreviewBlobUrl,
  formatBytes,
  formatDateId,
} from '../api/client';
import type {
  AuthUser,
  FileCollectionRequestItem,
  FileCollectionSubmissionItem,
  PrivateDraftFile,
} from '../types';

interface AdminFileCollectionViewProps {
  user: AuthUser;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
  onNotificationsChanged?: () => void;
}

interface DirectoryUserItem {
  id: number;
  full_name: string;
  username: string;
  role_label: string;
  scope: string;
}

const AUDIENCE_LABELS: Record<string, string> = {
  all: 'Semua Guru & Staf',
  guru_kelas: 'Guru Wali Kelas',
  guru_mapel: 'Guru Mata Pelajaran',
  staf: 'Staf Administrasi',
  selected: 'Pengguna Tertentu',
};

const STATUS_BADGES: Record<string, { label: string; cls: string }> = {
  submitted: { label: 'Menunggu Tinjauan', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  reviewed: { label: 'Sudah Ditinjau', cls: 'bg-sky-50 text-[#0B4EA2] border-sky-200' },
  archived: { label: 'Diarsipkan Sekolah', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
};

export const AdminFileCollectionView: React.FC<AdminFileCollectionViewProps> = ({
  notify,
  onNotificationsChanged,
}) => {
  const [loading, setLoading] = useState(true);
  const [isCollector, setIsCollector] = useState(false);
  const [myRoleLabel, setMyRoleLabel] = useState('Guru');
  const [categories, setCategories] = useState<string[]>([]);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUserItem[]>([]);

  const [requests, setRequests] = useState<FileCollectionRequestItem[]>([]);
  const [submissions, setSubmissions] = useState<FileCollectionSubmissionItem[]>([]);

  // Filters
  const [filterRequestId, setFilterRequestId] = useState<string>('');
  const [filterSenderId, setFilterSenderId] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');

  // Admin: Create Request Modal
  const [showCreateReqModal, setShowCreateReqModal] = useState(false);
  const [reqForm, setReqForm] = useState({
    title: '',
    description: '',
    category: 'Administrasi Guru',
    target_audience: 'all' as 'all' | 'guru_kelas' | 'guru_mapel' | 'staf' | 'selected',
    target_user_ids: [] as number[],
    due_date: '',
  });
  const [creatingReq, setCreatingReq] = useState(false);

  // Teacher/Staff: Submit File Modal
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitMode, setSubmitMode] = useState<'upload' | 'vault'>('upload');
  const [submitFile, setSubmitFile] = useState<File | null>(null);
  const [vaultFiles, setVaultFiles] = useState<PrivateDraftFile[]>([]);
  const [loadingVault, setLoadingVault] = useState(false);
  const [submitForm, setSubmitForm] = useState({
    request_id: '',
    source_private_file_id: '',
    title: '',
    category: 'Administrasi Guru',
    notes: '',
  });
  const [submittingFile, setSubmittingFile] = useState(false);

  // Preview Modal
  const [previewSub, setPreviewSub] = useState<FileCollectionSubmissionItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>('');

  // Review Modal (Admin)
  const [reviewTarget, setReviewTarget] = useState<FileCollectionSubmissionItem | null>(null);
  const [reviewForm, setReviewForm] = useState({
    review_status: 'reviewed' as 'submitted' | 'reviewed' | 'archived',
    admin_note: '',
    archive_to_school: false,
  });
  const [savingReview, setSavingReview] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const metaRes = await apiFetch<{
        is_admin_collector: boolean;
        my_role_label: string;
        categories: string[];
        users: DirectoryUserItem[];
      }>('/api/file-collections/meta');
      setIsCollector(metaRes.is_admin_collector);
      setMyRoleLabel(metaRes.my_role_label);
      setCategories(metaRes.categories || []);
      setDirectoryUsers(metaRes.users || []);

      const qs = new URLSearchParams();
      if (filterRequestId) qs.set('request_id', filterRequestId);
      if (filterSenderId) qs.set('sender_user_id', filterSenderId);
      if (filterStatus) qs.set('review_status', filterStatus);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());

      const [reqRes, subRes] = await Promise.all([
        apiFetch<{ items: FileCollectionRequestItem[] }>('/api/file-collections/requests'),
        apiFetch<{ items: FileCollectionSubmissionItem[] }>(`/api/file-collections/submissions?${qs.toString()}`),
      ]);
      setRequests(reqRes.items || []);
      setSubmissions(subRes.items || []);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [filterRequestId, filterSenderId, filterStatus, searchQuery, notify]);

  useEffect(() => {
    const t = setTimeout(loadData, 150);
    return () => clearTimeout(t);
  }, [loadData]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const openSubmitModal = async (presetRequestId?: number) => {
    const matchedReq = presetRequestId ? requests.find((r) => r.id === presetRequestId) : null;
    setSubmitMode('upload');
    setSubmitFile(null);
    setSubmitForm({
      request_id: presetRequestId ? String(presetRequestId) : '',
      source_private_file_id: '',
      title: '',
      category: matchedReq?.category || categories[0] || 'Administrasi Guru',
      notes: '',
    });
    setShowSubmitModal(true);

    setLoadingVault(true);
    try {
      const res = await apiFetch<{ files: PrivateDraftFile[] }>('/api/private-drafts/files');
      setVaultFiles(res.files || []);
    } catch {
      setVaultFiles([]);
    } finally {
      setLoadingVault(false);
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqForm.title.trim()) return;
    if (reqForm.target_audience === 'selected' && reqForm.target_user_ids.length === 0) {
      notify('error', 'Pilih minimal satu pengguna tujuan.');
      return;
    }
    setCreatingReq(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/file-collections/requests', {
        method: 'POST',
        body: JSON.stringify({
          ...reqForm,
          due_date: reqForm.due_date || null,
        }),
      });
      notify('success', res.message || 'Permintaan pengumpulan file berhasil dibuat.');
      setShowCreateReqModal(false);
      setReqForm({
        title: '',
        description: '',
        category: categories[0] || 'Administrasi Guru',
        target_audience: 'all',
        target_user_ids: [],
        due_date: '',
      });
      await loadData();
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setCreatingReq(false);
    }
  };

  const handleToggleRequestStatus = async (reqItem: FileCollectionRequestItem) => {
    try {
      const nextStatus = reqItem.status === 'open' ? 'closed' : 'open';
      await apiFetch(`/api/file-collections/requests/${reqItem.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus }),
      });
      notify('success', `Permintaan "${reqItem.title}" ${nextStatus === 'open' ? 'dibuka kembali' : 'ditutup'}.`);
      await loadData();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleDeleteRequest = async (reqItem: FileCollectionRequestItem) => {
    try {
      await apiFetch(`/api/file-collections/requests/${reqItem.id}`, { method: 'DELETE' });
      notify('success', `Permintaan "${reqItem.title}" dihapus.`);
      if (filterRequestId === String(reqItem.id)) setFilterRequestId('');
      await loadData();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleSubmitFile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingFile(true);
    try {
      if (submitMode === 'upload') {
        if (!submitFile) {
          notify('error', 'Pilih file yang akan dikumpulkan terlebih dahulu.');
          setSubmittingFile(false);
          return;
        }
        const fd = new FormData();
        fd.append('file', submitFile);
        fd.append('title', submitForm.title.trim() || submitFile.name);
        fd.append('category', submitForm.category);
        if (submitForm.request_id) fd.append('request_id', submitForm.request_id);
        if (submitForm.notes.trim()) fd.append('notes', submitForm.notes.trim());
        const res = await apiFetch<{ message: string }>('/api/file-collections/submissions', {
          method: 'POST',
          body: fd,
        });
        notify('success', res.message);
      } else {
        if (!submitForm.source_private_file_id) {
          notify('error', 'Pilih file dari File Penting Guru terlebih dahulu.');
          setSubmittingFile(false);
          return;
        }
        const res = await apiFetch<{ message: string }>('/api/file-collections/submissions', {
          method: 'POST',
          body: JSON.stringify({
            source_private_file_id: Number(submitForm.source_private_file_id),
            request_id: submitForm.request_id ? Number(submitForm.request_id) : null,
            title: submitForm.title.trim() || undefined,
            category: submitForm.category,
            notes: submitForm.notes.trim() || undefined,
          }),
        });
        notify('success', res.message);
      }

      setShowSubmitModal(false);
      await loadData();
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmittingFile(false);
    }
  };

  const openPreview = async (sub: FileCollectionSubmissionItem) => {
    try {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const url = await fetchPreviewBlobUrl(`/api/file-collections/submissions/${sub.id}/content`);
      setPreviewUrl(url);
      setPreviewSub(sub);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const openReviewModal = (sub: FileCollectionSubmissionItem, archivePreset = false) => {
    setReviewTarget(sub);
    setReviewForm({
      review_status: archivePreset ? 'archived' : sub.review_status === 'submitted' ? 'reviewed' : sub.review_status,
      admin_note: sub.admin_note || '',
      archive_to_school: archivePreset || Boolean(sub.archived_id),
    });
  };

  const handleSaveReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setSavingReview(true);
    try {
      const res = await apiFetch<{ message: string }>(`/api/file-collections/submissions/${reviewTarget.id}/review`, {
        method: 'PUT',
        body: JSON.stringify(reviewForm),
      });
      notify('success', res.message);
      setReviewTarget(null);
      await loadData();
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSavingReview(false);
    }
  };

  const handleQuickArchive = async (sub: FileCollectionSubmissionItem) => {
    try {
      const res = await apiFetch<{ message: string }>(`/api/file-collections/submissions/${sub.id}/review`, {
        method: 'PUT',
        body: JSON.stringify({
          archive_to_school: true,
          admin_note: sub.admin_note || 'Disimpan ke Arsip Sekolah',
        }),
      });
      notify('success', res.message);
      await loadData();
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleDeleteSubmission = async (sub: FileCollectionSubmissionItem) => {
    try {
      await apiFetch(`/api/file-collections/submissions/${sub.id}`, { method: 'DELETE' });
      notify('success', `Berkas pengumpulan "${sub.title}" dihapus.`);
      await loadData();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const toggleSelectedTargetUser = (uid: number) => {
    setReqForm((prev) => {
      const exists = prev.target_user_ids.includes(uid);
      return {
        ...prev,
        target_user_ids: exists
          ? prev.target_user_ids.filter((id) => id !== uid)
          : [...prev.target_user_ids, uid],
      };
    });
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <UploadCloud className="w-5 h-5 text-[#0B4EA2]" />
            <h2 className="text-xl font-bold text-slate-900">
              Pusat Pengumpulan File ke Admin
            </h2>
            <span className="px-2.5 py-0.5 text-[11px] font-semibold bg-sky-50 text-[#0B4EA2] border border-sky-200 rounded-md">
              {isCollector ? 'Penerima: Administrator' : `Pengirim: ${myRoleLabel}`}
            </span>
          </div>
          <p className="text-xs text-slate-600">
            {isCollector
              ? 'Kelola instruksi pengumpulan berkas untuk guru wali kelas, guru mata pelajaran, dan staf. Simpan berkas masuk langsung ke Manajemen Arsip Sekolah.'
              : 'Kumpulkan berkas administrasi, perangkat ajar, atau dokumen pendukung kepada Admin / Administrator baik dengan unggah file baru maupun dari File Penting Guru Anda.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isCollector && (
            <button
              type="button"
              onClick={() => setShowCreateReqModal(true)}
              className="px-3.5 py-2 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              Buat Permintaan Pengumpulan
            </button>
          )}
          <button
            type="button"
            onClick={() => openSubmitModal()}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              isCollector
                ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                : 'bg-[#0B4EA2] hover:bg-[#083D82] text-white'
            }`}
          >
            <Send className="w-4 h-4 shrink-0" />
            Kumpulkan File ke Admin
          </button>
        </div>
      </div>

      {/* Permintaan Pengumpulan Aktif */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-[#007D99]" />
            <h3 className="text-sm font-bold text-slate-900">
              {isCollector ? 'Daftar Permintaan Pengumpulan File' : 'Instruksi Pengumpulan File dari Admin'}
            </h3>
          </div>
          <span className="text-xs text-slate-500 font-mono">{requests.length} permintaan</span>
        </div>

        {requests.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-200">
            {isCollector
              ? 'Belum ada permintaan pengumpulan file. Klik "Buat Permintaan Pengumpulan" untuk memberi instruksi ke guru atau staf.'
              : 'Belum ada instruksi pengumpulan file khusus. Anda tetap dapat mengirim file langsung ke Admin lewat tombol "Kumpulkan File ke Admin".'}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {requests.map((r) => {
              const isOpen = r.status === 'open';
              const submittedMine = (r.my_submission_count ?? 0) > 0;
              return (
                <div
                  key={r.id}
                  className={`border rounded-xl p-4 flex flex-col justify-between gap-3 ${
                    isOpen ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50/70 opacity-85'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900 leading-snug">{r.title}</span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded border shrink-0 ${
                          isOpen
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {isOpen ? 'Dibuka' : 'Ditutup'}
                      </span>
                    </div>
                    {r.description && <p className="text-xs text-slate-600">{r.description}</p>}
                    <div className="text-[11px] text-slate-500 space-y-0.5 pt-1">
                      <div>
                        Kategori: <span className="font-medium text-slate-700">{r.category}</span>
                      </div>
                      <div>
                        Sasaran:{' '}
                        <span className="font-medium text-slate-700">
                          {AUDIENCE_LABELS[r.target_audience] || r.target_audience}
                        </span>
                      </div>
                      {r.due_date && (
                        <div>
                          Batas waktu: <span className="font-mono font-semibold text-amber-700">{formatDateId(r.due_date)}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    {isCollector ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setFilterRequestId(filterRequestId === String(r.id) ? '' : String(r.id))}
                          className="text-xs font-semibold text-[#0B4EA2] hover:underline cursor-pointer"
                        >
                          {r.submission_count ?? 0} berkas terkumpul
                        </button>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleToggleRequestStatus(r)}
                            className="px-2 py-1 text-[11px] font-semibold border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            {isOpen ? 'Tutup' : 'Buka'}
                          </button>
                          <button
                            type="button"
                            aria-label={`Hapus permintaan ${r.title}`}
                            onClick={() => handleDeleteRequest(r)}
                            className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <span
                          className={`text-[11px] font-semibold flex items-center gap-1 ${
                            submittedMine ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {submittedMine ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Sudah dikirim ({r.my_submission_count})
                            </>
                          ) : (
                            'Belum dikumpulkan'
                          )}
                        </span>
                        {isOpen && (
                          <button
                            type="button"
                            onClick={() => openSubmitModal(r.id)}
                            className="px-2.5 py-1 text-xs font-semibold bg-[#007D99] hover:bg-[#00667D] text-white rounded-lg cursor-pointer"
                          >
                            Kumpulkan File
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Submissions Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-[#0B4EA2]" />
            <h3 className="text-sm font-bold text-slate-900">
              {isCollector ? 'Kotak Masuk Pengumpulan File Guru & Staf' : 'Riwayat File yang Anda Kumpulkan'}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Cari file pengumpulan"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari judul, pengirim, file..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            {requests.length > 0 && (
              <select
                aria-label="Filter permintaan pengumpulan"
                value={filterRequestId}
                onChange={(e) => setFilterRequestId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Permintaan / Mandiri</option>
                {requests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            )}

            {isCollector && (
              <select
                aria-label="Filter pengirim file"
                value={filterSenderId}
                onChange={(e) => setFilterSenderId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Pengirim</option>
                {directoryUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({u.role_label})
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Filter status tinjauan"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Semua Status</option>
              <option value="submitted">Menunggu Tinjauan</option>
              <option value="reviewed">Sudah Ditinjau</option>
              <option value="archived">Diarsipkan Sekolah</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">Memuat data pengumpulan file...</div>
        ) : submissions.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <UploadCloud className="w-9 h-9 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-800">
              Belum ada berkas yang dikumpulkan
            </div>
            <p className="text-xs text-slate-500">
              {isCollector
                ? 'Berkas yang dikirim oleh guru wali kelas, guru mata pelajaran, maupun staf akan tampil di sini.'
                : 'Klik "Kumpulkan File ke Admin" untuk mengirim berkas administrasi ke Administrator.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Dokumen &amp; Permintaan</th>
                  <th className="py-3 px-4">Pengirim</th>
                  <th className="py-3 px-4">Kategori &amp; Ukuran</th>
                  <th className="py-3 px-4">Status Admin</th>
                  <th className="py-3 px-4">Tanggal Kirim</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {submissions.map((sub) => {
                  const badge = STATUS_BADGES[sub.review_status] || STATUS_BADGES.submitted;
                  return (
                    <tr key={sub.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{sub.title}</div>
                        <div className="text-xs text-slate-500 truncate max-w-[260px]">{sub.file_name}</div>
                        {sub.request_title && (
                          <div className="text-[11px] text-[#007D99] font-medium mt-0.5">
                            Untuk: {sub.request_title}
                          </div>
                        )}
                        {sub.notes && <div className="text-[11px] text-slate-400 mt-0.5">Catatan pengirim: {sub.notes}</div>}
                        {sub.admin_note && (
                          <div className="text-[11px] text-[#0B4EA2] mt-0.5">Catatan Admin: {sub.admin_note}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="font-semibold text-slate-900">{sub.sender_name}</div>
                        <div className="text-slate-500">{sub.sender_role_label}</div>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="text-slate-800">{sub.category}</div>
                        <div className="font-mono text-slate-400">{formatBytes(sub.file_size)}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-block px-2 py-0.5 text-[11px] font-semibold border rounded ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-500 whitespace-nowrap">
                        {formatDateId(sub.created_at?.slice(0, 10))}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            title="Pratinjau dokumen"
                            aria-label={`Pratinjau ${sub.title}`}
                            onClick={() => openPreview(sub)}
                            className="p-1.5 text-slate-600 hover:text-[#0B4EA2] hover:bg-slate-100 rounded cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            title="Unduh dokumen"
                            aria-label={`Unduh ${sub.title}`}
                            onClick={() =>
                              downloadFileAuthenticated(
                                `/api/file-collections/submissions/${sub.id}/content?download=1`,
                                sub.file_name || `${sub.title}.bin`,
                              ).catch((err) => notify('error', (err as Error).message))
                            }
                            className="p-1.5 text-slate-600 hover:text-[#007D99] hover:bg-slate-100 rounded cursor-pointer"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          {isCollector && (
                            <>
                              {!sub.archived_id && (
                                <button
                                  type="button"
                                  title="Simpan ke Manajemen Arsip Sekolah"
                                  aria-label={`Simpan ${sub.title} ke arsip sekolah`}
                                  onClick={() => handleQuickArchive(sub)}
                                  className="px-2 py-1 text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 rounded flex items-center gap-1 cursor-pointer"
                                >
                                  <Archive className="w-3.5 h-3.5" />
                                  Arsipkan
                                </button>
                              )}
                              <button
                                type="button"
                                title="Tinjau / Tambah Catatan Admin"
                                aria-label={`Tinjau ${sub.title}`}
                                onClick={() => openReviewModal(sub)}
                                className="px-2 py-1 text-[11px] font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50 rounded cursor-pointer"
                              >
                                Tinjau
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            title="Hapus"
                            aria-label={`Hapus pengumpulan ${sub.title}`}
                            onClick={() => handleDeleteSubmission(sub)}
                            className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Admin: Create Collection Request Modal */}
      {showCreateReqModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Buat Permintaan Pengumpulan File</h3>
              <button
                type="button"
                aria-label="Tutup modal buat permintaan"
                onClick={() => setShowCreateReqModal(false)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateRequest} className="space-y-3">
              <div>
                <label htmlFor="req-title" className="block text-xs font-semibold text-slate-700 mb-1">
                  Judul Pengumpulan *
                </label>
                <input
                  id="req-title"
                  type="text"
                  required
                  value={reqForm.title}
                  onChange={(e) => setReqForm({ ...reqForm, title: e.target.value })}
                  placeholder="Contoh: Pengumpulan Modul Ajar & Daftar Nilai Semester 1"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="req-desc" className="block text-xs font-semibold text-slate-700 mb-1">
                  Instruksi / Keterangan
                </label>
                <textarea
                  id="req-desc"
                  rows={3}
                  value={reqForm.description}
                  onChange={(e) => setReqForm({ ...reqForm, description: e.target.value })}
                  placeholder="Jelaskan berkas apa yang harus dikumpulkan guru / staf..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="req-cat" className="block text-xs font-semibold text-slate-700 mb-1">
                    Kategori Dokumen
                  </label>
                  <select
                    id="req-cat"
                    value={reqForm.category}
                    onChange={(e) => setReqForm({ ...reqForm, category: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {(categories.length > 0 ? categories : ['Administrasi Guru', 'Perangkat Pembelajaran', 'Daftar Nilai']).map(
                      (c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ),
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor="req-due" className="block text-xs font-semibold text-slate-700 mb-1">
                    Batas Waktu (Opsional)
                  </label>
                  <input
                    id="req-due"
                    type="date"
                    value={reqForm.due_date}
                    onChange={(e) => setReqForm({ ...reqForm, due_date: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="req-audience" className="block text-xs font-semibold text-slate-700 mb-1">
                  Sasaran Penerima Notifikasi
                </label>
                <select
                  id="req-audience"
                  value={reqForm.target_audience}
                  onChange={(e) =>
                    setReqForm({
                      ...reqForm,
                      target_audience: e.target.value as 'all' | 'guru_kelas' | 'guru_mapel' | 'staf' | 'selected',
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">Semua Guru Wali Kelas, Guru Mapel &amp; Staf</option>
                  <option value="guru_kelas">Khusus Guru Wali Kelas</option>
                  <option value="guru_mapel">Khusus Guru Mata Pelajaran</option>
                  <option value="staf">Khusus Staf Administrasi</option>
                  <option value="selected">Pilih Pengguna Tertentu</option>
                </select>
              </div>

              {reqForm.target_audience === 'selected' && (
                <div className="border border-slate-200 rounded-lg p-3 max-h-44 overflow-y-auto space-y-1.5">
                  <div className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" />
                    Pilih Pengguna ({reqForm.target_user_ids.length} dipilih)
                  </div>
                  {directoryUsers.map((u) => (
                    <label key={u.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={reqForm.target_user_ids.includes(u.id)}
                        onChange={() => toggleSelectedTargetUser(u.id)}
                      />
                      <span>{u.full_name}</span>
                      <span className="text-slate-400">({u.role_label})</span>
                    </label>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateReqModal(false)}
                  className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={creatingReq}
                  className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {creatingReq ? 'Mengirim...' : 'Kirim Permintaan & Notifikasi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Teacher / Staff: Submit File Modal */}
      {showSubmitModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Kumpulkan File ke Admin / Administrator</h3>
              <button
                type="button"
                aria-label="Tutup modal kumpulkan file"
                onClick={() => setShowSubmitModal(false)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200 text-xs font-semibold w-full">
              <button
                type="button"
                onClick={() => setSubmitMode('upload')}
                className={`flex-1 px-3 py-1.5 rounded-md flex items-center justify-center gap-1.5 cursor-pointer ${
                  submitMode === 'upload' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600'
                }`}
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Upload File Baru
              </button>
              <button
                type="button"
                onClick={() => setSubmitMode('vault')}
                className={`flex-1 px-3 py-1.5 rounded-md flex items-center justify-center gap-1.5 cursor-pointer ${
                  submitMode === 'vault' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600'
                }`}
              >
                <FolderKey className="w-3.5 h-3.5" />
                Pilih dari File Penting Guru
              </button>
            </div>

            <form onSubmit={handleSubmitFile} className="space-y-3">
              <div>
                <label htmlFor="sub-req" className="block text-xs font-semibold text-slate-700 mb-1">
                  Terkait Permintaan Admin (Opsional)
                </label>
                <select
                  id="sub-req"
                  value={submitForm.request_id}
                  onChange={(e) => {
                    const reqId = e.target.value;
                    const found = requests.find((r) => String(r.id) === reqId);
                    setSubmitForm((p) => ({
                      ...p,
                      request_id: reqId,
                      category: found ? found.category : p.category,
                    }));
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Kirim Mandiri ke Admin --</option>
                  {requests
                    .filter((r) => r.status === 'open')
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                </select>
              </div>

              {submitMode === 'upload' ? (
                <div>
                  <label htmlFor="sub-file" className="block text-xs font-semibold text-slate-700 mb-1">
                    Pilih File (PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, JPG/PNG · Maks 10 MB) *
                  </label>
                  <input
                    id="sub-file"
                    type="file"
                    accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setSubmitFile(f);
                      if (f && !submitForm.title) {
                        setSubmitForm((p) => ({ ...p, title: f.name }));
                      }
                    }}
                    className="text-xs"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="sub-vault" className="block text-xs font-semibold text-slate-700 mb-1">
                    Pilih Dokumen dari File Penting Guru *
                  </label>
                  {loadingVault ? (
                    <div className="text-xs text-slate-500">Memuat daftar File Penting Guru...</div>
                  ) : vaultFiles.length === 0 ? (
                    <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                      Anda belum menyimpan file di menu File Penting Guru. Silakan gunakan tab Upload File Baru.
                    </div>
                  ) : (
                    <select
                      id="sub-vault"
                      value={submitForm.source_private_file_id}
                      onChange={(e) => {
                        const fid = e.target.value;
                        const found = vaultFiles.find((v) => String(v.id) === fid);
                        setSubmitForm((p) => ({
                          ...p,
                          source_private_file_id: fid,
                          title: found ? found.title : p.title,
                          category: found ? found.category : p.category,
                        }));
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">-- Pilih File Anda --</option>
                      {vaultFiles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.title} ({v.item_type === 'note' ? 'Catatan' : v.file_name || v.category})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="sub-title" className="block text-xs font-semibold text-slate-700 mb-1">
                  Judul Berkas *
                </label>
                <input
                  id="sub-title"
                  type="text"
                  required
                  value={submitForm.title}
                  onChange={(e) => setSubmitForm({ ...submitForm, title: e.target.value })}
                  placeholder="Contoh: Modul Ajar Kelas 1C — Bu Arini"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="sub-cat" className="block text-xs font-semibold text-slate-700 mb-1">
                  Kategori
                </label>
                <select
                  id="sub-cat"
                  value={submitForm.category}
                  onChange={(e) => setSubmitForm({ ...submitForm, category: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {(categories.length > 0 ? categories : ['Administrasi Guru', 'Perangkat Pembelajaran', 'Daftar Nilai']).map(
                    (c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ),
                  )}
                </select>
              </div>

              <div>
                <label htmlFor="sub-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                  Catatan untuk Admin (Opsional)
                </label>
                <input
                  id="sub-notes"
                  type="text"
                  value={submitForm.notes}
                  onChange={(e) => setSubmitForm({ ...submitForm, notes: e.target.value })}
                  placeholder="Keterangan tambahan jika perlu..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(false)}
                  className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submittingFile}
                  className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {submittingFile ? 'Mengirim...' : 'Kirim ke Admin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Review / Archive Modal */}
      {reviewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900">Tinjau File Pengumpulan</h3>
                <p className="text-xs text-slate-500">
                  {reviewTarget.title} · oleh {reviewTarget.sender_name}
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup modal tinjau"
                onClick={() => setReviewTarget(null)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveReview} className="space-y-3">
              <div>
                <label htmlFor="rev-status" className="block text-xs font-semibold text-slate-700 mb-1">
                  Status Tinjauan
                </label>
                <select
                  id="rev-status"
                  value={reviewForm.review_status}
                  onChange={(e) =>
                    setReviewForm({
                      ...reviewForm,
                      review_status: e.target.value as 'submitted' | 'reviewed' | 'archived',
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="submitted">Menunggu Tinjauan</option>
                  <option value="reviewed">Sudah Ditinjau / Diterima</option>
                  <option value="archived">Diarsipkan di Arsip Sekolah</option>
                </select>
              </div>
              <div>
                <label htmlFor="rev-note" className="block text-xs font-semibold text-slate-700 mb-1">
                  Catatan Admin untuk Pengirim
                </label>
                <textarea
                  id="rev-note"
                  rows={3}
                  value={reviewForm.admin_note}
                  onChange={(e) => setReviewForm({ ...reviewForm, admin_note: e.target.value })}
                  placeholder="Contoh: Berkas sudah lengkap dan disimpan ke arsip."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              {!reviewTarget.archived_id && (
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reviewForm.archive_to_school}
                    onChange={(e) =>
                      setReviewForm({
                        ...reviewForm,
                        archive_to_school: e.target.checked,
                        review_status: e.target.checked ? 'archived' : reviewForm.review_status,
                      })
                    }
                  />
                  Sekaligus simpan salinan ke Manajemen Arsip Sekolah
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReviewTarget(null)}
                  className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingReview}
                  className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {savingReview ? 'Menyimpan...' : 'Simpan Tinjauan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewSub && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-slate-900 text-sm">{previewSub.title}</h3>
                <p className="text-xs text-slate-500">
                  {previewSub.file_name} · Dikirim oleh {previewSub.sender_name} ({previewSub.sender_role_label})
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup pratinjau dokumen"
                onClick={() => {
                  if (previewUrl) URL.revokeObjectURL(previewUrl);
                  setPreviewUrl('');
                  setPreviewSub(null);
                }}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-50 p-5 overflow-auto">
              {/\.(png|jpe?g)$/i.test(previewSub.file_name || '') ? (
                <img src={previewUrl} alt={previewSub.title} className="max-w-full max-h-[70vh] mx-auto rounded" />
              ) : (
                <iframe src={previewUrl} title={previewSub.title} className="w-full h-[70vh] bg-white rounded border" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
