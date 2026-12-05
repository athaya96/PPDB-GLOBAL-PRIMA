import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const configuredDataDir = process.env.DATA_DIR?.trim() || process.env.RAILWAY_VOLUME_MOUNT_PATH?.trim();
const DATA_ROOT = configuredDataDir ? path.resolve(configuredDataDir) : process.cwd();
if (!fs.existsSync(DATA_ROOT)) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
}

export const STORAGE_ROOT = path.resolve(DATA_ROOT, 'storage');
export const PRIVATE_DOCS_DIR = path.resolve(STORAGE_ROOT, 'private', 'documents');
export const PRIVATE_AVATARS_DIR = path.resolve(STORAGE_ROOT, 'private', 'avatars');

if (!fs.existsSync(PRIVATE_DOCS_DIR)) {
  fs.mkdirSync(PRIVATE_DOCS_DIR, { recursive: true });
}
if (!fs.existsSync(PRIVATE_AVATARS_DIR)) {
  fs.mkdirSync(PRIVATE_AVATARS_DIR, { recursive: true });
}

const DB_PATH = path.resolve(DATA_ROOT, 'ppdb.sqlite');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'applicant' CHECK (role IN ('admin', 'applicant')),
      admin_level TEXT CHECK (admin_level IN ('super_admin', 'staff_admin')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      phone_number TEXT,
      whatsapp_number TEXT,
      address_summary TEXT,
      avatar_path TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ppdb_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      registration_fee REAL NOT NULL DEFAULT 0,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS majors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      quota INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ppdb_period_id INTEGER NOT NULL REFERENCES ppdb_periods(id) ON DELETE RESTRICT,
      major_id INTEGER REFERENCES majors(id) ON DELETE RESTRICT,
      registration_code TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'under_review', 'revision', 'approved', 'rejected')),
      current_step INTEGER NOT NULL DEFAULT 1,
      submitted_at TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, ppdb_period_id)
    );

    CREATE TABLE IF NOT EXISTS student_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      nik TEXT NOT NULL UNIQUE,
      kk_number TEXT,
      nisn TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      birth_place TEXT NOT NULL,
      birth_date TEXT NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('L', 'P')),
      religion TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      postal_code TEXT,
      previous_school TEXT NOT NULL,
      graduation_year INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS parent_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      father_name TEXT NOT NULL,
      father_nik TEXT,
      father_occupation TEXT,
      father_phone TEXT,
      father_income TEXT,
      mother_name TEXT NOT NULL,
      mother_nik TEXT,
      mother_occupation TEXT,
      mother_phone TEXT,
      mother_income TEXT,
      guardian_name TEXT,
      guardian_relation TEXT,
      guardian_phone TEXT,
      parent_address TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL CHECK (document_type IN ('kk', 'akta_kelahiran', 'ijazah_skl', 'pas_foto')),
      file_path TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'valid', 'invalid')),
      admin_note TEXT,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (registration_id, document_type)
    );

    CREATE TABLE IF NOT EXISTS verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      verified_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL CHECK (new_status IN ('under_review', 'revision', 'approved', 'rejected')),
      notes TEXT,
      verified_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      invoice_number TEXT NOT NULL UNIQUE,
      bank_code TEXT NOT NULL,
      va_number TEXT NOT NULL UNIQUE,
      amount REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'failed')),
      payment_gateway TEXT NOT NULL DEFAULT 'internal_va',
      payment_method TEXT,
      snap_token TEXT,
      snap_redirect_url TEXT,
      midtrans_transaction_id TEXT,
      midtrans_transaction_status TEXT,
      external_reference TEXT UNIQUE,
      expired_at TEXT NOT NULL,
      paid_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      payload TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS registration_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
      receipt_number TEXT NOT NULL UNIQUE,
      file_format TEXT NOT NULL DEFAULT 'png' CHECK (file_format IN ('png', 'jpg')),
      verification_token TEXT NOT NULL UNIQUE,
      issued_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exam_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ppdb_period_id INTEGER NOT NULL REFERENCES ppdb_periods(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      exam_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      location TEXT NOT NULL,
      capacity INTEGER NOT NULL,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exam_participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_schedule_id INTEGER NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      seat_number TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('not_scheduled', 'scheduled', 'completed', 'absent')),
      attended_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      type TEXT NOT NULL,
      action_url TEXT,
      read_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS selection_announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ppdb_period_id INTEGER NOT NULL UNIQUE REFERENCES ppdb_periods(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished')),
      announce_at TEXT,
      published_at TEXT,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS selection_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      result_status TEXT NOT NULL DEFAULT 'pending' CHECK (result_status IN ('passed', 'failed', 'pending')),
      announcement_note TEXT,
      published_at TEXT,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS selection_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ppdb_period_id INTEGER REFERENCES ppdb_periods(id) ON DELETE SET NULL,
      admin_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      file_name TEXT NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      success_rows INTEGER NOT NULL DEFAULT 0,
      failed_rows INTEGER NOT NULL DEFAULT 0,
      import_status TEXT NOT NULL DEFAULT 'completed' CHECK (import_status IN ('completed', 'partial', 'failed', 'cancelled')),
      imported_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS selection_import_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      selection_import_id INTEGER NOT NULL REFERENCES selection_imports(id) ON DELETE CASCADE,
      row_number INTEGER NOT NULL,
      registration_number TEXT,
      error_message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS selection_result_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      selection_result_id INTEGER NOT NULL REFERENCES selection_results(id) ON DELETE CASCADE,
      changed_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      previous_status TEXT,
      new_status TEXT NOT NULL CHECK (new_status IN ('passed', 'failed', 'pending')),
      previous_note TEXT,
      new_note TEXT,
      change_source TEXT NOT NULL DEFAULT 'excel_import' CHECK (change_source IN ('excel_import', 'manual_edit')),
      changed_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Seed default PPDB periods and majors only if empty
  const periodCount = (db.prepare('SELECT COUNT(*) as c FROM ppdb_periods').get() as { c: number }).c;
  if (periodCount === 0) {
    const insertPeriod = db.prepare(`
      INSERT INTO ppdb_periods (name, academic_year, start_date, end_date, registration_fee, description, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertPeriod.run(
      'Gelombang 1',
      '2026/2027',
      '2026-08-01',
      '2027-12-30',
      300000,
      'Periode awal PPDB SMKS Global Prima Islamic School.',
      1
    );
    insertPeriod.run(
      'Gelombang 2',
      '2026/2027',
      '2027-01-01',
      '2027-06-30',
      300000,
      'Gelombang 2 PPDB SMKS Global Prima Islamic School.',
      0
    );
  }

  const majorCount = (db.prepare('SELECT COUNT(*) as c FROM majors').get() as { c: number }).c;
  if (majorCount === 0) {
    const insertMajor = db.prepare(`
      INSERT INTO majors (code, name, description, quota, is_active)
      VALUES (?, ?, ?, ?, 1)
    `);
    insertMajor.run(
      'TSM',
      'Jurusan Teknik Sepeda Motor (TSM)',
      'Menghasilkan lulusan yang religius, berwawasan IMTAQ dan IPTEK, terampil, serta siap bersaing di dunia kerja.',
      100
    );
    insertMajor.run(
      'TKJ',
      'Jurusan Komputer & Jaringan (TKJ)',
      'Mempelajari perakitan perangkat keras, instalasi sistem operasi, administrasi jaringan komputer, serta pemecahan masalah IT menggunakan laboratorium komputer.',
      100
    );
    insertMajor.run(
      'AK',
      'Jurusan Akutansi (AK)',
      'Mempelajari pencatatan transaksi, penyusunan laporan keuangan, perpajakan dasar, dan penggunaan aplikasi/alat hitung akuntansi untuk kebutuhan administrasi keuangan.',
      100
    );
  }

  // Idempotent migration for existing databases that still contain initial placeholder values
  db.prepare(`
    UPDATE ppdb_periods
    SET name = 'Gelombang 1',
        description = CASE
          WHEN description LIKE '%data placeholder%' THEN 'Periode awal PPDB SMKS Global Prima Islamic School.'
          ELSE description
        END,
        updated_at = datetime('now')
    WHERE name = 'Gelombang 1 (Placeholder)'
  `).run();

  // One-time idempotent update if existing Gelombang 1 still uses the initial Rp 0 default
  const oldDefaultG1 = db
    .prepare("SELECT id FROM ppdb_periods WHERE name = 'Gelombang 1' AND registration_fee = 0 LIMIT 1")
    .get() as { id: number } | undefined;
  if (oldDefaultG1) {
    db.prepare(`
      UPDATE ppdb_periods
      SET academic_year = '2026/2027',
          start_date = '2026-08-01',
          end_date = '2027-12-30',
          registration_fee = 300000,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(oldDefaultG1.id);

    const hasG2 = db.prepare("SELECT id FROM ppdb_periods WHERE name = 'Gelombang 2'").get();
    if (!hasG2) {
      db.prepare(`
        INSERT INTO ppdb_periods (name, academic_year, start_date, end_date, registration_fee, description, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 0)
      `).run(
        'Gelombang 2',
        '2026/2027',
        '2027-01-01',
        '2027-06-30',
        300000,
        'Gelombang 2 PPDB SMKS Global Prima Islamic School.'
      );
    }
  }

  db.prepare(`
    UPDATE majors
    SET code = 'TSM',
        name = 'Jurusan Teknik Sepeda Motor (TSM)',
        description = 'Menghasilkan lulusan yang religius, berwawasan IMTAQ dan IPTEK, terampil, serta siap bersaing di dunia kerja.',
        updated_at = datetime('now')
    WHERE code = 'JUR-01' AND name = 'Jurusan Placeholder 1'
      AND NOT EXISTS (SELECT 1 FROM majors m2 WHERE m2.code = 'TSM')
  `).run();

  db.prepare(`
    UPDATE majors
    SET code = 'TKJ',
        name = 'Jurusan Komputer & Jaringan (TKJ)',
        description = 'Mempelajari perakitan perangkat keras, instalasi sistem operasi, administrasi jaringan komputer, serta pemecahan masalah IT menggunakan laboratorium komputer.',
        updated_at = datetime('now')
    WHERE code = 'JUR-02' AND name = 'Jurusan Placeholder 2'
      AND NOT EXISTS (SELECT 1 FROM majors m2 WHERE m2.code = 'TKJ')
  `).run();

  db.prepare(`
    UPDATE majors
    SET code = 'AK',
        name = 'Jurusan Akutansi (AK)',
        description = 'Mempelajari pencatatan transaksi, penyusunan laporan keuangan, perpajakan dasar, dan penggunaan aplikasi/alat hitung akuntansi untuk kebutuhan administrasi keuangan.',
        updated_at = datetime('now')
    WHERE code = 'JUR-03' AND name = 'Jurusan Placeholder 3'
      AND NOT EXISTS (SELECT 1 FROM majors m2 WHERE m2.code = 'AK')
  `).run();

  // Ensure avatar_path column exists on pre-existing databases
  const profileCols = db.prepare('PRAGMA table_info(student_profiles)').all() as Array<{ name: string }>;
  if (!profileCols.some((c) => c.name === 'avatar_path')) {
    db.exec('ALTER TABLE student_profiles ADD COLUMN avatar_path TEXT');
  }

  // Ensure admin_level column exists on pre-existing databases
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'admin_level')) {
    db.exec("ALTER TABLE users ADD COLUMN admin_level TEXT CHECK (admin_level IN ('super_admin', 'staff_admin'))");
  }

  // Ensure kk_number, father_nik, and mother_nik columns exist on pre-existing databases
  const studentCols = db.prepare('PRAGMA table_info(student_data)').all() as Array<{ name: string }>;
  if (!studentCols.some((c) => c.name === 'kk_number')) {
    db.exec('ALTER TABLE student_data ADD COLUMN kk_number TEXT');
  }

  const parentCols = db.prepare('PRAGMA table_info(parent_data)').all() as Array<{ name: string }>;
  if (!parentCols.some((c) => c.name === 'father_nik')) {
    db.exec('ALTER TABLE parent_data ADD COLUMN father_nik TEXT');
  }
  if (!parentCols.some((c) => c.name === 'mother_nik')) {
    db.exec('ALTER TABLE parent_data ADD COLUMN mother_nik TEXT');
  }

  // Ensure Midtrans gateway columns exist on pre-existing payments table
  const paymentCols = db.prepare('PRAGMA table_info(payments)').all() as Array<{ name: string }>;
  if (!paymentCols.some((c) => c.name === 'payment_gateway')) {
    db.exec("ALTER TABLE payments ADD COLUMN payment_gateway TEXT NOT NULL DEFAULT 'internal_va'");
  }
  if (!paymentCols.some((c) => c.name === 'payment_method')) {
    db.exec('ALTER TABLE payments ADD COLUMN payment_method TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'snap_token')) {
    db.exec('ALTER TABLE payments ADD COLUMN snap_token TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'snap_redirect_url')) {
    db.exec('ALTER TABLE payments ADD COLUMN snap_redirect_url TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'midtrans_transaction_id')) {
    db.exec('ALTER TABLE payments ADD COLUMN midtrans_transaction_id TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'midtrans_transaction_status')) {
    db.exec('ALTER TABLE payments ADD COLUMN midtrans_transaction_status TEXT');
  }

  // Seed initial Admin and Applicant accounts if none exist yet (salted scrypt hashes only)
  const adminCount = (db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number }).c;
  if (adminCount === 0) {
    const existingAdminEmail = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get('admin@smkglobalprima.sch.id');
    if (!existingAdminEmail) {
      db.prepare(`
        INSERT INTO users (name, email, phone, password_hash, role, admin_level, is_active)
        VALUES (?, ?, NULL, ?, 'admin', 'super_admin', 1)
      `).run(
        'Administrator PPDB',
        'admin@smkglobalprima.sch.id',
        'b859bf90b76a54823e8430d5af03f586:1ba678a4acb0536b9d5fefc5f57ae4280047e3f6d08944866941474d0a42ace64159795ffea93698e52ac058adbbd762d5665269cda5db612af372f0e91cf80d'
      );
    }
  }

  // Ensure exactly the primary/earliest admin has super_admin level and any untagged admins become staff_admin
  const existingMainAdmin = db
    .prepare("SELECT id FROM users WHERE role = 'admin' AND admin_level = 'super_admin' ORDER BY id ASC LIMIT 1")
    .get() as { id: number } | undefined;
  if (!existingMainAdmin) {
    const firstAdmin = db
      .prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1")
      .get() as { id: number } | undefined;
    if (firstAdmin) {
      db.prepare("UPDATE users SET admin_level = 'super_admin', is_active = 1 WHERE id = ?").run(firstAdmin.id);
    }
  }
  db.prepare("UPDATE users SET admin_level = 'staff_admin' WHERE role = 'admin' AND admin_level IS NULL").run();

  const applicantCount = (db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'applicant'").get() as { c: number }).c;
  if (applicantCount === 0) {
    const existingApplicant = db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ? OR phone = ?')
      .get('ahmad.fauzi@siswa.smkglobalprima.sch.id', '081234567890');
    if (!existingApplicant) {
      const ins = db.prepare(`
        INSERT INTO users (name, email, phone, password_hash, role, is_active)
        VALUES (?, ?, ?, ?, 'applicant', 1)
      `).run(
        'Ahmad Fauzi',
        'ahmad.fauzi@siswa.smkglobalprima.sch.id',
        '081234567890',
        'b98d4063def84cd78dbdc2e5e7b3c0c8:5e80253eaf71e4f5cb70adece4a762a8c1943c97dfddf863405c448f22bd42fe53ddd510b21d1da18766cf30c0cee9f58400696e19216c57085916977bd2689f'
      );
      db.prepare(`
        INSERT INTO student_profiles (user_id, phone_number, whatsapp_number)
        VALUES (?, ?, ?)
      `).run(Number(ins.lastInsertRowid), '081234567890', '081234567890');
    }
  }
}
