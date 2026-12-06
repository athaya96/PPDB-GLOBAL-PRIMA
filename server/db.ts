import 'dotenv/config';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient, types as pgTypes } from 'pg';

// Ensure PostgreSQL COUNT/SUM (INT8 & NUMERIC) return JS numbers rather than strings
pgTypes.setTypeParser(20, (val) => (val === null ? 0 : Number(val)));
pgTypes.setTypeParser(1700, (val) => (val === null ? 0 : Number(val)));

const DATA_ROOT = process.env.DATA_DIR?.trim() ? path.resolve(process.env.DATA_DIR.trim()) : process.cwd();
if (!fs.existsSync(DATA_ROOT)) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
}

export const STORAGE_ROOT = path.resolve(DATA_ROOT, 'storage');
export const PRIVATE_DOCS_DIR = path.resolve(STORAGE_ROOT, 'private', 'documents');
export const PRIVATE_AVATARS_DIR = path.resolve(STORAGE_ROOT, 'private', 'avatars');

export interface DbRunResult {
  lastInsertRowid: number;
  changes: number;
}

export interface DbExecutor {
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<DbRunResult>;
  exec(sql: string): Promise<void>;
}

export interface DbClient extends DbExecutor {
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  isPostgres: boolean;
}

const PG_UTC_NOW = "to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";

function translateSqlForPg(sql: string): string {
  let out = '';
  let paramIdx = 0;
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];

    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
      continue;
    }

    if (!inSingleQuote) {
      if (sql.slice(i, i + 15).toLowerCase() === "datetime('now')") {
        out += PG_UTC_NOW;
        i += 14;
        continue;
      }
      if (ch === '?') {
        paramIdx += 1;
        out += `$${paramIdx}`;
        continue;
      }
    }

    out += ch;
  }

  out = out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO');
  if (/^\s*INSERT\s+INTO\b/i.test(sql) && /INSERT\s+OR\s+IGNORE\s+INTO/i.test(sql) && !/ON\s+CONFLICT/i.test(out)) {
    out = `${out.trim().replace(/;$/, '')} ON CONFLICT DO NOTHING`;
  }

  return out;
}

function createPgExecutor(runner: Pool | PoolClient): DbExecutor {
  return {
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      const pgSql = translateSqlForPg(sql);
      const res = await runner.query(pgSql, params);
      return (res.rows[0] as T | undefined) ?? undefined;
    },
    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      const pgSql = translateSqlForPg(sql);
      const res = await runner.query(pgSql, params);
      return res.rows as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
      let pgSql = translateSqlForPg(sql).trim().replace(/;$/, '');
      const isInsert = /^\s*INSERT\s+INTO\b/i.test(pgSql);
      if (isInsert && !/\bRETURNING\b/i.test(pgSql)) {
        pgSql = `${pgSql} RETURNING id`;
      }
      const res = await runner.query(pgSql, params);
      return {
        lastInsertRowid: isInsert ? Number(res.rows[0]?.id ?? 0) : 0,
        changes: Number(res.rowCount ?? 0),
      };
    },
    async exec(sql: string): Promise<void> {
      await runner.query(sql);
    },
  };
}

const databaseUrl = process.env.DATABASE_URL?.trim() || '';
export const isPostgresMode = Boolean(databaseUrl);

let dbInstance: DbClient;

