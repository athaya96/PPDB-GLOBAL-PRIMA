import crypto from 'crypto';
import type { Express, NextFunction, Response } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import {
  type AuthenticatedRequest,
  requireAuth,
  requireMainAdmin,
  requireRole,
} from './auth.ts';
import { db } from './db.ts';

type AsyncHandler = (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

interface PreviewValidRow {
  row_number: number;
  registration_id: number;
  registration_number: string;
  student_name: string;
  major_name: string;
  result_status: 'passed' | 'failed' | 'pending';
  status_label: string;
  note: string | null;
}

interface PreviewInvalidRow {
  row_number: number;
  registration_number: string;
  student_name: string;
  major: string;
  status_raw: string;
  note: string;
  error_message: string;
}

interface PreviewBatch {
  admin_id: number;
  ppdb_period_id: number;
  file_name: string;
  total_rows: number;
  valid_rows: PreviewValidRow[];
  invalid_rows: PreviewInvalidRow[];
  expires_at: number;
}

const previewStore = new Map<string, PreviewBatch>();

const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function mapGraduationStatus(raw: string): 'passed' | 'failed' | 'pending' | null {
  const normalized = raw.trim().toUpperCase();
  if (['LULUS', 'PASSED', 'DITERIMA'].includes(normalized)) return 'passed';
  if (['TIDAK LULUS', 'FAILED', 'DITOLAK', 'GAGAL'].includes(normalized)) return 'failed';
  if (['PENDING', 'CADANGAN'].includes(normalized)) return 'pending';
  return null;
}

function safeSpreadsheetCell(value: string): string {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

function getHeaderField(row: Record<string, unknown>, candidates: string[]): string {
  const normalizedMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(row)) {
    normalizedMap.set(k.trim().toLowerCase().replace(/\s+/g, '_'), v);
  }
  for (const c of candidates) {
    if (normalizedMap.has(c)) {
      return String(normalizedMap.get(c) ?? '').trim();
    }
  }
  return '';
}

function parseAnnounceAtMs(announceAt: string | null | undefined): number {
  if (!announceAt) return NaN;
  const trimmed = announceAt.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    return Date.parse(`${trimmed}+07:00`);
  }
  return Date.parse(trimmed);
}

export function isAnnouncementOpen(announcement: { status: string; announce_at: string | null } | undefined): boolean {
  if (!announcement || announcement.status !== 'published') return false;
  if (announcement.announce_at) {
    const announceTs = parseAnnounceAtMs(announcement.announce_at);
    if (!Number.isNaN(announceTs) && Date.now() < announceTs) {
      return false;
    }
  }
  return true;
}

