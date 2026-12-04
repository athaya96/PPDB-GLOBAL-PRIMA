import crypto from 'crypto';
import type { Express, Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import * as XLSX from 'xlsx';
import {
  type AdminLevel,
  type AuthenticatedRequest,
  checkLoginRateLimit,
  clearFailedLogin,
  hashPassword,
  recordFailedLogin,
  requireAuth,
  requireMainAdmin,
  requireRole,
  signSessionToken,
  verifyEnvAdminPasscode,
  verifyPassword,
} from './auth.ts';
import { db, PRIVATE_AVATARS_DIR, PRIVATE_DOCS_DIR } from './db.ts';
import { isAnnouncementOpen, registerGraduationRoutes } from './graduationRoutes.ts';
import {
  createMidtransSnapTransaction,
  extractMidtransChannelInfo,
  getMidtransConfig,
  getMidtransTransactionStatus,
  mapMidtransStatus,
  type MidtransChannelPreference,
  type MidtransTransactionStatusResponse,
  verifyMidtransSignature,
} from './midtrans.ts';

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
});

function safeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const escaped = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(escaped)) {
    return `"${escaped.replace(/"/g, '""')}"`;
  }
  return escaped;
}

function safeSpreadsheetCell(value: unknown): string {
  const str = String(value ?? '');
  return /^[=+\-@]/.test(str) ? `'${str}` : str;
}

function getActivePeriod(): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM ppdb_periods WHERE is_active = 1 LIMIT 1').get() as
    | Record<string, unknown>
    | undefined;
}

function issueReceiptIfMissing(registrationId: number, paymentId: number): Record<string, unknown> {
  const existing = db.prepare('SELECT * FROM registration_receipts WHERE registration_id = ?').get(registrationId) as
    | Record<string, unknown>
    | undefined;
  if (existing) return existing;

  const year = new Date().getFullYear();
  const receiptNumber = `BKT-${year}-${String(registrationId).padStart(4, '0')}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;
  const verificationToken = crypto.randomBytes(16).toString('hex');

  const ins = db.prepare(`
    INSERT INTO registration_receipts (registration_id, payment_id, receipt_number, file_format, verification_token)
    VALUES (?, ?, ?, 'png', ?)
  `).run(registrationId, paymentId, receiptNumber, verificationToken);

  return db.prepare('SELECT * FROM registration_receipts WHERE id = ?').get(Number(ins.lastInsertRowid)) as Record<
    string,
    unknown
  >;
}

function isSimulationAllowed(): boolean {
  return process.env.ALLOW_PAYMENT_SIMULATION !== 'false' && process.env.NODE_ENV !== 'production';
}

interface PaymentRowForSync {
  id: number;
  registration_id: number;
  invoice_number: string;
  bank_code: string;
  va_number: string;
  amount: number;
  status: string;
  user_id: number;
}

function applyMidtransStatusUpdate(
  payment: PaymentRowForSync,
  mtPayload: MidtransTransactionStatusResponse,
  sourceEvent: 'midtrans_webhook' | 'midtrans_status_sync',
  ipAddress: string | undefined
): { mappedStatus: 'pending' | 'paid' | 'expired' | 'failed'; receipt: Record<string, unknown> | null } {
  const mappedStatus = mapMidtransStatus(mtPayload.transaction_status, mtPayload.fraud_status);
  const grossAmount = Number(mtPayload.gross_amount || 0);

  if (mappedStatus === 'paid' && grossAmount > 0 && grossAmount < payment.amount) {
    throw new Error('Nominal pembayaran dari Midtrans kurang dari tagihan.');
  }

  const channel = extractMidtransChannelInfo(mtPayload);
  const nextBankCode = channel.bankCode || payment.bank_code;
  let nextVaNumber = payment.va_number;
  if (channel.vaNumber && channel.vaNumber !== payment.va_number) {
    const conflict = db
      .prepare('SELECT id FROM payments WHERE va_number = ? AND id != ?')
      .get(channel.vaNumber, payment.id);
    if (!conflict) {
      nextVaNumber = channel.vaNumber;
    }
  }

  const txId = mtPayload.transaction_id ? String(mtPayload.transaction_id) : null;
  const txStatus = mtPayload.transaction_status ? String(mtPayload.transaction_status).toLowerCase() : mappedStatus;
  const idempKey = `mt_${payment.invoice_number}_${txStatus}_${nextVaNumber}`.slice(0, 120);

  const receipt = db.transaction(() => {
    db.prepare(`
      UPDATE payments
      SET bank_code = ?,
          va_number = ?,
          payment_method = COALESCE(?, payment_method),
          midtrans_transaction_id = COALESCE(?, midtrans_transaction_id),
          midtrans_transaction_status = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(nextBankCode, nextVaNumber, channel.paymentMethod, txId, txStatus, payment.id);

    db.prepare(`
      INSERT OR IGNORE INTO payment_logs (payment_id, event_type, status, idempotency_key, payload, ip_address)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(payment.id, sourceEvent, mappedStatus, idempKey, JSON.stringify(mtPayload), ipAddress || null);

    if (mappedStatus === 'paid' && payment.status !== 'paid') {
      const extRef = txId || `MT-${payment.invoice_number}`;
      db.prepare(`
        UPDATE payments
        SET status = 'paid',
            external_reference = COALESCE(external_reference, ?),
            paid_at = COALESCE(paid_at, datetime('now')),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(extRef, payment.id);

      const issued = issueReceiptIfMissing(payment.registration_id, payment.id);

      db.prepare(`
        INSERT INTO notifications (user_id, title, message, type, action_url)
        VALUES (?, ?, ?, 'payment', '/pendaftar/bukti')
      `).run(
        payment.user_id,
        'Pembayaran Midtrans Berhasil & Bukti Terbit',
        `Pembayaran tagihan ${payment.invoice_number} melalui Midtrans (${nextBankCode}) telah terkonfirmasi lunas. Kartu Bukti Pendaftaran kini tersedia.`
      );

      return issued;
    }

    if ((mappedStatus === 'expired' || mappedStatus === 'failed') && payment.status === 'pending') {
      db.prepare(`
        UPDATE payments
        SET status = ?, updated_at = datetime('now')
        WHERE id = ? AND status = 'pending'
      `).run(mappedStatus, payment.id);
    }

    if (payment.status === 'paid') {
      return issueReceiptIfMissing(payment.registration_id, payment.id);
    }

    return null;
  })();

  return { mappedStatus, receipt };
}

