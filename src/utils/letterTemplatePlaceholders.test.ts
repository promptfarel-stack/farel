import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyStudentToLetterText,
  applyTeacherToLetterText,
  applySpMetaToLetterHtml,
} from './letterTemplatePlaceholders';

const formatIdDate = (iso: string) => {
  if (!iso) return '-';
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
};

test('applyStudentToLetterText replaces placeholders and escapes HTML', () => {
  const tpl =
    '<p>Nama Siswa : [Nama Siswa]<br>NIS / NISN : [NIS / NISN]<br>Kelas : [Kelas]<br>Wali Kelas : [Wali Kelas]<br>Tahun Ajaran : [Tahun Ajaran]<br>Orang Tua : [Nama Orang Tua/Wali]</p>';
  const result = applyStudentToLetterText(
    tpl,
    {
      full_name: 'Ahmad <Budi>',
      nis: '24001',
      nisn: '0134567890',
      gender: 'L',
      class_name: '5A',
      homeroom_teacher: 'Siti Rahmawati, S.Pd',
      academic_year_name: '2025/2026',
      birth_place: 'Jakarta',
      birth_date: '2014-05-12',
      parent_name: 'Hendra Wijaya',
      address: 'Jl. Duri Kosambi No. 4',
    },
    formatIdDate,
  );

  assert.ok(result.includes('Ahmad &lt;Budi&gt;'));
  assert.ok(result.includes('24001 / 0134567890'));
  assert.ok(result.includes('5A'));
  assert.ok(result.includes('Siti Rahmawati, S.Pd'));
  assert.ok(result.includes('2025/2026'));
  assert.ok(result.includes('Hendra Wijaya'));
});

test('applyStudentToLetterText re-applies updated student on already-filled HTML lines', () => {
  const firstPass =
    '<p>Nama Siswa : <b>Budi Santoso</b><br>NIS / NISN : 24001 / 01234<br>Kelas : 5A<br>Wali Kelas : Ibu Ani</p>';
  const secondPass = applyStudentToLetterText(
    firstPass,
    {
      full_name: 'Siti Nurhaliza',
      nis: '24099',
      nisn: '099999',
      gender: 'P',
      class_name: '6B',
      homeroom_teacher: 'Pak Joko, S.Pd',
      academic_year_name: '2025/2026',
    },
    formatIdDate,
  );

  assert.ok(secondPass.includes('<b>Siti Nurhaliza</b>'));
  assert.ok(secondPass.includes('24099 / 099999'));
  assert.ok(secondPass.includes('6B'));
  assert.ok(secondPass.includes('Pak Joko, S.Pd'));
  assert.equal(secondPass.includes('Budi Santoso'), false);
});

test('applyTeacherToLetterText replaces placeholders and updates filled lines', () => {
  const tpl =
    '<p>Nama Guru : [Nama Lengkap Guru]<br>NIP / NUPTK : [NIP / NUPTK]<br>Jabatan : [Jabatan]<br>Mata Pelajaran : [Mata Pelajaran]<br>Kelas : [Kelas yang Diampu]</p>';
  const out = applyTeacherToLetterText(tpl, {
    full_name: 'Dewi Lestari, S.Pd',
    nip: '198501012010012005',
    nuptk: '1234567890',
    position: 'Guru Mata Pelajaran',
    role_label: 'Guru Mata Pelajaran',
    subjects_text: 'Matematika, IPAS',
    classes_text: '5A, 5B',
  });

  assert.ok(out.includes('Dewi Lestari, S.Pd'));
  assert.ok(out.includes('198501012010012005'));
  assert.ok(out.includes('Guru Mata Pelajaran'));
  assert.ok(out.includes('Matematika, IPAS'));
  assert.ok(out.includes('5A, 5B'));

  const updated = applyTeacherToLetterText(out, {
    full_name: 'Bambang Pamungkas, S.Pd',
    nip: '197902022008011002',
    position: 'Wali Kelas',
    subjects_text: 'PJOK',
    classes_text: '6A',
  });
  assert.ok(updated.includes('<b>Bambang Pamungkas, S.Pd</b>'));
  assert.ok(updated.includes('197902022008011002'));
  assert.ok(updated.includes('PJOK'));
  assert.equal(updated.includes('Dewi Lestari'), false);
});

test('applySpMetaToLetterHtml supports repeated edits to Terapkan ke Isi Surat', () => {
  const spTpl =
    '<p>Dengan ini memberikan <b>[Tingkat SP (SP 1 / SP 2 / SP 3)]</b>.</p>' +
    '<p>Kategori Pelanggaran : [Kategori Pelanggaran]<br>Tanggal Catatan : [Tanggal Kejadian]<br>Uraian : [Tuliskan rincian pelanggaran]</p>' +
    '<p>Mohon hadir menemui Wali Kelas dan Kepala Sekolah pada [Tanggal Pemanggilan Orang Tua] agar siswa mendapat pembinaan.</p>';

  const firstApply = applySpMetaToLetterHtml(spTpl, {
    level: 'SP 1',
    violation_category: 'Terlambat Berulang',
    violation_date_formatted: '10 November 2026',
    violation_description: 'Terlambat 4 hari berturut-turut',
    parent_summon_date_formatted: '12 November 2026',
  });

  assert.ok(firstApply.includes('Surat Peringatan Pertama (SP 1)'));
  assert.ok(firstApply.includes('Terlambat Berulang'));
  assert.ok(firstApply.includes('10 November 2026'));
  assert.ok(firstApply.includes('Terlambat 4 hari berturut-turut'));
  assert.ok(firstApply.includes('12 November 2026'));

  // User modifies SP level, description, and summon date and clicks "Terapkan ke Isi Surat" again
  const secondApply = applySpMetaToLetterHtml(firstApply, {
    level: 'SP 2',
    violation_category: 'Pelanggaran Tata Tertib Berat',
    violation_date_formatted: '11 November 2026',
    violation_description: 'Meninggalkan jam pelajaran tanpa izin pembina',
    parent_summon_date_formatted: '15 November 2026',
  });

  assert.ok(secondApply.includes('Surat Peringatan Kedua (SP 2)'));
  assert.ok(secondApply.includes('Pelanggaran Tata Tertib Berat'));
  assert.ok(secondApply.includes('11 November 2026'));
  assert.ok(secondApply.includes('Meninggalkan jam pelajaran tanpa izin pembina'));
  assert.ok(secondApply.includes('15 November 2026'));
  assert.equal(secondApply.includes('Terlambat 4 hari berturut-turut'), false);
});