if (databaseUrl) {
  const isLocalHost =
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1') ||
    databaseUrl.includes('sslmode=disable');

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: isLocalHost ? undefined : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });

  const baseExec = createPgExecutor(pool);
  dbInstance = {
    isPostgres: true,
    ...baseExec,
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      const txExec = createPgExecutor(client);
      try {
        await client.query('BEGIN');
        const result = await fn(txExec);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      } finally {
        client.release();
      }
    },
  };
} else {
  if (!fs.existsSync(PRIVATE_DOCS_DIR)) {
    fs.mkdirSync(PRIVATE_DOCS_DIR, { recursive: true });
  }
  if (!fs.existsSync(PRIVATE_AVATARS_DIR)) {
    fs.mkdirSync(PRIVATE_AVATARS_DIR, { recursive: true });
  }

  const DB_PATH = path.resolve(DATA_ROOT, 'ppdb.sqlite');
  const sqlite = new Database(DB_PATH);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  const sqliteExec: DbExecutor = {
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      return sqlite.prepare(sql).get(...params) as T | undefined;
    },
    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
      const info = sqlite.prepare(sql).run(...params);
      return {
        lastInsertRowid: Number(info.lastInsertRowid),
        changes: Number(info.changes),
      };
    },
    async exec(sql: string): Promise<void> {
      sqlite.exec(sql);
    },
  };

  let sqliteTxQueue: Promise<unknown> = Promise.resolve();

  dbInstance = {
    isPostgres: false,
    ...sqliteExec,
    transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const runTx = async (): Promise<T> => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(sqliteExec);
          sqlite.exec('COMMIT');
          return result;
        } catch (err) {
          try {
            sqlite.exec('ROLLBACK');
          } catch {
            // ignore rollback error
          }
          throw err;
        }
      };

      const queued = sqliteTxQueue.then(runTx, runTx);
      sqliteTxQueue = queued.catch(() => undefined);
      return queued;
    },
  };
}

export const db = dbInstance;