export function registerApiRoutes(app: Express): void {
  // Public overview
  app.get('/api/public/overview', (_req, res) => {
    const activePeriod = getActivePeriod() ?? null;
    const majors = db.prepare('SELECT * FROM majors WHERE is_active = 1 ORDER BY id ASC').all();
    const stats = db.prepare(`
      SELECT
        COUNT(*) as total_registrations,
        SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved_count
      FROM registrations
    `).get() as { total_registrations: number; approved_count: number | null };

    let announcementOpen = false;
    let announcementDate: string | null = null;
    if (activePeriod) {
      const ann = db
        .prepare('SELECT status, announce_at FROM selection_announcements WHERE ppdb_period_id = ?')
        .get(activePeriod.id) as { status: string; announce_at: string | null } | undefined;
      if (ann) {
        announcementOpen = isAnnouncementOpen(ann);
        announcementDate = ann.announce_at;
      }
    }

    res.json({
      activePeriod,
      majors,
      stats: {
        total_registrations: stats?.total_registrations || 0,
        approved_count: stats?.approved_count || 0,
      },
      announcement: {
        is_open: announcementOpen,
        announce_at: announcementDate,
      },
    });
  });

  // Auth bootstrap status (checks if an admin account exists or ADMIN_PASSCODE is configured)
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    const adminRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number };
    res.json({
      hasAdmin: adminRow.c > 0,
      hasEnvPasscode: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    });
  });

  // First-run Admin Claim (only when zero admins exist and ADMIN_PASSCODE is unset)
  app.post('/api/auth/claim-admin', (req, res) => {
    const adminRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number };
    if (adminRow.c > 0) {
      res.status(403).json({ message: 'Akun admin sudah terdaftar. Silakan login menggunakan akun admin.' });
      return;
    }
    if (process.env.ADMIN_PASSCODE?.trim()) {
      res.status(403).json({ message: 'Gunakan passcode admin yang dikonfigurasi pada environment.' });
      return;
    }

    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!name || !email || !email.includes('@') || password.length < 8) {
      res.status(422).json({ message: 'Nama, email valid, dan password minimal 8 karakter wajib diisi.' });
      return;
    }

    const emailTaken = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (emailTaken) {
      res.status(422).json({ message: 'Email sudah digunakan oleh akun lain.' });
      return;
    }

    const passwordHash = hashPassword(password);
    const ins = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, admin_level, is_active)
      VALUES (?, ?, ?, 'admin', 'super_admin', 1)
    `).run(name, email, passwordHash);

    const user = db.prepare('SELECT id, name, email, phone, role, admin_level, is_active FROM users WHERE id = ?').get(
      Number(ins.lastInsertRowid)
    ) as { id: number; name: string; email: string; phone: string | null; role: 'admin'; admin_level: AdminLevel | null; is_active: number };

    const token = signSessionToken(user);
    res.status(201).json({ user, token });
  });

  // Admin Passcode Login (only when ADMIN_PASSCODE env var is configured)
  app.post('/api/auth/admin-passcode-login', (req, res) => {
    if (!process.env.ADMIN_PASSCODE?.trim()) {
      res.status(404).json({ message: 'Mode passcode admin tidak diaktifkan.' });
      return;
    }

    const ipKey = `admin-passcode:${req.ip}`;
    const limit = checkLoginRateLimit(ipKey);
    if (!limit.allowed) {
      res.status(429).json({
        message: `Terlalu banyak percobaan login. Coba lagi dalam ${limit.retryAfterSeconds} detik.`,
      });
      return;
    }

    const passcode = String(req.body.passcode || '');
    if (!verifyEnvAdminPasscode(passcode)) {
      recordFailedLogin(ipKey);
      res.status(401).json({ message: 'Passcode admin tidak sesuai.' });
      return;
    }

    clearFailedLogin(ipKey);

    let adminUser = db.prepare("SELECT id, name, email, phone, role, admin_level, is_active FROM users WHERE role = 'admin' ORDER BY CASE WHEN admin_level = 'super_admin' THEN 0 ELSE 1 END, id ASC LIMIT 1").get() as
      | { id: number; name: string; email: string; phone: string | null; role: 'admin'; admin_level: AdminLevel | null; is_active: number }
      | undefined;

    if (!adminUser) {
      const randomPassHash = hashPassword(crypto.randomBytes(24).toString('hex'));
      const ins = db.prepare(`
        INSERT INTO users (name, email, password_hash, role, admin_level, is_active)
        VALUES ('Administrator PPDB', 'admin@smkglobalprima.sch.id', ?, 'admin', 'super_admin', 1)
      `).run(randomPassHash);
      adminUser = db.prepare('SELECT id, name, email, phone, role, admin_level, is_active FROM users WHERE id = ?').get(
        Number(ins.lastInsertRowid)
      ) as typeof adminUser;
    }

    const token = signSessionToken(adminUser!);
    res.json({ user: adminUser, token });
  });

  // Applicant Registration (role strictly forced to 'applicant')
  app.post('/api/auth/register', (req, res) => {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');

    if (!name || !email || !email.includes('@') || !phone || password.length < 8) {
      res.status(422).json({
        message: 'Nama lengkap, email valid, nomor HP, dan password minimal 8 karakter wajib diisi.',
      });
      return;
    }

    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingEmail) {
      res.status(422).json({ message: 'Email sudah terdaftar.' });
      return;
    }

    const existingPhone = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
    if (existingPhone) {
      res.status(422).json({ message: 'Nomor HP sudah terdaftar.' });
      return;
    }

    const passwordHash = hashPassword(password);
    const userId = db.transaction(() => {
      const ins = db.prepare(`
        INSERT INTO users (name, email, phone, password_hash, role, is_active)
        VALUES (?, ?, ?, ?, 'applicant', 1)
      `).run(name, email, phone, passwordHash);
      const id = Number(ins.lastInsertRowid);
      db.prepare(`
        INSERT INTO student_profiles (user_id, phone_number, whatsapp_number)
        VALUES (?, ?, ?)
      `).run(id, phone, phone);
      return id;
    })();

    const user = db.prepare('SELECT id, name, email, phone, role, admin_level, is_active FROM users WHERE id = ?').get(userId) as {
      id: number;
      name: string;
      email: string;
      phone: string | null;
      role: 'applicant';
      admin_level: AdminLevel | null;
      is_active: number;
    };

    const token = signSessionToken(user);
    res.status(201).json({ user, token });
  });

  // Login (Email or Phone + Password)
  app.post('/api/auth/login', (req, res) => {
    const identifier = String(req.body.identifier || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    const rateKey = `login:${req.ip}:${identifier}`;
    const limit = checkLoginRateLimit(rateKey);
    if (!limit.allowed) {
      res.status(429).json({
        message: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${limit.retryAfterSeconds} detik.`,
      });
      return;
    }

    if (!identifier || !password) {
      res.status(422).json({ message: 'Email/No. HP dan password wajib diisi.' });
      return;
    }

    const userRow = db.prepare(`
      SELECT id, name, email, phone, password_hash, role, admin_level, is_active
      FROM users
      WHERE LOWER(email) = ? OR phone = ?
      LIMIT 1
    `).get(identifier, identifier) as
      | {
          id: number;
          name: string;
          email: string;
          phone: string | null;
          password_hash: string;
          role: 'admin' | 'applicant';
          admin_level: AdminLevel | null;
          is_active: number;
        }
      | undefined;

    if (!userRow || userRow.is_active !== 1 || !verifyPassword(password, userRow.password_hash)) {
      recordFailedLogin(rateKey);
      res.status(401).json({ message: 'Email/No. HP atau password tidak valid.' });
      return;
    }

    clearFailedLogin(rateKey);

    const user = {
      id: userRow.id,
      name: userRow.name,
      email: userRow.email,
      phone: userRow.phone,
      role: userRow.role,
      admin_level: userRow.admin_level,
      is_active: userRow.is_active,
    };

    const token = signSessionToken(user);
    res.json({ user, token });
  });

  // Forgot password (safe non-enumerating response)
  app.post('/api/auth/forgot-password', (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      res.status(422).json({ message: 'Masukkan alamat email yang valid.' });
      return;
    }
    res.json({
      message:
        'Jika email terdaftar dalam sistem, instruksi pemulihan kata sandi telah dicatat. Untuk bantuan reset cepat, hubungi panitia PPDB SMKS Global Prima Islamic School.',
    });
  });

  // Current authenticated user
  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const profile =
      req.user!.role === 'applicant'
        ? db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(req.user!.id) ?? null
        : null;
    res.json({ user: req.user, profile });
  });

  // Private Document Retrieval (Authorization + Path Confinement)
  app.get('/api/documents/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const docId = Number(req.params.id);
    if (!docId) {
      res.status(404).json({ message: 'Dokumen tidak ditemukan.' });
      return;
    }

    const doc = db.prepare(`
      SELECT sd.*, r.user_id
      FROM student_documents sd
      JOIN registrations r ON r.id = sd.registration_id
      WHERE sd.id = ?
    `).get(docId) as
      | {
          id: number;
          user_id: number;
          file_path: string;
          original_name: string;
          mime_type: string;
        }
      | undefined;

    if (!doc) {
      res.status(404).json({ message: 'Dokumen tidak ditemukan.' });
      return;
    }

    if (req.user!.role !== 'admin' && doc.user_id !== req.user!.id) {
      res.status(403).json({ message: 'Anda tidak memiliki akses ke dokumen ini.' });
      return;
    }

    const resolved = path.resolve(PRIVATE_DOCS_DIR, doc.file_path);
    if (!resolved.startsWith(PRIVATE_DOCS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ message: 'Berkas fisik tidak ditemukan di penyimpanan privat.' });
      return;
    }

    res.setHeader('Content-Type', doc.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${path.basename(doc.original_name).replace(/"/g, '')}"`);
    res.sendFile(resolved);
  });

  // ==================== APPLICANT PORTAL ROUTES ====================

  app.get('/api/applicant/dashboard', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const activePeriod = getActivePeriod() ?? null;
    const profile = db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(req.user!.id) ?? null;

    let registration: Record<string, unknown> | null = null;
    let studentData: Record<string, unknown> | null = null;
    let parentData: Record<string, unknown> | null = null;
    let documents: Array<Record<string, unknown>> = [];
    let verifications: Array<Record<string, unknown>> = [];
    let payment: Record<string, unknown> | null = null;
    let receipt: Record<string, unknown> | null = null;
    let examParticipant: Record<string, unknown> | null = null;
    let announcementOpen = false;
    let selectionResult: Record<string, unknown> | null = null;

    if (activePeriod) {
      registration = (db.prepare(`
        SELECT r.*, m.code as major_code, m.name as major_name
        FROM registrations r
        LEFT JOIN majors m ON m.id = r.major_id
        WHERE r.user_id = ? AND r.ppdb_period_id = ?
      `).get(req.user!.id, activePeriod.id) as Record<string, unknown> | undefined) ?? null;

      if (registration) {
        studentData = (db.prepare('SELECT * FROM student_data WHERE registration_id = ?').get(registration.id) as Record<string, unknown>) ?? null;
        parentData = (db.prepare('SELECT * FROM parent_data WHERE registration_id = ?').get(registration.id) as Record<string, unknown>) ?? null;
        documents = db.prepare('SELECT * FROM student_documents WHERE registration_id = ? ORDER BY id ASC').all(registration.id) as Array<Record<string, unknown>>;
        verifications = db.prepare(`
          SELECT v.*, u.name as verifier_name
          FROM verifications v
          LEFT JOIN users u ON u.id = v.verified_by
          WHERE v.registration_id = ?
          ORDER BY v.verified_at DESC, v.id DESC
        `).all(registration.id) as Array<Record<string, unknown>>;
        payment = (db.prepare('SELECT * FROM payments WHERE registration_id = ? ORDER BY id DESC LIMIT 1').get(registration.id) as Record<string, unknown>) ?? null;
        receipt = (db.prepare('SELECT * FROM registration_receipts WHERE registration_id = ?').get(registration.id) as Record<string, unknown>) ?? null;
        examParticipant = (db.prepare(`
          SELECT ep.*, es.title as schedule_title, es.exam_date, es.start_time, es.end_time, es.location, es.notes as schedule_notes
          FROM exam_participants ep
          JOIN exam_schedules es ON es.id = ep.exam_schedule_id
          WHERE ep.registration_id = ?
        `).get(registration.id) as Record<string, unknown>) ?? null;
      }

      const ann = db.prepare('SELECT status, announce_at FROM selection_announcements WHERE ppdb_period_id = ?').get(activePeriod.id) as
        | { status: string; announce_at: string | null }
        | undefined;
      announcementOpen = isAnnouncementOpen(ann);
      if (announcementOpen && registration) {
        selectionResult =
          (db.prepare('SELECT result_status, announcement_note, published_at FROM selection_results WHERE registration_id = ?').get(
            registration.id
          ) as Record<string, unknown> | undefined) ?? null;
      }
    }

    const unreadNotifications = (
      db.prepare('SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND read_at IS NULL').get(req.user!.id) as {
        c: number;
      }
    ).c;

    res.json({
      activePeriod,
      profile,
      registration,
      studentData,
      parentData,
      documents,
      verifications,
      payment,
      receipt,
      examParticipant,
      announcementOpen,
      selectionResult,
      unreadNotifications,
    });
  });

  app.put('/api/applicant/profile', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const name = String(req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();
    const whatsappNumber = String(req.body.whatsapp_number || '').trim();
    const addressSummary = String(req.body.address_summary || '').trim();

    if (!name || !phone) {
      res.status(422).json({ message: 'Nama lengkap dan nomor HP wajib diisi.' });
      return;
    }

    const phoneConflict = db.prepare('SELECT id FROM users WHERE phone = ? AND id != ?').get(phone, req.user!.id);
    if (phoneConflict) {
      res.status(422).json({ message: 'Nomor HP sudah digunakan oleh akun lain.' });
      return;
    }

    db.transaction(() => {
      db.prepare("UPDATE users SET name = ?, phone = ?, updated_at = datetime('now') WHERE id = ?").run(
        name,
        phone,
        req.user!.id
      );

      const existingProfile = db.prepare('SELECT id FROM student_profiles WHERE user_id = ?').get(req.user!.id);
      if (existingProfile) {
        db.prepare(`
          UPDATE student_profiles
          SET phone_number = ?, whatsapp_number = ?, address_summary = ?, updated_at = datetime('now')
          WHERE user_id = ?
        `).run(phone, whatsappNumber || phone, addressSummary || null, req.user!.id);
      } else {
        db.prepare(`
          INSERT INTO student_profiles (user_id, phone_number, whatsapp_number, address_summary)
          VALUES (?, ?, ?, ?)
        `).run(req.user!.id, phone, whatsappNumber || phone, addressSummary || null);
      }
    })();

    const updatedUser = db.prepare('SELECT id, name, email, phone, role, admin_level, is_active FROM users WHERE id = ?').get(req.user!.id);
    const updatedProfile = db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(req.user!.id);
    res.json({ message: 'Profil berhasil diperbarui.', user: updatedUser, profile: updatedProfile });
  });

  app.get('/api/applicant/profile/avatar', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const profile = db.prepare('SELECT avatar_path FROM student_profiles WHERE user_id = ?').get(req.user!.id) as
      | { avatar_path: string | null }
      | undefined;

    if (!profile?.avatar_path) {
      res.status(404).json({ message: 'Foto profil belum diunggah.' });
      return;
    }

    const resolved = path.resolve(PRIVATE_AVATARS_DIR, profile.avatar_path);
    if (!resolved.startsWith(PRIVATE_AVATARS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ message: 'Foto profil tidak ditemukan.' });
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(resolved);
  });

  app.post(
    '/api/applicant/profile/avatar',
    requireAuth,
    requireRole('applicant'),
    docUpload.single('avatar'),
    (req: AuthenticatedRequest, res: Response) => {
      if (!req.file) {
        res.status(422).json({ message: 'Pilih berkas foto profil (JPG, PNG, atau WEBP, maks. 3 MB).' });
        return;
      }

      const buf = req.file.buffer;
      const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      const isPng =
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a;
      const isWebp =
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP';

      let ext = '';
      if (req.file.mimetype === 'image/jpeg' && isJpeg) ext = '.jpg';
      else if (req.file.mimetype === 'image/png' && isPng) ext = '.png';
      else if (req.file.mimetype === 'image/webp' && isWebp) ext = '.webp';

      if (!ext) {
        res.status(422).json({ message: 'Foto profil harus berupa file gambar JPG, PNG, atau WEBP yang valid.' });
        return;
      }

      const filename = `avatar_${req.user!.id}_${crypto.randomUUID()}${ext}`;
      const absPath = path.resolve(PRIVATE_AVATARS_DIR, filename);
      if (!absPath.startsWith(PRIVATE_AVATARS_DIR + path.sep)) {
        res.status(500).json({ message: 'Path penyimpanan foto tidak valid.' });
        return;
      }

      const existingProfile = db.prepare('SELECT id, avatar_path FROM student_profiles WHERE user_id = ?').get(req.user!.id) as
        | { id: number; avatar_path: string | null }
        | undefined;

      fs.writeFileSync(absPath, buf);

      db.transaction(() => {
        if (existingProfile) {
          db.prepare("UPDATE student_profiles SET avatar_path = ?, updated_at = datetime('now') WHERE user_id = ?").run(
            filename,
            req.user!.id
          );
        } else {
          db.prepare(`
            INSERT INTO student_profiles (user_id, phone_number, whatsapp_number, avatar_path)
            VALUES (?, ?, ?, ?)
          `).run(req.user!.id, req.user!.phone || null, req.user!.phone || null, filename);
        }
      })();

      if (existingProfile?.avatar_path) {
        const oldAbs = path.resolve(PRIVATE_AVATARS_DIR, existingProfile.avatar_path);
        if (oldAbs.startsWith(PRIVATE_AVATARS_DIR + path.sep) && oldAbs !== absPath && fs.existsSync(oldAbs)) {
          try {
            fs.unlinkSync(oldAbs);
          } catch {
            // ignore cleanup error
          }
        }
      }

      const updatedProfile = db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(req.user!.id);
      res.json({ message: 'Foto profil berhasil diperbarui.', profile: updatedProfile });
    }
  );

  app.delete('/api/applicant/profile/avatar', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const existingProfile = db.prepare('SELECT id, avatar_path FROM student_profiles WHERE user_id = ?').get(req.user!.id) as
      | { id: number; avatar_path: string | null }
      | undefined;

    if (existingProfile?.avatar_path) {
      const oldAbs = path.resolve(PRIVATE_AVATARS_DIR, existingProfile.avatar_path);
      if (oldAbs.startsWith(PRIVATE_AVATARS_DIR + path.sep) && fs.existsSync(oldAbs)) {
        try {
          fs.unlinkSync(oldAbs);
        } catch {
          // ignore cleanup error
        }
      }
      db.prepare("UPDATE student_profiles SET avatar_path = NULL, updated_at = datetime('now') WHERE user_id = ?").run(req.user!.id);
    }

    const updatedProfile = db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(req.user!.id);
    res.json({ message: 'Foto profil berhasil dihapus.', profile: updatedProfile });
  });

  app.put('/api/applicant/password', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const currentPassword = String(req.body.current_password || '');
    const newPassword = String(req.body.new_password || '');

    if (newPassword.length < 8) {
      res.status(422).json({ message: 'Password baru minimal 8 karakter.' });
      return;
    }

    const userRow = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as {
      password_hash: string;
    };

    if (!verifyPassword(currentPassword, userRow.password_hash)) {
      res.status(422).json({ message: 'Password saat ini tidak sesuai.' });
      return;
    }

    db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
      hashPassword(newPassword),
      req.user!.id
    );
    res.json({ message: 'Password akun berhasil diubah.' });
  });

  // Get or initialize draft registration for active period
  app.get('/api/applicant/registration', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const activePeriod = getActivePeriod() as { id: number } | undefined;
    if (!activePeriod) {
      res.status(404).json({ message: 'Saat ini belum ada periode PPDB yang aktif.' });
      return;
    }

    let reg = db.prepare('SELECT * FROM registrations WHERE user_id = ? AND ppdb_period_id = ?').get(
      req.user!.id,
      activePeriod.id
    ) as Record<string, unknown> | undefined;

    if (!reg) {
      const ins = db.prepare(`
        INSERT INTO registrations (user_id, ppdb_period_id, status, current_step)
        VALUES (?, ?, 'draft', 1)
      `).run(req.user!.id, activePeriod.id);
      reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(Number(ins.lastInsertRowid)) as Record<string, unknown>;
    }

    const studentData = db.prepare('SELECT * FROM student_data WHERE registration_id = ?').get(reg.id) ?? null;
    const parentData = db.prepare('SELECT * FROM parent_data WHERE registration_id = ?').get(reg.id) ?? null;
    const documents = db.prepare('SELECT * FROM student_documents WHERE registration_id = ? ORDER BY id ASC').all(reg.id);
    const majors = db.prepare('SELECT * FROM majors WHERE is_active = 1 ORDER BY id ASC').all();
    const verifications = db.prepare(`
      SELECT v.*, u.name as verifier_name
      FROM verifications v
      LEFT JOIN users u ON u.id = v.verified_by
      WHERE v.registration_id = ?
      ORDER BY v.verified_at DESC, v.id DESC
    `).all(reg.id);

    res.json({
      activePeriod,
      registration: reg,
      studentData,
      parentData,
      documents,
      majors,
      verifications,
    });
  });

  // Helper to verify editable registration
  function getEditableRegistration(userId: number): { id: number; status: string; current_step: number; ppdb_period_id: number } | null {
    const activePeriod = getActivePeriod() as { id: number } | undefined;
    if (!activePeriod) return null;
    const reg = db.prepare('SELECT * FROM registrations WHERE user_id = ? AND ppdb_period_id = ?').get(
      userId,
      activePeriod.id
    ) as { id: number; status: string; current_step: number; ppdb_period_id: number } | undefined;
    if (!reg) return null;
    return reg;
  }

  // Step 1: Personal Data
  app.put('/api/applicant/registration/personal', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const reg = getEditableRegistration(req.user!.id);
    if (!reg) {
      res.status(404).json({ message: 'Data pendaftaran tidak ditemukan.' });
      return;
    }
    if (!['draft', 'revision'].includes(reg.status)) {
      res.status(403).json({ message: 'Formulir hanya dapat diubah saat berstatus Draft atau Revisi.' });
      return;
    }

    const nik = String(req.body.nik || '').trim();
    const kkNumber = String(req.body.kk_number || '').trim();
    const nisn = String(req.body.nisn || '').trim();
    const fullName = String(req.body.full_name || '').trim();
    const birthPlace = String(req.body.birth_place || '').trim();
    const birthDate = String(req.body.birth_date || '').trim();
    const gender = String(req.body.gender || '').trim();
    const religion = String(req.body.religion || '').trim();
    const phone = String(req.body.phone || '').trim();
    const address = String(req.body.address || '').trim();
    const postalCode = String(req.body.postal_code || '').trim() || null;
    const previousSchool = String(req.body.previous_school || '').trim();
    const graduationYear = Number(req.body.graduation_year);

    if (
      !/^\d{16}$/.test(nik) ||
      !/^\d{16}$/.test(kkNumber) ||
      !/^\d{10}$/.test(nisn) ||
      !fullName ||
      !birthPlace ||
      !birthDate ||
      !['L', 'P'].includes(gender) ||
      !religion ||
      !phone ||
      !address ||
      !previousSchool ||
      !graduationYear
    ) {
      res.status(422).json({
        message: 'Pastikan NIK (16 digit), No. Kartu Keluarga (16 digit), NISN (10 digit), nama lengkap, TTL, jenis kelamin, agama, HP, alamat, asal sekolah, dan tahun lulus diisi dengan benar.',
      });
      return;
    }

    const nikConflict = db.prepare('SELECT id FROM student_data WHERE nik = ? AND registration_id != ?').get(nik, reg.id);
    if (nikConflict) {
      res.status(422).json({ message: 'NIK sudah terdaftar pada pendaftaran lain.' });
      return;
    }

    const nisnConflict = db.prepare('SELECT id FROM student_data WHERE nisn = ? AND registration_id != ?').get(nisn, reg.id);
    if (nisnConflict) {
      res.status(422).json({ message: 'NISN sudah terdaftar pada pendaftaran lain.' });
      return;
    }

    db.transaction(() => {
      const existing = db.prepare('SELECT id FROM student_data WHERE registration_id = ?').get(reg.id);
      if (existing) {
        db.prepare(`
          UPDATE student_data
          SET nik = ?, kk_number = ?, nisn = ?, full_name = ?, birth_place = ?, birth_date = ?, gender = ?,
              religion = ?, phone = ?, address = ?, postal_code = ?, previous_school = ?, graduation_year = ?,
              updated_at = datetime('now')
          WHERE registration_id = ?
        `).run(
          nik,
          kkNumber,
          nisn,
          fullName,
          birthPlace,
          birthDate,
          gender,
          religion,
          phone,
          address,
          postalCode,
          previousSchool,
          graduationYear,
          reg.id
        );
      } else {
        db.prepare(`
          INSERT INTO student_data
            (registration_id, nik, kk_number, nisn, full_name, birth_place, birth_date, gender, religion, phone, address, postal_code, previous_school, graduation_year)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          reg.id,
          nik,
          kkNumber,
          nisn,
          fullName,
          birthPlace,
          birthDate,
          gender,
          religion,
          phone,
          address,
          postalCode,
          previousSchool,
          graduationYear
        );
      }

      db.prepare("UPDATE registrations SET current_step = MAX(current_step, 2), updated_at = datetime('now') WHERE id = ?").run(
        reg.id
      );
    })();

    res.json({ message: 'Data diri siswa berhasil disimpan.' });
  });

  // Step 2: Parent / Guardian Data
  app.put('/api/applicant/registration/parent', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const reg = getEditableRegistration(req.user!.id);
    if (!reg) {
      res.status(404).json({ message: 'Data pendaftaran tidak ditemukan.' });
      return;
    }
    if (!['draft', 'revision'].includes(reg.status)) {
      res.status(403).json({ message: 'Formulir hanya dapat diubah saat berstatus Draft atau Revisi.' });
      return;
    }

    const fatherName = String(req.body.father_name || '').trim();
    const fatherNik = String(req.body.father_nik || '').trim();
    const motherName = String(req.body.mother_name || '').trim();
    const motherNik = String(req.body.mother_nik || '').trim();
    const parentAddress = String(req.body.parent_address || '').trim();

    if (
      !fatherName ||
      !/^\d{16}$/.test(fatherNik) ||
      !motherName ||
      !/^\d{16}$/.test(motherNik) ||
      !parentAddress
    ) {
      res.status(422).json({
        message: 'Nama ayah, NIK ayah (16 digit), nama ibu, NIK ibu (16 digit), dan alamat orang tua wajib diisi dengan benar.',
      });
      return;
    }

    const fatherOccupation = String(req.body.father_occupation || '').trim() || null;
    const fatherPhone = String(req.body.father_phone || '').trim() || null;
    const fatherIncome = String(req.body.father_income || '').trim() || null;
    const motherOccupation = String(req.body.mother_occupation || '').trim() || null;
    const motherPhone = String(req.body.mother_phone || '').trim() || null;
    const motherIncome = String(req.body.mother_income || '').trim() || null;
    const guardianName = String(req.body.guardian_name || '').trim() || null;
    const guardianRelation = String(req.body.guardian_relation || '').trim() || null;
    const guardianPhone = String(req.body.guardian_phone || '').trim() || null;

    db.transaction(() => {
      const existing = db.prepare('SELECT id FROM parent_data WHERE registration_id = ?').get(reg.id);
      if (existing) {
        db.prepare(`
          UPDATE parent_data
          SET father_name = ?, father_nik = ?, father_occupation = ?, father_phone = ?, father_income = ?,
              mother_name = ?, mother_nik = ?, mother_occupation = ?, mother_phone = ?, mother_income = ?,
              guardian_name = ?, guardian_relation = ?, guardian_phone = ?, parent_address = ?,
              updated_at = datetime('now')
          WHERE registration_id = ?
        `).run(
          fatherName,
          fatherNik,
          fatherOccupation,
          fatherPhone,
          fatherIncome,
          motherName,
          motherNik,
          motherOccupation,
          motherPhone,
          motherIncome,
          guardianName,
          guardianRelation,
          guardianPhone,
          parentAddress,
          reg.id
        );
      } else {
        db.prepare(`
          INSERT INTO parent_data
            (registration_id, father_name, father_nik, father_occupation, father_phone, father_income,
             mother_name, mother_nik, mother_occupation, mother_phone, mother_income,
             guardian_name, guardian_relation, guardian_phone, parent_address)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          reg.id,
          fatherName,
          fatherNik,
          fatherOccupation,
          fatherPhone,
          fatherIncome,
          motherName,
          motherNik,
          motherOccupation,
          motherPhone,
          motherIncome,
          guardianName,
          guardianRelation,
          guardianPhone,
          parentAddress
        );
      }
      db.prepare("UPDATE registrations SET current_step = MAX(current_step, 3), updated_at = datetime('now') WHERE id = ?").run(
        reg.id
      );
    })();

    res.json({ message: 'Data orang tua/wali berhasil disimpan.' });
  });

  // Step 3: Major Selection
  app.put('/api/applicant/registration/major', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const reg = getEditableRegistration(req.user!.id);
    if (!reg) {
      res.status(404).json({ message: 'Data pendaftaran tidak ditemukan.' });
      return;
    }
    if (!['draft', 'revision'].includes(reg.status)) {
      res.status(403).json({ message: 'Formulir hanya dapat diubah saat berstatus Draft atau Revisi.' });
      return;
    }

    const majorId = Number(req.body.major_id);
    const major = db.prepare('SELECT id FROM majors WHERE id = ? AND is_active = 1').get(majorId);
    if (!major) {
      res.status(422).json({ message: 'Jurusan yang dipilih tidak valid atau sedang tidak aktif.' });
      return;
    }

    db.prepare("UPDATE registrations SET major_id = ?, current_step = MAX(current_step, 4), updated_at = datetime('now') WHERE id = ?").run(
      majorId,
      reg.id
    );
    res.json({ message: 'Pilihan jurusan berhasil disimpan.' });
  });

  // Step 4: Upload Document to Private Storage
  app.post(
    '/api/applicant/registration/documents',
    requireAuth,
    requireRole('applicant'),
    docUpload.single('file'),
    (req: AuthenticatedRequest, res: Response) => {
      const reg = getEditableRegistration(req.user!.id);
      if (!reg) {
        res.status(404).json({ message: 'Data pendaftaran tidak ditemukan.' });
        return;
      }
      if (!['draft', 'revision'].includes(reg.status)) {
        res.status(403).json({ message: 'Unggah dokumen hanya diperbolehkan saat berstatus Draft atau Revisi.' });
        return;
      }

      const documentType = String(req.body.document_type || '');
      if (!['kk', 'akta_kelahiran', 'ijazah_skl', 'pas_foto'].includes(documentType)) {
        res.status(422).json({ message: 'Jenis dokumen tidak valid.' });
        return;
      }

      if (!req.file) {
        res.status(422).json({ message: 'Pilih berkas untuk diunggah (maksimal 3 MB).' });
        return;
      }

      const allowedMimes =
        documentType === 'pas_foto'
          ? ['image/jpeg', 'image/png']
          : ['application/pdf', 'image/jpeg', 'image/png'];

      const extMap: Record<string, string> = {
        'application/pdf': '.pdf',
        'image/jpeg': '.jpg',
        'image/png': '.png',
      };

      if (!allowedMimes.includes(req.file.mimetype) || !extMap[req.file.mimetype]) {
        res.status(422).json({
          message:
            documentType === 'pas_foto'
              ? 'Pas Foto harus berformat JPG atau PNG.'
              : 'Dokumen harus berformat PDF, JPG, atau PNG.',
        });
        return;
      }

      const regDirRel = `reg_${reg.id}`;
      const regDirAbs = path.resolve(PRIVATE_DOCS_DIR, regDirRel);
      if (!regDirAbs.startsWith(PRIVATE_DOCS_DIR + path.sep)) {
        res.status(500).json({ message: 'Direktori penyimpanan tidak valid.' });
        return;
      }
      if (!fs.existsSync(regDirAbs)) {
        fs.mkdirSync(regDirAbs, { recursive: true });
      }

      const safeFilename = `${documentType}_${crypto.randomUUID()}${extMap[req.file.mimetype]}`;
      const relPath = path.join(regDirRel, safeFilename);
      const absPath = path.resolve(PRIVATE_DOCS_DIR, relPath);
      if (!absPath.startsWith(PRIVATE_DOCS_DIR + path.sep)) {
        res.status(500).json({ message: 'Path berkas tidak valid.' });
        return;
      }

      fs.writeFileSync(absPath, req.file.buffer);

      const existingDoc = db
        .prepare('SELECT id, file_path FROM student_documents WHERE registration_id = ? AND document_type = ?')
        .get(reg.id, documentType) as { id: number; file_path: string } | undefined;

      db.transaction(() => {
        if (existingDoc) {
          db.prepare(`
            UPDATE student_documents
            SET file_path = ?, original_name = ?, mime_type = ?, file_size = ?,
                status = 'pending', admin_note = NULL, uploaded_at = datetime('now'), updated_at = datetime('now')
            WHERE id = ?
          `).run(relPath, req.file!.originalname, req.file!.mimetype, req.file!.size, existingDoc.id);
        } else {
          db.prepare(`
            INSERT INTO student_documents (registration_id, document_type, file_path, original_name, mime_type, file_size, status)
            VALUES (?, ?, ?, ?, ?, ?, 'pending')
          `).run(reg.id, documentType, relPath, req.file!.originalname, req.file!.mimetype, req.file!.size);
        }

        db.prepare("UPDATE registrations SET current_step = MAX(current_step, 5), updated_at = datetime('now') WHERE id = ?").run(
          reg.id
        );
      })();

      if (existingDoc) {
        const oldAbs = path.resolve(PRIVATE_DOCS_DIR, existingDoc.file_path);
        if (oldAbs.startsWith(PRIVATE_DOCS_DIR + path.sep) && oldAbs !== absPath && fs.existsSync(oldAbs)) {
          try {
            fs.unlinkSync(oldAbs);
          } catch {
            // ignore old file cleanup failure
          }
        }
      }

      const savedDoc = db
        .prepare('SELECT * FROM student_documents WHERE registration_id = ? AND document_type = ?')
        .get(reg.id, documentType);
      res.json({ message: 'Dokumen berhasil diunggah ke penyimpanan privat.', document: savedDoc });
    }
  );

  // Step 5: Final Submit
  app.post('/api/applicant/registration/submit', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const reg = getEditableRegistration(req.user!.id) as
      | { id: number; status: string; major_id: number | null; registration_code: string | null }
      | null;
    if (!reg) {
      res.status(404).json({ message: 'Data pendaftaran tidak ditemukan.' });
      return;
    }
    if (!['draft', 'revision'].includes(reg.status)) {
      res.status(403).json({ message: 'Pendaftaran sudah dikirim atau sedang diproses.' });
      return;
    }

    const studentData = db.prepare('SELECT id FROM student_data WHERE registration_id = ?').get(reg.id);
    const parentData = db.prepare('SELECT id FROM parent_data WHERE registration_id = ?').get(reg.id);
    const docs = db.prepare('SELECT document_type FROM student_documents WHERE registration_id = ?').all(reg.id) as Array<{
      document_type: string;
    }>;

    const uploadedTypes = new Set(docs.map((d) => d.document_type));
    const requiredTypes = ['kk', 'akta_kelahiran', 'ijazah_skl', 'pas_foto'];
    const missingTypes = requiredTypes.filter((t) => !uploadedTypes.has(t));

    if (!studentData || !parentData || !reg.major_id || missingTypes.length > 0) {
      res.status(422).json({
        message: 'Lengkapi seluruh data diri, data orang tua, pilihan jurusan, dan 4 dokumen wajib sebelum mengirim pendaftaran.',
      });
      return;
    }

    const regCode = reg.registration_code || `PPDB-${new Date().getFullYear()}-${String(reg.id).padStart(4, '0')}`;

    db.transaction(() => {
      db.prepare(`
        UPDATE registrations
        SET registration_code = ?, status = 'submitted', current_step = 5,
            submitted_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?
      `).run(regCode, reg.id);

      db.prepare(`
        INSERT INTO notifications (user_id, title, message, type, action_url)
        VALUES (?, ?, ?, 'registration', '/pendaftar/verifikasi')
      `).run(
        req.user!.id,
        'Pendaftaran Berhasil Dikirim',
        `Pendaftaran Anda dengan kode ${regCode} telah dikirim dan menunggu verifikasi panitia PPDB.`
      );
    })();

    res.json({ message: 'Pendaftaran berhasil dikirim untuk diverifikasi.', registration_code: regCode });
  });

  // Applicant: Payment overview
  app.get('/api/applicant/payment', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const activePeriod = getActivePeriod() as { id: number; registration_fee: number } | undefined;
    const mtCfg = getMidtransConfig();
    const midtransMeta = {
      configured: mtCfg.configured,
      isProduction: mtCfg.isProduction,
      clientKey: mtCfg.configured ? mtCfg.clientKey : null,
      snapJsUrl: mtCfg.snapJsUrl,
    };

    if (!activePeriod) {
      res.json({
        registration: null,
        payment: null,
        logs: [],
        allowSimulation: isSimulationAllowed(),
        midtrans: midtransMeta,
      });
      return;
    }

    const registration = db.prepare(`
      SELECT r.*, m.name as major_name
      FROM registrations r
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE r.user_id = ? AND r.ppdb_period_id = ?
    `).get(req.user!.id, activePeriod.id) as Record<string, unknown> | undefined;

    if (!registration) {
      res.json({
        registration: null,
        payment: null,
        logs: [],
        allowSimulation: isSimulationAllowed(),
        midtrans: midtransMeta,
      });
      return;
    }

    const payment = db.prepare('SELECT * FROM payments WHERE registration_id = ? ORDER BY id DESC LIMIT 1').get(
      registration.id
    ) as Record<string, unknown> | undefined;

    const logs = payment
      ? db.prepare('SELECT * FROM payment_logs WHERE payment_id = ? ORDER BY created_at DESC, id DESC').all(payment.id)
      : [];

    res.json({
      activePeriod,
      registration,
      payment: payment ?? null,
      logs,
      allowSimulation: isSimulationAllowed(),
      midtrans: midtransMeta,
    });
  });

  // Applicant: Create or reuse Midtrans Sandbox Snap transaction
  app.post(
    '/api/applicant/payment/midtrans/snap',
    requireAuth,
    requireRole('applicant'),
    async (req: AuthenticatedRequest, res: Response) => {
      const mtCfg = getMidtransConfig();
      if (!mtCfg.configured) {
        res.status(503).json({
          message:
            'Midtrans Sandbox belum dikonfigurasi. Tambahkan MIDTRANS_SERVER_KEY dan MIDTRANS_CLIENT_KEY pada Secrets.',
        });
        return;
      }

      const rawChannel = String(req.body.channel || 'ALL').toUpperCase();
      const allowedChannels: MidtransChannelPreference[] = ['ALL', 'BCA', 'BNI', 'BRI', 'MANDIRI', 'PERMATA', 'QRIS'];
      const channelPreference: MidtransChannelPreference = allowedChannels.includes(
        rawChannel as MidtransChannelPreference
      )
        ? (rawChannel as MidtransChannelPreference)
        : 'ALL';
      const forceNew = Boolean(req.body.force_new);

      const activePeriod = getActivePeriod() as { id: number; name: string; registration_fee: number } | undefined;
      if (!activePeriod) {
        res.status(404).json({ message: 'Periode PPDB aktif tidak ditemukan.' });
        return;
      }

      const reg = db
        .prepare('SELECT * FROM registrations WHERE user_id = ? AND ppdb_period_id = ?')
        .get(req.user!.id, activePeriod.id) as
        | { id: number; status: string; registration_code: string | null }
        | undefined;

      if (!reg || reg.status !== 'approved') {
        res.status(403).json({
          message: 'Pembayaran Midtrans hanya dapat diakses setelah pendaftaran disetujui (Approved).',
        });
        return;
      }

      const paidPayment = db
        .prepare("SELECT * FROM payments WHERE registration_id = ? AND status = 'paid' LIMIT 1")
        .get(reg.id);
      if (paidPayment) {
        res.json({ message: 'Pembayaran untuk pendaftaran ini sudah lunas.', payment: paidPayment });
        return;
      }

      if (!forceNew) {
        const existingPending = db
          .prepare(
            "SELECT * FROM payments WHERE registration_id = ? AND status = 'pending' AND payment_gateway = 'midtrans_sandbox' AND snap_token IS NOT NULL ORDER BY id DESC LIMIT 1"
          )
          .get(reg.id) as { id: number; expired_at: string; bank_code: string; snap_token: string } | undefined;

        if (
          existingPending &&
          Date.parse(existingPending.expired_at) > Date.now() &&
          (channelPreference === 'ALL' || existingPending.bank_code === channelPreference || existingPending.bank_code === 'MIDTRANS')
        ) {
          res.json({
            message: 'Melanjutkan transaksi Midtrans Sandbox yang masih aktif.',
            payment: existingPending,
          });
          return;
        }
      }

      const studentRow = db
        .prepare('SELECT full_name, phone FROM student_data WHERE registration_id = ?')
        .get(reg.id) as { full_name?: string; phone?: string } | undefined;

      const invoiceNumber = `INV-${new Date().getFullYear()}-${String(reg.id).padStart(4, '0')}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;

      try {
        const snap = await createMidtransSnapTransaction({
          orderId: invoiceNumber,
          grossAmount: Number(activePeriod.registration_fee || 0),
          customerName: studentRow?.full_name || req.user!.name,
          customerEmail: req.user!.email,
          customerPhone: studentRow?.phone || req.user!.phone,
          itemName: `Biaya PPDB ${activePeriod.name}`,
          channelPreference,
        });

        const bankLabel = channelPreference === 'ALL' ? 'MIDTRANS' : channelPreference;
        const placeholderRef = `MT-SNAP-${invoiceNumber}`;
        const expiredAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

        const createdPayment = db.transaction(() => {
          db.prepare(
            "UPDATE payments SET status = 'expired', updated_at = datetime('now') WHERE registration_id = ? AND status = 'pending'"
          ).run(reg.id);

          const ins = db
            .prepare(`
              INSERT INTO payments (
                registration_id, invoice_number, bank_code, va_number, amount, status,
                payment_gateway, snap_token, snap_redirect_url, midtrans_transaction_status, expired_at
              )
              VALUES (?, ?, ?, ?, ?, 'pending', 'midtrans_sandbox', ?, ?, 'pending', ?)
            `)
            .run(
              reg.id,
              invoiceNumber,
              bankLabel,
              placeholderRef,
              activePeriod.registration_fee,
              snap.token,
              snap.redirect_url,
              expiredAt
            );

          const paymentId = Number(ins.lastInsertRowid);
          db.prepare(`
            INSERT INTO payment_logs (payment_id, event_type, status, idempotency_key, payload, ip_address)
            VALUES (?, 'midtrans_snap_created', 'pending', ?, ?, ?)
          `).run(
            paymentId,
            `mt_snap_created_${invoiceNumber}`,
            JSON.stringify({
              order_id: invoiceNumber,
              channel_preference: channelPreference,
              amount: activePeriod.registration_fee,
              sandbox: !mtCfg.isProduction,
            }),
            req.ip
          );

          return db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
        })();

        res.status(201).json({
          message: 'Transaksi Midtrans Sandbox siap dibayar.',
          payment: createdPayment,
        });
      } catch (err) {
        res.status(502).json({
          message: err instanceof Error ? err.message : 'Gagal menghubungi Midtrans Sandbox API.',
        });
      }
    }
  );

  // Applicant: Sync payment status directly with Midtrans Core Status API
  app.post(
    '/api/applicant/payment/midtrans/sync',
    requireAuth,
    requireRole('applicant'),
    async (req: AuthenticatedRequest, res: Response) => {
      const mtCfg = getMidtransConfig();
      if (!mtCfg.configured) {
        res.status(503).json({ message: 'Midtrans belum dikonfigurasi di server.' });
        return;
      }

      const paymentId = Number(req.body.payment_id);
      const payment = db
        .prepare(`
          SELECT p.*, r.user_id
          FROM payments p
          JOIN registrations r ON r.id = p.registration_id
          WHERE p.id = ? AND r.user_id = ?
        `)
        .get(paymentId, req.user!.id) as PaymentRowForSync | undefined;

      if (!payment) {
        res.status(404).json({ message: 'Data transaksi pembayaran tidak ditemukan.' });
        return;
      }

      try {
        const mtStatus = await getMidtransTransactionStatus(payment.invoice_number);
        const { mappedStatus, receipt } = applyMidtransStatusUpdate(
          payment,
          mtStatus,
          'midtrans_status_sync',
          req.ip
        );
        const updatedPayment = db.prepare('SELECT * FROM payments WHERE id = ?').get(payment.id);
        const statusMsg =
          mappedStatus === 'paid'
            ? 'Pembayaran Midtrans terkonfirmasi lunas. Bukti Pendaftaran telah diterbitkan.'
            : mappedStatus === 'expired'
            ? 'Transaksi Midtrans telah kedaluwarsa. Silakan buat transaksi baru.'
            : mappedStatus === 'failed'
            ? 'Transaksi Midtrans dibatalkan atau gagal.'
            : 'Pembayaran masih menunggu penyelesaian di Midtrans.';

        res.json({
          message: statusMsg,
          payment: updatedPayment,
          receipt,
        });
      } catch (err) {
        res.status(502).json({
          message:
            err instanceof Error
              ? err.message
              : 'Belum ada status pembayaran dari Midtrans. Selesaikan pilihan metode pembayaran pada jendela Midtrans terlebih dahulu.',
        });
      }
    }
  );

  // Applicant: Create or reuse Virtual Account (only after registration approved)
  app.post('/api/applicant/payment/va', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const bankCode = String(req.body.bank_code || '').toUpperCase();
    if (!['BRI', 'BNI', 'MANDIRI', 'BCA'].includes(bankCode)) {
      res.status(422).json({ message: 'Pilih bank Virtual Account yang valid (BRI, BNI, MANDIRI, atau BCA).' });
      return;
    }

    const activePeriod = getActivePeriod() as { id: number; registration_fee: number } | undefined;
    if (!activePeriod) {
      res.status(404).json({ message: 'Periode PPDB aktif tidak ditemukan.' });
      return;
    }

    const reg = db.prepare('SELECT * FROM registrations WHERE user_id = ? AND ppdb_period_id = ?').get(
      req.user!.id,
      activePeriod.id
    ) as { id: number; status: string; registration_code: string | null } | undefined;

    if (!reg || reg.status !== 'approved') {
      res.status(403).json({ message: 'Virtual Account hanya dapat dibuat setelah pendaftaran disetujui (Approved).' });
      return;
    }

    const paidPayment = db.prepare("SELECT * FROM payments WHERE registration_id = ? AND status = 'paid' LIMIT 1").get(
      reg.id
    );
    if (paidPayment) {
      res.json({ message: 'Pembayaran untuk pendaftaran ini sudah lunas.', payment: paidPayment });
      return;
    }

    const existingPending = db
      .prepare("SELECT * FROM payments WHERE registration_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1")
      .get(reg.id) as { id: number; expired_at: string } | undefined;

    if (existingPending && Date.parse(existingPending.expired_at) > Date.now()) {
      res.json({ message: 'Menggunakan Virtual Account aktif yang sudah dibuat sebelumnya.', payment: existingPending });
      return;
    }

    const createdPayment = db.transaction(() => {
      db.prepare("UPDATE payments SET status = 'expired', updated_at = datetime('now') WHERE registration_id = ? AND status = 'pending'").run(
        reg.id
      );

      const bankPrefixMap: Record<string, string> = { BRI: '88081', BNI: '88082', MANDIRI: '88083', BCA: '88084' };
      const randomTail = String(Math.floor(10000000 + Math.random() * 89999999));
      const vaNumber = `${bankPrefixMap[bankCode]}${String(reg.id).padStart(4, '0')}${randomTail.slice(0, 5)}`;
      const invoiceNumber = `INV-${new Date().getFullYear()}-${String(reg.id).padStart(4, '0')}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;
      const expiredAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const ins = db.prepare(`
        INSERT INTO payments (registration_id, invoice_number, bank_code, va_number, amount, status, expired_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?)
      `).run(reg.id, invoiceNumber, bankCode, vaNumber, activePeriod.registration_fee, expiredAt);

      const paymentId = Number(ins.lastInsertRowid);
      db.prepare(`
        INSERT INTO payment_logs (payment_id, event_type, status, idempotency_key, payload, ip_address)
        VALUES (?, 'va_created', 'pending', ?, ?, ?)
      `).run(
        paymentId,
        `va_created_${invoiceNumber}`,
        JSON.stringify({ bank_code: bankCode, va_number: vaNumber, amount: activePeriod.registration_fee }),
        req.ip
      );

      return db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    })();

    res.status(201).json({ message: 'Nomor Virtual Account berhasil dibuat.', payment: createdPayment });
  });

  // Applicant: Simulate VA payment (non-production simulation mode only)
  app.post('/api/applicant/payment/simulate', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    if (!isSimulationAllowed()) {
      res.status(403).json({ message: 'Simulasi pembayaran dinonaktifkan pada mode produksi.' });
      return;
    }

    const paymentId = Number(req.body.payment_id);
    const payment = db.prepare(`
      SELECT p.*, r.user_id, r.status as reg_status
      FROM payments p
      JOIN registrations r ON r.id = p.registration_id
      WHERE p.id = ? AND r.user_id = ?
    `).get(paymentId, req.user!.id) as
      | { id: number; registration_id: number; invoice_number: string; va_number: string; amount: number; status: string; user_id: number }
      | undefined;

    if (!payment) {
      res.status(404).json({ message: 'Tagihan Virtual Account tidak ditemukan.' });
      return;
    }

    if (payment.status === 'paid') {
      const receipt = issueReceiptIfMissing(payment.registration_id, payment.id);
      res.json({ message: 'Pembayaran sudah tercatat lunas.', receipt });
      return;
    }

    if (payment.status !== 'pending') {
      res.status(422).json({ message: 'Tagihan Virtual Account ini sudah kedaluwarsa atau tidak aktif.' });
      return;
    }

    const result = db.transaction(() => {
      const extRef = `SIM-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
      const idempKey = `sim_paid_${payment.id}_${payment.invoice_number}`;

      db.prepare(`
        UPDATE payments
        SET status = 'paid', external_reference = ?, paid_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ? AND status = 'pending'
      `).run(extRef, payment.id);

      db.prepare(`
        INSERT OR IGNORE INTO payment_logs (payment_id, event_type, status, idempotency_key, payload, ip_address)
        VALUES (?, 'simulation_paid', 'paid', ?, ?, ?)
      `).run(payment.id, idempKey, JSON.stringify({ va_number: payment.va_number, external_reference: extRef }), req.ip);

      const receipt = issueReceiptIfMissing(payment.registration_id, payment.id);

      db.prepare(`
        INSERT INTO notifications (user_id, title, message, type, action_url)
        VALUES (?, ?, ?, 'payment', '/pendaftar/bukti')
      `).run(
        payment.user_id,
        'Pembayaran Lunas & Bukti Terbit',
        `Pembayaran VA ${payment.va_number} telah diterima. Kartu Bukti Pendaftaran kini tersedia untuk diunduh.`
      );

      return receipt;
    })();

    res.json({ message: 'Simulasi pembayaran berhasil. Bukti Pendaftaran telah diterbitkan.', receipt: result });
  });

  // Payment Webhook (HMAC-SHA256 raw-body verification + idempotency key)
  app.post('/api/webhooks/payment', (req, res) => {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

    if (!secret) {
      res.status(503).json({ message: 'PAYMENT_WEBHOOK_SECRET belum dikonfigurasi pada server.' });
      return;
    }

    const signature = String(req.headers['x-webhook-signature'] || '').trim();
    const expectedSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      res.status(401).json({ message: 'Signature webhook tidak valid.' });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      res.status(400).json({ message: 'Payload JSON webhook tidak valid.' });
      return;
    }

    const vaNumber = String(payload.va_number || '').trim();
    const invoiceNumber = String(payload.invoice_number || '').trim();
    const status = String(payload.status || 'paid').toLowerCase();
    const amount = Number(payload.amount || 0);
    const idempotencyKey = String(payload.idempotency_key || '').trim();
    const externalReference = String(payload.external_reference || `WH-${Date.now()}`).trim();

    if (!idempotencyKey || (!vaNumber && !invoiceNumber)) {
      res.status(422).json({ message: 'idempotency_key serta va_number atau invoice_number wajib disertakan.' });
      return;
    }

    const existingLog = db.prepare('SELECT id FROM payment_logs WHERE idempotency_key = ?').get(idempotencyKey);
    if (existingLog) {
      res.json({ message: 'Webhook duplikat diabaikan (idempotent).' });
      return;
    }

    const payment = db
      .prepare(
        `SELECT p.*, r.user_id FROM payments p JOIN registrations r ON r.id = p.registration_id
         WHERE p.va_number = ? OR p.invoice_number = ? LIMIT 1`
      )
      .get(vaNumber, invoiceNumber) as
      | { id: number; registration_id: number; amount: number; status: string; user_id: number }
      | undefined;

    if (!payment) {
      res.status(404).json({ message: 'Tagihan tidak ditemukan.' });
      return;
    }

    if (amount < payment.amount) {
      res.status(422).json({ message: 'Nominal pembayaran kurang dari tagihan.' });
      return;
    }

    db.transaction(() => {
      db.prepare(`
        INSERT INTO payment_logs (payment_id, event_type, status, idempotency_key, payload, ip_address)
        VALUES (?, 'webhook_callback', ?, ?, ?, ?)
      `).run(payment.id, status, idempotencyKey, rawBody.toString('utf8'), req.ip);

      if (status === 'paid' && payment.status !== 'paid') {
        db.prepare(`
          UPDATE payments
          SET status = 'paid', external_reference = ?, paid_at = datetime('now'), updated_at = datetime('now')
          WHERE id = ?
        `).run(externalReference, payment.id);

        issueReceiptIfMissing(payment.registration_id, payment.id);

        db.prepare(`
          INSERT INTO notifications (user_id, title, message, type, action_url)
          VALUES (?, ?, ?, 'payment', '/pendaftar/bukti')
        `).run(
          payment.user_id,
          'Pembayaran Virtual Account Diterima',
          'Pembayaran pendaftaran Anda telah terkonfirmasi lunas. Kartu Bukti Pendaftaran siap diunduh.'
        );
      }
    })();

    res.json({ message: 'Webhook pembayaran berhasil diproses.' });
  });

  // Midtrans Payment Notification Webhook (SHA-512 signature_key verification + idempotency)
  app.post('/api/webhooks/midtrans', (req, res) => {
    const mtCfg = getMidtransConfig();
    if (!mtCfg.configured) {
      res.status(503).json({ message: 'MIDTRANS_SERVER_KEY belum dikonfigurasi pada server.' });
      return;
    }

    const payload = (req.body || {}) as MidtransTransactionStatusResponse;
    const orderId = String(payload.order_id || '').trim();
    const statusCode = String(payload.status_code || '').trim();
    const grossAmount = String(payload.gross_amount || '').trim();
    const signatureKey = String(payload.signature_key || '').trim();

    if (!orderId || !statusCode || !grossAmount || !signatureKey) {
      res.status(400).json({ message: 'Payload notifikasi Midtrans tidak lengkap.' });
      return;
    }

    if (!verifyMidtransSignature({ orderId, statusCode, grossAmount, signatureKey })) {
      res.status(401).json({ message: 'Signature webhook Midtrans tidak valid.' });
      return;
    }

    const payment = db
      .prepare(
        `SELECT p.*, r.user_id
         FROM payments p
         JOIN registrations r ON r.id = p.registration_id
         WHERE p.invoice_number = ?
         LIMIT 1`
      )
      .get(orderId) as PaymentRowForSync | undefined;

    if (!payment) {
      res.status(404).json({ message: 'Invoice pembayaran tidak ditemukan.' });
      return;
    }

    try {
      applyMidtransStatusUpdate(payment, payload, 'midtrans_webhook', req.ip);
      res.json({ message: 'Notifikasi Midtrans berhasil diproses.' });
    } catch (err) {
      res.status(422).json({
        message: err instanceof Error ? err.message : 'Gagal memproses notifikasi Midtrans.',
      });
    }
  });

  // Applicant: Receipt (Strictly gated by approved registration + paid payment)
  app.get('/api/applicant/receipt', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const activePeriod = getActivePeriod() as { id: number; name: string; academic_year: string } | undefined;
    if (!activePeriod) {
      res.status(404).json({ message: 'Periode PPDB aktif tidak ditemukan.' });
      return;
    }

    const reg = db.prepare(`
      SELECT r.*, m.code as major_code, m.name as major_name
      FROM registrations r
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE r.user_id = ? AND r.ppdb_period_id = ?
    `).get(req.user!.id, activePeriod.id) as Record<string, unknown> | undefined;

    if (!reg || reg.status !== 'approved') {
      res.status(403).json({ message: 'Bukti Pendaftaran hanya tersedia setelah pendaftaran disetujui.' });
      return;
    }

    const payment = db.prepare("SELECT * FROM payments WHERE registration_id = ? AND status = 'paid' LIMIT 1").get(
      reg.id
    ) as { id: number; amount: number; paid_at: string; bank_code: string; invoice_number: string } | undefined;

    if (!payment) {
      res.status(403).json({ message: 'Bukti Pendaftaran baru diterbitkan setelah pembayaran lunas.' });
      return;
    }

    const receipt = issueReceiptIfMissing(Number(reg.id), payment.id);
    const studentData = db.prepare('SELECT * FROM student_data WHERE registration_id = ?').get(reg.id) ?? null;
    const pasFoto = db
      .prepare("SELECT id, mime_type FROM student_documents WHERE registration_id = ? AND document_type = 'pas_foto'")
      .get(reg.id) ?? null;

    res.json({
      activePeriod,
      registration: reg,
      studentData,
      payment,
      receipt,
      pasFoto,
    });
  });

  // Applicant: Exam Info
  app.get('/api/applicant/exam', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const activePeriod = getActivePeriod() as { id: number } | undefined;
    if (!activePeriod) {
      res.json({ hasReceipt: false, registration: null, exam: null });
      return;
    }

    const reg = db.prepare('SELECT * FROM registrations WHERE user_id = ? AND ppdb_period_id = ?').get(
      req.user!.id,
      activePeriod.id
    ) as { id: number; registration_code: string | null; status: string } | undefined;

    if (!reg) {
      res.json({ hasReceipt: false, registration: null, exam: null });
      return;
    }

    const receipt = db.prepare('SELECT id, receipt_number FROM registration_receipts WHERE registration_id = ?').get(reg.id);
    const exam = db.prepare(`
      SELECT ep.*, es.title, es.exam_date, es.start_time, es.end_time, es.location, es.notes as schedule_notes
      FROM exam_participants ep
      JOIN exam_schedules es ON es.id = ep.exam_schedule_id
      WHERE ep.registration_id = ?
    `).get(reg.id) ?? null;

    res.json({
      hasReceipt: Boolean(receipt),
      receipt: receipt ?? null,
      registration: reg,
      exam,
    });
  });

  // Applicant: Notifications
  app.get('/api/applicant/notifications', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100')
      .all(req.user!.id);
    res.json({ notifications });
  });

  app.post('/api/applicant/notifications/:id/read', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    db.prepare("UPDATE notifications SET read_at = COALESCE(read_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(
      Number(req.params.id),
      req.user!.id
    );
    res.json({ message: 'Notifikasi ditandai sudah dibaca.' });
  });

  app.post('/api/applicant/notifications/read-all', requireAuth, requireRole('applicant'), (req: AuthenticatedRequest, res: Response) => {
    db.prepare("UPDATE notifications SET read_at = COALESCE(read_at, datetime('now')), updated_at = datetime('now') WHERE user_id = ?").run(
      req.user!.id
    );
    res.json({ message: 'Semua notifikasi ditandai sudah dibaca.' });
  });

  // ==================== ADMIN PORTAL ROUTES ====================

  app.get('/api/admin/dashboard', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res: Response) => {
    const activePeriod = getActivePeriod() as { id: number; name: string; academic_year: string; registration_fee: number } | undefined;

    const statusCounts = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as draft,
        SUM(CASE WHEN status IN ('submitted', 'under_review') THEN 1 ELSE 0 END) as pending_review,
        SUM(CASE WHEN status = 'revision' THEN 1 ELSE 0 END) as revision,
        SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved,
        SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected
      FROM registrations
    `).get() as Record<string, number | null>;

    const payStats = db.prepare(`
      SELECT
        COUNT(CASE WHEN status = 'paid' THEN 1 END) as paid_count,
        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) as paid_amount,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count
      FROM payments
    `).get() as { paid_count: number; paid_amount: number; pending_count: number };

    const receiptCount = (db.prepare('SELECT COUNT(*) as c FROM registration_receipts').get() as { c: number }).c;
    const examScheduledCount = (
      db.prepare("SELECT COUNT(*) as c FROM exam_participants WHERE status IN ('scheduled', 'completed')").get() as { c: number }
    ).c;

    const majorBreakdown = db.prepare(`
      SELECT m.id, m.code, m.name, m.quota,
             COUNT(r.id) as total_applicants,
             SUM(CASE WHEN r.status = 'approved' THEN 1 ELSE 0 END) as approved_applicants
      FROM majors m
      LEFT JOIN registrations r ON r.major_id = m.id
      GROUP BY m.id
      ORDER BY m.id ASC
    `).all();

    const monthlyTrend = db.prepare(`
      SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as total
      FROM registrations
      GROUP BY strftime('%Y-%m', created_at)
      ORDER BY month ASC
      LIMIT 12
    `).all();

    const recentRegistrations = db.prepare(`
      SELECT r.id, r.registration_code, r.status, r.submitted_at, r.created_at,
             COALESCE(sd.full_name, u.name) as student_name,
             m.name as major_name
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      ORDER BY r.updated_at DESC, r.id DESC
      LIMIT 8
    `).all();

    res.json({
      activePeriod: activePeriod ?? null,
      stats: {
        total: statusCounts?.total || 0,
        draft: statusCounts?.draft || 0,
        pending_review: statusCounts?.pending_review || 0,
        revision: statusCounts?.revision || 0,
        approved: statusCounts?.approved || 0,
        rejected: statusCounts?.rejected || 0,
        paid_count: payStats?.paid_count || 0,
        paid_amount: payStats?.paid_amount || 0,
        pending_payment_count: payStats?.pending_count || 0,
        receipt_count: receiptCount,
        exam_scheduled_count: examScheduledCount,
      },
      majorBreakdown,
      monthlyTrend,
      recentRegistrations,
    });
  });

  app.get('/api/admin/registrations', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const status = String(req.query.status || '').trim();
    const majorId = req.query.major_id ? Number(req.query.major_id) : null;
    const periodId = req.query.period_id ? Number(req.query.period_id) : null;
    const search = String(req.query.search || '').trim();

    const conditions: string[] = ['1=1'];
    const params: unknown[] = [];

    if (status) {
      if (status === 'queue') {
        conditions.push("r.status IN ('submitted', 'under_review', 'revision')");
      } else {
        conditions.push('r.status = ?');
        params.push(status);
      }
    }
    if (majorId) {
      conditions.push('r.major_id = ?');
      params.push(majorId);
    }
    if (periodId) {
      conditions.push('r.ppdb_period_id = ?');
      params.push(periodId);
    }
    if (search) {
      conditions.push('(r.registration_code LIKE ? OR COALESCE(sd.full_name, u.name) LIKE ? OR sd.nisn LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const registrations = db.prepare(`
      SELECT r.*, u.email, u.phone as user_phone,
             COALESCE(sd.full_name, u.name) as student_name,
             sd.nisn, sd.previous_school,
             m.code as major_code, m.name as major_name,
             p.name as period_name,
             (SELECT status FROM payments pay WHERE pay.registration_id = r.id ORDER BY pay.id DESC LIMIT 1) as payment_status,
             (SELECT receipt_number FROM registration_receipts rec WHERE rec.registration_id = r.id LIMIT 1) as receipt_number
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      JOIN ppdb_periods p ON p.id = r.ppdb_period_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY r.updated_at DESC, r.id DESC
    `).all(...params);

    const majors = db.prepare('SELECT * FROM majors ORDER BY name ASC').all();
    const periods = db.prepare('SELECT * FROM ppdb_periods ORDER BY is_active DESC, id DESC').all();

    res.json({ registrations, majors, periods });
  });

  app.get('/api/admin/registrations/export', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const status = String(req.query.status || '').trim();
    const majorId = req.query.major_id ? Number(req.query.major_id) : null;
    const periodId = req.query.period_id ? Number(req.query.period_id) : null;
    const search = String(req.query.search || '').trim();

    const conditions: string[] = ['1=1'];
    const params: unknown[] = [];

    if (status) {
      if (status === 'queue') {
        conditions.push("r.status IN ('submitted', 'under_review', 'revision')");
      } else {
        conditions.push('r.status = ?');
        params.push(status);
      }
    }
    if (majorId) {
      conditions.push('r.major_id = ?');
      params.push(majorId);
    }
    if (periodId) {
      conditions.push('r.ppdb_period_id = ?');
      params.push(periodId);
    }
    if (search) {
      conditions.push('(r.registration_code LIKE ? OR COALESCE(sd.full_name, u.name) LIKE ? OR sd.nisn LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const rows = db.prepare(`
      SELECT r.registration_code, r.status, r.created_at,
             u.email, u.phone as user_phone,
             COALESCE(sd.full_name, u.name) as student_name,
             sd.nik, sd.kk_number, sd.nisn, sd.birth_place, sd.birth_date, sd.gender, sd.religion,
             sd.phone as student_phone, sd.address, sd.postal_code, sd.previous_school, sd.graduation_year,
             pd.father_name, pd.father_nik, pd.father_phone, pd.mother_name, pd.mother_nik, pd.mother_phone,
             m.code as major_code, m.name as major_name,
             p.name as period_name, p.academic_year,
             COALESCE((SELECT status FROM payments pay WHERE pay.registration_id = r.id ORDER BY pay.id DESC LIMIT 1), 'unpaid') as payment_status,
             COALESCE((SELECT receipt_number FROM registration_receipts rec WHERE rec.registration_id = r.id LIMIT 1), '-') as receipt_number
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      JOIN ppdb_periods p ON p.id = r.ppdb_period_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN parent_data pd ON pd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY r.id ASC
    `).all(...params) as Array<Record<string, unknown>>;

    const sheetRows: Array<Array<string>> = [
      [
        'Kode Pendaftaran',
        'Nama Lengkap',
        'Email',
        'No. HP',
        'NIK',
        'No. KK',
        'NISN',
        'Tempat Lahir',
        'Tanggal Lahir',
        'Jenis Kelamin',
        'Agama',
        'Alamat',
        'Kode Pos',
        'Asal Sekolah',
        'Tahun Lulus',
        'Nama Ayah',
        'NIK Ayah',
        'No. HP Ayah',
        'Nama Ibu',
        'NIK Ibu',
        'No. HP Ibu',
        'Jurusan',
        'Gelombang / Periode',
        'Status Pendaftaran',
        'Status Pembayaran',
        'No. Bukti Pendaftaran',
        'Tanggal Daftar',
      ],
    ];

    for (const r of rows) {
      const genderLabel = r.gender === 'L' ? 'Laki-laki' : r.gender === 'P' ? 'Perempuan' : '-';
      sheetRows.push([
        safeSpreadsheetCell(r.registration_code || 'DRAFT'),
        safeSpreadsheetCell(r.student_name || '-'),
        safeSpreadsheetCell(r.email || '-'),
        safeSpreadsheetCell(r.student_phone || r.user_phone || '-'),
        safeSpreadsheetCell(r.nik || '-'),
        safeSpreadsheetCell(r.kk_number || '-'),
        safeSpreadsheetCell(r.nisn || '-'),
        safeSpreadsheetCell(r.birth_place || '-'),
        safeSpreadsheetCell(r.birth_date || '-'),
        genderLabel,
        safeSpreadsheetCell(r.religion || '-'),
        safeSpreadsheetCell(r.address || '-'),
        safeSpreadsheetCell(r.postal_code || '-'),
        safeSpreadsheetCell(r.previous_school || '-'),
        safeSpreadsheetCell(r.graduation_year || '-'),
        safeSpreadsheetCell(r.father_name || '-'),
        safeSpreadsheetCell(r.father_nik || '-'),
        safeSpreadsheetCell(r.father_phone || '-'),
        safeSpreadsheetCell(r.mother_name || '-'),
        safeSpreadsheetCell(r.mother_nik || '-'),
        safeSpreadsheetCell(r.mother_phone || '-'),
        safeSpreadsheetCell(r.major_name || '-'),
        safeSpreadsheetCell(`${r.period_name || '-'} (${r.academic_year || '-'})`),
        safeSpreadsheetCell(r.status || '-'),
        safeSpreadsheetCell(r.payment_status || 'unpaid'),
        safeSpreadsheetCell(r.receipt_number || '-'),
        safeSpreadsheetCell(r.created_at || '-'),
      ]);
    }

    const ws = XLSX.utils.aoa_to_sheet(sheetRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Data Pendaftar');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="data-pendaftar-ppdb.xlsx"');
    res.send(buf);
  });

  app.get('/api/admin/registrations/:id', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const regId = Number(req.params.id);
    const registration = db.prepare(`
      SELECT r.*, u.name as user_name, u.email, u.phone as user_phone,
             m.code as major_code, m.name as major_name,
             p.name as period_name, p.academic_year, p.registration_fee
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      JOIN ppdb_periods p ON p.id = r.ppdb_period_id
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE r.id = ?
    `).get(regId);

    if (!registration) {
      res.status(404).json({ message: 'Data pendaftar tidak ditemukan.' });
      return;
    }

    const studentData = db.prepare('SELECT * FROM student_data WHERE registration_id = ?').get(regId) ?? null;
    const parentData = db.prepare('SELECT * FROM parent_data WHERE registration_id = ?').get(regId) ?? null;
    const documents = db.prepare('SELECT * FROM student_documents WHERE registration_id = ? ORDER BY id ASC').all(regId);
    const verifications = db.prepare(`
      SELECT v.*, u.name as verifier_name
      FROM verifications v
      LEFT JOIN users u ON u.id = v.verified_by
      WHERE v.registration_id = ?
      ORDER BY v.verified_at DESC, v.id DESC
    `).all(regId);
    const payments = db.prepare('SELECT * FROM payments WHERE registration_id = ? ORDER BY id DESC').all(regId);
    const receipt = db.prepare('SELECT * FROM registration_receipts WHERE registration_id = ?').get(regId) ?? null;
    const examParticipant =
      db.prepare(`
        SELECT ep.*, es.title as schedule_title, es.exam_date, es.start_time, es.end_time, es.location
        FROM exam_participants ep
        JOIN exam_schedules es ON es.id = ep.exam_schedule_id
        WHERE ep.registration_id = ?
      `).get(regId) ?? null;

    res.json({
      registration,
      studentData,
      parentData,
      documents,
      verifications,
      payments,
      receipt,
      examParticipant,
    });
  });

  app.delete('/api/admin/registrations/:id/account', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const regId = Number(req.params.id);
    if (!regId) {
      res.status(404).json({ message: 'Data pendaftar tidak ditemukan.' });
      return;
    }

    const target = db.prepare(`
      SELECT r.id as registration_id, r.user_id, u.name, u.email, u.role
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      WHERE r.id = ?
    `).get(regId) as
      | { registration_id: number; user_id: number; name: string; email: string; role: string }
      | undefined;

    if (!target) {
      res.status(404).json({ message: 'Data pendaftar tidak ditemukan.' });
      return;
    }

    if (target.role !== 'applicant') {
      res.status(403).json({ message: 'Hanya akun calon siswa yang dapat dihapus melalui menu ini.' });
      return;
    }

    const userRegs = db.prepare('SELECT id FROM registrations WHERE user_id = ?').all(target.user_id) as Array<{ id: number }>;
    const regIds = userRegs.map((r) => r.id);

    const docFiles: string[] = [];
    if (regIds.length > 0) {
      const placeholders = regIds.map(() => '?').join(',');
      const docs = db
        .prepare(`SELECT file_path FROM student_documents WHERE registration_id IN (${placeholders})`)
        .all(...regIds) as Array<{ file_path: string }>;
      for (const d of docs) {
        if (d.file_path) docFiles.push(d.file_path);
      }
    }

    const profile = db
      .prepare('SELECT avatar_path FROM student_profiles WHERE user_id = ?')
      .get(target.user_id) as { avatar_path: string | null } | undefined;

    db.transaction(() => {
      if (regIds.length > 0) {
        const placeholders = regIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM registration_receipts WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(
          `DELETE FROM payment_logs WHERE payment_id IN (SELECT id FROM payments WHERE registration_id IN (${placeholders}))`
        ).run(...regIds);
        db.prepare(`DELETE FROM payments WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(`DELETE FROM exam_participants WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(
          `DELETE FROM selection_result_logs WHERE selection_result_id IN (SELECT id FROM selection_results WHERE registration_id IN (${placeholders}))`
        ).run(...regIds);
        db.prepare(`DELETE FROM selection_results WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(`DELETE FROM verifications WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(`DELETE FROM student_documents WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(`DELETE FROM parent_data WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(`DELETE FROM student_data WHERE registration_id IN (${placeholders})`).run(...regIds);
        db.prepare(`DELETE FROM registrations WHERE user_id = ?`).run(target.user_id);
      }
      db.prepare('DELETE FROM notifications WHERE user_id = ?').run(target.user_id);
      db.prepare('DELETE FROM student_profiles WHERE user_id = ?').run(target.user_id);
      db.prepare("DELETE FROM users WHERE id = ? AND role = 'applicant'").run(target.user_id);
    })();

    for (const relPath of docFiles) {
      const resolved = path.resolve(PRIVATE_DOCS_DIR, relPath);
      if (resolved.startsWith(PRIVATE_DOCS_DIR + path.sep) && fs.existsSync(resolved)) {
        try {
          fs.unlinkSync(resolved);
        } catch {
          // ignore file unlink error after DB commit
        }
      }
    }

    if (profile?.avatar_path) {
      const resolvedAvatar = path.resolve(PRIVATE_AVATARS_DIR, profile.avatar_path);
      if (resolvedAvatar.startsWith(PRIVATE_AVATARS_DIR + path.sep) && fs.existsSync(resolvedAvatar)) {
        try {
          fs.unlinkSync(resolvedAvatar);
        } catch {
          // ignore avatar unlink error after DB commit
        }
      }
    }

    res.json({ message: `Akun calon siswa ${target.name} (${target.email}) dan seluruh data pendaftarannya berhasil dihapus.` });
  });

  app.post('/api/admin/registrations/:id/reset', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const regId = Number(req.params.id);
    if (!Number.isInteger(regId) || regId <= 0) {
      res.status(404).json({ message: 'Data pendaftar tidak ditemukan.' });
      return;
    }

    const target = db.prepare(`
      SELECT r.id as registration_id, r.user_id, u.name, u.email, u.role
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      WHERE r.id = ?
    `).get(regId) as
      | { registration_id: number; user_id: number; name: string; email: string; role: string }
      | undefined;

    if (!target) {
      res.status(404).json({ message: 'Data pendaftar tidak ditemukan.' });
      return;
    }

    if (target.role !== 'applicant') {
      res.status(403).json({ message: 'Hanya data calon siswa yang dapat direset.' });
      return;
    }

    const docs = db
      .prepare('SELECT file_path FROM student_documents WHERE registration_id = ?')
      .all(target.registration_id) as Array<{ file_path: string }>;
    const docFiles = docs.map((d) => d.file_path).filter(Boolean);

    db.transaction(() => {
      db.prepare('DELETE FROM registration_receipts WHERE registration_id = ?').run(target.registration_id);
      db.prepare(
        'DELETE FROM payment_logs WHERE payment_id IN (SELECT id FROM payments WHERE registration_id = ?)'
      ).run(target.registration_id);
      db.prepare('DELETE FROM payments WHERE registration_id = ?').run(target.registration_id);
      db.prepare('DELETE FROM exam_participants WHERE registration_id = ?').run(target.registration_id);
      db.prepare(
        'DELETE FROM selection_result_logs WHERE selection_result_id IN (SELECT id FROM selection_results WHERE registration_id = ?)'
      ).run(target.registration_id);
      db.prepare('DELETE FROM selection_results WHERE registration_id = ?').run(target.registration_id);
      db.prepare('DELETE FROM verifications WHERE registration_id = ?').run(target.registration_id);
      db.prepare('DELETE FROM student_documents WHERE registration_id = ?').run(target.registration_id);
      db.prepare('DELETE FROM parent_data WHERE registration_id = ?').run(target.registration_id);
      db.prepare('DELETE FROM student_data WHERE registration_id = ?').run(target.registration_id);
      db.prepare(`
        UPDATE registrations
        SET major_id = NULL,
            registration_code = NULL,
            status = 'draft',
            current_step = 1,
            submitted_at = NULL,
            approved_at = NULL,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(target.registration_id);
      db.prepare(`
        UPDATE student_profiles
        SET address_summary = NULL,
            updated_at = datetime('now')
        WHERE user_id = ?
      `).run(target.user_id);
      db.prepare('DELETE FROM notifications WHERE user_id = ?').run(target.user_id);
      db.prepare(`
        INSERT INTO notifications (user_id, title, message, type, action_url)
        VALUES (?, ?, ?, 'registration', '/pendaftar/formulir')
      `).run(
        target.user_id,
        'Data Pendaftaran Direset Admin',
        'Panitia PPDB mereset data formulir pendaftaran Anda ke kondisi awal (Draft). Silakan lengkapi kembali data pendaftaran Anda.'
      );
    })();

    for (const relPath of docFiles) {
      const resolved = path.resolve(PRIVATE_DOCS_DIR, relPath);
      if (resolved.startsWith(PRIVATE_DOCS_DIR + path.sep) && fs.existsSync(resolved)) {
        try {
          fs.unlinkSync(resolved);
        } catch {
          // ignore file unlink error after DB commit
        }
      }
    }

    const regDocsDir = path.resolve(PRIVATE_DOCS_DIR, `reg_${target.registration_id}`);
    if (regDocsDir.startsWith(PRIVATE_DOCS_DIR + path.sep) && fs.existsSync(regDocsDir)) {
      try {
        fs.rmSync(regDocsDir, { recursive: true, force: true });
      } catch {
        // ignore directory cleanup error after DB commit
      }
    }

    res.json({
      message: `Data pendaftaran calon siswa ${target.name} (${target.email}) berhasil direset ke status awal (Draft).`,
    });
  });

  app.post('/api/admin/registrations/:id/verify', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const regId = Number(req.params.id);
    const newStatus = String(req.body.status || '');
    const notes = String(req.body.notes || '').trim();
    const docReviews = Array.isArray(req.body.documents) ? req.body.documents : [];

    if (!['under_review', 'revision', 'approved', 'rejected'].includes(newStatus)) {
      res.status(422).json({ message: 'Status verifikasi tidak valid.' });
      return;
    }

    if (['revision', 'rejected'].includes(newStatus) && !notes) {
      res.status(422).json({ message: 'Catatan wajib diisi apabila status Revisi atau Ditolak.' });
      return;
    }

    const reg = db.prepare('SELECT id, user_id, status, registration_code FROM registrations WHERE id = ?').get(regId) as
      | { id: number; user_id: number; status: string; registration_code: string | null }
      | undefined;

    if (!reg) {
      res.status(404).json({ message: 'Data pendaftaran tidak ditemukan.' });
      return;
    }

    db.transaction(() => {
      const updateDocStmt = db.prepare(`
        UPDATE student_documents
        SET status = ?, admin_note = ?, updated_at = datetime('now')
        WHERE id = ? AND registration_id = ?
      `);

      for (const item of docReviews) {
        if (item && item.id && ['pending', 'valid', 'invalid'].includes(String(item.status))) {
          updateDocStmt.run(String(item.status), item.admin_note ? String(item.admin_note).trim() : null, Number(item.id), regId);
        }
      }

      const approvedAtClause = newStatus === 'approved' ? ", approved_at = datetime('now')" : '';
      db.prepare(`
        UPDATE registrations
        SET status = ?, updated_at = datetime('now') ${approvedAtClause}
        WHERE id = ?
      `).run(newStatus, regId);

      db.prepare(`
        INSERT INTO verifications (registration_id, verified_by, previous_status, new_status, notes)
        VALUES (?, ?, ?, ?, ?)
      `).run(regId, req.user!.id, reg.status, newStatus, notes || null);

      const statusLabelMap: Record<string, string> = {
        under_review: 'Sedang Ditinjau',
        revision: 'Perlu Revisi Berkas',
        approved: 'Disetujui (Siap Pembayaran)',
        rejected: 'Ditolak',
      };

      const actionUrl = newStatus === 'approved' ? '/pendaftar/pembayaran' : '/pendaftar/verifikasi';
      db.prepare(`
        INSERT INTO notifications (user_id, title, message, type, action_url)
        VALUES (?, ?, ?, 'verification', ?)
      `).run(
        reg.user_id,
        `Status Pendaftaran: ${statusLabelMap[newStatus]}`,
        notes
          ? `Verifikasi pendaftaran (${reg.registration_code || reg.id}): ${statusLabelMap[newStatus]}. Catatan: ${notes}`
          : `Status pendaftaran (${reg.registration_code || reg.id}) diperbarui menjadi ${statusLabelMap[newStatus]}.`,
        actionUrl
      );
    })();

    res.json({ message: 'Keputusan verifikasi pendaftaran berhasil disimpan.' });
  });

  // Admin: Payments monitoring & manual confirmation
  app.get('/api/admin/payments', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res: Response) => {
    const payments = db.prepare(`
      SELECT p.*, r.registration_code,
             COALESCE(sd.full_name, u.name) as student_name,
             m.name as major_name
      FROM payments p
      JOIN registrations r ON r.id = p.registration_id
      JOIN users u ON u.id = r.user_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      ORDER BY p.created_at DESC, p.id DESC
    `).all();

    const logs = db.prepare(`
      SELECT pl.*, p.invoice_number, p.va_number
      FROM payment_logs pl
      JOIN payments p ON p.id = pl.payment_id
      ORDER BY pl.created_at DESC, pl.id DESC
      LIMIT 60
    `).all();

    const mtCfg = getMidtransConfig();
    res.json({
      payments,
      logs,
      midtrans: {
        configured: mtCfg.configured,
        isProduction: mtCfg.isProduction,
      },
    });
  });

  app.post('/api/admin/payments/:id/confirm', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const paymentId = Number(req.params.id);
    const payment = db.prepare(`
      SELECT p.*, r.user_id
      FROM payments p
      JOIN registrations r ON r.id = p.registration_id
      WHERE p.id = ?
    `).get(paymentId) as
      | { id: number; registration_id: number; invoice_number: string; va_number: string; status: string; user_id: number }
      | undefined;

    if (!payment) {
      res.status(404).json({ message: 'Transaksi pembayaran tidak ditemukan.' });
      return;
    }

    if (payment.status === 'paid') {
      const receipt = issueReceiptIfMissing(payment.registration_id, payment.id);
      res.json({ message: 'Pembayaran sudah berstatus lunas.', receipt });
      return;
    }

    const receipt = db.transaction(() => {
      const extRef = `ADM-${req.user!.id}-${Date.now()}`;
      db.prepare(`
        UPDATE payments
        SET status = 'paid', external_reference = ?, paid_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?
      `).run(extRef, payment.id);

      db.prepare(`
        INSERT INTO payment_logs (payment_id, event_type, status, idempotency_key, payload, ip_address)
        VALUES (?, 'manual_admin_confirm', 'paid', ?, ?, ?)
      `).run(
        payment.id,
        `admin_confirm_${payment.id}_${Date.now()}`,
        JSON.stringify({ admin_id: req.user!.id, admin_name: req.user!.name }),
        req.ip
      );

      const issued = issueReceiptIfMissing(payment.registration_id, payment.id);

      db.prepare(`
        INSERT INTO notifications (user_id, title, message, type, action_url)
        VALUES (?, ?, ?, 'payment', '/pendaftar/bukti')
      `).run(
        payment.user_id,
        'Pembayaran Dikonfirmasi Admin',
        `Pembayaran tagihan ${payment.invoice_number} telah diverifikasi lunas oleh panitia. Bukti Pendaftaran kini tersedia.`
      );

      return issued;
    })();

    res.json({ message: 'Pembayaran berhasil dikonfirmasi dan Bukti Pendaftaran telah diterbitkan.', receipt });
  });

  app.post('/api/admin/payments/:id/sync', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res: Response) => {
    const mtCfg = getMidtransConfig();
    if (!mtCfg.configured) {
      res.status(503).json({ message: 'Midtrans belum dikonfigurasi di server.' });
      return;
    }

    const paymentId = Number(req.params.id);
    const payment = db
      .prepare(`
        SELECT p.*, r.user_id
        FROM payments p
        JOIN registrations r ON r.id = p.registration_id
        WHERE p.id = ?
      `)
      .get(paymentId) as PaymentRowForSync | undefined;

    if (!payment) {
      res.status(404).json({ message: 'Transaksi pembayaran tidak ditemukan.' });
      return;
    }

    try {
      const mtStatus = await getMidtransTransactionStatus(payment.invoice_number);
      const { mappedStatus, receipt } = applyMidtransStatusUpdate(
        payment,
        mtStatus,
        'midtrans_status_sync',
        req.ip
      );
      res.json({
        message: `Sinkronisasi Midtrans selesai. Status terbaru: ${mappedStatus.toUpperCase()}.`,
        mappedStatus,
        receipt,
      });
    } catch (err) {
      res.status(502).json({
        message: err instanceof Error ? err.message : 'Gagal memeriksa status transaksi ke Midtrans.',
      });
    }
  });

  // Admin: Receipts listing
  app.get('/api/admin/receipts', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res: Response) => {
    const receipts = db.prepare(`
      SELECT rec.*, r.registration_code, r.major_id,
             COALESCE(sd.full_name, u.name) as student_name,
             sd.nisn, sd.birth_place, sd.birth_date, sd.previous_school,
             m.code as major_code, m.name as major_name,
             p.name as period_name, p.academic_year,
             pay.invoice_number, pay.bank_code, pay.amount, pay.paid_at,
             (SELECT id FROM student_documents doc WHERE doc.registration_id = r.id AND doc.document_type = 'pas_foto' LIMIT 1) as pas_foto_id
      FROM registration_receipts rec
      JOIN registrations r ON r.id = rec.registration_id
      JOIN users u ON u.id = r.user_id
      JOIN ppdb_periods p ON p.id = r.ppdb_period_id
      JOIN payments pay ON pay.id = rec.payment_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      ORDER BY rec.issued_at DESC, rec.id DESC
    `).all();

    res.json({ receipts });
  });

  // Admin: Exam Schedules & Participants
  app.get('/api/admin/exams', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res: Response) => {
    const periods = db.prepare('SELECT * FROM ppdb_periods ORDER BY is_active DESC, id DESC').all();
    const majors = db.prepare('SELECT * FROM majors ORDER BY name ASC').all();
    const schedules = db.prepare(`
      SELECT es.*, p.name as period_name,
             (SELECT COUNT(*) FROM exam_participants ep WHERE ep.exam_schedule_id = es.id) as assigned_count
      FROM exam_schedules es
      JOIN ppdb_periods p ON p.id = es.ppdb_period_id
      ORDER BY es.exam_date ASC, es.start_time ASC
    `).all() as Array<Record<string, unknown>>;

    const participantsStmt = db.prepare(`
      SELECT ep.*, r.registration_code,
             COALESCE(sd.full_name, u.name) as student_name,
             m.name as major_name,
             rec.receipt_number
      FROM exam_participants ep
      JOIN registrations r ON r.id = ep.registration_id
      JOIN users u ON u.id = r.user_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      LEFT JOIN registration_receipts rec ON rec.registration_id = r.id
      WHERE ep.exam_schedule_id = ?
      ORDER BY ep.seat_number ASC, ep.id ASC
    `);

    const enrichedSchedules = schedules.map((s) => ({
      ...s,
      participants: participantsStmt.all(s.id),
    }));

    const eligibleUnassigned = db.prepare(`
      SELECT r.id as registration_id, r.registration_code, r.ppdb_period_id, r.major_id,
             COALESCE(sd.full_name, u.name) as student_name,
             m.code as major_code,
             m.name as major_name,
             rec.receipt_number
      FROM registrations r
      JOIN registration_receipts rec ON rec.registration_id = r.id
      JOIN users u ON u.id = r.user_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE r.id NOT IN (SELECT registration_id FROM exam_participants)
      ORDER BY r.id ASC
    `).all();

    res.json({ periods, majors, schedules: enrichedSchedules, eligibleUnassigned });
  });

  app.post('/api/admin/exams', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const periodId = Number(req.body.ppdb_period_id);
    const title = String(req.body.title || '').trim();
    const examDate = String(req.body.exam_date || '').trim();
    const startTime = String(req.body.start_time || '').trim();
    const endTime = String(req.body.end_time || '').trim();
    const location = String(req.body.location || '').trim();
    const capacity = Number(req.body.capacity);
    const notes = String(req.body.notes || '').trim() || null;

    if (!periodId || !title || !examDate || !startTime || !endTime || !location || !capacity || capacity < 1) {
      res.status(422).json({ message: 'Lengkapi seluruh data sesi jadwal tes dengan kapasitas minimal 1.' });
      return;
    }

    const ins = db.prepare(`
      INSERT INTO exam_schedules (ppdb_period_id, title, exam_date, start_time, end_time, location, capacity, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(periodId, title, examDate, startTime, endTime, location, capacity, notes);

    res.status(201).json({ message: 'Jadwal tes berhasil dibuat.', id: Number(ins.lastInsertRowid) });
  });

  app.put('/api/admin/exams/:id', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const scheduleId = Number(req.params.id);
    const existing = db.prepare('SELECT id, ppdb_period_id FROM exam_schedules WHERE id = ?').get(scheduleId) as
      | { id: number; ppdb_period_id: number }
      | undefined;

    if (!existing) {
      res.status(404).json({ message: 'Sesi jadwal tes tidak ditemukan.' });
      return;
    }

    const periodId = Number(req.body.ppdb_period_id) || existing.ppdb_period_id;
    const title = String(req.body.title || '').trim();
    const examDate = String(req.body.exam_date || '').trim();
    const startTime = String(req.body.start_time || '').trim();
    const endTime = String(req.body.end_time || '').trim();
    const location = String(req.body.location || '').trim();
    const capacity = Number(req.body.capacity);
    const notes = String(req.body.notes || '').trim() || null;

    if (!periodId || !title || !examDate || !startTime || !endTime || !location || !capacity || capacity < 1) {
      res.status(422).json({ message: 'Data jadwal tes tidak valid.' });
      return;
    }

    const assignedRow = db
      .prepare('SELECT COUNT(*) as c FROM exam_participants WHERE exam_schedule_id = ?')
      .get(scheduleId) as { c: number };
    if (capacity < assignedRow.c) {
      res.status(422).json({
        message: `Kapasitas tidak boleh lebih kecil dari jumlah peserta yang sudah terjadwal (${assignedRow.c} peserta).`,
      });
      return;
    }

    db.prepare(`
      UPDATE exam_schedules
      SET ppdb_period_id = ?, title = ?, exam_date = ?, start_time = ?, end_time = ?, location = ?, capacity = ?, notes = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(periodId, title, examDate, startTime, endTime, location, capacity, notes, scheduleId);

    res.json({ message: 'Jadwal tes berhasil diperbarui.' });
  });

  app.delete('/api/admin/exams/:id', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    db.prepare('DELETE FROM exam_schedules WHERE id = ?').run(Number(req.params.id));
    res.json({ message: 'Jadwal tes berhasil dihapus.' });
  });

  app.post('/api/admin/exams/:id/assign', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const scheduleId = Number(req.params.id);
    const regIds = Array.isArray(req.body.registration_ids) ? req.body.registration_ids.map(Number).filter(Boolean) : [];

    if (regIds.length === 0) {
      res.status(422).json({ message: 'Pilih minimal satu peserta untuk ditempatkan.' });
      return;
    }

    const schedule = db.prepare('SELECT * FROM exam_schedules WHERE id = ?').get(scheduleId) as
      | { id: number; title: string; exam_date: string; start_time: string; location: string; capacity: number }
      | undefined;

    if (!schedule) {
      res.status(404).json({ message: 'Jadwal tes tidak ditemukan.' });
      return;
    }

    const currentCount = (
      db.prepare('SELECT COUNT(*) as c FROM exam_participants WHERE exam_schedule_id = ?').get(scheduleId) as { c: number }
    ).c;

    if (currentCount + regIds.length > schedule.capacity) {
      res.status(422).json({
        message: `Kapasitas sesi tidak mencukupi. Sisa kursi: ${Math.max(0, schedule.capacity - currentCount)}.`,
      });
      return;
    }

    let added = 0;
    db.transaction(() => {
      let seatIdx = currentCount;
      for (const regId of regIds) {
        const hasReceipt = db.prepare('SELECT id FROM registration_receipts WHERE registration_id = ?').get(regId);
        const alreadyAssigned = db.prepare('SELECT id FROM exam_participants WHERE registration_id = ?').get(regId);
        const regRow = db.prepare('SELECT user_id FROM registrations WHERE id = ?').get(regId) as
          | { user_id: number }
          | undefined;

        if (!hasReceipt || alreadyAssigned || !regRow) continue;

        seatIdx += 1;
        const seatNumber = `S${schedule.id}-${String(seatIdx).padStart(3, '0')}`;
        db.prepare(`
          INSERT INTO exam_participants (exam_schedule_id, registration_id, seat_number, status)
          VALUES (?, ?, ?, 'scheduled')
        `).run(schedule.id, regId, seatNumber);

        db.prepare(`
          INSERT INTO notifications (user_id, title, message, type, action_url)
          VALUES (?, ?, ?, 'exam', '/pendaftar/tes')
        `).run(
          regRow.user_id,
          'Jadwal Tes Offline Telah Ditetapkan',
          `Anda ditempatkan pada ${schedule.title} (${schedule.exam_date} pukul ${schedule.start_time} di ${schedule.location}), Nomor Kursi ${seatNumber}.`
        );
        added += 1;
      }
    })();

    res.json({ message: `${added} peserta berhasil ditempatkan ke jadwal tes.` });
  });

  app.put('/api/admin/exams/participants/:participantId', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const participantId = Number(req.params.participantId);
    const status = String(req.body.status || '');
    const notes = req.body.notes ? String(req.body.notes).trim() : null;

    if (!['scheduled', 'completed', 'absent'].includes(status)) {
      res.status(422).json({ message: 'Status kehadiran tes tidak valid.' });
      return;
    }

    const attendedAt = status === 'completed' ? new Date().toISOString() : null;
    db.prepare(`
      UPDATE exam_participants
      SET status = ?, attended_at = ?, notes = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(status, attendedAt, notes, participantId);

    res.json({ message: 'Status kehadiran peserta berhasil diperbarui.' });
  });

  // Admin: Reports + CSV Export
  app.get('/api/admin/reports', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const periodId = req.query.period_id ? Number(req.query.period_id) : null;
    const majorId = req.query.major_id ? Number(req.query.major_id) : null;
    const status = String(req.query.status || '').trim();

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
    if (status) {
      conditions.push('r.status = ?');
      params.push(status);
    }

    const rows = db.prepare(`
      SELECT r.id, r.registration_code, r.status, r.submitted_at,
             COALESCE(sd.full_name, u.name) as student_name,
             sd.nisn, sd.previous_school,
             m.code as major_code, m.name as major_name,
             p.name as period_name,
             COALESCE((SELECT status FROM payments pay WHERE pay.registration_id = r.id ORDER BY pay.id DESC LIMIT 1), 'unpaid') as payment_status,
             COALESCE((SELECT amount FROM payments pay WHERE pay.registration_id = r.id AND pay.status = 'paid' LIMIT 1), 0) as paid_amount,
             (SELECT receipt_number FROM registration_receipts rec WHERE rec.registration_id = r.id LIMIT 1) as receipt_number,
             COALESCE((SELECT status FROM exam_participants ep WHERE ep.registration_id = r.id LIMIT 1), 'not_scheduled') as exam_status,
             COALESCE((SELECT result_status FROM selection_results sr WHERE sr.registration_id = r.id LIMIT 1), 'pending') as selection_status
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      JOIN ppdb_periods p ON p.id = r.ppdb_period_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY r.id DESC
    `).all(...params);

    const periods = db.prepare('SELECT * FROM ppdb_periods ORDER BY is_active DESC, id DESC').all();
    const majors = db.prepare('SELECT * FROM majors ORDER BY name ASC').all();

    res.json({ rows, periods, majors });
  });

  app.get('/api/admin/reports/export', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
    const periodId = req.query.period_id ? Number(req.query.period_id) : null;
    const majorId = req.query.major_id ? Number(req.query.major_id) : null;
    const status = String(req.query.status || '').trim();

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
    if (status) {
      conditions.push('r.status = ?');
      params.push(status);
    }

    const rows = db.prepare(`
      SELECT r.registration_code, COALESCE(sd.full_name, u.name) as student_name,
             COALESCE(sd.nisn, '-') as nisn, COALESCE(sd.previous_school, '-') as previous_school,
             COALESCE(m.name, '-') as major_name, p.name as period_name, r.status,
             COALESCE((SELECT status FROM payments pay WHERE pay.registration_id = r.id ORDER BY pay.id DESC LIMIT 1), 'unpaid') as payment_status,
             COALESCE((SELECT receipt_number FROM registration_receipts rec WHERE rec.registration_id = r.id LIMIT 1), '-') as receipt_number,
             COALESCE((SELECT status FROM exam_participants ep WHERE ep.registration_id = r.id LIMIT 1), 'not_scheduled') as exam_status,
             COALESCE((SELECT result_status FROM selection_results sr WHERE sr.registration_id = r.id LIMIT 1), 'pending') as selection_status
      FROM registrations r
      JOIN users u ON u.id = r.user_id
      JOIN ppdb_periods p ON p.id = r.ppdb_period_id
      LEFT JOIN student_data sd ON sd.registration_id = r.id
      LEFT JOIN majors m ON m.id = r.major_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY r.id ASC
    `).all(...params) as Array<Record<string, unknown>>;

    const headers = [
      'Kode Pendaftaran',
      'Nama Siswa',
      'NISN',
      'Asal Sekolah',
      'Jurusan',
      'Periode',
      'Status Pendaftaran',
      'Status Pembayaran',
      'No. Bukti',
      'Status Tes',
      'Hasil Seleksi',
    ];

    const lines = [headers.map(safeCsvCell).join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.registration_code || '-',
          r.student_name,
          r.nisn,
          r.previous_school,
          r.major_name,
          r.period_name,
          r.status,
          r.payment_status,
          r.receipt_number,
          r.exam_status,
          r.selection_status,
        ]
          .map(safeCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="laporan-ppdb-smk-global-prima.csv"');
    res.send('\uFEFF' + lines.join('\n'));
  });

  // Admin: Settings (Periods & Majors) — Restricted to Main Admin
  app.get('/api/admin/settings', requireAuth, requireRole('admin'), requireMainAdmin, (_req: AuthenticatedRequest, res: Response) => {
    const periods = db.prepare('SELECT * FROM ppdb_periods ORDER BY is_active DESC, id DESC').all();
    const majors = db.prepare('SELECT * FROM majors ORDER BY id ASC').all();
    res.json({ periods, majors });
  });

  app.post('/api/admin/settings/periods', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const name = String(req.body.name || '').trim();
    const academicYear = String(req.body.academic_year || '').trim();
    const startDate = String(req.body.start_date || '').trim();
    const endDate = String(req.body.end_date || '').trim();
    const registrationFee = Number(req.body.registration_fee || 0);
    const description = String(req.body.description || '').trim() || null;

    if (!name || !academicYear || !startDate || !endDate || registrationFee < 0) {
      res.status(422).json({ message: 'Data periode PPDB tidak valid.' });
      return;
    }

    const ins = db.prepare(`
      INSERT INTO ppdb_periods (name, academic_year, start_date, end_date, registration_fee, description, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 0)
    `).run(name, academicYear, startDate, endDate, registrationFee, description);

    res.status(201).json({ message: 'Periode PPDB berhasil ditambahkan.', id: Number(ins.lastInsertRowid) });
  });

  app.put('/api/admin/settings/periods/:id', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const periodId = Number(req.params.id);
    const name = String(req.body.name || '').trim();
    const academicYear = String(req.body.academic_year || '').trim();
    const startDate = String(req.body.start_date || '').trim();
    const endDate = String(req.body.end_date || '').trim();
    const registrationFee = Number(req.body.registration_fee || 0);
    const description = String(req.body.description || '').trim() || null;

    if (!name || !academicYear || !startDate || !endDate || registrationFee < 0) {
      res.status(422).json({ message: 'Data periode PPDB tidak valid.' });
      return;
    }

    db.prepare(`
      UPDATE ppdb_periods
      SET name = ?, academic_year = ?, start_date = ?, end_date = ?, registration_fee = ?, description = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(name, academicYear, startDate, endDate, registrationFee, description, periodId);

    res.json({ message: 'Periode PPDB berhasil diperbarui.' });
  });

  app.post('/api/admin/settings/periods/:id/activate', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const periodId = Number(req.params.id);
    const exists = db.prepare('SELECT id FROM ppdb_periods WHERE id = ?').get(periodId);
    if (!exists) {
      res.status(404).json({ message: 'Periode tidak ditemukan.' });
      return;
    }

    db.transaction(() => {
      db.prepare("UPDATE ppdb_periods SET is_active = 0, updated_at = datetime('now')").run();
      db.prepare("UPDATE ppdb_periods SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(periodId);
    })();

    res.json({ message: 'Periode PPDB aktif berhasil diganti.' });
  });

  app.delete('/api/admin/settings/periods/:id', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const periodId = Number(req.params.id);
    const period = db.prepare('SELECT id, name, is_active FROM ppdb_periods WHERE id = ?').get(periodId) as
      | { id: number; name: string; is_active: number }
      | undefined;

    if (!period) {
      res.status(404).json({ message: 'Periode PPDB tidak ditemukan.' });
      return;
    }

    if (period.is_active === 1) {
      res.status(409).json({
        message: 'Periode PPDB yang sedang aktif tidak dapat dihapus. Aktifkan periode lain terlebih dahulu.',
      });
      return;
    }

    const regRef = db.prepare('SELECT COUNT(*) as c FROM registrations WHERE ppdb_period_id = ?').get(periodId) as { c: number };
    if (regRef.c > 0) {
      res.status(409).json({
        message: `Periode "${period.name}" memiliki ${regRef.c} data pendaftar sehingga tidak dapat dihapus.`,
      });
      return;
    }

    db.prepare('DELETE FROM ppdb_periods WHERE id = ?').run(periodId);
    res.json({ message: `Periode PPDB "${period.name}" berhasil dihapus.` });
  });

  app.post('/api/admin/settings/majors', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const name = String(req.body.name || '').trim();
    const description = String(req.body.description || '').trim() || null;
    const quota = Number(req.body.quota || 0);
    const isActive = req.body.is_active === false ? 0 : 1;

    if (!code || !name || quota < 0) {
      res.status(422).json({ message: 'Kode, nama jurusan, dan kuota wajib diisi dengan benar.' });
      return;
    }

    const dup = db.prepare('SELECT id FROM majors WHERE code = ?').get(code);
    if (dup) {
      res.status(422).json({ message: 'Kode jurusan sudah digunakan.' });
      return;
    }

    const ins = db.prepare(`
      INSERT INTO majors (code, name, description, quota, is_active)
      VALUES (?, ?, ?, ?, ?)
    `).run(code, name, description, quota, isActive);

    res.status(201).json({ message: 'Jurusan baru berhasil ditambahkan.', id: Number(ins.lastInsertRowid) });
  });

  app.put('/api/admin/settings/majors/:id', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const majorId = Number(req.params.id);
    const code = String(req.body.code || '').trim().toUpperCase();
    const name = String(req.body.name || '').trim();
    const description = String(req.body.description || '').trim() || null;
    const quota = Number(req.body.quota || 0);
    const isActive = req.body.is_active === false || req.body.is_active === 0 ? 0 : 1;

    if (!code || !name || quota < 0) {
      res.status(422).json({ message: 'Data jurusan tidak valid.' });
      return;
    }

    const dup = db.prepare('SELECT id FROM majors WHERE code = ? AND id != ?').get(code, majorId);
    if (dup) {
      res.status(422).json({ message: 'Kode jurusan sudah digunakan oleh jurusan lain.' });
      return;
    }

    db.prepare(`
      UPDATE majors
      SET code = ?, name = ?, description = ?, quota = ?, is_active = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(code, name, description, quota, isActive, majorId);

    res.json({ message: 'Data jurusan berhasil diperbarui.' });
  });

  app.delete('/api/admin/settings/majors/:id', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const majorId = Number(req.params.id);
    const major = db.prepare('SELECT id, code, name FROM majors WHERE id = ?').get(majorId) as
      | { id: number; code: string; name: string }
      | undefined;

    if (!major) {
      res.status(404).json({ message: 'Jurusan tidak ditemukan.' });
      return;
    }

    const regRef = db.prepare('SELECT COUNT(*) as c FROM registrations WHERE major_id = ?').get(majorId) as { c: number };
    if (regRef.c > 0) {
      res.status(409).json({
        message: `Jurusan "${major.name}" sudah dipilih oleh ${regRef.c} pendaftar sehingga tidak dapat dihapus. Nonaktifkan jurusan jika tidak ingin menerima pendaftar baru.`,
      });
      return;
    }

    db.prepare('DELETE FROM majors WHERE id = ?').run(majorId);
    res.json({ message: `Jurusan "${major.name}" berhasil dihapus.` });
  });

  // Admin: Kelola Admin (Main Admin Only; Main Admin account permanently protected)
  app.get('/api/admin/admins', requireAuth, requireRole('admin'), requireMainAdmin, (_req: AuthenticatedRequest, res: Response) => {
    const admins = db.prepare(`
      SELECT id, name, email, phone, role, admin_level, is_active, created_at, updated_at
      FROM users
      WHERE role = 'admin'
      ORDER BY CASE WHEN admin_level = 'super_admin' THEN 0 ELSE 1 END, id ASC
    `).all();
    res.json({ admins });
  });

  app.put('/api/admin/admins/me', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const name = String(req.body.name || req.user!.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const currentPassword = String(req.body.current_password || '');
    const newPassword = String(req.body.new_password || '');

    if (!name || !email || !email.includes('@')) {
      res.status(422).json({ message: 'Nama lengkap dan alamat email yang valid wajib diisi.' });
      return;
    }

    if (!currentPassword) {
      res.status(422).json({ message: 'Kata sandi saat ini wajib diisi untuk menyimpan perubahan.' });
      return;
    }

    if (newPassword && newPassword.length < 8) {
      res.status(422).json({ message: 'Kata sandi baru minimal 8 karakter.' });
      return;
    }

    const me = db
      .prepare("SELECT id, name, email, password_hash, role, admin_level FROM users WHERE id = ? AND role = 'admin' AND admin_level = 'super_admin'")
      .get(req.user!.id) as
      | { id: number; name: string; email: string; password_hash: string; role: string; admin_level: string }
      | undefined;

    if (!me) {
      res.status(403).json({ message: 'Hanya Admin Utama yang dapat mengubah kredensial akun utama.' });
      return;
    }

    if (!verifyPassword(currentPassword, me.password_hash)) {
      res.status(401).json({ message: 'Kata sandi saat ini tidak sesuai.' });
      return;
    }

    const emailTaken = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? AND id != ?').get(email, me.id);
    if (emailTaken) {
      res.status(422).json({ message: 'Alamat email sudah digunakan oleh akun lain.' });
      return;
    }

    if (newPassword) {
      const newHash = hashPassword(newPassword);
      db.prepare("UPDATE users SET name = ?, email = ?, password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
        name,
        email,
        newHash,
        me.id
      );
    } else {
      db.prepare("UPDATE users SET name = ?, email = ?, updated_at = datetime('now') WHERE id = ?").run(
        name,
        email,
        me.id
      );
    }

    const updatedUser = db
      .prepare('SELECT id, name, email, phone, role, admin_level, is_active FROM users WHERE id = ?')
      .get(me.id);

    res.json({
      message: newPassword
        ? 'Profil, email, dan kata sandi Admin Utama berhasil diperbarui.'
        : 'Profil dan email Admin Utama berhasil diperbarui.',
      user: updatedUser,
    });
  });

  app.post('/api/admin/admins', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim() || null;
    const password = String(req.body.password || '');

    if (!name || !email || !email.includes('@') || password.length < 8) {
      res.status(422).json({
        message: 'Nama lengkap, email valid, dan kata sandi minimal 8 karakter wajib diisi.',
      });
      return;
    }

    const emailTaken = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email);
    if (emailTaken) {
      res.status(422).json({ message: 'Email sudah digunakan oleh akun lain.' });
      return;
    }

    if (phone) {
      const phoneTaken = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
      if (phoneTaken) {
        res.status(422).json({ message: 'Nomor HP sudah digunakan oleh akun lain.' });
        return;
      }
    }

    const passwordHash = hashPassword(password);
    const ins = db.prepare(`
      INSERT INTO users (name, email, phone, password_hash, role, admin_level, is_active)
      VALUES (?, ?, ?, ?, 'admin', 'staff_admin', 1)
    `).run(name, email, phone, passwordHash);

    const created = db.prepare(`
      SELECT id, name, email, phone, role, admin_level, is_active, created_at, updated_at
      FROM users
      WHERE id = ?
    `).get(Number(ins.lastInsertRowid));

    res.status(201).json({
      message: 'Akun Admin Panitia baru berhasil ditambahkan.',
      admin: created,
    });
  });

  app.put('/api/admin/admins/:id/status', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const targetId = Number(req.params.id);
    const target = db.prepare('SELECT id, role, admin_level, is_active FROM users WHERE id = ?').get(targetId) as
      | { id: number; role: string; admin_level: string | null; is_active: number }
      | undefined;

    if (!target || target.role !== 'admin') {
      res.status(404).json({ message: 'Akun admin tidak ditemukan.' });
      return;
    }

    if (target.admin_level === 'super_admin' || target.id === req.user!.id) {
      res.status(403).json({
        message: 'Akun Admin Utama dilindungi permanen dan tidak dapat dinonaktifkan atau diubah.',
      });
      return;
    }

    const nextActive = req.body.is_active === true || req.body.is_active === 1 ? 1 : 0;
    db.prepare("UPDATE users SET is_active = ?, updated_at = datetime('now') WHERE id = ?").run(nextActive, targetId);

    res.json({
      message: nextActive === 1 ? 'Akun Admin Panitia berhasil diaktifkan.' : 'Akun Admin Panitia berhasil dinonaktifkan.',
    });
  });

  app.put('/api/admin/admins/:id/password', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const targetId = Number(req.params.id);
    const newPassword = String(req.body.password || '');

    if (newPassword.length < 8) {
      res.status(422).json({ message: 'Kata sandi baru minimal 8 karakter.' });
      return;
    }

    const target = db.prepare('SELECT id, role, admin_level FROM users WHERE id = ?').get(targetId) as
      | { id: number; role: string; admin_level: string | null }
      | undefined;

    if (!target || target.role !== 'admin') {
      res.status(404).json({ message: 'Akun admin tidak ditemukan.' });
      return;
    }

    if (target.admin_level === 'super_admin' || target.id === req.user!.id) {
      res.status(403).json({
        message: 'Kata sandi Admin Utama dilindungi permanen dan tidak dapat direset melalui menu ini.',
      });
      return;
    }

    const passwordHash = hashPassword(newPassword);
    db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(passwordHash, targetId);

    res.json({ message: 'Kata sandi Admin Panitia berhasil direset.' });
  });

  app.delete('/api/admin/admins/:id', requireAuth, requireRole('admin'), requireMainAdmin, (req: AuthenticatedRequest, res: Response) => {
    const targetId = Number(req.params.id);
    const target = db.prepare('SELECT id, role, admin_level FROM users WHERE id = ?').get(targetId) as
      | { id: number; role: string; admin_level: string | null }
      | undefined;

    if (!target || target.role !== 'admin') {
      res.status(404).json({ message: 'Akun admin tidak ditemukan.' });
      return;
    }

    if (target.admin_level === 'super_admin' || target.id === req.user!.id) {
      res.status(403).json({
        message: 'Akun Admin Utama dilindungi permanen dan tidak dapat dihapus.',
      });
      return;
    }

    const verifRef = db.prepare('SELECT COUNT(*) as c FROM verifications WHERE verified_by = ?').get(targetId) as { c: number };
    const importRef = db.prepare('SELECT COUNT(*) as c FROM selection_imports WHERE admin_id = ?').get(targetId) as { c: number };
    const logRef = db.prepare('SELECT COUNT(*) as c FROM selection_result_logs WHERE changed_by = ?').get(targetId) as { c: number };

    if (verifRef.c > 0 || importRef.c > 0 || logRef.c > 0) {
      res.status(409).json({
        message: 'Akun ini memiliki riwayat verifikasi/audit. Silakan nonaktifkan akun sebagai gantinya agar jejak audit tetap terjaga.',
      });
      return;
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    res.json({ message: 'Akun Admin Panitia berhasil dihapus.' });
  });

  // Register Fase 11 Graduation Announcement routes
  registerGraduationRoutes(app);
}
