import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  GraduationCap,
  History,
  Italic,
  List,
  ListOrdered,
  Paperclip,
  Printer,
  Save,
  Scissors,
  Search,
  Send,
  Table2,
  Underline,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, downloadFileAuthenticated, fetchPdfBlobPost, formatDateId } from '../api/client';
import type {
  AuthUser,
  Letterhead,
  LetterPageConfig,
  LetterSignerItem,
  LetterTableColumn,
  LetterTableData,
  LetterTemplate,
  OutgoingLetter,
  PaperSizeOption,
  SchoolHoliday,
  SchoolSettings,
} from '../types';
import {
  applySpMetaToLetterHtml,
  applyStudentToLetterText,
  applyTeacherToLetterText,
} from '../utils/letterTemplatePlaceholders';
import {
  filterAndSortStudents,
  filterAndSortTeachers,
  type AutoStudentRecord,
  type AutoTeacherRecord,
} from '../utils/schoolDataTablesLogic';
import { AutomaticStudentTable } from './AutomaticStudentTable';
import { AutomaticTeacherTable } from './AutomaticTeacherTable';
import { LetterheadPreview } from './LetterheadPreview';
import { LetterPageConfigPanel } from './LetterPageConfigPanel';
import { LetterSignerPanel, SP_3_SIGNERS } from './LetterSignerPanel';
import {
  clampLetterTableRowCount,
  LetterTableEditor,
  normalizeLetterTableRows,
} from './LetterTableEditor';

interface ComposeLetterViewProps {
  user: AuthUser;
  settings: SchoolSettings;
  editingLetter: OutgoingLetter | null;
  onSaved: () => void;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}

type PickerStudent = AutoStudentRecord;
type PickerTeacher = AutoTeacherRecord;

interface PickerClass {
  id: number;
  name: string;
  homeroom_teacher?: string | null;
  homeroom_nip?: string | null;
}

interface RevisionItem {
  id: number;
  revision_number: number;
  action_label: string;
  changed_by_name: string;
  changed_at: string;
}

const DEFAULT_TABLE_COLUMNS: LetterTableColumn[] = [
  { key: 'nama', label: 'Nama Siswa', widthWeight: 3, studentField: 'full_name' },
  { key: 'nis_nisn', label: 'NIS / NISN', widthWeight: 1.8, studentField: 'nisn' },
  { key: 'kelas', label: 'Kelas', widthWeight: 1, studentField: 'class_name' },
  { key: 'keterangan', label: 'Keterangan', widthWeight: 2 },
];

const DEFAULT_PAGE_CONFIG: LetterPageConfig = {
  paperSize: 'A4',
  orientation: 'portrait',
  marginTopMm: 14,
  marginBottomMm: 16,
  marginLeftMm: 18,
  marginRightMm: 18,
  headerText: '',
  footerText: '',
  showPageNumbers: false,
  kopFirstPageOnly: true,
  fontSizePt: 11,
  lineHeight: 1.42,
  layoutVariant: 'standard',
  inspectorCheckBoxText: '',
};

function buildInitialTableData(editingLetter: OutgoingLetter | null): LetterTableData {
  if (editingLetter?.table_data && editingLetter.table_data.columns?.length > 0) {
    const cols = editingLetter.table_data.columns;
    const count = clampLetterTableRowCount(
      editingLetter.table_data.rowCount || editingLetter.table_data.rows?.length || 5,
    );
    return {
      ...editingLetter.table_data,
      enabled: Boolean(editingLetter.table_data.enabled),
      rowCount: count,
      columns: cols,
      rows: normalizeLetterTableRows(editingLetter.table_data.rows || [], cols, count),
    };
  }
  return {
    enabled: false,
    rowCount: 10,
    columns: DEFAULT_TABLE_COLUMNS,
    rows: normalizeLetterTableRows([], DEFAULT_TABLE_COLUMNS, 10),
    widthMode: 'auto',
    borderStyle: 'solid',
    headerBgColor: '#F1F5F9',
    fontSizePt: 9.5,
    rowPaddingPx: 4,
    showRowNumbers: true,
  };
}

function getStudentFieldValue(stu: PickerStudent, field?: LetterTableColumn['studentField']): string {
  if (!field) return '';
  switch (field) {
    case 'full_name':
      return stu.full_name;
    case 'nis':
      return stu.nis;
    case 'nisn':
      return stu.nisn ? `${stu.nis} / ${stu.nisn}` : stu.nis;
    case 'class_name':
      return stu.class_name || '-';
    case 'birth_info': {
      const place = stu.birth_place || '';
      const dt = stu.birth_date ? formatDateId(stu.birth_date) : '';
      return [place, dt].filter(Boolean).join(', ');
    }
    case 'parent_name':
      return stu.parent_name || stu.father_name || stu.mother_name || stu.guardian_name || '-';
    case 'address':
      return stu.address || '-';
    case 'gender':
      return stu.gender === 'P' ? 'Perempuan' : 'Laki-laki';
    default:
      return '';
  }
}