async function initPostgresSchema(): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'applicant' CHECK (role IN ('admin', 'applicant')),
      admin_level TEXT CHECK (admin_level IN ('super_admin', 'staff_admin')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS student_profiles (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      phone_number TEXT,
      whatsapp_number TEXT,
      address_summary TEXT,
      avatar_path TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS ppdb_periods (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      registration_fee DOUBLE PRECISION NOT NULL DEFAULT 0,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS majors (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      quota INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS registrations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ppdb_period_id INTEGER NOT NULL REFERENCES ppdb_periods(id) ON DELETE RESTRICT,
      major_id INTEGER REFERENCES majors(id) ON DELETE RESTRICT,
      registration_code TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'under_review', 'revision', 'approved', 'rejected')),
      current_step INTEGER NOT NULL DEFAULT 1,
      submitted_at TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      UNIQUE (user_id, ppdb_period_id)
    );

    CREATE TABLE IF NOT EXISTS student_data (
      id SERIAL PRIMARY KEY,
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
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS parent_data (
      id SERIAL PRIMARY KEY,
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
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS student_documents (
      id SERIAL PRIMARY KEY,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL CHECK (document_type IN ('kk', 'akta_kelahiran', 'ijazah_skl', 'pas_foto')),
      file_path TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'valid', 'invalid')),
      admin_note TEXT,
      uploaded_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      UNIQUE (registration_id, document_type)
    );

    CREATE TABLE IF NOT EXISTS verifications (
      id SERIAL PRIMARY KEY,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      verified_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL CHECK (new_status IN ('under_review', 'revision', 'approved', 'rejected')),
      notes TEXT,
      verified_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      invoice_number TEXT NOT NULL UNIQUE,
      bank_code TEXT NOT NULL,
      va_number TEXT NOT NULL UNIQUE,
      amount DOUBLE PRECISION NOT NULL,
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
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS payment_logs (
      id SERIAL PRIMARY KEY,
      payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      payload TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS registration_receipts (
      id SERIAL PRIMARY KEY,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
      receipt_number TEXT NOT NULL UNIQUE,
      file_format TEXT NOT NULL DEFAULT 'png' CHECK (file_format IN ('png', 'jpg')),
      verification_token TEXT NOT NULL UNIQUE,
      issued_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS exam_schedules (
      id SERIAL PRIMARY KEY,
      ppdb_period_id INTEGER NOT NULL REFERENCES ppdb_periods(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      exam_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      location TEXT NOT NULL,
      capacity INTEGER NOT NULL,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS exam_participants (
      id SERIAL PRIMARY KEY,
      exam_schedule_id INTEGER NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      seat_number TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('not_scheduled', 'scheduled', 'completed', 'absent')),
      attended_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      type TEXT NOT NULL,
      action_url TEXT,
      read_at TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS selection_announcements (
      id SERIAL PRIMARY KEY,
      ppdb_period_id INTEGER NOT NULL UNIQUE REFERENCES ppdb_periods(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished')),
      announce_at TEXT,
      published_at TEXT,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS selection_results (
      id SERIAL PRIMARY KEY,
      registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      result_status TEXT NOT NULL DEFAULT 'pending' CHECK (result_status IN ('passed', 'failed', 'pending')),
      announcement_note TEXT,
      published_at TEXT,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS selection_imports (
      id SERIAL PRIMARY KEY,
      ppdb_period_id INTEGER REFERENCES ppdb_periods(id) ON DELETE SET NULL,
      admin_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      file_name TEXT NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      success_rows INTEGER NOT NULL DEFAULT 0,
      failed_rows INTEGER NOT NULL DEFAULT 0,
      import_status TEXT NOT NULL DEFAULT 'completed' CHECK (import_status IN ('completed', 'partial', 'failed', 'cancelled')),
      imported_at TEXT,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS selection_import_errors (
      id SERIAL PRIMARY KEY,
      selection_import_id INTEGER NOT NULL REFERENCES selection_imports(id) ON DELETE CASCADE,
      row_number INTEGER NOT NULL,
      registration_number TEXT,
      error_message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );

    CREATE TABLE IF NOT EXISTS selection_result_logs (
      id SERIAL PRIMARY KEY,
      selection_result_id INTEGER NOT NULL REFERENCES selection_results(id) ON DELETE CASCADE,
      changed_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      previous_status TEXT,
      new_status TEXT NOT NULL CHECK (new_status IN ('passed', 'failed', 'pending')),
      previous_note TEXT,
      new_note TEXT,
      change_source TEXT NOT NULL DEFAULT 'excel_import' CHECK (change_source IN ('excel_import', 'manual_edit')),
      changed_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      created_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW},
      updated_at TEXT NOT NULL DEFAULT ${PG_UTC_NOW}
    );
  `);
}

async function initSqliteSchema(): Promise<void> {
  await db.exec(`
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

  const profileCols = await db.all<{ name: string }>('PRAGMA table_info(student_profiles)');
  if (!profileCols.some((c) => c.name === 'avatar_path')) {
    await db.exec('ALTER TABLE student_profiles ADD COLUMN avatar_path TEXT');
  }

  const userCols = await db.all<{ name: string }>('PRAGMA table_info(users)');
  if (!userCols.some((c) => c.name === 'admin_level')) {
    await db.exec("ALTER TABLE users ADD COLUMN admin_level TEXT CHECK (admin_level IN ('super_admin', 'staff_admin'))");
  }

  const studentCols = await db.all<{ name: string }>('PRAGMA table_info(student_data)');
  if (!studentCols.some((c) => c.name === 'kk_number')) {
    await db.exec('ALTER TABLE student_data ADD COLUMN kk_number TEXT');
  }

  const parentCols = await db.all<{ name: string }>('PRAGMA table_info(parent_data)');
  if (!parentCols.some((c) => c.name === 'father_nik')) {
    await db.exec('ALTER TABLE parent_data ADD COLUMN father_nik TEXT');
  }
  if (!parentCols.some((c) => c.name === 'mother_nik')) {
    await db.exec('ALTER TABLE parent_data ADD COLUMN mother_nik TEXT');
  }

  const paymentCols = await db.all<{ name: string }>('PRAGMA table_info(payments)');
  if (!paymentCols.some((c) => c.name === 'payment_gateway')) {
    await db.exec("ALTER TABLE payments ADD COLUMN payment_gateway TEXT NOT NULL DEFAULT 'internal_va'");
  }
  if (!paymentCols.some((c) => c.name === 'payment_method')) {
    await db.exec('ALTER TABLE payments ADD COLUMN payment_method TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'snap_token')) {
    await db.exec('ALTER TABLE payments ADD COLUMN snap_token TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'snap_redirect_url')) {
    await db.exec('ALTER TABLE payments ADD COLUMN snap_redirect_url TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'midtrans_transaction_id')) {
    await db.exec('ALTER TABLE payments ADD COLUMN midtrans_transaction_id TEXT');
  }
  if (!paymentCols.some((c) => c.name === 'midtrans_transaction_status')) {
    await db.exec('ALTER TABLE payments ADD COLUMN midtrans_transaction_status TEXT');
  }
}

export async function initDatabase(): Promise<void> {
  if (isPostgresMode) {
    await initPostgresSchema();
  } else {
    await initSqliteSchema();
  }

  const periodCountRow = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM ppdb_periods');
  if ((periodCountRow?.c || 0) === 0) {
    await db.run(
      `INSERT INTO ppdb_periods (name, academic_year, start_date, end_date, registration_fee, description, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      'Gelombang 1',
      '2026/2027',
      '2026-08-01',
      '2027-12-30',
      300000,
      'Periode awal PPDB SMKS Global Prima Islamic School.',
      1
    );
    await db.run(
      `INSERT INTO ppdb_periods (name, academic_year, start_date, end_date, registration_fee, description, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      'Gelombang 2',
      '2026/2027',
      '2027-01-01',
      '2027-06-30',
      300000,
      'Gelombang 2 PPDB SMKS Global Prima Islamic School.',
      0
    );
  }

  const majorCountRow = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM majors');
  if ((majorCountRow?.c || 0) === 0) {
    await db.run(
      `INSERT INTO majors (code, name, description, quota, is_active) VALUES (?, ?, ?, ?, 1)`,
      'TSM',
      'Jurusan Teknik Sepeda Motor (TSM)',
      'Menghasilkan lulusan yang religius, berwawasan IMTAQ dan IPTEK, terampil, serta siap bersaing di dunia kerja.',
      100
    );
    await db.run(
      `INSERT INTO majors (code, name, description, quota, is_active) VALUES (?, ?, ?, ?, 1)`,
      'TKJ',
      'Jurusan Komputer & Jaringan (TKJ)',
      'Mempelajari perakitan perangkat keras, instalasi sistem operasi, administrasi jaringan komputer, serta pemecahan masalah IT menggunakan laboratorium komputer.',
      100
    );
    await db.run(
      `INSERT INTO majors (code, name, description, quota, is_active) VALUES (?, ?, ?, ?, 1)`,
      'AK',
      'Jurusan Akutansi (AK)',
      'Mempelajari pencatatan transaksi, penyusunan laporan keuangan, perpajakan dasar, dan penggunaan aplikasi/alat hitung akuntansi untuk kebutuhan administrasi keuangan.',
      100
    );
  }

  // Idempotent migration for existing databases that still contain initial placeholder values
  await db.run(`
    UPDATE ppdb_periods
    SET name = 'Gelombang 1',
        description = CASE
          WHEN description LIKE '%data placeholder%' THEN 'Periode awal PPDB SMKS Global Prima Islamic School.'
          ELSE description
        END,
        updated_at = datetime('now')
    WHERE name = 'Gelombang 1 (Placeholder)'
  `);

  const oldDefaultG1 = await db.get<{ id: number }>(
    "SELECT id FROM ppdb_periods WHERE name = 'Gelombang 1' AND registration_fee = 0 LIMIT 1"
  );
  if (oldDefaultG1) {
    await db.run(
      `UPDATE ppdb_periods
       SET academic_year = '2026/2027',
           start_date = '2026-08-01',
           end_date = '2027-12-30',
           registration_fee = 300000,
           updated_at = datetime('now')
       WHERE id = ?`,
      oldDefaultG1.id
    );

    const hasG2 = await db.get("SELECT id FROM ppdb_periods WHERE name = 'Gelombang 2'");
    if (!hasG2) {
      await db.run(
        `INSERT INTO ppdb_periods (name, academic_year, start_date, end_date, registration_fee, description, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 0)`,
        'Gelombang 2',
        '2026/2027',
        '2027-01-01',
        '2027-06-30',
        300000,
        'Gelombang 2 PPDB SMKS Global Prima Islamic School.'
      );
    }
  }

  await db.run(`
    UPDATE majors
    SET code = 'TSM',
        name = 'Jurusan Teknik Sepeda Motor (TSM)',
        description = 'Menghasilkan lulusan yang religius, berwawasan IMTAQ dan IPTEK, terampil, serta siap bersaing di dunia kerja.',
        updated_at = datetime('now')
    WHERE code = 'JUR-01' AND name = 'Jurusan Placeholder 1'
      AND NOT EXISTS (SELECT 1 FROM majors m2 WHERE m2.code = 'TSM')
  `);

  await db.run(`
    UPDATE majors
    SET code = 'TKJ',
        name = 'Jurusan Komputer & Jaringan (TKJ)',
        description = 'Mempelajari perakitan perangkat keras, instalasi sistem operasi, administrasi jaringan komputer, serta pemecahan masalah IT menggunakan laboratorium komputer.',
        updated_at = datetime('now')
    WHERE code = 'JUR-02' AND name = 'Jurusan Placeholder 2'
      AND NOT EXISTS (SELECT 1 FROM majors m2 WHERE m2.code = 'TKJ')
  `);

  await db.run(`
    UPDATE majors
    SET code = 'AK',
        name = 'Jurusan Akutansi (AK)',
        description = 'Mempelajari pencatatan transaksi, penyusunan laporan keuangan, perpajakan dasar, dan penggunaan aplikasi/alat hitung akuntansi untuk kebutuhan administrasi keuangan.',
        updated_at = datetime('now')
    WHERE code = 'JUR-03' AND name = 'Jurusan Placeholder 3'
      AND NOT EXISTS (SELECT 1 FROM majors m2 WHERE m2.code = 'AK')
  `);

  // Seed initial Admin and Applicant accounts if none exist yet (salted scrypt hashes only)
  const adminCountRow = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'admin'");
  if ((adminCountRow?.c || 0) === 0) {
    const existingAdminEmail = await db.get('SELECT id FROM users WHERE LOWER(email) = ?', 'admin@smkglobalprima.sch.id');
    if (!existingAdminEmail) {
      await db.run(
        `INSERT INTO users (name, email, phone, password_hash, role, admin_level, is_active)
         VALUES (?, ?, NULL, ?, 'admin', 'super_admin', 1)`,
        'Administrator PPDB',
        'admin@smkglobalprima.sch.id',
        'b859bf90b76a54823e8430d5af03f586:1ba678a4acb0536b9d5fefc5f57ae4280047e3f6d08944866941474d0a42ace64159795ffea93698e52ac058adbbd762d5665269cda5db612af372f0e91cf80d'
      );
    }
  }

  const existingMainAdmin = await db.get<{ id: number }>(
    "SELECT id FROM users WHERE role = 'admin' AND admin_level = 'super_admin' ORDER BY id ASC LIMIT 1"
  );
  if (!existingMainAdmin) {
    const firstAdmin = await db.get<{ id: number }>("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1");
    if (firstAdmin) {
      await db.run("UPDATE users SET admin_level = 'super_admin', is_active = 1 WHERE id = ?", firstAdmin.id);
    }
  }
  await db.run("UPDATE users SET admin_level = 'staff_admin' WHERE role = 'admin' AND admin_level IS NULL");

  const applicantCountRow = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'applicant'");
  if ((applicantCountRow?.c || 0) === 0) {
    const existingApplicant = await db.get(
      'SELECT id FROM users WHERE LOWER(email) = ? OR phone = ?',
      'ahmad.fauzi@siswa.smkglobalprima.sch.id',
      '081234567890'
    );
    if (!existingApplicant) {
      const ins = await db.run(
        `INSERT INTO users (name, email, phone, password_hash, role, is_active)
         VALUES (?, ?, ?, ?, 'applicant', 1)`,
        'Ahmad Fauzi',
        'ahmad.fauzi@siswa.smkglobalprima.sch.id',
        '081234567890',
        'b98d4063def84cd78dbdc2e5e7b3c0c8:5e80253eaf71e4f5cb70adece4a762a8c1943c97dfddf863405c448f22bd42fe53ddd510b21d1da18766cf30c0cee9f58400696e19216c57085916977bd2689f'
      );
      await db.run(
        `INSERT INTO student_profiles (user_id, phone_number, whatsapp_number)
         VALUES (?, ?, ?)`,
        ins.lastInsertRowid,
        '081234567890',
        '081234567890'
      );
    }
  }
}