export function registerGraduationRoutes(app: Express): void {
  // Admin: Import overview & history
  app.get(
    '/api/admin/graduation/overview',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
      const periods = await db.all('SELECT * FROM ppdb_periods ORDER BY is_active DESC, start_date DESC');
      const imports = await db.all<Record<string, unknown>>(`
        SELECT si.*, u.name as admin_name
        FROM selection_imports si
        LEFT JOIN users u ON u.id = si.admin_id
        ORDER BY si.imported_at DESC, si.id DESC
        LIMIT 15
      `);

      const enrichedImports = await Promise.all(
        imports.map(async (imp) => ({
          ...imp,
          errors: await db.all(
            'SELECT * FROM selection_import_errors WHERE selection_import_id = ? ORDER BY row_number ASC',
            imp.id
          ),
        }))
      );

      res.json({ periods, imports: enrichedImports });
    })
  );

  // Admin: Download Template Excel/CSV
  app.get(
    '/api/admin/graduation/template',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const format = String(req.query.format || 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
      const requestedPeriodId = req.query.ppdb_period_id ? Number(req.query.ppdb_period_id) : null;
      const activePeriod = requestedPeriodId
        ? await db.get<{ id: number }>('SELECT id FROM ppdb_periods WHERE id = ?', requestedPeriodId)
        : await db.get<{ id: number }>('SELECT id FROM ppdb_periods WHERE is_active = 1 LIMIT 1');

      const rows: Array<Array<string>> = [
        ['Nomor Pendaftaran', 'Nama Calon Siswa', 'Jurusan', 'Status Kelulusan', 'Catatan Pengumuman'],
      ];

      if (activePeriod) {
        const approvedRegs = await db.all<{
          registration_code: string;
          student_name: string;
          major_code: string;
        }>(
          `SELECT r.registration_code, COALESCE(sd.full_name, u.name) as student_name, COALESCE(m.code, m.name, '-') as major_code
           FROM registrations r
           JOIN users u ON u.id = r.user_id
           LEFT JOIN student_data sd ON sd.registration_id = r.id
           LEFT JOIN majors m ON m.id = r.major_id
           WHERE r.ppdb_period_id = ? AND r.registration_code IS NOT NULL AND r.status = 'approved'
           ORDER BY r.registration_code ASC`,
          activePeriod.id
        );

        if (approvedRegs.length > 0) {
          for (const r of approvedRegs) {
            rows.push([r.registration_code, r.student_name, r.major_code, '', '']);
          }
        } else {
          rows.push(['PPDB-2026-0001', 'Nama Siswa Contoh', 'TSM', 'LULUS', 'Selamat, silakan lakukan daftar ulang.']);
        }
      }

      const ws = XLSX.utils.aoa_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Template Kelulusan');

      if (format === 'csv') {
        const csvStr = XLSX.utils.sheet_to_csv(ws);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="template-pengumuman-kelulusan.csv"');
        res.send('\uFEFF' + csvStr);
        return;
      }

      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="template-pengumuman-kelulusan.xlsx"');
      res.send(buf);
    })
  );

  // Admin: Upload Excel/CSV & Validate Row by Row -> Return Preview
  app.post(
    '/api/admin/graduation/upload',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    excelUpload.single('file'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const periodId = Number(req.body.ppdb_period_id);
      if (!periodId) {
        res.status(422).json({ message: 'Periode PPDB wajib dipilih.' });
        return;
      }

      if (!req.file) {
        res.status(422).json({ message: 'Pilih file Excel (.xlsx/.xls) atau CSV terlebih dahulu.' });
        return;
      }

      const ext = req.file.originalname.split('.').pop()?.toLowerCase() || '';
      if (!['xlsx', 'xls', 'csv'].includes(ext)) {
        res.status(422).json({ message: 'Format file harus .xlsx, .xls, atau .csv.' });
        return;
      }

      let rawRows: Array<Record<string, unknown>> = [];
      try {
        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const firstSheet = workbook.SheetNames[0];
        if (!firstSheet) {
          res.status(422).json({ message: 'File tidak memiliki lembar kerja (sheet).' });
          return;
        }
        rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[firstSheet], { defval: '' });
      } catch {
        res.status(422).json({ message: 'File gagal dibaca. Pastikan file Excel/CSV tidak rusak.' });
        return;
      }

      const validRows: PreviewValidRow[] = [];
      const invalidRows: PreviewInvalidRow[] = [];
      const seenNumbers = new Map<string, number>();
      let totalRows = 0;

      const findRegSql = `
        SELECT r.id, r.registration_code, r.status,
               COALESCE(sd.full_name, u.name) as db_name,
               COALESCE(m.code, '') as major_code,
               COALESCE(m.name, '') as major_name
        FROM registrations r
        JOIN users u ON u.id = r.user_id
        LEFT JOIN student_data sd ON sd.registration_id = r.id
        LEFT JOIN majors m ON m.id = r.major_id
        WHERE r.ppdb_period_id = ? AND r.registration_code = ?
      `;

      for (let index = 0; index < rawRows.length; index += 1) {
        const row = rawRows[index];
        const rowNumber = index + 2;
        const regNumber = getHeaderField(row, ['nomor_pendaftaran', 'no_pendaftaran']);
        const studentName = getHeaderField(row, ['nama_calon_siswa', 'nama_siswa', 'nama']);
        const majorInput = getHeaderField(row, ['jurusan']);
        const statusInput = getHeaderField(row, ['status_kelulusan', 'status']);
        const note = getHeaderField(row, ['catatan_pengumuman', 'catatan']);

        if (!regNumber && !studentName && !majorInput && !statusInput) {
          continue;
        }

        totalRows += 1;
        const errors: string[] = [];

        if (!regNumber) {
          errors.push('Nomor Pendaftaran wajib diisi.');
        }

        const upperReg = regNumber.toUpperCase();
        if (regNumber && seenNumbers.has(upperReg)) {
          errors.push(`Nomor Pendaftaran duplikat di dalam file (sudah ada di baris ${seenNumbers.get(upperReg)}).`);
        } else if (regNumber) {
          seenNumbers.set(upperReg, rowNumber);
        }

        const mappedStatus = mapGraduationStatus(statusInput);
        if (!mappedStatus) {
          errors.push(`Status '${statusInput || '-'}' tidak valid (gunakan LULUS atau TIDAK LULUS).`);
        }

        let matchedReg:
          | {
              id: number;
              registration_code: string;
              status: string;
              db_name: string;
              major_code: string;
              major_name: string;
            }
          | undefined;

        if (regNumber) {
          matchedReg = await db.get<typeof matchedReg & Record<string, unknown>>(findRegSql, periodId, regNumber);
          if (!matchedReg) {
            errors.push(`Nomor Pendaftaran '${regNumber}' tidak ditemukan pada periode ini.`);
          } else {
            if (matchedReg.status !== 'approved') {
              errors.push(`Pendaftaran berstatus '${matchedReg.status}' (belum approved).`);
            }
            if (!studentName || studentName.toLowerCase() !== matchedReg.db_name.trim().toLowerCase()) {
              errors.push(`Nama siswa tidak cocok dengan database (terdaftar: '${matchedReg.db_name}').`);
            }
            const majorLower = majorInput.toLowerCase();
            const majorMatches =
              majorInput !== '' &&
              (majorLower === matchedReg.major_code.trim().toLowerCase() ||
                majorLower === matchedReg.major_name.trim().toLowerCase());
            if (!majorMatches) {
              errors.push(
                `Jurusan tidak cocok dengan database (terdaftar: '${matchedReg.major_code} - ${matchedReg.major_name}').`
              );
            }
          }
        }

        if (errors.length > 0 || !matchedReg || !mappedStatus) {
          invalidRows.push({
            row_number: rowNumber,
            registration_number: regNumber || '-',
            student_name: studentName || '-',
            major: majorInput || '-',
            status_raw: statusInput || '-',
            note,
            error_message: errors.join(' '),
          });
          continue;
        }

        validRows.push({
          row_number: rowNumber,
          registration_id: matchedReg.id,
          registration_number: matchedReg.registration_code,
          student_name: matchedReg.db_name,
          major_name: matchedReg.major_name || matchedReg.major_code,
          result_status: mappedStatus,
          status_label: mappedStatus === 'passed' ? 'LULUS' : mappedStatus === 'failed' ? 'TIDAK LULUS' : 'PENDING',
          note: note || null,
        });
      }

      if (totalRows === 0) {
        res.status(422).json({ message: 'File tidak berisi baris data peserta.' });
        return;
      }

      // Clean expired previews
      const now = Date.now();
      for (const [key, batch] of previewStore.entries()) {
        if (batch.expires_at < now) previewStore.delete(key);
      }

      const token = crypto.randomUUID();
      const batch: PreviewBatch = {
        admin_id: req.user!.id,
        ppdb_period_id: periodId,
        file_name: req.file.originalname,
        total_rows: totalRows,
        valid_rows: validRows,
        invalid_rows: invalidRows,
        expires_at: now + 30 * 60 * 1000,
      };
      previewStore.set(token, batch);

      res.json({
        token,
        file_name: batch.file_name,
        ppdb_period_id: batch.ppdb_period_id,
        total_rows: batch.total_rows,
        valid_rows: batch.valid_rows,
        invalid_rows: batch.invalid_rows,
      });
    })
  );

  // Admin: Confirm Import
  app.post(
    '/api/admin/graduation/preview/:token/confirm',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const token = String(req.params.token);
      const batch = previewStore.get(token);
      if (!batch || batch.admin_id !== req.user!.id || batch.expires_at < Date.now()) {
        res.status(404).json({ message: 'Sesi preview import tidak ditemukan atau sudah kedaluwarsa.' });
        return;
      }

      if (batch.valid_rows.length === 0) {
        res.status(422).json({ message: 'Tidak ada baris valid untuk disimpan.' });
        return;
      }

      const adminUserId = req.user!.id;

      const summary = await db.transaction(async (tx) => {
        const successCount = batch.valid_rows.length;
        const failedCount = batch.invalid_rows.length;
        const importStatus = failedCount === 0 ? 'completed' : 'partial';

        const impRes = await tx.run(
          `INSERT INTO selection_imports (ppdb_period_id, admin_id, file_name, total_rows, success_rows, failed_rows, import_status, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
          batch.ppdb_period_id,
          adminUserId,
          batch.file_name,
          batch.total_rows,
          successCount,
          failedCount,
          importStatus
        );

        const importId = Number(impRes.lastInsertRowid);

        for (const row of batch.valid_rows) {
          const existing = await tx.get<{ id: number; result_status: string; announcement_note: string | null }>(
            'SELECT id, result_status, announcement_note FROM selection_results WHERE registration_id = ?',
            row.registration_id
          );

          let resultId: number;
          if (existing) {
            await tx.run(
              `UPDATE selection_results
               SET result_status = ?, announcement_note = ?, updated_by = ?, updated_at = datetime('now')
               WHERE id = ?`,
              row.result_status,
              row.note,
              adminUserId,
              existing.id
            );
            resultId = existing.id;
          } else {
            const ins = await tx.run(
              `INSERT INTO selection_results (registration_id, result_status, announcement_note, updated_by)
               VALUES (?, ?, ?, ?)`,
              row.registration_id,
              row.result_status,
              row.note,
              adminUserId
            );
            resultId = Number(ins.lastInsertRowid);
          }

          await tx.run(
            `INSERT INTO selection_result_logs (selection_result_id, changed_by, previous_status, new_status, previous_note, new_note, change_source)
             VALUES (?, ?, ?, ?, ?, ?, 'excel_import')`,
            resultId,
            adminUserId,
            existing?.result_status ?? null,
            row.result_status,
            existing?.announcement_note ?? null,
            row.note
          );
        }

        for (const err of batch.invalid_rows) {
          await tx.run(
            `INSERT INTO selection_import_errors (selection_import_id, row_number, registration_number, error_message)
             VALUES (?, ?, ?, ?)`,
            importId,
            err.row_number,
            err.registration_number,
            err.error_message
          );
        }

        return { importId, successCount, failedCount };
      });

      previewStore.delete(token);

      res.json({
        message: `Import berhasil disimpan (${summary.successCount} berhasil, ${summary.failedCount} gagal/dilewati).`,
        summary,
      });
    })
  );

  // Admin: Cancel Import
  app.post(
    '/api/admin/graduation/preview/:token/cancel',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      previewStore.delete(String(req.params.token));
      res.json({ message: 'Import dibatalkan.' });
    }
  );

  // Admin: Results listing, schedule/announcement status, stats, logs
  app.get(
    '/api/admin/graduation/results',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const periods = await db.all<{ id: number; is_active: number }>(
        'SELECT * FROM ppdb_periods ORDER BY is_active DESC, start_date DESC'
      );
      const selectedPeriodId = req.query.ppdb_period_id
        ? Number(req.query.ppdb_period_id)
        : (periods.find((p) => p.is_active === 1)?.id ?? periods[0]?.id ?? 0);

      const majors = await db.all('SELECT * FROM majors ORDER BY name ASC');
      const announcement = selectedPeriodId
        ? (await db.get(
            `SELECT sa.*, u.name as updater_name
             FROM selection_announcements sa
             LEFT JOIN users u ON u.id = sa.updated_by
             WHERE sa.ppdb_period_id = ?`,
            selectedPeriodId
          )) ?? null
        : null;

      const majorId = req.query.major_id ? Number(req.query.major_id) : null;
      const resultStatus = req.query.result_status ? String(req.query.result_status) : '';
      const search = String(req.query.search || '').trim();

      const conditions: string[] = ['r.ppdb_period_id = ?'];
      const params: unknown[] = [selectedPeriodId];

      if (majorId) {
        conditions.push('r.major_id = ?');
        params.push(majorId);
      }
      if (resultStatus && ['passed', 'failed', 'pending'].includes(resultStatus)) {
        conditions.push('sr.result_status = ?');
        params.push(resultStatus);
      }
      if (search) {
        conditions.push('(LOWER(r.registration_code) LIKE LOWER(?) OR LOWER(COALESCE(sd.full_name, u.name)) LIKE LOWER(?))');
        params.push(`%${search}%`, `%${search}%`);
      }

      const results = await db.all<Record<string, unknown>>(
        `SELECT sr.*, r.registration_code, r.major_id,
                COALESCE(sd.full_name, u.name) as student_name,
                m.name as major_name, m.code as major_code,
                upd.name as updater_name
         FROM selection_results sr
         JOIN registrations r ON r.id = sr.registration_id
         JOIN users u ON u.id = r.user_id
         LEFT JOIN student_data sd ON sd.registration_id = r.id
         LEFT JOIN majors m ON m.id = r.major_id
         LEFT JOIN users upd ON upd.id = sr.updated_by
         WHERE ${conditions.join(' AND ')}
         ORDER BY sr.updated_at DESC, sr.id DESC`,
        ...params
      );

      const enrichedResults = await Promise.all(
        results.map(async (item) => ({
          ...item,
          logs: await db.all(
            `SELECT srl.*, u.name as actor_name
             FROM selection_result_logs srl
             LEFT JOIN users u ON u.id = srl.changed_by
             WHERE srl.selection_result_id = ?
             ORDER BY srl.changed_at DESC, srl.id DESC
             LIMIT 5`,
            item.id
          ),
        }))
      );

      const statsRow = await db.get<{ passed: number | null; failed: number | null; pending: number | null }>(
        `SELECT
           SUM(CASE WHEN sr.result_status = 'passed' THEN 1 ELSE 0 END) as passed,
           SUM(CASE WHEN sr.result_status = 'failed' THEN 1 ELSE 0 END) as failed,
           SUM(CASE WHEN sr.result_status = 'pending' THEN 1 ELSE 0 END) as pending
         FROM selection_results sr
         JOIN registrations r ON r.id = sr.registration_id
         WHERE r.ppdb_period_id = ?`,
        selectedPeriodId
      );

      res.json({
        periods,
        selectedPeriodId,
        majors,
        announcement,
        stats: {
          passed: statsRow?.passed || 0,
          failed: statsRow?.failed || 0,
          pending: statsRow?.pending || 0,
        },
        results: enrichedResults,
      });
    })
  );

  // Admin: Save Announcement Schedule / Publish / Draft / Unpublish
  app.post(
    '/api/admin/graduation/announcement',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const periodId = Number(req.body.ppdb_period_id);
      const status = String(req.body.status || 'draft');
      const announceAt = req.body.announce_at ? String(req.body.announce_at) : null;
      const notes = req.body.notes ? String(req.body.notes).trim() : null;

      if (!periodId || !['draft', 'published', 'unpublished'].includes(status)) {
        res.status(422).json({ message: 'Periode dan status publikasi tidak valid.' });
        return;
      }

      const adminUserId = req.user!.id;

      await db.transaction(async (tx) => {
        const existing = await tx.get<{ id: number; status: string; published_at: string | null }>(
          'SELECT id, status, published_at FROM selection_announcements WHERE ppdb_period_id = ?',
          periodId
        );

        const isPublished = status === 'published';
        const publishedAt = isPublished ? (existing?.published_at ?? new Date().toISOString()) : null;

        if (existing) {
          await tx.run(
            `UPDATE selection_announcements
             SET status = ?, announce_at = ?, published_at = ?, updated_by = ?, notes = ?, updated_at = datetime('now')
             WHERE id = ?`,
            status,
            announceAt,
            publishedAt,
            adminUserId,
            notes,
            existing.id
          );
        } else {
          await tx.run(
            `INSERT INTO selection_announcements (ppdb_period_id, status, announce_at, published_at, updated_by, notes)
             VALUES (?, ?, ?, ?, ?, ?)`,
            periodId,
            status,
            announceAt,
            publishedAt,
            adminUserId,
            notes
          );
        }

        await tx.run(
          `UPDATE selection_results
           SET published_at = ?
           WHERE registration_id IN (SELECT id FROM registrations WHERE ppdb_period_id = ?)`,
          isPublished ? (announceAt || publishedAt) : null,
          periodId
        );

        if (isPublished && isAnnouncementOpen({ status, announce_at: announceAt }) && existing?.status !== 'published') {
          const recipients = await tx.all<{ user_id: number }>(
            `SELECT DISTINCT r.user_id
             FROM selection_results sr
             JOIN registrations r ON r.id = sr.registration_id
             WHERE r.ppdb_period_id = ?`,
            periodId
          );

          for (const rec of recipients) {
            await tx.run(
              `INSERT INTO notifications (user_id, title, message, type, action_url)
               VALUES (?, ?, ?, 'graduation', '/pendaftar/hasil-seleksi')`,
              rec.user_id,
              'Pengumuman Hasil Seleksi PPDB',
              'Hasil seleksi PPDB SMKS Global Prima Islamic School telah dipublikasikan. Silakan cek menu Hasil Seleksi.'
            );
          }
        }
      });

      res.json({ message: 'Pengaturan jadwal dan status pengumuman berhasil disimpan.' });
    })
  );

  // Admin: Manual Edit Selection Result with Confirmation & Audit Log
  app.put(
    '/api/admin/graduation/results/:id',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const resultId = Number(req.params.id);
      const resultStatus = String(req.body.result_status || '');
      const announcementNote = req.body.announcement_note ? String(req.body.announcement_note).trim() : null;
      const confirmed = Boolean(req.body.confirm_change);

      if (!['passed', 'failed', 'pending'].includes(resultStatus)) {
        res.status(422).json({ message: 'Status kelulusan tidak valid.' });
        return;
      }
      if (!confirmed) {
        res.status(422).json({ message: 'Konfirmasi perubahan wajib dicentang.' });
        return;
      }

      const existing = await db.get<{ id: number; result_status: string; announcement_note: string | null }>(
        'SELECT * FROM selection_results WHERE id = ?',
        resultId
      );

      if (!existing) {
        res.status(404).json({ message: 'Data hasil seleksi tidak ditemukan.' });
        return;
      }

      const adminUserId = req.user!.id;

      await db.transaction(async (tx) => {
        await tx.run(
          `UPDATE selection_results
           SET result_status = ?, announcement_note = ?, updated_by = ?, updated_at = datetime('now')
           WHERE id = ?`,
          resultStatus,
          announcementNote,
          adminUserId,
          resultId
        );

        await tx.run(
          `INSERT INTO selection_result_logs (selection_result_id, changed_by, previous_status, new_status, previous_note, new_note, change_source)
           VALUES (?, ?, ?, ?, ?, ?, 'manual_edit')`,
          resultId,
          adminUserId,
          existing.result_status,
          resultStatus,
          existing.announcement_note,
          announcementNote
        );
      });

      res.json({ message: 'Hasil seleksi berhasil diperbarui dan dicatat pada riwayat perubahan.' });
    })
  );

  // Admin: Export Graduation Report (xlsx or csv)
  app.get(
    '/api/admin/graduation/export',
    requireAuth,
    requireRole('admin'),
    requireMainAdmin,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const format = String(req.query.format || 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
      const periodId = req.query.ppdb_period_id ? Number(req.query.ppdb_period_id) : null;
      const majorId = req.query.major_id ? Number(req.query.major_id) : null;
      const status = req.query.result_status ? String(req.query.result_status) : '';

      const conditions: string[] = ['1=1'];
      const params: unknown[] = [];
      if (periodId) {
        conditions.push('r.ppdb_period_id = ?');
        params.push(periodId);
      }
      if (majorId) {
        conditions.push('r.major_id = ?');
        params.push(majorId);
      }
      if (status && ['passed', 'failed', 'pending'].includes(status)) {
        conditions.push('sr.result_status = ?');
        params.push(status);
      }

      const rows = await db.all<Record<string, string>>(
        `SELECT r.registration_code, COALESCE(sd.full_name, u.name) as student_name,
                COALESCE(sd.nisn, '-') as nisn, COALESCE(m.name, '-') as major_name,
                p.name as period_name, sr.result_status, COALESCE(sr.announcement_note, '-') as announcement_note,
                COALESCE(upd.name, '-') as updater_name, sr.updated_at
         FROM selection_results sr
         JOIN registrations r ON r.id = sr.registration_id
         JOIN users u ON u.id = r.user_id
         JOIN ppdb_periods p ON p.id = r.ppdb_period_id
         LEFT JOIN student_data sd ON sd.registration_id = r.id
         LEFT JOIN majors m ON m.id = r.major_id
         LEFT JOIN users upd ON upd.id = sr.updated_by
         WHERE ${conditions.join(' AND ')}
         ORDER BY r.id ASC`,
        ...params
      );

      const sheetRows: Array<Array<string>> = [
        ['Nomor Pendaftaran', 'Nama Calon Siswa', 'NISN', 'Jurusan', 'Periode PPDB', 'Status Kelulusan', 'Catatan', 'Diperbarui Oleh', 'Waktu'],
      ];

      for (const row of rows) {
        const label = row.result_status === 'passed' ? 'LULUS' : row.result_status === 'failed' ? 'TIDAK LULUS' : 'PENDING';
        sheetRows.push([
          safeSpreadsheetCell(row.registration_code || '-'),
          safeSpreadsheetCell(row.student_name),
          safeSpreadsheetCell(row.nisn),
          safeSpreadsheetCell(row.major_name),
          safeSpreadsheetCell(row.period_name),
          label,
          safeSpreadsheetCell(row.announcement_note),
          safeSpreadsheetCell(row.updater_name),
          row.updated_at || '-',
        ]);
      }

      const ws = XLSX.utils.aoa_to_sheet(sheetRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Laporan Kelulusan');

      if (format === 'csv') {
        const csvStr = XLSX.utils.sheet_to_csv(ws);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="laporan-hasil-seleksi.csv"');
        res.send('\uFEFF' + csvStr);
        return;
      }

      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="laporan-hasil-seleksi.xlsx"');
      res.send(buf);
    })
  );

  // Applicant: View own selection result (STRICTLY gated by published status & announce_at)
  app.get(
    '/api/applicant/selection',
    requireAuth,
    requireRole('applicant'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const activePeriod = await db.get<{ id: number; name: string; academic_year: string }>(
        'SELECT * FROM ppdb_periods WHERE is_active = 1 LIMIT 1'
      );

      if (!activePeriod) {
        res.json({ activePeriod: null, visible: false, announcement: null, registration: null, result: null });
        return;
      }

      const announcement = await db.get<{
        status: string;
        announce_at: string | null;
        published_at: string | null;
        notes: string | null;
      }>(
        'SELECT status, announce_at, published_at, notes FROM selection_announcements WHERE ppdb_period_id = ?',
        activePeriod.id
      );

      const visible = isAnnouncementOpen(announcement);

      const registration = await db.get<Record<string, unknown>>(
        `SELECT r.id, r.registration_code, r.status,
                COALESCE(sd.full_name, u.name) as student_name,
                m.name as major_name, m.code as major_code
         FROM registrations r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN student_data sd ON sd.registration_id = r.id
         LEFT JOIN majors m ON m.id = r.major_id
         WHERE r.user_id = ? AND r.ppdb_period_id = ?`,
        req.user!.id,
        activePeriod.id
      );

      if (!visible) {
        res.json({
          activePeriod,
          visible: false,
          announcement: announcement
            ? { status: announcement.status, announce_at: announcement.announce_at }
            : null,
          registration: registration ?? null,
          result: null,
        });
        return;
      }

      const result = registration
        ? (await db.get<Record<string, unknown>>(
            `SELECT result_status, announcement_note, published_at
             FROM selection_results
             WHERE registration_id = ?`,
            registration.id
          )) ?? null
        : null;

      res.json({
        activePeriod,
        visible: true,
        announcement,
        registration: registration ?? null,
        result,
      });
    })
  );
}