function parseIsoUtc(dateStr: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || '').trim());
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatUtcIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function computeSuspensionMetrics(
  startDate: string,
  endDate: string,
  holidays: SchoolHoliday[],
): { calendarDays: number; effectiveDays: number; suggestedReturnDate: string } {
  const start = parseIsoUtc(startDate);
  const end = parseIsoUtc(endDate);
  if (!start || !end || end.getTime() < start.getTime()) {
    return { calendarDays: 0, effectiveDays: 0, suggestedReturnDate: '' };
  }

  const isSchoolHoliday = (iso: string) =>
    holidays.some((h) => h.scope === 'all' && h.start_date <= iso && iso <= h.end_date);

  let calendarDays = 0;
  let effectiveDays = 0;
  const cursor = new Date(start.getTime());
  for (let guard = 0; guard < 180 && cursor.getTime() <= end.getTime(); guard++) {
    calendarDays += 1;
    const dow = cursor.getUTCDay();
    const iso = formatUtcIso(cursor);
    if (dow >= 1 && dow <= 5 && !isSchoolHoliday(iso)) {
      effectiveDays += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const retCursor = new Date(end.getTime());
  retCursor.setUTCDate(retCursor.getUTCDate() + 1);
  for (let guard = 0; guard < 30; guard++) {
    const dow = retCursor.getUTCDay();
    const iso = formatUtcIso(retCursor);
    if (dow >= 1 && dow <= 5 && !isSchoolHoliday(iso)) {
      break;
    }
    retCursor.setUTCDate(retCursor.getUTCDate() + 1);
  }

  return {
    calendarDays,
    effectiveDays,
    suggestedReturnDate: formatUtcIso(retCursor),
  };
}

export const ComposeLetterView: React.FC<ComposeLetterViewProps> = ({
  user,
  settings,
  editingLetter,
  onSaved,
  notify,
}) => {
  const canApprove = user.roleCode === 'admin' || user.permissions.includes('outgoing.approve');
  const editorRef = useRef<HTMLDivElement | null>(null);

  const [templates, setTemplates] = useState<LetterTemplate[]>([]);
  const [letterheads, setLetterheads] = useState<Letterhead[]>([]);
  const [holidays, setHolidays] = useState<SchoolHoliday[]>([]);
  const [letterheadId, setLetterheadId] = useState<number | null>(
    editingLetter?.page_config?.hideLetterhead ? -1 : editingLetter?.letterhead_id ?? null,
  );
  const [templateCategoryFilter, setTemplateCategoryFilter] = useState<'all' | 'standard' | 'sp' | 'table'>('all');
  const [templateSearch, setTemplateSearch] = useState('');

  const [savedId, setSavedId] = useState<number | null>(editingLetter?.id ?? null);
  const [nextAutoPreview, setNextAutoPreview] = useState('001/SDDK04/XII/2026');
  const [saving, setSaving] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState('');
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [attachments, setAttachments] = useState<Array<{ id: number; file_name: string }>>([]);

  const [form, setForm] = useState({
    template_id: editingLetter?.template_id ? String(editingLetter.template_id) : '',
    letter_type: editingLetter?.letter_type || 'Surat Keterangan Aktif Sekolah',
    layout_style: (editingLetter?.layout_style || 'centered_title') as 'centered_title' | 'official_memo',
    paper_size: (editingLetter?.paper_size || 'A4') as PaperSizeOption,
    numbering_mode: (editingLetter?.numbering_mode || 'auto') as 'auto' | 'manual',
    letter_code: editingLetter?.letter_code || settings.letter_default_code || 'SDDK04',
    letter_number: editingLetter?.letter_number || '',
    nature: editingLetter?.nature || 'Biasa',
    attachment_text: editingLetter?.attachment_text || '-',
    subject: editingLetter?.subject || '',
    letter_date: editingLetter?.letter_date || new Date().toISOString().slice(0, 10),
    recipient_name: editingLetter?.recipient_name || '',
    recipient_address: editingLetter?.recipient_address || '',
    opening_salutation: editingLetter?.opening_salutation || 'Yang bertanda tangan di bawah ini:',
    body_html: editingLetter?.body_html || '<p>Tuliskan isi surat resmi di sini...</p>',
    closing_text:
      editingLetter?.closing_text ||
      'Demikian surat ini dibuat dengan sebenar-benarnya untuk dapat dipergunakan sebagaimana mestinya.',
    signer_name: editingLetter?.signer_name || settings.signer_name || 'Sukaesih, S.Pd.',
    signer_title: editingLetter?.signer_title || settings.signer_title || 'Kepala SD Negeri Duri Kosambi 04 Pg',
    signer_nip: editingLetter?.signer_nip ?? settings.signer_nip ?? '197504081998032003',
    cc_list: editingLetter?.cc_list || '',
    include_digital_signature: editingLetter?.include_digital_signature === 1,
    include_stamp: editingLetter?.include_stamp === 1,
    requires_approval: editingLetter ? editingLetter.requires_approval === 1 : true,
    status: editingLetter?.status || 'Draft',
  });

  const [kopFirstPageOnly, setKopFirstPageOnly] = useState(
    editingLetter ? editingLetter.kop_first_page_only !== 0 : true,
  );
  const [pageConfig, setPageConfig] = useState<LetterPageConfig>(() => ({
    ...DEFAULT_PAGE_CONFIG,
    ...(editingLetter?.page_config || {}),
    paperSize: editingLetter?.paper_size || editingLetter?.page_config?.paperSize || 'A4',
  }));
  const [signers, setSigners] = useState<LetterSignerItem[]>(() =>
    Array.isArray(editingLetter?.signers) ? editingLetter.signers : [],
  );
  const [spMeta, setSpMeta] = useState<NonNullable<OutgoingLetter['sp_meta']>>(() => ({
    level: editingLetter?.sp_meta?.level || 'SP 1',
    student_id: editingLetter?.sp_meta?.student_id || null,
    student_name: editingLetter?.sp_meta?.student_name || '',
    class_name: editingLetter?.sp_meta?.class_name || '',
    violation_category: editingLetter?.sp_meta?.violation_category || '',
    violation_description: editingLetter?.sp_meta?.violation_description || '',
    violation_date: editingLetter?.sp_meta?.violation_date || '',
    parent_summon_date: editingLetter?.sp_meta?.parent_summon_date || '',
    suspension_enabled: Boolean(editingLetter?.sp_meta?.suspension_enabled),
    suspension_start_date: editingLetter?.sp_meta?.suspension_start_date || '',
    suspension_end_date: editingLetter?.sp_meta?.suspension_end_date || '',
    suspension_return_date: editingLetter?.sp_meta?.suspension_return_date || '',
    suspension_reason: editingLetter?.sp_meta?.suspension_reason || '',
    suspension_calendar_days: editingLetter?.sp_meta?.suspension_calendar_days || 0,
    suspension_effective_days: editingLetter?.sp_meta?.suspension_effective_days || 0,
    homeroom_teacher: editingLetter?.sp_meta?.homeroom_teacher || '',
    homeroom_nip: editingLetter?.sp_meta?.homeroom_nip || '',
  }));
  const [isSpLetter, setIsSpLetter] = useState(Boolean(editingLetter?.sp_meta));

  const [tableData, setTableData] = useState<LetterTableData>(() => buildInitialTableData(editingLetter));

  // Eagerly synced Student & Teacher rosters + Inline Dropdowns
  const [allStudents, setAllStudents] = useState<PickerStudent[]>([]);
  const [allTeachers, setAllTeachers] = useState<PickerTeacher[]>([]);
  const [inlineStudentQuery, setInlineStudentQuery] = useState('');
  const [showInlineStudentDropdown, setShowInlineStudentDropdown] = useState(false);
  const [inlineTeacherQuery, setInlineTeacherQuery] = useState('');
  const [inlineTeacherRole, setInlineTeacherRole] = useState('');
  const [showInlineTeacherDropdown, setShowInlineTeacherDropdown] = useState(false);

  // Integrated Automatic Student & Teacher Tables Panel
  const [showAutoTablesPanel, setShowAutoTablesPanel] = useState(false);
  const [autoTableTab, setAutoTableTab] = useState<'students' | 'teachers'>('students');
  const [printingPdf, setPrintingPdf] = useState(false);

  // Student Picker Modal State
  const [pickerMode, setPickerMode] = useState<'single_body' | 'table_multi' | 'sp_student' | null>(null);
  const [pickerStudents, setPickerStudents] = useState<PickerStudent[]>([]);
  const [pickerClasses, setPickerClasses] = useState<PickerClass[]>([]);
  const [pickerClassFilter, setPickerClassFilter] = useState('');
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerSelectedIds, setPickerSelectedIds] = useState<number[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  // Teacher Picker Modal State
  const [teacherPickerMode, setTeacherPickerMode] = useState<'single_body' | 'table_multi' | null>(null);
  const [pickerTeachers, setPickerTeachers] = useState<PickerTeacher[]>([]);
  const [teacherQuery, setTeacherQuery] = useState('');
  const [teacherRoleFilter, setTeacherRoleFilter] = useState('');
  const [selectedTeacherIds, setSelectedTeacherIds] = useState<number[]>([]);

  // Revisions Modal
  const [showRevisions, setShowRevisions] = useState(false);
  const [revisions, setRevisions] = useState<RevisionItem[]>([]);

  useEffect(() => {
    Promise.all([
      apiFetch<{ templates: LetterTemplate[] }>('/api/outgoing-letters/templates'),
      apiFetch<{ items: Letterhead[] }>('/api/master/letterheads'),
      apiFetch<{ items: SchoolHoliday[] }>('/api/master/holidays').catch(() => ({ items: [] as SchoolHoliday[] })),
      apiFetch<{ classes: PickerClass[]; students: PickerStudent[] }>('/api/outgoing-letters/students-picker?status=Aktif').catch(() => ({ classes: [], students: [] })),
      apiFetch<{ teachers: PickerTeacher[] }>('/api/outgoing-letters/teachers-picker?status=active&include_non_teachers=0').catch(() => ({ teachers: [] })),
    ])
      .then(([tplRes, lhRes, holRes, stuRes, teaRes]) => {
        setTemplates(tplRes.templates);
        setLetterheads(lhRes.items);
        setHolidays(holRes.items || []);
        setPickerClasses(stuRes.classes || []);
        setAllStudents(stuRes.students || []);
        setAllTeachers(teaRes.teachers || []);
        if (editingLetter?.letterhead_id === undefined && !editingLetter?.page_config?.hideLetterhead && lhRes.items.length > 0) {
          const defLh = lhRes.items.find((l) => l.is_default === 1) || lhRes.items[0];
          setLetterheadId(defLh.id);
        }
        if (!editingLetter && tplRes.templates.length > 0 && !form.subject) {
          const def = tplRes.templates[0];
          setForm((prev) => ({
            ...prev,
            template_id: String(def.id),
            letter_type: def.name,
            layout_style: def.layout_style,
            paper_size: def.default_paper_size || 'A4',
            nature: def.default_nature || 'Biasa',
            opening_salutation: def.default_opening || '',
            body_html: def.default_body_html || '',
            closing_text: def.default_closing || '',
            requires_approval: def.requires_headmaster_approval === 1,
          }));
          if (editorRef.current) editorRef.current.innerHTML = def.default_body_html || '';
        }
      })
      .catch(() => {});
  }, []);

  const suspensionMetrics = useMemo(
    () =>
      computeSuspensionMetrics(
        spMeta.suspension_start_date || '',
        spMeta.suspension_end_date || '',
        holidays,
      ),
    [spMeta.suspension_start_date, spMeta.suspension_end_date, holidays],
  );

  useEffect(() => {
    if (editorRef.current && editorRef.current.innerHTML !== form.body_html) {
      editorRef.current.innerHTML = form.body_html;
    }
  }, [savedId]);

  useEffect(() => {
    if (editingLetter) {
      setSavedId(editingLetter.id);
      apiFetch<{ attachments: Array<{ id: number; file_name: string }> }>(
        `/api/outgoing-letters/${editingLetter.id}`,
      )
        .then((res) => setAttachments(res.attachments || []))
        .catch(() => {});
    }
  }, [editingLetter]);

  useEffect(() => {
    if (form.numbering_mode === 'auto' && !form.letter_number) {
      const params = new URLSearchParams({
        code: form.letter_code || 'SDDK04',
        date: form.letter_date,
      });
      apiFetch<{ next_number: string }>(`/api/outgoing-letters/next-number?${params.toString()}`)
        .then((res) => setNextAutoPreview(res.next_number))
        .catch(() => {});
    }
  }, [form.letter_code, form.letter_date, form.numbering_mode, form.letter_number]);

  // Autosave existing draft every 30s
  useEffect(() => {
    if (!savedId || form.status !== 'Draft') return;
    const timer = setInterval(() => {
      if (!form.subject.trim()) return;
      apiFetch(`/api/outgoing-letters/${savedId}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          letterhead_id: letterheadId,
          kop_first_page_only: kopFirstPageOnly ? 1 : 0,
          page_config: pageConfig,
          signers: signers.length > 0 ? signers : null,
          sp_meta: isSpLetter ? spMeta : null,
          template_id: form.template_id ? Number(form.template_id) : null,
          table_data: tableData.enabled ? tableData : null,
          include_digital_signature: form.include_digital_signature ? 1 : 0,
          include_stamp: form.include_stamp ? 1 : 0,
          requires_approval: form.requires_approval ? 1 : 0,
          is_autosave: true,
        }),
      })
        .then(() => {
          const nowTime = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
          setAutosaveStatus(`Tersimpan otomatis ${nowTime}`);
        })
        .catch(() => {});
    }, 30000);
    return () => clearInterval(timer);
  }, [savedId, form, letterheadId, kopFirstPageOnly, pageConfig, signers, isSpLetter, spMeta, tableData]);

  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    return templates.filter((t) => {
      const cat = t.category === 'table' || t.table_config ? 'table' : t.category === 'sp' ? 'sp' : 'standard';
      if (templateCategoryFilter !== 'all' && cat !== templateCategoryFilter) return false;
      if (q && !t.name.toLowerCase().includes(q) && !t.code.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [templates, templateCategoryFilter, templateSearch]);

  const filteredInlineStudents = useMemo(
    () =>
      filterAndSortStudents(allStudents, {
        q: inlineStudentQuery,
        status: 'Aktif',
        sortBy: 'full_name',
      }).slice(0, 40),
    [allStudents, inlineStudentQuery],
  );

  const filteredInlineTeachers = useMemo(
    () =>
      filterAndSortTeachers(allTeachers, {
        q: inlineTeacherQuery,
        role: inlineTeacherRole,
        status: 'active',
        onlyTeachingStaff: true,
        sortBy: 'full_name',
      }).slice(0, 40),
    [allTeachers, inlineTeacherQuery, inlineTeacherRole],
  );

  const loadPickerStudents = async (classFilterVal: string, qVal: string) => {
    setPickerLoading(true);
    try {
      const qs = new URLSearchParams();
      if (classFilterVal) qs.set('class_id', classFilterVal);
      if (qVal.trim()) qs.set('q', qVal.trim());
      const res = await apiFetch<{ classes: PickerClass[]; students: PickerStudent[] }>(
        `/api/outgoing-letters/students-picker?${qs.toString()}`,
      );
      setPickerClasses(res.classes || []);
      setPickerStudents(res.students || []);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setPickerLoading(false);
    }
  };

  const loadPickerTeachers = async (qVal: string, roleVal = teacherRoleFilter) => {
    try {
      const qs = new URLSearchParams();
      if (qVal.trim()) qs.set('q', qVal.trim());
      if (roleVal) qs.set('role', roleVal);
      const res = await apiFetch<{ teachers: PickerTeacher[] }>(
        `/api/outgoing-letters/teachers-picker?${qs.toString()}`,
      );
      setPickerTeachers(res.teachers || []);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const openStudentPicker = (mode: 'single_body' | 'table_multi' | 'sp_student') => {
    setPickerMode(mode);
    setPickerSelectedIds([]);
    loadPickerStudents(pickerClassFilter, pickerQuery);
  };

  const openTeacherPicker = (mode: 'single_body' | 'table_multi') => {
    setTeacherPickerMode(mode);
    setSelectedTeacherIds([]);
    loadPickerTeachers(teacherQuery, teacherRoleFilter);
  };

  useEffect(() => {
    if (!pickerMode) return;
    const t = setTimeout(() => loadPickerStudents(pickerClassFilter, pickerQuery), 200);
    return () => clearTimeout(t);
  }, [pickerMode, pickerClassFilter, pickerQuery]);

  useEffect(() => {
    if (!teacherPickerMode) return;
    const t = setTimeout(() => loadPickerTeachers(teacherQuery, teacherRoleFilter), 200);
    return () => clearTimeout(t);
  }, [teacherPickerMode, teacherQuery, teacherRoleFilter]);

  const applyTemplate = (tplIdStr: string) => {
    const tpl = templates.find((t) => String(t.id) === tplIdStr);
    if (!tpl) {
      setForm((prev) => ({ ...prev, template_id: tplIdStr }));
      return;
    }

    const isSp = tpl.category === 'sp' || /^sp_/i.test(tpl.code);
    setIsSpLetter(isSp);
    if (isSp) {
      const level = tpl.code.includes('sp_3') ? 'SP 3' : tpl.code.includes('sp_2') ? 'SP 2' : 'SP 1';
      setSpMeta((prev) => ({ ...prev, level }));
      setSigners(
        SP_3_SIGNERS(form.signer_name, form.signer_nip, spMeta.homeroom_teacher, spMeta.homeroom_nip),
      );
    } else if (signers.some((s) => s.slot === 'bottom_center')) {
      setSigners([]);
    }

    const hideKop = Boolean(tpl.page_config?.hideLetterhead);
    if (hideKop) {
      setLetterheadId(-1);
    } else if (letterheadId === -1 || !letterheadId) {
      const defLh = letterheads.find((l) => l.is_default === 1) || letterheads[0];
      setLetterheadId(defLh ? defLh.id : null);
    }

    setPageConfig({
      ...DEFAULT_PAGE_CONFIG,
      paperSize: tpl.default_paper_size || 'A4',
      ...(tpl.page_config || {}),
      hideLetterhead: hideKop,
    });

    setForm((prev) => ({
      ...prev,
      template_id: tplIdStr,
      letter_type: tpl.name,
      subject: tpl.name.toUpperCase(),
      layout_style: tpl.layout_style,
      paper_size: tpl.default_paper_size || 'A4',
      nature: tpl.default_nature || 'Biasa',
      opening_salutation: tpl.default_opening || '',
      body_html: tpl.default_body_html || '',
      closing_text: tpl.default_closing || '',
      requires_approval: tpl.requires_headmaster_approval === 1,
    }));
    if (editorRef.current) {
      editorRef.current.innerHTML = tpl.default_body_html || '';
    }
    if (tpl.table_config && tpl.table_config.columns?.length > 0) {
      const cfg = tpl.table_config;
      const count = clampLetterTableRowCount(
        cfg.defaultRows?.length || cfg.defaultRowCount || 10,
      );
      setTableData({
        ...tableData,
        enabled: true,
        rowCount: count,
        columns: cfg.columns,
        rows: normalizeLetterTableRows(cfg.defaultRows || [], cfg.columns, count),
        headerBgColor: cfg.headerBgColor || '#F1F5F9',
        headerGroups: cfg.headerGroups ? cfg.headerGroups : undefined,
        mergedCells: cfg.defaultMergedCells ? cfg.defaultMergedCells : undefined,
        cellStyles: cfg.defaultCellStyles ? cfg.defaultCellStyles : undefined,
      });
    } else {
      setTableData((prev) => ({
        ...prev,
        enabled: false,
        headerGroups: undefined,
        mergedCells: undefined,
        cellStyles: undefined,
      }));
    }
  };

  const applySpMetaToBody = () => {
    const effectiveStr =
      spMeta.suspension_enabled && suspensionMetrics.calendarDays > 0
        ? `${suspensionMetrics.effectiveDays} hari sekolah efektif (${suspensionMetrics.calendarDays} hari kalender)`
        : '-';
    const returnIso = spMeta.suspension_return_date || suspensionMetrics.suggestedReturnDate;
    const statusLabel = spMeta.suspension_enabled
      ? 'Dikenakan Skorsing Pembinaan di Rumah'
      : 'Tidak Dikenakan Skorsing';
    const startFmt =
      spMeta.suspension_enabled && spMeta.suspension_start_date
        ? formatDateId(spMeta.suspension_start_date)
        : '-';
    const endFmt =
      spMeta.suspension_enabled && spMeta.suspension_end_date
        ? formatDateId(spMeta.suspension_end_date)
        : '-';
    const returnFmt = spMeta.suspension_enabled && returnIso ? formatDateId(returnIso) : '-';

    const nextBody = applySpMetaToLetterHtml(form.body_html || '', {
      level: spMeta.level || 'SP 1',
      violation_category: spMeta.violation_category || '',
      violation_description: spMeta.violation_description || '',
      violation_date_formatted: spMeta.violation_date ? formatDateId(spMeta.violation_date) : '-',
      parent_summon_date_formatted: spMeta.parent_summon_date ? formatDateId(spMeta.parent_summon_date) : '-',
      suspension_enabled: Boolean(spMeta.suspension_enabled),
      suspension_status_label: statusLabel,
      suspension_start_formatted: startFmt,
      suspension_end_formatted: endFmt,
      suspension_effective_str: effectiveStr,
      suspension_return_formatted: returnFmt,
      suspension_reason: spMeta.suspension_reason || '',
    });

    setSpMeta((prev) => ({
      ...prev,
      suspension_calendar_days: suspensionMetrics.calendarDays,
      suspension_effective_days: suspensionMetrics.effectiveDays,
      suspension_return_date: returnIso,
    }));
    setForm((prev) => ({ ...prev, body_html: nextBody }));
    if (editorRef.current) editorRef.current.innerHTML = nextBody;

    setSigners(
      SP_3_SIGNERS(form.signer_name, form.signer_nip, spMeta.homeroom_teacher, spMeta.homeroom_nip),
    );
    notify('success', 'Data SP, uraian pelanggaran, jadwal panggilan, & wali kelas diterapkan ke surat.');
  };

  const handleApplySingleStudentToBody = (stu: PickerStudent) => {
    const nextOpening = applyStudentToLetterText(form.opening_salutation, stu, formatDateId);
    const nextBody = applyStudentToLetterText(form.body_html, stu, formatDateId);
    const nextClosing = applyStudentToLetterText(form.closing_text, stu, formatDateId);
    const nextSubject = applyStudentToLetterText(form.subject, stu, formatDateId);
    const resolvedHomeroom = stu.homeroom_teacher || '';
    const resolvedHomeroomNip = stu.homeroom_nip || '';

    setForm((prev) => ({
      ...prev,
      subject: nextSubject,
      opening_salutation: nextOpening,
      body_html: nextBody,
      closing_text: nextClosing,
      recipient_name: isSpLetter
        ? `Orang Tua / Wali dari ${stu.full_name}`
        : prev.recipient_name,
    }));
    if (isSpLetter || pickerMode === 'sp_student') {
      setSpMeta((prev) => ({
        ...prev,
        student_id: stu.id,
        student_name: stu.full_name,
        class_name: stu.class_name || '',
        homeroom_teacher: resolvedHomeroom || prev.homeroom_teacher,
        homeroom_nip: resolvedHomeroomNip || prev.homeroom_nip,
      }));
      if (resolvedHomeroom) {
        setSigners(
          SP_3_SIGNERS(form.signer_name, form.signer_nip, resolvedHomeroom, resolvedHomeroomNip),
        );
      }
    }
    if (editorRef.current) {
      editorRef.current.innerHTML = nextBody;
    }
    setInlineStudentQuery(stu.full_name);
    setShowInlineStudentDropdown(false);
    setPickerMode(null);
    notify(
      'success',
      `Data siswa ${stu.full_name} (${stu.class_name || '-'}${resolvedHomeroom ? ` · Wali Kelas: ${resolvedHomeroom}` : ''}) diisikan otomatis.`,
    );
  };

  const handleInsertStudentsToBodyList = (selectedList: PickerStudent[]) => {
    if (selectedList.length === 0) return;
    if (selectedList.length === 1) {
      handleApplySingleStudentToBody(selectedList[0]);
      return;
    }
    const itemsHtml = selectedList
      .map(
        (s) =>
          `<li><b>${s.full_name}</b> — NIS/NISN: ${s.nisn ? `${s.nis} / ${s.nisn}` : s.nis} — Kelas: ${s.class_name || '-'} (Wali Kelas: ${s.homeroom_teacher || '-'})</li>`,
      )
      .join('');
    const listHtml = `<ol>${itemsHtml}</ol>`;
    const nextBody = `${form.body_html || ''}\n${listHtml}`;
    setForm((prev) => ({ ...prev, body_html: nextBody }));
    if (editorRef.current) editorRef.current.innerHTML = nextBody;
    setPickerMode(null);
    notify('success', `${selectedList.length} siswa ditambahkan ke isi surat.`);
  };

  const insertStudentsListIntoTable = (selected: PickerStudent[]) => {
    if (selected.length === 0) {
      notify('error', 'Pilih minimal satu siswa terlebih dahulu.');
      return;
    }
    const capped = selected.slice(0, 60);
    setTableData((prev) => {
      const existingNonEmpty = prev.rows.filter((r) =>
        prev.columns.some((c) => String(r[c.key] || '').trim() !== ''),
      );
      const mappedNew = capped.map((stu) => {
        const obj: Record<string, string> = {};
        prev.columns.forEach((col, colIdx) => {
          if (col.studentField) {
            obj[col.key] = getStudentFieldValue(stu, col.studentField);
          } else if (colIdx === 0) {
            obj[col.key] = stu.full_name;
          } else if (col.key.toLowerCase().includes('wali') || col.label.toLowerCase().includes('wali')) {
            obj[col.key] = stu.homeroom_teacher || '-';
          } else {
            obj[col.key] = '';
          }
        });
        return obj;
      });
      const combined = [...existingNonEmpty, ...mappedNew].slice(0, 60);
      const nextCount = clampLetterTableRowCount(Math.max(prev.rowCount, combined.length));
      return {
        ...prev,
        enabled: true,
        rowCount: nextCount,
        rows: normalizeLetterTableRows(combined, prev.columns, nextCount),
      };
    });
    setPickerMode(null);
    notify('success', `${capped.length} siswa dimasukkan ke dalam tabel surat.`);
  };

  const handleApplyStudentsToTable = () => {
    const selected = pickerStudents.filter((s) => pickerSelectedIds.includes(s.id));
    insertStudentsListIntoTable(selected);
  };

  const handleApplyTeacherSingle = (t: PickerTeacher) => {
    const nextBody = applyTeacherToLetterText(form.body_html, t);
    setForm((prev) => ({ ...prev, body_html: nextBody }));
    if (editorRef.current) editorRef.current.innerHTML = nextBody;
    setInlineTeacherQuery(t.full_name);
    setShowInlineTeacherDropdown(false);
    setTeacherPickerMode(null);
    notify('success', `Data guru ${t.full_name} (${t.role_label || t.position || 'Guru'}) diisikan ke isi surat.`);
  };

  const handleInsertTeachersToBodyList = (selectedList: PickerTeacher[]) => {
    if (selectedList.length === 0) return;
    if (selectedList.length === 1) {
      handleApplyTeacherSingle(selectedList[0]);
      return;
    }
    const itemsHtml = selectedList
      .map(
        (t) =>
          `<li><b>${t.full_name}</b> — NIP/NUPTK: ${t.nip || t.nuptk || '-'} — Jabatan: ${t.role_label || t.position || 'Guru'} — Mapel: ${t.subjects_text || '-'} — Kelas: ${t.classes_text || '-'}</li>`,
      )
      .join('');
    const nextBody = `${form.body_html || ''}\n<ol>${itemsHtml}</ol>`;
    setForm((prev) => ({ ...prev, body_html: nextBody }));
    if (editorRef.current) editorRef.current.innerHTML = nextBody;
    setTeacherPickerMode(null);
    notify('success', `${selectedList.length} guru ditambahkan ke isi surat.`);
  };

  const insertTeachersListIntoTable = (selected: PickerTeacher[]) => {
    if (selected.length === 0) {
      notify('error', 'Pilih minimal satu guru terlebih dahulu.');
      return;
    }
    const capped = selected.slice(0, 60);
    setTableData((prev) => {
      const existingNonEmpty = prev.rows.filter((r) =>
        prev.columns.some((c) => String(r[c.key] || '').trim() !== ''),
      );
      const mapped = capped.map((t) => {
        const obj: Record<string, string> = {};
        prev.columns.forEach((col, idx) => {
          const lbl = `${col.key} ${col.label}`.toLowerCase();
          if (idx === 0 || lbl.includes('nama')) obj[col.key] = t.full_name;
          else if (idx === 1 || lbl.includes('nip') || lbl.includes('nuptk')) obj[col.key] = t.nip || t.nuptk || '-';
          else if (idx === 2 || lbl.includes('jabatan') || lbl.includes('peran')) obj[col.key] = t.role_label || t.position || t.category;
          else if (lbl.includes('mapel') || lbl.includes('pelajaran')) obj[col.key] = t.subjects_text || '-';
          else if (lbl.includes('kelas')) obj[col.key] = t.classes_text || '-';
          else obj[col.key] = t.subjects_text || t.classes_text || '';
        });
        return obj;
      });
      const combined = [...existingNonEmpty, ...mapped].slice(0, 60);
      const nextCount = clampLetterTableRowCount(Math.max(prev.rowCount, combined.length));
      return {
        ...prev,
        enabled: true,
        rowCount: nextCount,
        rows: normalizeLetterTableRows(combined, prev.columns, nextCount),
      };
    });
    setTeacherPickerMode(null);
    notify('success', `${capped.length} guru dimasukkan ke tabel surat.`);
  };

  const handleApplyTeachersToTable = () => {
    const selected = pickerTeachers.filter((t) => selectedTeacherIds.includes(t.id));
    insertTeachersListIntoTable(selected);
  };

  const handleDirectPrint = async () => {
    setPrintingPdf(true);
    try {
      const payload = {
        ...form,
        letterhead_id: letterheadId,
        kop_first_page_only: kopFirstPageOnly ? 1 : 0,
        page_config: pageConfig,
        signers: signers.length > 0 ? signers : null,
        sp_meta: isSpLetter ? spMeta : null,
        table_data: tableData.enabled ? tableData : null,
        letter_number: form.letter_number || (form.numbering_mode === 'auto' ? nextAutoPreview : ''),
        include_digital_signature: form.include_digital_signature ? 1 : 0,
        include_stamp: form.include_stamp ? 1 : 0,
      };
      const blob = await fetchPdfBlobPost('/api/render/pdf/outgoing-letter', { letter: payload });
      const pdfUrl = URL.createObjectURL(blob);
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
          } catch {
            window.print();
          } finally {
            setTimeout(() => {
              URL.revokeObjectURL(pdfUrl);
              iframe.remove();
            }, 3000);
          }
        }, 250);
      };
      iframe.src = pdfUrl;
    } catch {
      window.print();
    } finally {
      setPrintingPdf(false);
    }
  };

  const execFormat = (cmd: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false);
    if (editorRef.current) {
      setForm((prev) => ({ ...prev, body_html: editorRef.current!.innerHTML }));
    }
  };

  const insertPageBreak = () => {
    const marker = '<hr data-pagebreak="true" style="border-top: 2px dashed #94A3B8; margin: 12px 0;" />';
    const nextHtml = `${form.body_html || ''}\n${marker}\n<p>Lanjutan halaman berikutnya...</p>`;
    setForm((prev) => ({ ...prev, body_html: nextHtml }));
    if (editorRef.current) editorRef.current.innerHTML = nextHtml;
    notify('info', 'Pemisah halaman ditambahkan. Pratinjau otomatis terbagi per halaman.');
  };

  const saveLetter = async (targetStatus: string, assignNumberNow = false): Promise<number | null> => {
    if (!form.subject.trim()) {
      notify('error', 'Perihal / judul surat wajib diisi.');
      return null;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        template_id: form.template_id ? Number(form.template_id) : null,
        letterhead_id: letterheadId,
        kop_first_page_only: kopFirstPageOnly ? 1 : 0,
        page_config: pageConfig,
        signers: signers.length > 0 ? signers : null,
        sp_meta: isSpLetter ? spMeta : null,
        table_data: tableData.enabled ? tableData : null,
        include_digital_signature: form.include_digital_signature ? 1 : 0,
        include_stamp: form.include_stamp ? 1 : 0,
        requires_approval: form.requires_approval ? 1 : 0,
        status: targetStatus,
        assign_number_now: assignNumberNow,
      };

      let currentId = savedId;
      if (currentId) {
        const res = await apiFetch<{ letter_number: string | null; message: string }>(
          `/api/outgoing-letters/${currentId}`,
          { method: 'PUT', body: JSON.stringify(payload) },
        );
        if (res.letter_number) {
          setForm((prev) => ({ ...prev, letter_number: res.letter_number || '', status: targetStatus }));
        } else {
          setForm((prev) => ({ ...prev, status: targetStatus }));
        }
        notify('success', res.message);
      } else {
        const res = await apiFetch<{ id: number; letter_number: string | null; message: string }>(
          '/api/outgoing-letters',
          { method: 'POST', body: JSON.stringify(payload) },
        );
        currentId = res.id;
        setSavedId(res.id);
        setForm((prev) => ({
          ...prev,
          letter_number: res.letter_number || prev.letter_number,
          status: targetStatus,
        }));
        notify('success', res.message);
      }

      if (attachmentFile && currentId) {
        const fd = new FormData();
        fd.append('file', attachmentFile);
        const att = await apiFetch<{ id: number; file_name: string }>(
          `/api/outgoing-letters/${currentId}/attachments`,
          { method: 'POST', body: fd },
        );
        setAttachments((prev) => [att, ...prev]);
        setAttachmentFile(null);
      }

      return currentId;
    } catch (err) {
      notify('error', (err as Error).message);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadPdf = async () => {
    let targetId = savedId;
    if (!targetId) {
      targetId = await saveLetter(form.status || 'Draft', false);
    } else {
      await saveLetter(form.status || 'Draft', false);
    }
    if (!targetId) return;
    try {
      await downloadFileAuthenticated(
        `/api/outgoing-letters/${targetId}/pdf`,
        `${form.letter_number || `surat-${targetId}`}_${form.paper_size}.pdf`,
      );
      notify('success', `File PDF surat (${form.paper_size}) berhasil diunduh.`);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const openRevisions = async () => {
    if (!savedId) return;
    try {
      const res = await apiFetch<{ items: RevisionItem[] }>(`/api/outgoing-letters/${savedId}/revisions`);
      setRevisions(res.items);
      setShowRevisions(true);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const activeLetterhead =
    letterheadId && letterheadId > 0 ? letterheads.find((l) => l.id === letterheadId) || null : null;

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="no-print bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {savedId ? `Edit Surat Keluar (${form.letter_number || 'Draft'})` : 'Buat Surat Resmi Otomatis'}
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {templates.length} template surat sekolah (Surat Biasa, SP Siswa, Format Tabel hingga 60 baris) · Kop Surat 1 &amp; 2 · Kertas A4/F4/Legal.
            {autosaveStatus && <span className="ml-2 text-emerald-700 font-medium">· {autosaveStatus}</span>}
          </p>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
          {savedId && (
            <button
              type="button"
              onClick={openRevisions}
              className="px-3 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              Revisi
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => saveLetter('Draft', false)}
            className="px-3 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            Simpan Draft
          </button>

          {!canApprove && (
            <button
              type="button"
              disabled={saving}
              onClick={() => saveLetter('Menunggu persetujuan', true)}
              className="px-3 py-2 text-xs font-semibold bg-[#007D99] hover:bg-[#00667D] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              Ajukan Persetujuan
            </button>
          )}

          {canApprove && (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                const id = await saveLetter('Diterbitkan', true);
                if (id) onSaved();
              }}
              className="px-3 py-2 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Terbitkan Surat
            </button>
          )}

          <button
            type="button"
            disabled={printingPdf}
            onClick={handleDirectPrint}
            className="px-3 py-2 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            <Printer className="w-3.5 h-3.5" />
            {printingPdf ? 'Menyiapkan Cetak...' : 'Cetak'}
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            className="px-3 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download PDF
          </button>
        </div>
      </div>

      {/* Split Editor + Live Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Form */}
        <div className="no-print xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          {/* Kop Surat Selector */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
            <label htmlFor="compose-letterhead" className="block text-xs font-bold text-slate-800">
              Profil Kop Surat Resmi
            </label>
            <select
              id="compose-letterhead"
              value={letterheadId ?? ''}
              onChange={(e) => {
                const nextId = e.target.value ? Number(e.target.value) : null;
                setLetterheadId(nextId);
                setPageConfig((prev) => ({ ...prev, hideLetterhead: nextId === -1 }));
              }}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="-1">Tanpa Kop Surat</option>
              {letterheads.map((lh) => (
                <option key={lh.id} value={lh.id}>
                  {lh.name} {lh.is_default === 1 ? '(Default)' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Template Picker */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="compose-template" className="text-xs font-bold text-slate-800">
                Pilih Template Surat ({filteredTemplates.length})
              </label>
              <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5 text-[11px] font-semibold">
                {(
                  [
                    { id: 'all', label: 'Semua' },
                    { id: 'standard', label: 'Biasa' },
                    { id: 'sp', label: 'SP Siswa' },
                    { id: 'table', label: 'Tabel' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setTemplateCategoryFilter(cat.id)}
                    className={`px-2 py-1 rounded cursor-pointer ${
                      templateCategoryFilter === cat.id
                        ? 'bg-[#0B4EA2] text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={templateSearch}
                onChange={(e) => setTemplateSearch(e.target.value)}
                placeholder="Cari template surat (Mutasi, CRM, SP 1/2/3, Tabel)..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>

            <select
              id="compose-template"
              value={form.template_id}
              onChange={(e) => applyTemplate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="">-- Pilih Template --</option>
              {filteredTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.category === 'sp' ? '[SP] ' : t.category === 'table' || t.table_config ? '[Tabel] ' : ''}
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          {/* SP Siswa Metadata Panel */}
          {(isSpLetter || templateCategoryFilter === 'sp') && (
            <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-xl space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-amber-900">Data Surat Peringatan (SP) &amp; Skorsing Siswa</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openStudentPicker('sp_student')}
                    className="px-2 py-1 bg-white border border-amber-300 text-amber-900 font-semibold rounded cursor-pointer"
                  >
                    Daftar Lengkap Siswa
                  </button>
                  <button
                    type="button"
                    onClick={applySpMetaToBody}
                    className="px-2.5 py-1 bg-amber-700 hover:bg-amber-800 text-white font-semibold rounded cursor-pointer"
                  >
                    Terapkan ke Isi Surat
                  </button>
                </div>
              </div>

              {/* Searchable Student Dropdown for SP */}
              <div className="relative">
                <label className="block font-semibold text-amber-900 mb-1">
                  Pilih Nama Siswa (Otomatis dari Database Siswa — {allStudents.length} terdaftar)
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-amber-700 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={inlineStudentQuery}
                    onFocus={() => setShowInlineStudentDropdown(true)}
                    onChange={(e) => {
                      setInlineStudentQuery(e.target.value);
                      setShowInlineStudentDropdown(true);
                    }}
                    placeholder="Ketik nama siswa, NIS/NISN, atau kelas (mis. 5A)..."
                    className="w-full pl-8 pr-16 py-1.5 border border-amber-300 rounded-lg bg-white text-slate-900"
                  />
                  {showInlineStudentDropdown && (
                    <button
                      type="button"
                      onClick={() => setShowInlineStudentDropdown(false)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-amber-800 hover:underline cursor-pointer"
                    >
                      Tutup
                    </button>
                  )}
                </div>
                {spMeta.student_name && (
                  <div className="mt-1 text-[11px] text-amber-900">
                    Siswa terpilih: <b>{spMeta.student_name}</b> {spMeta.class_name ? `(Kelas ${spMeta.class_name})` : ''}
                  </div>
                )}
                {showInlineStudentDropdown && (
                  <div className="absolute left-0 right-0 mt-1 z-30 bg-white border border-amber-300 rounded-lg shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
                    {filteredInlineStudents.length === 0 ? (
                      <div className="p-3 text-center text-slate-500">Siswa tidak ditemukan.</div>
                    ) : (
                      filteredInlineStudents.map((stu) => (
                        <button
                          key={stu.id}
                          type="button"
                          onClick={() => handleApplySingleStudentToBody(stu)}
                          className="w-full px-3 py-2 text-left hover:bg-amber-50 flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div>
                            <div className="font-semibold text-slate-900">{stu.full_name}</div>
                            <div className="text-[11px] text-slate-500">
                              Kelas {stu.class_name || '-'} · NIS {stu.nis}
                              {stu.nisn ? ` / NISN ${stu.nisn}` : ''}
                              {stu.homeroom_teacher ? ` · Wali: ${stu.homeroom_teacher}` : ''}
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-[#0B4EA2] shrink-0">Isi Otomatis</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Tingkat SP</label>
                  <select
                    value={spMeta.level || 'SP 1'}
                    onChange={(e) => setSpMeta({ ...spMeta, level: e.target.value as 'SP 1' | 'SP 2' | 'SP 3' })}
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                  >
                    <option value="SP 1">SP 1 (Peringatan Pertama)</option>
                    <option value="SP 2">SP 2 (Peringatan Kedua)</option>
                    <option value="SP 3">SP 3 (Peringatan Ketiga / Terakhir)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Kategori Pelanggaran</label>
                  <input
                    type="text"
                    value={spMeta.violation_category || ''}
                    onChange={(e) => setSpMeta({ ...spMeta, violation_category: e.target.value })}
                    placeholder="Ketidakhadiran / Tata Tertib"
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-semibold text-amber-900 mb-1">Uraian Pelanggaran / Catatan</label>
                  <textarea
                    rows={2}
                    value={spMeta.violation_description || ''}
                    onChange={(e) => setSpMeta({ ...spMeta, violation_description: e.target.value })}
                    placeholder="Tuliskan rincian pelanggaran atau catatan pembinaan siswa..."
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Tanggal Kejadian</label>
                  <input
                    type="date"
                    value={spMeta.violation_date || ''}
                    onChange={(e) => setSpMeta({ ...spMeta, violation_date: e.target.value })}
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Jadwal Panggilan Ortu</label>
                  <input
                    type="date"
                    value={spMeta.parent_summon_date || ''}
                    onChange={(e) => setSpMeta({ ...spMeta, parent_summon_date: e.target.value })}
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Nama Wali Kelas</label>
                  <input
                    type="text"
                    value={spMeta.homeroom_teacher || ''}
                    onChange={(e) => setSpMeta({ ...spMeta, homeroom_teacher: e.target.value })}
                    placeholder="Otomatis dari kelas siswa"
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">NIP Wali Kelas</label>
                  <input
                    type="text"
                    value={spMeta.homeroom_nip || ''}
                    onChange={(e) => setSpMeta({ ...spMeta, homeroom_nip: e.target.value })}
                    placeholder="Opsional"
                    className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white font-mono"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-amber-200 space-y-2">
                <label className="flex items-center gap-2 font-bold text-amber-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(spMeta.suspension_enabled)}
                    onChange={(e) => setSpMeta({ ...spMeta, suspension_enabled: e.target.checked })}
                  />
                  Sertakan Sanksi Skorsing (Hitung Hari Sekolah Efektif Senin–Jumat Non-Libur)
                </label>

                {spMeta.suspension_enabled && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block font-semibold text-amber-900 mb-1">Mulai Skorsing</label>
                      <input
                        type="date"
                        value={spMeta.suspension_start_date || ''}
                        onChange={(e) => {
                          const start = e.target.value;
                          const m = computeSuspensionMetrics(start, spMeta.suspension_end_date || '', holidays);
                          setSpMeta({
                            ...spMeta,
                            suspension_start_date: start,
                            suspension_calendar_days: m.calendarDays,
                            suspension_effective_days: m.effectiveDays,
                            suspension_return_date: m.suggestedReturnDate || spMeta.suspension_return_date,
                          });
                        }}
                        className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-amber-900 mb-1">Selesai Skorsing</label>
                      <input
                        type="date"
                        value={spMeta.suspension_end_date || ''}
                        onChange={(e) => {
                          const end = e.target.value;
                          const m = computeSuspensionMetrics(spMeta.suspension_start_date || '', end, holidays);
                          setSpMeta({
                            ...spMeta,
                            suspension_end_date: end,
                            suspension_calendar_days: m.calendarDays,
                            suspension_effective_days: m.effectiveDays,
                            suspension_return_date: m.suggestedReturnDate || spMeta.suspension_return_date,
                          });
                        }}
                        className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-amber-900 mb-1">Masuk Sekolah Kembali</label>
                      <input
                        type="date"
                        value={spMeta.suspension_return_date || suspensionMetrics.suggestedReturnDate || ''}
                        onChange={(e) => setSpMeta({ ...spMeta, suspension_return_date: e.target.value })}
                        className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                      />
                    </div>
                    <div className="sm:col-span-3 px-2.5 py-1.5 bg-white border border-amber-200 rounded text-[11px] text-amber-950 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Durasi Skorsing: <b>{suspensionMetrics.effectiveDays} hari sekolah efektif</b> ({suspensionMetrics.calendarDays} hari kalender)
                      </span>
                      {suspensionMetrics.suggestedReturnDate && (
                        <span>Saran masuk kembali: <b>{formatDateId(suspensionMetrics.suggestedReturnDate)}</b></span>
                      )}
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block font-semibold text-amber-900 mb-1">Alasan / Ketentuan Skorsing</label>
                      <input
                        type="text"
                        value={spMeta.suspension_reason || ''}
                        onChange={(e) => setSpMeta({ ...spMeta, suspension_reason: e.target.value })}
                        placeholder="Tugas refleksi di rumah dengan pengawasan orang tua"
                        className="w-full px-2 py-1.5 border border-amber-300 rounded bg-white"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Page Config Panel */}
          <LetterPageConfigPanel
            paperSize={form.paper_size}
            pageConfig={pageConfig}
            kopFirstPageOnly={kopFirstPageOnly}
            onPaperSizeChange={(sz) => setForm({ ...form, paper_size: sz })}
            onPageConfigChange={setPageConfig}
            onKopFirstPageOnlyChange={setKopFirstPageOnly}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="compose-layout" className="block text-xs font-semibold text-slate-700 mb-1">
                Format Tata Letak
              </label>
              <select
                id="compose-layout"
                value={form.layout_style}
                onChange={(e) =>
                  setForm({ ...form, layout_style: e.target.value as 'centered_title' | 'official_memo' })
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="centered_title">Judul Tengah (Keterangan / Tugas)</option>
                <option value="official_memo">Surat Dinas (Nomor / Hal / Kepada Yth.)</option>
              </select>
            </div>
            <div>
              <label htmlFor="compose-date" className="block text-xs font-semibold text-slate-700 mb-1">
                Tanggal Surat
              </label>
              <input
                id="compose-date"
                type="date"
                value={form.letter_date}
                onChange={(e) => setForm({ ...form, letter_date: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {/* Numbering Config */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">Penomoran Surat</span>
              <div className="flex items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={form.numbering_mode === 'auto'}
                    onChange={() => setForm({ ...form, numbering_mode: 'auto' })}
                  />
                  Otomatis
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={form.numbering_mode === 'manual'}
                    onChange={() => setForm({ ...form, numbering_mode: 'manual' })}
                  />
                  Manual
                </label>
              </div>
            </div>

            {form.numbering_mode === 'auto' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Kode Surat</label>
                  <input
                    type="text"
                    value={form.letter_code}
                    onChange={(e) => setForm({ ...form, letter_code: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Nomor Berikutnya / Terpakai</label>
                  <div className="px-2.5 py-1.5 text-xs font-mono font-semibold bg-white border border-slate-300 rounded text-slate-800 break-all">
                    {form.letter_number || nextAutoPreview}
                  </div>
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">Nomor Surat Manual</label>
                <input
                  type="text"
                  value={form.letter_number}
                  onChange={(e) => setForm({ ...form, letter_number: e.target.value })}
                  placeholder="Contoh: 009/PK.01.01"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                />
              </div>
            )}
          </div>

          <div>
            <label htmlFor="compose-subject" className="block text-xs font-semibold text-slate-700 mb-1">
              Perihal / Judul Surat
            </label>
            <input
              id="compose-subject"
              type="text"
              required
              value={form.subject}
              onChange={(e) => setForm({ ...form, subject: e.target.value })}
              placeholder="Contoh: Perpindahan Peserta Didik (keluar)"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          {form.layout_style === 'official_memo' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Sifat Surat</label>
                <input
                  type="text"
                  value={form.nature}
                  onChange={(e) => setForm({ ...form, nature: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Lampiran</label>
                <input
                  type="text"
                  value={form.attachment_text}
                  onChange={(e) => setForm({ ...form, attachment_text: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Tujuan Surat (Kepada Yth.)</label>
                <input
                  type="text"
                  value={form.recipient_name}
                  onChange={(e) => setForm({ ...form, recipient_name: e.target.value })}
                  placeholder="Kepala Suku Dinas Pendidikan Wilayah I"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Alamat Tujuan</label>
                <textarea
                  rows={2}
                  value={form.recipient_address}
                  onChange={(e) => setForm({ ...form, recipient_address: e.target.value })}
                  placeholder="di Jakarta"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Salam / Kalimat Pembuka</label>
            <input
              type="text"
              value={form.opening_salutation}
              onChange={(e) => setForm({ ...form, opening_salutation: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          {/* Quick Searchable Student & Teacher Selector */}
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5 text-xs">
            <div className="font-bold text-slate-800">Isi Cepat Data Siswa &amp; Guru Terdaftar</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {/* Student Quick Search */}
              <div className="relative">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Dropdown Siswa ({allStudents.length} siswa)
                </label>
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={inlineStudentQuery}
                    onFocus={() => setShowInlineStudentDropdown(true)}
                    onChange={(e) => {
                      setInlineStudentQuery(e.target.value);
                      setShowInlineStudentDropdown(true);
                    }}
                    placeholder="Cari nama/NIS/kelas siswa..."
                    className="flex-1 min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => openStudentPicker('single_body')}
                    className="px-2 py-1.5 bg-sky-50 hover:bg-sky-100 text-[#0B4EA2] border border-sky-200 font-semibold rounded-lg shrink-0 cursor-pointer"
                  >
                    Pilih
                  </button>
                </div>
              </div>

              {/* Teacher Quick Search with Role Filter */}
              <div className="relative">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-slate-600">
                    Dropdown Guru ({allTeachers.length} guru)
                  </label>
                  <select
                    aria-label="Filter peran guru cepat"
                    value={inlineTeacherRole}
                    onChange={(e) => {
                      setInlineTeacherRole(e.target.value);
                      setShowInlineTeacherDropdown(true);
                    }}
                    className="text-[10px] px-1.5 py-0.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="">Semua Peran</option>
                    <option value="Guru">Guru</option>
                    <option value="Guru Mata Pelajaran">Guru Mapel</option>
                    <option value="Wali Kelas">Wali Kelas</option>
                    <option value="Kepala Sekolah">Kepala Sekolah</option>
                  </select>
                </div>
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={inlineTeacherQuery}
                    onFocus={() => setShowInlineTeacherDropdown(true)}
                    onChange={(e) => {
                      setInlineTeacherQuery(e.target.value);
                      setShowInlineTeacherDropdown(true);
                    }}
                    placeholder="Cari nama/NIP guru..."
                    className="flex-1 min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => openTeacherPicker('single_body')}
                    className="px-2 py-1.5 bg-teal-50 hover:bg-teal-100 text-[#007D99] border border-teal-200 font-semibold rounded-lg shrink-0 cursor-pointer"
                  >
                    Pilih
                  </button>
                </div>
                {showInlineTeacherDropdown && (
                  <div className="absolute left-0 right-0 mt-1 z-30 bg-white border border-slate-300 rounded-lg shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
                    <div className="px-2.5 py-1 bg-slate-50 flex items-center justify-between text-[11px] text-slate-600">
                      <span>Hasil Guru ({filteredInlineTeachers.length})</span>
                      <button
                        type="button"
                        onClick={() => setShowInlineTeacherDropdown(false)}
                        className="font-semibold text-[#0B4EA2] hover:underline cursor-pointer"
                      >
                        Tutup
                      </button>
                    </div>
                    {filteredInlineTeachers.length === 0 ? (
                      <div className="p-3 text-center text-slate-500">Guru tidak ditemukan.</div>
                    ) : (
                      filteredInlineTeachers.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => handleApplyTeacherSingle(t)}
                          className="w-full px-3 py-2 text-left hover:bg-teal-50 flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div>
                            <div className="font-semibold text-slate-900">{t.full_name}</div>
                            <div className="text-[11px] text-slate-500">
                              {t.role_label || t.position || 'Guru'}
                              {t.nip || t.nuptk ? ` · NIP/NUPTK: ${t.nip || t.nuptk}` : ''}
                              {t.subjects_text && t.subjects_text !== '-' ? ` · Mapel: ${t.subjects_text}` : ''}
                              {t.classes_text && t.classes_text !== '-' ? ` · Kelas: ${t.classes_text}` : ''}
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-[#007D99] shrink-0">Isi</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Rich Text Editor + Auto-fill student/teacher + Page Break */}
          <div>
            <div className="flex flex-wrap items-center justify-between mb-1 gap-1.5">
              <label className="block text-xs font-semibold text-slate-700">Isi Surat</label>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => openStudentPicker('single_body')}
                  className="px-2 py-1 text-[11px] font-semibold bg-sky-50 hover:bg-sky-100 text-[#0B4EA2] border border-sky-200 rounded-md flex items-center gap-1 cursor-pointer"
                >
                  <Users className="w-3 h-3" />
                  Isi Data Siswa
                </button>
                <button
                  type="button"
                  onClick={() => openTeacherPicker('single_body')}
                  className="px-2 py-1 text-[11px] font-semibold bg-teal-50 hover:bg-teal-100 text-[#007D99] border border-teal-200 rounded-md flex items-center gap-1 cursor-pointer"
                >
                  <Users className="w-3 h-3" />
                  Isi Data Guru
                </button>
              </div>
            </div>
            <div className="border border-slate-300 rounded-lg overflow-hidden">
              <div className="flex flex-wrap items-center gap-1 p-1.5 bg-slate-50 border-b border-slate-200">
                <button type="button" title="Tebal" onClick={() => execFormat('bold')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><Bold className="w-3.5 h-3.5" /></button>
                <button type="button" title="Miring" onClick={() => execFormat('italic')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><Italic className="w-3.5 h-3.5" /></button>
                <button type="button" title="Garis Bawah" onClick={() => execFormat('underline')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><Underline className="w-3.5 h-3.5" /></button>
                <span className="w-px h-4 bg-slate-300 mx-1" />
                <button type="button" title="Rata Kiri" onClick={() => execFormat('justifyLeft')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><AlignLeft className="w-3.5 h-3.5" /></button>
                <button type="button" title="Rata Tengah" onClick={() => execFormat('justifyCenter')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><AlignCenter className="w-3.5 h-3.5" /></button>
                <button type="button" title="Rata Kanan" onClick={() => execFormat('justifyRight')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><AlignRight className="w-3.5 h-3.5" /></button>
                <button type="button" title="Rata Kanan-Kiri" onClick={() => execFormat('justifyFull')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><AlignJustify className="w-3.5 h-3.5" /></button>
                <span className="w-px h-4 bg-slate-300 mx-1" />
                <button type="button" title="Daftar Bernomor" onClick={() => execFormat('insertOrderedList')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><ListOrdered className="w-3.5 h-3.5" /></button>
                <button type="button" title="Daftar Berpoin" onClick={() => execFormat('insertUnorderedList')} className="p-1.5 hover:bg-slate-200 rounded cursor-pointer"><List className="w-3.5 h-3.5" /></button>
                <span className="w-px h-4 bg-slate-300 mx-1" />
                <button
                  type="button"
                  title="Sisipkan Pemisah Halaman (Multi-halaman)"
                  onClick={insertPageBreak}
                  className="px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded hover:bg-slate-100 flex items-center gap-1 cursor-pointer"
                >
                  <Scissors className="w-3 h-3" />
                  Hal. Baru
                </button>
              </div>
              <div
                ref={editorRef}
                contentEditable
                suppressContentEditableWarning
                onInput={(e) => setForm({ ...form, body_html: (e.target as HTMLDivElement).innerHTML })}
                className="min-h-[160px] p-3 text-sm focus:outline-none bg-white [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5"
              />
            </div>
          </div>

          {/* Integrated Automatic Student & Teacher Tables Panel */}
          <div className="border border-slate-200 rounded-xl bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAutoTablesPanel((v) => !v)}
              className="w-full px-4 py-2.5 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-bold text-slate-800 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Table2 className="w-4 h-4 text-[#0B4EA2]" />
                Integrasi Tabel Data Siswa &amp; Guru Otomatis ke Surat
              </span>
              {showAutoTablesPanel ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showAutoTablesPanel && (
              <div className="p-3.5 border-t border-slate-200 space-y-3 bg-slate-50/40">
                <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setAutoTableTab('students')}
                    className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 cursor-pointer ${
                      autoTableTab === 'students' ? 'bg-[#0B4EA2] text-white' : 'text-slate-600'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    Tabel Siswa Otomatis
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoTableTab('teachers')}
                    className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 cursor-pointer ${
                      autoTableTab === 'teachers' ? 'bg-[#007D99] text-white' : 'text-slate-600'
                    }`}
                  >
                    <GraduationCap className="w-3.5 h-3.5" />
                    Tabel Guru Otomatis
                  </button>
                </div>

                {autoTableTab === 'students' ? (
                  <AutomaticStudentTable
                    mode="letter_composer"
                    notify={notify}
                    onInsertToTable={insertStudentsListIntoTable}
                    onInsertToBody={handleInsertStudentsToBodyList}
                  />
                ) : (
                  <AutomaticTeacherTable
                    mode="letter_composer"
                    notify={notify}
                    onInsertToTable={insertTeachersListIntoTable}
                    onInsertToBody={handleInsertTeachersToBodyList}
                  />
                )}
              </div>
            )}
          </div>

          {/* Embedded Table Editor */}
          <LetterTableEditor
            tableData={tableData}
            onChange={setTableData}
            onOpenStudentPicker={() => openStudentPicker('table_multi')}
            onOpenTeacherPicker={() => openTeacherPicker('table_multi')}
            notify={notify}
          />

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Kalimat Penutup</label>
            <textarea
              rows={2}
              value={form.closing_text}
              onChange={(e) => setForm({ ...form, closing_text: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          {/* Signer Panel (Single or 2x2 Grid Photo 1) */}
          <LetterSignerPanel
            signers={signers}
            inspectorCheckBoxText={pageConfig.inspectorCheckBoxText || ''}
            signerName={form.signer_name}
            signerTitle={form.signer_title}
            signerNip={form.signer_nip}
            onSignersChange={setSigners}
            onInspectorTextChange={(text) => setPageConfig((prev) => ({ ...prev, inspectorCheckBoxText: text }))}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Pejabat Penandatangan</label>
              <input
                type="text"
                value={form.signer_name}
                onChange={(e) => setForm({ ...form, signer_name: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">NIP Penandatangan</label>
              <input
                type="text"
                value={form.signer_nip}
                onChange={(e) => setForm({ ...form, signer_nip: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Jabatan Penandatangan</label>
            <input
              type="text"
              value={form.signer_title}
              onChange={(e) => setForm({ ...form, signer_title: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Tembusan (satu baris per pihak)</label>
            <textarea
              rows={2}
              value={form.cc_list}
              onChange={(e) => setForm({ ...form, cc_list: e.target.value })}
              placeholder="Opsional"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div className="flex flex-wrap gap-4 text-xs pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.include_digital_signature}
                onChange={(e) => setForm({ ...form, include_digital_signature: e.target.checked })}
              />
              Sertakan Tanda Tangan Digital
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.include_stamp}
                onChange={(e) => setForm({ ...form, include_stamp: e.target.checked })}
              />
              Sertakan Stempel Sekolah
            </label>
          </div>

          <div className="pt-2 border-t border-slate-200">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              <Paperclip className="w-3.5 h-3.5 inline mr-1" />
              Lampiran Tambahan (Opsional)
            </label>
            <input
              type="file"
              onChange={(e) => setAttachmentFile(e.target.files?.[0] || null)}
              className="text-xs"
            />
            {attachments.length > 0 && (
              <div className="mt-2 space-y-1">
                {attachments.map((att) => (
                  <div key={att.id} className="text-xs text-[#0B4EA2]">{att.file_name}</div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Live Preview */}
        <div className="xl:col-span-7 xl:sticky xl:top-20 xl:self-start">
          <div className="no-print text-xs font-semibold text-slate-600 mb-2 flex flex-wrap items-center justify-between gap-2">
            <span>
              Pratinjau Dokumen {form.paper_size} (
              {letterheadId === -1 || pageConfig.hideLetterhead
                ? 'Tanpa Kop Surat'
                : activeLetterhead?.name || 'Kop Surat Resmi'}
              )
            </span>
            <span className="font-mono text-slate-500">
              {pageConfig.orientation === 'landscape' ? 'Landscape' : 'Portrait'} · Margin {pageConfig.marginTopMm}/{pageConfig.marginRightMm}/{pageConfig.marginBottomMm}/{pageConfig.marginLeftMm} mm
            </span>
          </div>
          <div className="bg-slate-200/70 p-3 sm:p-5 rounded-xl overflow-x-auto max-h-[80vh] overflow-y-auto print:max-h-none print:overflow-visible print:bg-white print:p-0">
            <LetterheadPreview
              letterhead={activeLetterhead}
              letter={{
                ...form,
                template_id: form.template_id ? Number(form.template_id) : null,
                letterhead_id: letterheadId,
                kop_first_page_only: kopFirstPageOnly ? 1 : 0,
                page_config: pageConfig,
                signers: signers.length > 0 ? signers : null,
                sp_meta: isSpLetter ? spMeta : null,
                table_data: tableData.enabled ? tableData : null,
                include_digital_signature: form.include_digital_signature ? 1 : 0,
                include_stamp: form.include_stamp ? 1 : 0,
                requires_approval: form.requires_approval ? 1 : 0,
              }}
              settings={settings}
              previewNumber={form.numbering_mode === 'auto' ? nextAutoPreview : form.letter_number}
            />
          </div>
        </div>
      </div>

      {/* Student Picker Modal */}
      {pickerMode && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  {pickerMode === 'table_multi'
                    ? 'Pilih Siswa untuk Dimasukkan ke Tabel Surat'
                    : 'Pilih Siswa untuk Isi Surat Otomatis'}
                </h3>
                <p className="text-xs text-slate-500">
                  {pickerMode === 'table_multi'
                    ? 'Centang siswa lalu klik Masukkan ke Tabel (maks. 60 baris).'
                    : 'Klik langsung satu siswa untuk isi otomatis, atau centang beberapa siswa untuk daftar.'}
                </p>
              </div>
              <button type="button" onClick={() => setPickerMode(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-2 bg-slate-50">
              <div className="sm:col-span-2 relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Cari nama siswa / NIS / NISN / wali kelas..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <select
                value={pickerClassFilter}
                onChange={(e) => setPickerClassFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Kelas</option>
                {pickerClasses.map((c) => (
                  <option key={c.id} value={c.id}>Kelas {c.name}</option>
                ))}
              </select>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {pickerLoading ? (
                <div className="p-8 text-center text-xs text-slate-500">Memuat data siswa...</div>
              ) : pickerStudents.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">Tidak ada siswa yang sesuai filter.</div>
              ) : (
                pickerStudents.map((stu) => {
                  const checked = pickerSelectedIds.includes(stu.id);
                  return (
                    <div key={stu.id} className="px-4 py-2.5 hover:bg-slate-50 flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setPickerSelectedIds((prev) =>
                            e.target.checked ? [...prev, stu.id] : prev.filter((id) => id !== stu.id),
                          )
                        }
                      />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold text-slate-900">{stu.full_name}</div>
                        <div className="text-xs text-slate-500">
                          Kelas {stu.class_name || '-'} · NIS {stu.nis}
                          {stu.nisn ? ` · NISN ${stu.nisn}` : ''}
                          {stu.homeroom_teacher ? ` · Wali: ${stu.homeroom_teacher}` : ''}
                        </div>
                      </div>
                      {pickerMode !== 'table_multi' && (
                        <button
                          type="button"
                          onClick={() => handleApplySingleStudentToBody(stu)}
                          className="px-2.5 py-1 text-xs font-semibold text-[#0B4EA2] bg-sky-50 hover:bg-sky-100 rounded border border-sky-200 cursor-pointer shrink-0"
                        >
                          Pilih
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setPickerSelectedIds(pickerStudents.slice(0, 60).map((s) => s.id))}
                className="text-xs font-semibold text-[#0B4EA2] hover:underline cursor-pointer"
              >
                Pilih Semua ({Math.min(60, pickerStudents.length)})
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPickerMode(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white cursor-pointer">
                  Batal
                </button>
                {pickerMode === 'table_multi' ? (
                  <button type="button" onClick={handleApplyStudentsToTable} className="px-3.5 py-1.5 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer">
                    Masukkan ke Tabel ({pickerSelectedIds.length})
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={pickerSelectedIds.length === 0}
                    onClick={() =>
                      handleInsertStudentsToBodyList(
                        pickerStudents.filter((s) => pickerSelectedIds.includes(s.id)),
                      )
                    }
                    className="px-3.5 py-1.5 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    Isi Siswa Terpilih ke Surat ({pickerSelectedIds.length})
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Teacher Picker Modal */}
      {teacherPickerMode && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-sm">Pilih Guru Terdaftar (Tanpa Akun Non-Guru)</h3>
              <button type="button" onClick={() => setTeacherPickerMode(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={teacherQuery}
                onChange={(e) => setTeacherQuery(e.target.value)}
                placeholder="Cari nama guru, NIP/NUPTK, atau mapel..."
                className="sm:col-span-2 px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
              <select
                value={teacherRoleFilter}
                onChange={(e) => setTeacherRoleFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Peran Guru</option>
                <option value="Guru">Guru</option>
                <option value="Guru Mata Pelajaran">Guru Mata Pelajaran</option>
                <option value="Wali Kelas">Wali Kelas</option>
                <option value="Kepala Sekolah">Kepala Sekolah</option>
              </select>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {pickerTeachers.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">Tidak ada guru yang sesuai filter.</div>
              ) : (
                pickerTeachers.map((t) => (
                  <div key={t.id} className="px-4 py-2.5 hover:bg-slate-50 flex items-center gap-3">
                    <input
                      type="checkbox"
                      checked={selectedTeacherIds.includes(t.id)}
                      onChange={(e) =>
                        setSelectedTeacherIds((prev) =>
                          e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id),
                        )
                      }
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold text-slate-900">{t.full_name}</div>
                      <div className="text-xs text-slate-500">
                        <span className="font-semibold text-[#0B4EA2]">{t.role_label || t.position || 'Guru'}</span>
                        {' · '}
                        <span className="font-mono">{t.nip ? `NIP ${t.nip}` : t.nuptk ? `NUPTK ${t.nuptk}` : '-'}</span>
                        {t.subjects_text && t.subjects_text !== '-' ? ` · Mapel: ${t.subjects_text}` : ''}
                        {t.classes_text && t.classes_text !== '-' ? ` · Kelas: ${t.classes_text}` : ''}
                      </div>
                    </div>
                    {teacherPickerMode === 'single_body' && (
                      <button
                        type="button"
                        onClick={() => handleApplyTeacherSingle(t)}
                        className="px-2.5 py-1 text-xs font-semibold text-[#007D99] bg-teal-50 hover:bg-teal-100 rounded border border-teal-200 cursor-pointer shrink-0"
                      >
                        Pilih
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSelectedTeacherIds(pickerTeachers.slice(0, 60).map((t) => t.id))}
                className="text-xs font-semibold text-[#007D99] hover:underline cursor-pointer"
              >
                Pilih Semua ({Math.min(60, pickerTeachers.length)})
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setTeacherPickerMode(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white cursor-pointer">
                  Batal
                </button>
                {teacherPickerMode === 'table_multi' ? (
                  <button type="button" onClick={handleApplyTeachersToTable} className="px-3.5 py-1.5 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer">
                    Masukkan ke Tabel ({selectedTeacherIds.length})
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={selectedTeacherIds.length === 0}
                    onClick={() =>
                      handleInsertTeachersToBodyList(
                        pickerTeachers.filter((t) => selectedTeacherIds.includes(t.id)),
                      )
                    }
                    className="px-3.5 py-1.5 text-xs font-semibold bg-[#007D99] text-white rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    Isi Guru Terpilih ke Surat ({selectedTeacherIds.length})
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Revisions Drawer Modal */}
      {showRevisions && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Riwayat Revisi Surat</h3>
              <button type="button" onClick={() => setShowRevisions(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 text-xs">
              {revisions.length === 0 ? (
                <div className="py-6 text-center text-slate-500">Belum ada riwayat revisi.</div>
              ) : (
                revisions.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-slate-900">
                        Revisi #{r.revision_number} · {r.action_label}
                      </div>
                      <div className="text-slate-500">Oleh {r.changed_by_name}</div>
                    </div>
                    <div className="font-mono text-slate-500">{r.changed_at}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
