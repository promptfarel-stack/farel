import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Download,
  Edit3,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  Lock,
  Plus,
  Search,
  Send,
  Share2,
  StickyNote,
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
  PrivateDraftFile,
  PrivateDraftFolder,
  PrivateDraftShareUser,
} from '../types';

interface PrivateDraftsPanelProps {
  user: AuthUser;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
  initialTab?: 'mine' | 'shared';
  initialTabNonce?: number;
  onNotificationsChanged?: () => void;
}

const FOLDER_COLORS = ['#0B4EA2', '#007D99', '#15803D', '#B45309', '#6D28D9', '#BE123C'];
const DRAFT_CATEGORIES = [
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
];
const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.jpg', '.jpeg', '.png'];
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

interface VaultOwnerOption {
  id: number;
  uid: string;
  full_name: string;
  role_name: string;
  position?: string | null;
}

export const PrivateDraftsPanel: React.FC<PrivateDraftsPanelProps> = ({
  user,
  notify,
  initialTab = 'mine',
  initialTabNonce = 0,
  onNotificationsChanged,
}) => {
  const [scope, setScope] = useState<'mine' | 'shared'>(initialTab);

  useEffect(() => {
    if (initialTabNonce > 0) {
      setScope(initialTab);
    }
  }, [initialTab, initialTabNonce]);
  const [canInspectAll, setCanInspectAll] = useState(false);
  const [owners, setOwners] = useState<VaultOwnerOption[]>([]);
  const [selectedOwnerId, setSelectedOwnerId] = useState<string>(String(user.id));

  const [folders, setFolders] = useState<PrivateDraftFolder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('all');
  const [files, setFiles] = useState<PrivateDraftFile[]>([]);
  const [sharedFiles, setSharedFiles] = useState<PrivateDraftFile[]>([]);
  const [pendingShareCount, setPendingShareCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [formatFilter, setFormatFilter] = useState('');

  const isInspectingOther = selectedOwnerId !== String(user.id);

  // Folder Modal
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [editingFolder, setEditingFolder] = useState<PrivateDraftFolder | null>(null);
  const [folderForm, setFolderForm] = useState({
    name: '',
    category: 'Administrasi Guru',
    color: '#0B4EA2',
  });

  // Note / Rename / Edit Modal
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [editingItem, setEditingItem] = useState<PrivateDraftFile | null>(null);
  const [noteForm, setNoteForm] = useState({
    title: '',
    category: 'Administrasi Guru',
    folder_id: '',
    content: '',
    notes: '',
  });

  // Upload File Modal
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadForm, setUploadForm] = useState({
    title: '',
    category: 'Modul Ajar',
    folder_id: '',
    notes: '',
  });
  const [uploading, setUploading] = useState(false);

  // Preview Modal
  const [previewItem, setPreviewItem] = useState<PrivateDraftFile | null>(null);
  const [previewNoteText, setPreviewNoteText] = useState<string>('');
  const [previewUrl, setPreviewUrl] = useState<string>('');

  // Share Modal
  const [shareTarget, setShareTarget] = useState<PrivateDraftFile | null>(null);
  const [shareCandidates, setShareCandidates] = useState<
    Array<{ id: number; full_name: string; username: string; role_name: string }>
  >([]);
  const [activeShares, setActiveShares] = useState<PrivateDraftShareUser[]>([]);
  const [shareUserId, setShareUserId] = useState('');
  const [shareCanDownload, setShareCanDownload] = useState(true);
  const [shareMessage, setShareMessage] = useState('');
  const [respondingId, setRespondingId] = useState<number | null>(null);

  // Quick Submit to Admin Modal
  const [submitAdminTarget, setSubmitAdminTarget] = useState<PrivateDraftFile | null>(null);
  const [openAdminRequests, setOpenAdminRequests] = useState<FileCollectionRequestItem[]>([]);
  const [submitAdminReqId, setSubmitAdminReqId] = useState('');
  const [submitAdminNote, setSubmitAdminNote] = useState('');
  const [submittingToAdmin, setSubmittingToAdmin] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<PrivateDraftFile | null>(null);

  useEffect(() => {
    apiFetch<{ canInspectAll: boolean; owners: VaultOwnerOption[] }>('/api/private-drafts/owners')
      .then((res) => {
        setCanInspectAll(Boolean(res.canInspectAll));
        setOwners(res.owners || []);
      })
      .catch(() => {});
  }, []);

  const loadFolders = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (selectedOwnerId && selectedOwnerId !== String(user.id)) {
        qs.set('owner_user_id', selectedOwnerId);
      }
      const res = await apiFetch<{ folders: PrivateDraftFolder[] }>(`/api/private-drafts/folders?${qs.toString()}`);
      setFolders(res.folders);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  }, [notify, selectedOwnerId, user.id]);

  const refreshSharedSummary = useCallback(async () => {
    try {
      const res = await apiFetch<{ files: PrivateDraftFile[]; pending_count?: number }>(
        '/api/private-drafts/shared-with-me',
      );
      setSharedFiles(res.files || []);
      const pending =
        typeof res.pending_count === 'number'
          ? res.pending_count
          : (res.files || []).filter((f) => f.share_status === 'pending').length;
      setPendingShareCount(pending);
    } catch {
      // ignore background summary error
    }
  }, []);

  useEffect(() => {
    refreshSharedSummary();
  }, [refreshSharedSummary]);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    try {
      if (scope === 'shared') {
        const res = await apiFetch<{ files: PrivateDraftFile[]; pending_count?: number }>(
          '/api/private-drafts/shared-with-me',
        );
        setSharedFiles(res.files || []);
        const pending =
          typeof res.pending_count === 'number'
            ? res.pending_count
            : (res.files || []).filter((f) => f.share_status === 'pending').length;
        setPendingShareCount(pending);
      } else {
        const qs = new URLSearchParams();
        if (selectedOwnerId && selectedOwnerId !== String(user.id)) qs.set('owner_user_id', selectedOwnerId);
        if (selectedFolderId !== 'all') qs.set('folder_id', selectedFolderId);
        if (categoryFilter) qs.set('category', categoryFilter);
        if (formatFilter) qs.set('format', formatFilter);
        if (q.trim()) qs.set('q', q.trim());
        const res = await apiFetch<{ files: PrivateDraftFile[] }>(`/api/private-drafts/files?${qs.toString()}`);
        setFiles(res.files);
      }
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [scope, selectedOwnerId, user.id, selectedFolderId, categoryFilter, formatFilter, q, notify]);

  useEffect(() => {
    loadFolders();
  }, [loadFolders]);

  useEffect(() => {
    const t = setTimeout(loadFiles, 180);
    return () => clearTimeout(t);
  }, [loadFiles]);

  const handleSaveFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderForm.name.trim()) return;
    try {
      if (editingFolder) {
        await apiFetch(`/api/private-drafts/folders/${editingFolder.id}`, {
          method: 'PUT',
          body: JSON.stringify(folderForm),
        });
        notify('success', 'Folder pribadi berhasil diperbarui.');
      } else {
        await apiFetch('/api/private-drafts/folders', {
          method: 'POST',
          body: JSON.stringify(folderForm),
        });
        notify('success', 'Folder pribadi berhasil dibuat.');
      }
      setShowFolderModal(false);
      await loadFolders();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleDeleteFolder = async (folder: PrivateDraftFolder) => {
    try {
      await apiFetch(`/api/private-drafts/folders/${folder.id}`, { method: 'DELETE' });
      notify('success', `Folder "${folder.name}" dihapus (berkas di dalamnya dipindahkan ke Root).`);
      if (selectedFolderId === String(folder.id)) setSelectedFolderId('all');
      await Promise.all([loadFolders(), loadFiles()]);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const openCreateNote = () => {
    setEditingItem(null);
    setNoteForm({
      title: '',
      category: 'Administrasi Guru',
      folder_id: selectedFolderId !== 'all' && selectedFolderId !== 'root' ? selectedFolderId : '',
      content: '',
      notes: '',
    });
    setShowNoteModal(true);
  };

  const openEditItem = async (item: PrivateDraftFile) => {
    if (item.item_type === 'note') {
      try {
        const res = await apiFetch<{ item: PrivateDraftFile }>(`/api/private-drafts/files/${item.id}/content`);
        setEditingItem(item);
        setNoteForm({
          title: item.title,
          category: item.category,
          folder_id: item.folder_id ? String(item.folder_id) : '',
          content: res.item.note_content || '',
          notes: item.notes || '',
        });
        setShowNoteModal(true);
      } catch (err) {
        notify('error', (err as Error).message);
      }
    } else {
      setEditingItem(item);
      setNoteForm({
        title: item.title,
        category: item.category,
        folder_id: item.folder_id ? String(item.folder_id) : '',
        content: '',
        notes: item.notes || '',
      });
      setShowNoteModal(true);
    }
  };

  const handleSaveNoteOrEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingItem) {
        await apiFetch(`/api/private-drafts/files/${editingItem.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: noteForm.title,
            category: noteForm.category,
            folder_id: noteForm.folder_id ? Number(noteForm.folder_id) : null,
            notes: noteForm.notes,
            ...(editingItem.item_type === 'note' ? { content: noteForm.content } : {}),
          }),
        });
        notify('success', 'Draft pribadi berhasil diperbarui.');
      } else {
        await apiFetch('/api/private-drafts/notes', {
          method: 'POST',
          body: JSON.stringify({
            title: noteForm.title,
            category: noteForm.category,
            folder_id: noteForm.folder_id ? Number(noteForm.folder_id) : null,
            content: noteForm.content,
            notes: noteForm.notes,
          }),
        });
        notify('success', 'Catatan terenkripsi berhasil disimpan.');
      }
      setShowNoteModal(false);
      await Promise.all([loadFolders(), loadFiles()]);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const validateSelectedUploadFile = (file: File | null): boolean => {
    if (!file) return false;
    const lowerName = file.name.toLowerCase();
    const validExt = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    if (!validExt) {
      notify(
        'error',
        'Format file tidak didukung. Gunakan: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, JPG, JPEG, atau PNG.',
      );
      return false;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      notify('error', 'Ukuran file melebihi batas maksimal 10 MB.');
      return false;
    }
    return true;
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      notify('error', 'Pilih file dokumen terlebih dahulu.');
      return;
    }
    if (!validateSelectedUploadFile(uploadFile)) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', uploadFile);
      fd.append('title', uploadForm.title || uploadFile.name);
      fd.append('category', uploadForm.category);
      if (uploadForm.folder_id) fd.append('folder_id', uploadForm.folder_id);
      if (uploadForm.notes) fd.append('notes', uploadForm.notes);

      await apiFetch('/api/private-drafts/files', { method: 'POST', body: fd });
      notify('success', 'File penting guru berhasil diunggah & tersimpan.');
      setShowUploadModal(false);
      setUploadFile(null);
      await Promise.all([loadFolders(), loadFiles()]);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const openPreview = async (item: PrivateDraftFile) => {
    try {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
      setPreviewNoteText('');
      if (item.item_type === 'note') {
        const res = await apiFetch<{ item: PrivateDraftFile }>(`/api/private-drafts/files/${item.id}/content`);
        setPreviewNoteText(res.item.note_content || '');
        setPreviewItem(item);
      } else {
        const url = await fetchPreviewBlobUrl(`/api/private-drafts/files/${item.id}/content`);
        setPreviewUrl(url);
        setPreviewItem(item);
      }
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const openShareModal = async (item: PrivateDraftFile) => {
    setShareTarget(item);
    setShareUserId('');
    setShareMessage('');
    setShareCanDownload(true);
    try {
      const [candRes, sharesRes] = await Promise.all([
        apiFetch<{ users: Array<{ id: number; full_name: string; username: string; role_name: string }> }>(
          '/api/private-drafts/share-candidates',
        ),
        apiFetch<{ shares: PrivateDraftShareUser[] }>(`/api/private-drafts/files/${item.id}/shares`),
      ]);
      setShareCandidates(candRes.users);
      setActiveShares(sharesRes.shares);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleAddShare = async () => {
    if (!shareTarget || !shareUserId) return;
    try {
      const shareRes = await apiFetch<{ shares: PrivateDraftShareUser[]; message?: string }>(
        `/api/private-drafts/files/${shareTarget.id}/shares`,
        {
          method: 'POST',
          body: JSON.stringify({
            shared_with_user_id: Number(shareUserId),
            can_download: shareCanDownload,
            message: shareMessage.trim() || undefined,
          }),
        },
      );
      setActiveShares(shareRes.shares || []);
      setShareUserId('');
      setShareMessage('');
      notify('success', shareRes.message || 'Permintaan berbagi file dikirim ke penerima.');
      loadFiles();
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleRespondToShare = async (fileId: number, decision: 'accept' | 'decline') => {
    setRespondingId(fileId);
    try {
      const res = await apiFetch<{ message: string }>(`/api/private-drafts/files/${fileId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      notify('success', res.message);
      if (previewItem?.id === fileId) {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setPreviewUrl('');
        setPreviewItem(null);
      }
      await refreshSharedSummary();
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setRespondingId(null);
    }
  };

  const openSubmitToAdminModal = async (item: PrivateDraftFile) => {
    setSubmitAdminTarget(item);
    setSubmitAdminReqId('');
    setSubmitAdminNote('');
    try {
      const res = await apiFetch<{ items: FileCollectionRequestItem[] }>('/api/file-collections/requests');
      setOpenAdminRequests((res.items || []).filter((r) => r.status === 'open'));
    } catch {
      setOpenAdminRequests([]);
    }
  };

  const handleSubmitToAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!submitAdminTarget) return;
    setSubmittingToAdmin(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/file-collections/submissions', {
        method: 'POST',
        body: JSON.stringify({
          source_private_file_id: submitAdminTarget.id,
          request_id: submitAdminReqId ? Number(submitAdminReqId) : null,
          title: submitAdminTarget.title,
          category: submitAdminTarget.category,
          notes: submitAdminNote.trim() || undefined,
        }),
      });
      notify('success', res.message);
      setSubmitAdminTarget(null);
      onNotificationsChanged?.();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmittingToAdmin(false);
    }
  };

  const handleRevokeShare = async (targetUserId: number) => {
    if (!shareTarget) return;
    try {
      await apiFetch(`/api/private-drafts/files/${shareTarget.id}/shares/${targetUserId}`, {
        method: 'DELETE',
      });
      setActiveShares((prev) => prev.filter((s) => s.shared_with_user_id !== targetUserId));
      notify('success', 'Akses berbagi dicabut.');
      loadFiles();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/api/private-drafts/files/${deleteTarget.id}`, { method: 'DELETE' });
      notify('success', 'Draft pribadi berhasil dihapus.');
      setDeleteTarget(null);
      await Promise.all([loadFolders(), loadFiles()]);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const displayedList = scope === 'shared' ? sharedFiles : files;
  const activeOwnerName =
    owners.find((o) => String(o.id) === selectedOwnerId)?.full_name || user.fullName;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Lock className="w-5 h-5 text-[#0B4EA2]" />
            <h2 className="text-xl font-bold text-slate-900">
              File Penting Guru — {activeOwnerName}
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Penyimpanan dokumen khusus per akun guru &amp; guru mata pelajaran (Modul Ajar, RPP, Silabus, Soal, Daftar Nilai). Terisolasi aman untuk masing-masing guru dan tersinkronisasi permanen di server.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canInspectAll && owners.length > 1 && scope === 'mine' && (
            <select
              aria-label="Pilih pemilik penyimpanan guru"
              value={selectedOwnerId}
              onChange={(e) => {
                setSelectedOwnerId(e.target.value);
                setSelectedFolderId('all');
              }}
              className="px-3 py-1.5 text-xs font-semibold border border-sky-300 bg-sky-50 text-[#0B4EA2] rounded-lg"
            >
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.id === user.id ? `Saya: ${o.full_name}` : `${o.full_name} (${o.role_name})`}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200 text-xs font-semibold shrink-0">
            <button
              type="button"
              onClick={() => setScope('mine')}
              className={`px-3 py-1.5 rounded-md whitespace-nowrap cursor-pointer ${
                scope === 'mine' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600'
              }`}
            >
              Penyimpanan Saya
            </button>
            <button
              type="button"
              onClick={() => setScope('shared')}
              className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                scope === 'shared' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600'
              }`}
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              Dibagikan ke Saya
              {pendingShareCount > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-red-600 text-white rounded-full tabular-nums">
                  {pendingShareCount}
                </span>
              )}
            </button>
          </div>

          {scope === 'mine' && !isInspectingOther && (
            <>
              <button
                type="button"
                onClick={openCreateNote}
                className="px-3 py-2 text-xs font-semibold bg-[#007D99] hover:bg-[#00667D] text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <StickyNote className="w-3.5 h-3.5" />
                Catatan Guru
              </button>
              <button
                type="button"
                onClick={() => {
                  setUploadFile(null);
                  setUploadForm({
                    title: '',
                    category: 'Modul Ajar',
                    folder_id: selectedFolderId !== 'all' && selectedFolderId !== 'root' ? selectedFolderId : '',
                    notes: '',
                  });
                  setShowUploadModal(true);
                }}
                className="px-3.5 py-2 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Upload File
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {scope === 'mine' && (
          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Folder Dokumen</h3>
              {!isInspectingOther && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingFolder(null);
                    setFolderForm({ name: '', category: 'Administrasi Guru', color: '#0B4EA2' });
                    setShowFolderModal(true);
                  }}
                  className="text-xs font-semibold text-[#0B4EA2] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" /> Folder Baru
                </button>
              )}
            </div>
            <div className="space-y-1 text-xs">
              <button
                type="button"
                onClick={() => setSelectedFolderId('all')}
                className={`w-full text-left px-3 py-2 rounded-lg font-medium flex items-center justify-between cursor-pointer ${
                  selectedFolderId === 'all' ? 'bg-sky-50 text-[#0B4EA2] font-bold' : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>Semua File &amp; Catatan</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedFolderId('root')}
                className={`w-full text-left px-3 py-2 rounded-lg font-medium flex items-center justify-between cursor-pointer ${
                  selectedFolderId === 'root' ? 'bg-sky-50 text-[#0B4EA2] font-bold' : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>Tanpa Folder (Root)</span>
              </button>

              {folders.map((folder) => (
                <div
                  key={folder.id}
                  className={`group flex items-center justify-between rounded-lg px-2.5 py-2 ${
                    selectedFolderId === String(folder.id) ? 'bg-sky-50 text-[#0B4EA2]' : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId(String(folder.id))}
                    className="flex-1 flex items-center gap-2 text-left font-medium cursor-pointer truncate"
                  >
                    <Folder className="w-4 h-4 shrink-0" style={{ color: folder.color || '#0B4EA2' }} />
                    <span className="truncate">{folder.name}</span>
                  </button>
                  <span className="text-[11px] font-mono text-slate-400 mr-1">{folder.item_count ?? 0}</span>
                  {!isInspectingOther && (
                    <div className="hidden group-hover:flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFolder(folder);
                          setFolderForm({ name: folder.name, category: folder.category, color: folder.color });
                          setShowFolderModal(true);
                        }}
                        className="p-1 text-slate-400 hover:text-[#0B4EA2] cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteFolder(folder)}
                        className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className={`${scope === 'mine' ? 'lg:col-span-9' : 'lg:col-span-12'} space-y-4`}>
          {scope === 'shared' && sharedFiles.some((f) => f.share_status === 'pending') && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-amber-900">
                    Permintaan File Masuk ({sharedFiles.filter((f) => f.share_status === 'pending').length} Menunggu Persetujuan Anda)
                  </h3>
                  <p className="text-xs text-amber-800">
                    Lihat isi berkas terlebih dahulu sebelum memilih <strong>Terima</strong> atau <strong>Tolak</strong>.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {sharedFiles
                  .filter((f) => f.share_status === 'pending')
                  .map((item) => (
                    <div
                      key={`pending-${item.id}`}
                      className="bg-white border border-amber-200 rounded-lg p-3.5 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="text-sm font-bold text-slate-900">{item.title}</div>
                        <div className="text-xs text-slate-600">
                          Dari: <span className="font-semibold text-slate-800">{item.owner_name || 'Rekan Guru'}</span> ·{' '}
                          {item.category}
                          {item.file_name ? ` · ${item.file_name} (${formatBytes(item.file_size)})` : ''}
                        </div>
                        {item.share_message && (
                          <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 mt-1">
                            Pesan pengirim: &ldquo;{item.share_message}&rdquo;
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openPreview(item)}
                          className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Lihat Dulu
                        </button>
                        <button
                          type="button"
                          disabled={respondingId === item.id}
                          onClick={() => handleRespondToShare(item.id, 'accept')}
                          className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Terima File
                        </button>
                        <button
                          type="button"
                          disabled={respondingId === item.id}
                          onClick={() => handleRespondToShare(item.id, 'decline')}
                          className="px-3 py-1.5 text-xs font-semibold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg cursor-pointer disabled:opacity-50"
                        >
                          Tolak
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {scope === 'mine' && (
            <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap gap-3">
              <div className="flex-1 min-w-[200px] relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Cari judul dokumen, nama file, kategori, atau catatan..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <select
                aria-label="Filter kategori file guru"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Kategori</option>
                {DRAFT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <select
                aria-label="Filter format file guru"
                value={formatFilter}
                onChange={(e) => setFormatFilter(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Format</option>
                <option value="pdf">PDF</option>
                <option value="docx">DOCX</option>
                <option value="doc">DOC</option>
                <option value="xlsx">XLSX</option>
                <option value="xls">XLS</option>
                <option value="pptx">PPTX</option>
                <option value="ppt">PPT</option>
                <option value="jpg">JPG</option>
                <option value="png">PNG</option>
                <option value="note">Catatan</option>
              </select>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            {loading ? (
              <div className="p-10 text-center text-sm text-slate-500">Memuat file penting guru...</div>
            ) : displayedList.length === 0 ? (
              <div className="p-12 text-center space-y-2">
                <Lock className="w-9 h-9 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">
                  {scope === 'shared'
                    ? 'Belum ada dokumen yang dibagikan kepada Anda'
                    : 'Belum ada file atau catatan pada folder ini'}
                </div>
                <p className="text-xs text-slate-500">
                  {scope === 'mine' && !isInspectingOther && 'Unggah Modul Ajar, RPP, Silabus, Daftar Nilai, atau perangkat pembelajaran Anda (maks. 10 MB).'}
                </p>
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Judul &amp; Nama File</th>
                    <th className="py-3 px-4">Pemilik</th>
                    <th className="py-3 px-4">Kategori</th>
                    <th className="py-3 px-4">Format &amp; Ukuran</th>
                    <th className="py-3 px-4">Tanggal Upload</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedList.map((item) => {
                    const ext = item.item_type === 'note'
                      ? 'CATATAN'
                      : (item.file_name?.split('.').pop() || 'FILE').toUpperCase();
                    return (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          {item.item_type === 'note' ? (
                            <StickyNote className="w-4 h-4 text-[#007D99] shrink-0" />
                          ) : (
                            <FileText className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                          )}
                          <div>
                            <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                              <span>{item.title}</span>
                              {scope === 'shared' && (
                                <span
                                  className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                                    item.share_status === 'pending'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  }`}
                                >
                                  {item.share_status === 'pending' ? 'Menunggu Persetujuan' : 'Diterima'}
                                </span>
                              )}
                            </div>
                            {item.file_name && <div className="text-xs text-slate-500 truncate max-w-[220px]">{item.file_name}</div>}
                            {item.notes && <div className="text-xs text-slate-400">{item.notes}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-700">
                        {item.owner_name || activeOwnerName}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">{item.category}</td>
                      <td className="py-3 px-4 text-xs text-slate-600 font-mono">
                        <span className="font-semibold text-[#0B4EA2]">{ext}</span>
                        {item.item_type !== 'note' && (
                          <div className="text-slate-400">{formatBytes(item.file_size)}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-500 whitespace-nowrap">
                        {formatDateId(item.created_at?.slice(0, 10) || item.updated_at?.slice(0, 10))}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            title="Pratinjau / Buka"
                            aria-label={`Pratinjau ${item.title}`}
                            onClick={() => openPreview(item)}
                            className="p-1.5 text-slate-600 hover:text-[#0B4EA2] hover:bg-slate-100 rounded cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          {scope === 'shared' && item.share_status === 'pending' && (
                            <>
                              <button
                                type="button"
                                disabled={respondingId === item.id}
                                onClick={() => handleRespondToShare(item.id, 'accept')}
                                className="px-2 py-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded cursor-pointer disabled:opacity-50"
                              >
                                Terima
                              </button>
                              <button
                                type="button"
                                disabled={respondingId === item.id}
                                onClick={() => handleRespondToShare(item.id, 'decline')}
                                className="px-2 py-1 text-[11px] font-semibold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded cursor-pointer disabled:opacity-50"
                              >
                                Tolak
                              </button>
                            </>
                          )}
                          {item.item_type === 'file' &&
                            (scope === 'mine' || (item.can_download !== 0 && item.share_status !== 'pending')) && (
                            <button
                              type="button"
                              title="Unduh file"
                              aria-label={`Unduh ${item.title}`}
                              onClick={() =>
                                downloadFileAuthenticated(
                                  `/api/private-drafts/files/${item.id}/content?download=1`,
                                  item.file_name || `${item.title}.bin`,
                                ).catch((err) => notify('error', (err as Error).message))
                              }
                              className="p-1.5 text-slate-600 hover:text-[#007D99] hover:bg-slate-100 rounded cursor-pointer"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                          )}
                          {scope === 'mine' && (
                            <>
                              {!isInspectingOther && (
                                <>
                                  <button
                                    type="button"
                                    title="Kumpulkan ke Admin / Administrator"
                                    aria-label={`Kumpulkan ${item.title} ke Admin`}
                                    onClick={() => openSubmitToAdminModal(item)}
                                    className="p-1.5 text-slate-600 hover:text-[#0B4EA2] hover:bg-sky-50 rounded cursor-pointer"
                                  >
                                    <Send className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Bagikan ke guru wali kelas / guru mapel"
                                    aria-label={`Bagikan ${item.title}`}
                                    onClick={() => openShareModal(item)}
                                    className="p-1.5 text-slate-600 hover:text-emerald-700 hover:bg-slate-100 rounded cursor-pointer"
                                  >
                                    <Share2 className="w-4 h-4" />
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                title="Ganti Nama / Ubah Detail"
                                aria-label={`Ubah ${item.title}`}
                                onClick={() => openEditItem(item)}
                                className="p-1.5 text-slate-600 hover:text-[#0B4EA2] hover:bg-slate-100 rounded cursor-pointer"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                title="Hapus file"
                                aria-label={`Hapus ${item.title}`}
                                onClick={() => setDeleteTarget(item)}
                                className="p-1.5 text-slate-600 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">{editingFolder ? 'Ubah Folder Pribadi' : 'Buat Folder Pribadi'}</h3>
              <button type="button" onClick={() => setShowFolderModal(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveFolder} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Folder</label>
                <input
                  type="text"
                  required
                  value={folderForm.name}
                  onChange={(e) => setFolderForm({ ...folderForm, name: e.target.value })}
                  placeholder="Contoh: Bank Soal Kelas 6"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Warna Label</label>
                <div className="flex gap-2">
                  {FOLDER_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() => setFolderForm({ ...folderForm, color: col })}
                      className={`w-7 h-7 rounded-full border-2 cursor-pointer ${
                        folderForm.color === col ? 'border-slate-900 scale-110' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: col }}
                    />
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowFolderModal(false)} className="px-4 py-2 text-sm border rounded-lg cursor-pointer">Batal</button>
                <button type="submit" className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer">Simpan</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Note / Edit / Rename Modal */}
      {showNoteModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">
                {editingItem ? 'Ganti Nama / Ubah Informasi Dokumen' : 'Buat Catatan Guru Baru'}
              </h3>
              <button type="button" onClick={() => setShowNoteModal(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveNoteOrEdit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Judul / Nama File *</label>
                <input
                  type="text"
                  required
                  value={noteForm.title}
                  onChange={(e) => setNoteForm({ ...noteForm, title: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Kategori</label>
                  <select
                    value={noteForm.category}
                    onChange={(e) => setNoteForm({ ...noteForm, category: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {DRAFT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Folder</label>
                  <select
                    value={noteForm.folder_id}
                    onChange={(e) => setNoteForm({ ...noteForm, folder_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Tanpa Folder (Root)</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              {(!editingItem || editingItem.item_type === 'note') && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Isi Catatan</label>
                  <textarea
                    rows={6}
                    value={noteForm.content}
                    onChange={(e) => setNoteForm({ ...noteForm, content: e.target.value })}
                    placeholder="Tulis catatan atau perangkat kerja guru Anda di sini..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Keterangan Singkat</label>
                <input
                  type="text"
                  value={noteForm.notes}
                  onChange={(e) => setNoteForm({ ...noteForm, notes: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNoteModal(false)} className="px-4 py-2 text-sm border rounded-lg cursor-pointer">Batal</button>
                <button type="submit" className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer">Simpan Perubahan</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Upload File Modal */}
      {showUploadModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Upload File Penting Guru</h3>
              <button type="button" onClick={() => setShowUploadModal(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleUploadSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pilih Berkas (PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, JPG/JPEG/PNG · Maks. 10 MB)
                </label>
                <input
                  type="file"
                  required
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    if (f && !validateSelectedUploadFile(f)) {
                      e.target.value = '';
                      setUploadFile(null);
                      return;
                    }
                    setUploadFile(f);
                    if (f && !uploadForm.title) setUploadForm((p) => ({ ...p, title: f.name }));
                  }}
                  className="text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Judul Dokumen</label>
                <input
                  type="text"
                  required
                  value={uploadForm.title}
                  onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })}
                  placeholder="mis. Modul Ajar Matematika Kelas 5A Semester Ganjil"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Kategori</label>
                  <select
                    value={uploadForm.category}
                    onChange={(e) => setUploadForm({ ...uploadForm, category: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {DRAFT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Folder</label>
                  <select
                    value={uploadForm.folder_id}
                    onChange={(e) => setUploadForm({ ...uploadForm, folder_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Tanpa Folder (Root)</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Catatan</label>
                <input
                  type="text"
                  value={uploadForm.notes}
                  onChange={(e) => setUploadForm({ ...uploadForm, notes: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowUploadModal(false)} className="px-4 py-2 text-sm border rounded-lg cursor-pointer">Batal</button>
                <button type="submit" disabled={uploading} className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer">
                  {uploading ? 'Mengunggah...' : 'Simpan File'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-sm">{previewItem.title}</h3>
                <p className="text-xs text-slate-500">
                  {previewItem.item_type === 'note' ? 'Catatan Terenkripsi' : previewItem.file_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (previewUrl) URL.revokeObjectURL(previewUrl);
                  setPreviewUrl('');
                  setPreviewItem(null);
                }}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-50 p-5 overflow-auto">
              {previewItem.item_type === 'note' ? (
                <div className="bg-white border border-slate-200 rounded-lg p-5 whitespace-pre-wrap text-sm text-slate-800 leading-relaxed">
                  {previewNoteText || '(Catatan kosong)'}
                </div>
              ) : /\.(png|jpe?g)$/i.test(previewItem.file_name || '') ? (
                <img src={previewUrl} alt={previewItem.title} className="max-w-full max-h-[70vh] mx-auto rounded" />
              ) : (
                <iframe src={previewUrl} title={previewItem.title} className="w-full h-[70vh] bg-white rounded border" />
              )}
            </div>
            {previewItem.is_shared && previewItem.share_status === 'pending' && (
              <div className="px-5 py-3 bg-amber-50 border-t border-amber-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-amber-900 font-medium">
                  File ini dikirim oleh <strong>{previewItem.owner_name || 'Rekan Guru'}</strong>. Apakah Anda ingin menerimanya?
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={respondingId === previewItem.id}
                    onClick={() => handleRespondToShare(previewItem.id, 'decline')}
                    className="px-3 py-1.5 text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                  >
                    Tolak File
                  </button>
                  <button
                    type="button"
                    disabled={respondingId === previewItem.id}
                    onClick={() => handleRespondToShare(previewItem.id, 'accept')}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Terima File
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Share Modal */}
      {shareTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900">Bagikan File ke Guru Wali Kelas / Guru Mapel</h3>
                <p className="text-xs text-slate-500">{shareTarget.title}</p>
              </div>
              <button
                type="button"
                aria-label="Tutup modal berbagi file"
                onClick={() => setShareTarget(null)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Penerima akan menerima notifikasi dan dapat melihat pratinjau berkas terlebih dahulu untuk memutuskan <strong>Terima</strong> atau <strong>Tolak</strong>.
            </p>
            <div className="space-y-2.5">
              <div className="flex gap-2">
                <select
                  aria-label="Pilih guru tujuan berbagi"
                  value={shareUserId}
                  onChange={(e) => setShareUserId(e.target.value)}
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Pilih Guru / Staf Tujuan --</option>
                  {shareCandidates.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name} ({u.role_name})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!shareUserId}
                  onClick={handleAddShare}
                  className="px-4 py-2 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                >
                  Kirim
                </button>
              </div>
              <div>
                <label htmlFor="share-msg" className="block text-xs font-semibold text-slate-700 mb-1">
                  Pesan untuk Penerima (Opsional)
                </label>
                <input
                  id="share-msg"
                  type="text"
                  value={shareMessage}
                  onChange={(e) => setShareMessage(e.target.value)}
                  placeholder="Contoh: Bu Fitri, mohon dicek dokumen ini ya."
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareCanDownload}
                  onChange={(e) => setShareCanDownload(e.target.checked)}
                />
                Izinkan penerima mengunduh berkas setelah diterima
              </label>
            </div>
            <div className="border-t border-slate-200 pt-3 space-y-2 max-h-52 overflow-y-auto">
              <div className="text-xs font-bold text-slate-700">Daftar Penerima &amp; Status Persetujuan ({activeShares.length})</div>
              {activeShares.length === 0 ? (
                <div className="text-xs text-slate-500">Belum dibagikan ke pengguna lain (bersifat privat penuh).</div>
              ) : (
                activeShares.map((sh) => {
                  const st = sh.status || 'accepted';
                  const badgeCls =
                    st === 'pending'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : st === 'declined'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200';
                  const stLabel =
                    st === 'pending'
                      ? 'Menunggu Persetujuan'
                      : st === 'declined'
                        ? 'Ditolak'
                        : 'Diterima';
                  return (
                    <div key={sh.id} className="flex items-center justify-between gap-2 text-xs bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-900">{sh.full_name}</span>
                          <span className="text-slate-500">({sh.role_name})</span>
                          <span className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded ${badgeCls}`}>
                            {stLabel}
                          </span>
                        </div>
                        {sh.message && (
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">&ldquo;{sh.message}&rdquo;</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRevokeShare(sh.shared_with_user_id)}
                        className="text-red-600 hover:underline font-semibold cursor-pointer shrink-0"
                      >
                        Cabut Akses
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quick Submit to Admin Modal */}
      {submitAdminTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900">Kumpulkan File ke Admin</h3>
                <p className="text-xs text-slate-500">{submitAdminTarget.title}</p>
              </div>
              <button
                type="button"
                aria-label="Tutup modal kirim ke admin"
                onClick={() => setSubmitAdminTarget(null)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitToAdmin} className="space-y-3">
              <div>
                <label htmlFor="quick-admin-req" className="block text-xs font-semibold text-slate-700 mb-1">
                  Pilih Permintaan Admin (Opsional)
                </label>
                <select
                  id="quick-admin-req"
                  value={submitAdminReqId}
                  onChange={(e) => setSubmitAdminReqId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Kirim Mandiri ke Admin --</option>
                  {openAdminRequests.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="quick-admin-note" className="block text-xs font-semibold text-slate-700 mb-1">
                  Catatan untuk Admin (Opsional)
                </label>
                <input
                  id="quick-admin-note"
                  type="text"
                  value={submitAdminNote}
                  onChange={(e) => setSubmitAdminNote(e.target.value)}
                  placeholder="Contoh: Modul ajar kelas 1C sudah lengkap."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSubmitAdminTarget(null)}
                  className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submittingToAdmin}
                  className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {submittingToAdmin ? 'Mengirim...' : 'Kumpulkan ke Admin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirm */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6">
            <h3 className="font-bold text-slate-900">Hapus File Penting Guru</h3>
            <p className="text-sm text-slate-600 mt-2">
              Hapus permanen <strong>{deleteTarget.title}</strong> dari penyimpanan dokumen guru?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="px-4 py-2 text-sm border rounded-lg cursor-pointer">Batal</button>
              <button type="button" onClick={confirmDelete} className="px-4 py-2 text-sm font-semibold bg-red-600 text-white rounded-lg cursor-pointer">Hapus</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
