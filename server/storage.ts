import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import { PRIVATE_AVATARS_DIR, PRIVATE_DOCS_DIR } from './db.ts';

export type StorageArea = 'documents' | 'avatars';

let cachedSupabase: SupabaseClient | null = null;
let cachedBucketReady = false;
let bucketInitPromise: Promise<void> | null = null;

export function getSupabaseStorageConfig(): {
  enabled: boolean;
  url: string;
  serviceRoleKey: string;
  bucket: string;
} {
  const url = process.env.SUPABASE_URL?.trim() || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  const bucket = process.env.SUPABASE_STORAGE_BUCKET?.trim() || 'ppdb-private';

  return {
    enabled: Boolean(url && serviceRoleKey),
    url,
    serviceRoleKey,
    bucket,
  };
}

export function isSupabaseStorageEnabled(): boolean {
  return getSupabaseStorageConfig().enabled;
}

function getSupabaseClient(): SupabaseClient {
  if (cachedSupabase) return cachedSupabase;
  const cfg = getSupabaseStorageConfig();
  if (!cfg.enabled) {
    throw new Error('SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi.');
  }
  cachedSupabase = createClient(cfg.url, cfg.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedSupabase;
}

async function ensureBucketExists(): Promise<void> {
  if (cachedBucketReady) return;
  if (bucketInitPromise) return bucketInitPromise;

  bucketInitPromise = (async () => {
    const cfg = getSupabaseStorageConfig();
    if (!cfg.enabled) return;
    const client = getSupabaseClient();
    const { data, error } = await client.storage.getBucket(cfg.bucket);
    if (!data && error) {
      const { error: createErr } = await client.storage.createBucket(cfg.bucket, {
        public: false,
      });
      if (createErr && !String(createErr.message || '').toLowerCase().includes('already exists')) {
        throw new Error(`Gagal menyiapkan bucket Supabase Storage (${cfg.bucket}): ${createErr.message}`);
      }
    }
    cachedBucketReady = true;
  })().catch((err) => {
    bucketInitPromise = null;
    throw err;
  });

  return bucketInitPromise;
}

function normalizeSafeRelPath(relPath: string): string {
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/')).replace(/^\/+/, '');
  if (!normalized || normalized === '.' || normalized.startsWith('..') || normalized.includes('/../')) {
    throw new Error('Path berkas tidak valid.');
  }
  return normalized;
}

function resolveLocalPath(area: StorageArea, relPath: string): string {
  const baseDir = area === 'documents' ? PRIVATE_DOCS_DIR : PRIVATE_AVATARS_DIR;
  const safeRel = normalizeSafeRelPath(relPath);
  const resolved = path.resolve(baseDir, safeRel);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Path berkas berada di luar direktori privat.');
  }
  return resolved;
}

function getBucketObjectKey(area: StorageArea, relPath: string): string {
  return `${area}/${normalizeSafeRelPath(relPath)}`;
}

export async function initStorage(): Promise<void> {
  if (isSupabaseStorageEnabled()) {
    await ensureBucketExists();
  }
}

export async function savePrivateFile(
  area: StorageArea,
  relPath: string,
  buffer: Buffer,
  mimeType: string
): Promise<void> {
  if (isSupabaseStorageEnabled()) {
    await ensureBucketExists();
    const cfg = getSupabaseStorageConfig();
    const client = getSupabaseClient();
    const key = getBucketObjectKey(area, relPath);
    const { error } = await client.storage.from(cfg.bucket).upload(key, buffer, {
      contentType: mimeType,
      upsert: true,
    });
    if (error) {
      throw new Error(`Gagal mengunggah berkas ke Supabase Storage: ${error.message}`);
    }
    return;
  }

  const absPath = resolveLocalPath(area, relPath);
  const parentDir = path.dirname(absPath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  fs.writeFileSync(absPath, buffer);
}

export async function readPrivateFile(area: StorageArea, relPath: string): Promise<Buffer | null> {
  if (isSupabaseStorageEnabled()) {
    await ensureBucketExists();
    const cfg = getSupabaseStorageConfig();
    const client = getSupabaseClient();
    const key = getBucketObjectKey(area, relPath);
    const { data, error } = await client.storage.from(cfg.bucket).download(key);
    if (error || !data) {
      return null;
    }
    const arrayBuffer = await data.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  const absPath = resolveLocalPath(area, relPath);
  if (!fs.existsSync(absPath)) {
    return null;
  }
  return fs.readFileSync(absPath);
}

export async function deletePrivateFile(area: StorageArea, relPath: string): Promise<void> {
  if (isSupabaseStorageEnabled()) {
    try {
      await ensureBucketExists();
      const cfg = getSupabaseStorageConfig();
      const client = getSupabaseClient();
      const key = getBucketObjectKey(area, relPath);
      await client.storage.from(cfg.bucket).remove([key]);
    } catch {
      // ignore cleanup errors
    }
    return;
  }

  try {
    const absPath = resolveLocalPath(area, relPath);
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
    }
  } catch {
    // ignore cleanup errors
  }
}

export async function deletePrivateFolder(area: StorageArea, folderRel: string): Promise<void> {
  if (isSupabaseStorageEnabled()) {
    try {
      await ensureBucketExists();
      const cfg = getSupabaseStorageConfig();
      const client = getSupabaseClient();
      const safeFolder = normalizeSafeRelPath(folderRel).replace(/\/+$/, '');
      const prefix = `${area}/${safeFolder}`;
      const { data: items } = await client.storage.from(cfg.bucket).list(prefix, { limit: 100 });
      if (items && items.length > 0) {
        const keys = items.filter((item) => item.name).map((item) => `${prefix}/${item.name}`);
        if (keys.length > 0) {
          await client.storage.from(cfg.bucket).remove(keys);
        }
      }
    } catch {
      // ignore folder cleanup errors
    }
    return;
  }

  try {
    const baseDir = area === 'documents' ? PRIVATE_DOCS_DIR : PRIVATE_AVATARS_DIR;
    const safeFolder = normalizeSafeRelPath(folderRel);
    const absDir = path.resolve(baseDir, safeFolder);
    if (absDir.startsWith(baseDir + path.sep) && fs.existsSync(absDir)) {
      fs.rmSync(absDir, { recursive: true, force: true });
    }
  } catch {
    // ignore folder cleanup errors
  }
}
