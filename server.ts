import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { createApiRouter } from './server/routes/api.ts';
import { getSettingsMap, letterheads } from './server/db/repository.ts';
import { db } from './src/db/index.ts';
import { requireAuth } from './src/middleware/auth.ts';
import {
  generateDailyAttendanceConfigurablePdf,
  generateSubjectStudentDocPdf,
  generateSubjectTeacherMeetingsPdf,
  type DailyAttendanceConfigurablePayload,
  type SubjectStudentDocPdfPayload,
  type SubjectTeacherPdfPayload,
} from './server/services/attendancePdfRenderer.ts';
import {
  generateCustomAttendancePdf,
  generateLegerPdf,
  generateMonthlyAttendancePdf,
  generateOutgoingLetterPdf,
  generateSubjectAttendancePdf,
  type OutgoingLetterPdfInput,
} from './server/services/pdfService.ts';
import {
  buildAttendanceExcelBuffer,
  buildStudentImportTemplateBuffer,
  buildSubjectStudentDocExcelBuffer,
} from './server/services/excelService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  app.use('/api', (req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!acceptEnc.includes('gzip')) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) {
        return origJson(body);
      }
      const jsonStr = JSON.stringify(body);
      if (jsonStr.length < 16_384) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.send(jsonStr);
      }
      zlib.gzip(Buffer.from(jsonStr, 'utf8'), (err, compressed) => {
        if (err || res.headersSent) {
          origJson(body);
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.send(compressed);
      });
      return res;
    }) as typeof res.json;
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'SD Negeri Duri Kosambi 04 Pagi Admin System' });
  });

  app.use('/api/render', requireAuth);

  app.post('/api/render/pdf/subject-student-doc', async (req, res) => {
    try {
      const payload = req.body as SubjectStudentDocPdfPayload;
      const pdfBuf = await generateSubjectStudentDocPdf(payload);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Siswa_Mapel.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Daftar Hadir Siswa.' });
    }
  });

  app.post('/api/render/excel/subject-student-doc', async (req, res) => {
    try {
      const buf = await buildSubjectStudentDocExcelBuffer(req.body);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Siswa_Mapel.xlsx"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat Excel Daftar Hadir Siswa.' });
    }
  });

  app.post('/api/render/pdf/subject-teacher', async (req, res) => {
    try {
      const payload = req.body as SubjectTeacherPdfPayload;
      const pdfBuf = await generateSubjectTeacherMeetingsPdf(payload);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Guru_Mapel.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Guru Mapel.' });
    }
  });

  app.post('/api/render/pdf/daily-attendance', async (req, res) => {
    try {
      const payload = req.body as DailyAttendanceConfigurablePayload;
      const pdfBuf = await generateDailyAttendanceConfigurablePdf(payload);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Daftar_Hadir_Kelas_${payload.className || 'Siswa'}.pdf"`);
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Daftar Hadir.' });
    }
  });

  app.post('/api/render/pdf/monthly-attendance', async (req, res) => {
    try {
      const { data, settings } = req.body as {
        data: Parameters<typeof generateMonthlyAttendancePdf>[0];
        settings: Record<string, string>;
      };
      const pdfBuf = await generateMonthlyAttendancePdf(data, settings || {});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Bulanan.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Absensi Bulanan.' });
    }
  });

  app.post('/api/render/pdf/subject-student', async (req, res) => {
    try {
      const { data, settings } = req.body as {
        data: Parameters<typeof generateSubjectAttendancePdf>[0];
        settings: Record<string, string>;
      };
      const pdfBuf = await generateSubjectAttendancePdf(data, settings || {});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Siswa_Mapel.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Absensi Siswa Mapel.' });
    }
  });

  app.post('/api/render/pdf/custom-attendance', async (req, res) => {
    try {
      const { sheet, settings } = req.body as {
        sheet: Parameters<typeof generateCustomAttendancePdf>[0];
        settings: Record<string, string>;
      };
      const pdfBuf = await generateCustomAttendancePdf(sheet, settings || {});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Daftar_Hadir_Khusus.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Daftar Hadir Khusus.' });
    }
  });

  app.post('/api/render/pdf/outgoing-letter', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const letter = (body.letter && typeof body.letter === 'object' ? body.letter : body) as OutgoingLetterPdfInput;
      const settings = (body.settings && typeof body.settings === 'object' ? body.settings : undefined) as
        | Record<string, string>
        | undefined;
      if (!letter || typeof letter !== 'object') {
        res.status(400).json({ error: 'Data surat keluar tidak valid.' });
        return;
      }
      const dbSettings = settings && Object.keys(settings).length > 0 ? settings : await getSettingsMap();
      let resolvedLetter = letter;
      if (!letter.letterhead && letter.letterhead_id !== -1) {
        const lhRows = await db.select().from(letterheads);
        const lhs = lhRows.map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id }));
        const foundLh = lhs.find((h) => h.id === letter.letterhead_id) || lhs[0] || null;
        resolvedLetter = { ...letter, letterhead: foundLh as OutgoingLetterPdfInput['letterhead'] };
      }
      const pdfBuf = await generateOutgoingLetterPdf(resolvedLetter, dbSettings);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="Surat_Keluar.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Surat Keluar.' });
    }
  });

  app.post('/api/render/pdf/leger', async (req, res) => {
    try {
      const { data, settings } = req.body as {
        data: Parameters<typeof generateLegerPdf>[0];
        settings: Record<string, string>;
      };
      const pdfBuf = await generateLegerPdf(data, settings || {});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Leger_Nilai.pdf"');
      res.send(pdfBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat PDF Leger.' });
    }
  });

  app.post('/api/render/excel/attendance', async (req, res) => {
    try {
      const buf = await buildAttendanceExcelBuffer(req.body);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Rekap_Absensi.xlsx"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat Excel Absensi.' });
    }
  });

  app.get('/api/render/excel/student-template', async (_req, res) => {
    try {
      const buf = await buildStudentImportTemplateBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Template_Impor_Siswa.xlsx"');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal membuat template Excel.' });
    }
  });

  app.use('/api', createApiRouter());

  // Serve public assets directly
  app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));
  app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads')));

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
