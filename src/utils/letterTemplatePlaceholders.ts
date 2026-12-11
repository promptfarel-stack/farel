export interface StudentPlaceholderData {
  full_name: string;
  nis: string;
  nisn?: string | null;
  gender?: 'L' | 'P' | string;
  class_name?: string | null;
  homeroom_teacher?: string | null;
  academic_year_name?: string | null;
  birth_place?: string | null;
  birth_date?: string | null;
  parent_name?: string | null;
  father_name?: string | null;
  mother_name?: string | null;
  guardian_name?: string | null;
  address?: string | null;
}

export interface TeacherPlaceholderData {
  full_name: string;
  nip?: string | null;
  nuptk?: string | null;
  nrk?: string | null;
  position?: string | null;
  role_label?: string | null;
  subjects_text?: string | null;
  classes_text?: string | null;
}

export interface SpMetaPlaceholderData {
  level?: 'SP 1' | 'SP 2' | 'SP 3' | string;
  violation_category?: string;
  violation_description?: string;
  violation_date_formatted?: string;
  parent_summon_date_formatted?: string;
  suspension_enabled?: boolean;
  suspension_status_label?: string;
  suspension_start_formatted?: string;
  suspension_end_formatted?: string;
  suspension_effective_str?: string;
  suspension_return_formatted?: string;
  suspension_reason?: string;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function replaceLabeledLine(html: string, labelPattern: string, newValue: string, boldValue = false): string {
  const safeVal = escapeHtml(newValue);
  const formattedVal = boldValue ? `<b>${safeVal}</b>` : safeVal;
  // Matches `<p>...Label : anything...(<br>|&lt;/p&gt;)` or standalone line inside rich HTML
  const re = new RegExp(`((?:^|<br\\s*\\/?>|<p[^>]*>|<div>)\\s*(?:<b>|<strong>)?${labelPattern}(?:<\\/b>|<\\/strong>)?\\s*:\\s*)([^<\\n]*(?:<(?:b|strong)[^>]*>[^<]*<\\/(?:b|strong)>[^<\\n]*)?)`, 'gi');
  return html.replace(re, `$1${formattedVal}`);
}

export function applyStudentToLetterText(
  text: string,
  stu: StudentPlaceholderData,
  formatDateFn: (iso: string) => string,
): string {
  const ttl =
    [stu.birth_place || '', stu.birth_date ? formatDateFn(stu.birth_date) : ''].filter(Boolean).join(', ') || '-';
  const nisNisn = stu.nisn ? `${stu.nis} / ${stu.nisn}` : stu.nis || '-';
  const genderLabel = stu.gender === 'P' ? 'Perempuan' : 'Laki-laki';
  const ortu = stu.parent_name || stu.father_name || stu.mother_name || stu.guardian_name || '-';
  const clsName = stu.class_name || '-';
  const wali = stu.homeroom_teacher || '-';
  const ta = stu.academic_year_name || '-';

  let out = (text || '')
    .replace(/\[Nama Siswa\]/gi, escapeHtml(stu.full_name))
    .replace(/\[Nama Lengkap Siswa\]/gi, escapeHtml(stu.full_name))
    .replace(/\[Nama Lengkap\]/gi, escapeHtml(stu.full_name))
    .replace(/\[Nama Guru \/ Siswa\]/gi, escapeHtml(stu.full_name))
    .replace(/\[NIS \/ NISN\]/gi, escapeHtml(nisNisn))
    .replace(/\[NIS\]\s*\/\s*\[NISN\]/gi, escapeHtml(nisNisn))
    .replace(/\[NIS\]\s*\/\s*\[Kelas\]/gi, escapeHtml(`${stu.nis} / ${clsName}`))
    .replace(/\[NISN\]/gi, escapeHtml(stu.nisn || '-'))
    .replace(/\[NIS\]/gi, escapeHtml(stu.nis || '-'))
    .replace(/\[Kelas Terakhir\]/gi, escapeHtml(clsName))
    .replace(/\[Kelas Tujuan\]/gi, escapeHtml(clsName))
    .replace(/\[Kelas\]/gi, escapeHtml(clsName))
    .replace(/\[Nama Wali Kelas\]/gi, escapeHtml(wali))
    .replace(/\[Wali Kelas\]/gi, escapeHtml(wali))
    .replace(/\[Tahun Ajaran\]/gi, escapeHtml(ta))
    .replace(/\[Tempat, Tanggal Lahir\]/gi, escapeHtml(ttl))
    .replace(/\[TTL\]/gi, escapeHtml(ttl))
    .replace(/\[Jenis Kelamin\]/gi, escapeHtml(genderLabel))
    .replace(/\[Nama Ayah\]/gi, escapeHtml(stu.father_name || ortu))
    .replace(/\[Nama Ibu\]/gi, escapeHtml(stu.mother_name || '-'))
    .replace(/\[Nama Wali\]/gi, escapeHtml(stu.guardian_name || ortu))
    .replace(/\[Nama Orang Tua\/Wali\]/gi, escapeHtml(ortu))
    .replace(/\[Nama Orang Tua\]/gi, escapeHtml(ortu))
    .replace(/\[Alamat\]/gi, escapeHtml(stu.address || '-'));

  // Also update already-filled labeled lines so switching students updates every field cleanly
  if (/<[a-z]/i.test(out)) {
    out = replaceLabeledLine(out, 'Nama\\s+Siswa', stu.full_name, true);
    out = replaceLabeledLine(out, 'Nama\\s+Lengkap', stu.full_name, true);
    out = replaceLabeledLine(out, 'NIS\\s*\\/\\s*NISN', nisNisn);
    out = replaceLabeledLine(out, 'NIS\\s*\\/\\s*Kelas', `${stu.nis} / ${clsName}`);
    out = replaceLabeledLine(out, 'Kelas(?:\\s+Terakhir)?', clsName);
    out = replaceLabeledLine(out, 'Wali\\s+Kelas', wali);
    out = replaceLabeledLine(out, 'Tahun\\s+Ajaran', ta);
    out = replaceLabeledLine(out, 'Nama\\s+Orang\\s+Tua(?:\\/Wali)?', ortu);
    out = replaceLabeledLine(out, 'Tempat,\\s*Tanggal\\s+Lahir', ttl);
    out = replaceLabeledLine(out, 'Alamat', stu.address || '-');
  }
  return out;
}

export function applyTeacherToLetterText(text: string, t: TeacherPlaceholderData): string {
  const nipOrNuptk = t.nip || t.nuptk || '-';
  const nipNrk = [t.nip, t.nrk].filter(Boolean).join(' / ') || t.nuptk || '-';
  const rolePos = t.position || t.role_label || '-';
  const subj = t.subjects_text || '-';
  const cls = t.classes_text || '-';

  let out = (text || '')
    .replace(/\[Nama Guru \/ Siswa\]/gi, escapeHtml(t.full_name))
    .replace(/\[Nama Pegawai\/Guru\]/gi, escapeHtml(t.full_name))
    .replace(/\[Nama Lengkap Guru\]/gi, escapeHtml(t.full_name))
    .replace(/\[Nama Guru\]/gi, escapeHtml(t.full_name))
    .replace(/\[NIP \/ NRK\]/gi, escapeHtml(nipNrk))
    .replace(/\[NIP \/ NUPTK\]/gi, escapeHtml(nipOrNuptk))
    .replace(/\[NIP\]/gi, escapeHtml(t.nip || '-'))
    .replace(/\[NUPTK\]/gi, escapeHtml(t.nuptk || '-'))
    .replace(/\[NRK\]/gi, escapeHtml(t.nrk || '-'))
    .replace(/\[Jabatan \/ Guru Kelas\]/gi, escapeHtml(rolePos))
    .replace(/\[Jabatan\]/gi, escapeHtml(rolePos))
    .replace(/\[Mata Pelajaran(?: yang Diampu)?\]/gi, escapeHtml(subj))
    .replace(/\[Kelas(?: yang Diampu)?\]/gi, escapeHtml(cls));

  if (/<[a-z]/i.test(out)) {
    out = replaceLabeledLine(out, 'Nama\\s+Guru', t.full_name, true);
    out = replaceLabeledLine(out, 'Nama\\s+Pegawai\\/Guru', t.full_name, true);
    out = replaceLabeledLine(out, 'Nama\\s+Lengkap\\s+Guru', t.full_name, true);
    out = replaceLabeledLine(out, 'NIP(?:\\s*\\/\\s*(?:NRK|NUPTK))?', nipOrNuptk);
    out = replaceLabeledLine(out, 'Jabatan(?:\\s*\\/\\s*Guru\\s+Kelas)?', rolePos);
    if (subj !== '-') {
      out = replaceLabeledLine(out, 'Mata\\s+Pelajaran', subj);
    }
    if (cls !== '-') {
      out = replaceLabeledLine(out, 'Kelas(?:\\s+Diampu)?', cls);
    }
  }
  return out;
}

export function applySpMetaToLetterHtml(html: string, sp: SpMetaPlaceholderData): string {
  const levelLabel =
    sp.level === 'SP 3'
      ? 'Surat Peringatan Ketiga (SP 3)'
      : sp.level === 'SP 2'
        ? 'Surat Peringatan Kedua (SP 2)'
        : 'Surat Peringatan Pertama (SP 1)';
  const cat = sp.violation_category?.trim() || '-';
  const violDate = sp.violation_date_formatted?.trim() || '-';
  const summonDate = sp.parent_summon_date_formatted?.trim() || '-';
  const desc =
    sp.violation_description?.trim() ||
    (cat !== '-' ? `Siswa melakukan pelanggaran (${cat}) dan perlu pembinaan kedisiplinan.` : '-');

  let next = (html || '')
    .replace(/\[Tingkat SP[^\]]*\]/gi, escapeHtml(levelLabel))
    .replace(/Surat Peringatan (?:Pertama \(SP 1\)|Kedua \(SP 2\)|Ketiga \(SP 3\))/gi, escapeHtml(levelLabel))
    .replace(/\[Kategori Pelanggaran\]/gi, escapeHtml(cat))
    .replace(/\[Tanggal Kejadian\]/gi, escapeHtml(violDate))
    .replace(/\[Tanggal Pemanggilan Orang Tua\]/gi, escapeHtml(summonDate))
    .replace(/\[Tuliskan rincian[^\]]*\]/gi, escapeHtml(desc))
    .replace(/\[Status Skorsing\]/gi, escapeHtml(sp.suspension_status_label || '-'))
    .replace(/\[Mulai Skorsing\]/gi, escapeHtml(sp.suspension_start_formatted || '-'))
    .replace(/\[Selesai Skorsing\]/gi, escapeHtml(sp.suspension_end_formatted || '-'))
    .replace(/\[Lama Skorsing\]/gi, escapeHtml(sp.suspension_effective_str || '-'))
    .replace(/\[Masuk Kembali\]/gi, escapeHtml(sp.suspension_return_formatted || '-'))
    .replace(/\[Alasan Skorsing\]/gi, escapeHtml(sp.suspension_reason || '-'));

  // Update already-filled labeled lines so clicking "Terapkan ke Isi Surat" repeatedly always reflects latest edits
  next = replaceLabeledLine(next, 'Kategori\\s+Pelanggaran(?:\\s*\\/\\s*Catatan)?', cat);
  next = replaceLabeledLine(next, 'Tanggal\\s+Catatan(?:\\s*\\/\\s*Kejadian)?', violDate);
  next = replaceLabeledLine(next, 'Uraian', desc);

  // Update parent summon date in "... pada <date> agar siswa ..."
  if (summonDate !== '-') {
    next = next.replace(
      /(Wali\s+Kelas\s+dan\s+Kepala\s+Sekolah\s+pada\s+)(?:<b>|<strong>)?([^<\n]+?)(?:<\/b>|<\/strong>)?(\s+agar\s+siswa)/gi,
      `$1<b>${escapeHtml(summonDate)}</b>$3`,
    );
  }

  if (sp.suspension_enabled && sp.suspension_reason?.trim()) {
    const cleanReason = sp.suspension_reason.trim();
    if (!next.includes(cleanReason)) {
      next += `<p><b>Catatan / Alasan Skorsing:</b> ${escapeHtml(cleanReason)}</p>`;
    }
  }

  return next;
}
