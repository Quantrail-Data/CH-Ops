// Contributors -> kathir dhasan, kathir Moorthy
// Copyright (C) 2026 Quantrail™ Data Private Limited
// appBackup.js - WAL-safe application data backup to S3, GCS or Azure Blob storage

import { log } from './logger.js';

import { Database } from 'bun:sqlite';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db, appSettings, alertRules, alertChannels, dashboards, charts, appUsers } from '../db/index.js';
import { executeQuery } from './clickhouse.js';
import { getClusterNodes } from './clusterUtils.js';
import { decrypt } from "./crypto.js";
import { storageFromProfile, rawBlobFunction, insertFileSql, storageLocation, hideSecrets } from "../../shared/backupSql.js";
import { formatVersion } from "../../shared/version.js";

const DB_DIR = path.join(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH || path.join(DB_DIR, 'chops.db');
const TEMP_DIR = path.join(DB_DIR, "tmp");
const CRYPTO_SALT_PATH = path.join(DB_DIR, "crypto.salt");

function pad(n) { return String(n).padStart(2, '0'); }

// Cluster nodes loaded from clusterUtils.getClusterNodes()

function getStorageProfiles() {
  try {
    const row = db.select().from(appSettings).where(eq(appSettings.key, 'backup_profiles')).get();
    if (row?.value) return JSON.parse(row.value);
  } catch {
    // No saved profiles. Use the default.
  }
  return [];
}

// Gives the storage details with decrypted keys. Never log or return them.
function getStorage(profile) {
  return storageFromProfile({
    ...profile,
    endpoint: decrypt(profile.endpoint),
    accessKeyId: decrypt(profile.accessKeyId),
    accessKey: decrypt(profile.accessKey),
  });
}

// Runs SQL that has storage keys in it. The error message must not show the keys.
async function runStorageQuery(sql, storage, node) {
  try {
    return await executeQuery({
      host: node.host, port: node.port, secure: !!node.secure,
      user: node.user, password: node.password, sql,
    });
  } catch (err) {
    // No cause: the original error can hold the storage secret.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(hideSecrets(err.message, storage));
  }
}

function buildTimestamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

// Count rows in each table for the manifest
function getTableCounts() {
  try {
    return {
      app_settings: db.select().from(appSettings).all().length,
      alert_rules: db.select().from(alertRules).all().length,
      alert_channels: db.select().from(alertChannels).all().length,
      dashboards: db.select().from(dashboards).all().length,
      charts: db.select().from(charts).all().length,
      app_users: db.select().from(appUsers).all().length,
    };
  } catch { return {}; }
}

// Get app version from version.json
function getAppVersion() {
  try {
    const versionPath = path.join(process.cwd(), 'version.json');
    return JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  } catch { return { display: 'unknown' }; }
}

// Create a WAL-safe snapshot and return the temp file path + size
function createSnapshot() {
  if (!fs.existsSync(DB_PATH)) throw new Error('Database file not found');
  if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

  const tempPath = path.join(TEMP_DIR, `snapshot-${Date.now()}.db`);
  const source = new Database(DB_PATH, { readonly: true });
  try {
    source.exec(`VACUUM INTO '${tempPath.replace(/'/g, "''")}'`);
  } finally {
    source.close();
  }

  // Kubernetes tokens are read-only cluster credentials, encrypted at rest with the same
  if (excludeK8sCredentials()) {
    const snapshot = new Database(tempPath);
    try {
      snapshot.exec("UPDATE k8s_connection SET token_enc = ''");
    } catch {
      // Table absent on a database that predates the Kubernetes feature.
    } finally {
      snapshot.close();
    }
  }

  const size = fs.statSync(tempPath).size;
  return { path: tempPath, size };
}

// app_setting['backup.exclude_k8s_credentials'], read at snapshot time so a change takes
function excludeK8sCredentials() {
  try {
    const row = db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'backup.exclude_k8s_credentials'))
      .get();
    return row?.value === 'true';
  } catch {
    return false;
  }
}

// Upload a file through ClickHouse®'s s3() or azureBlobStorage() table function.
// The file is stored as base64 text, so a restore must decode it with base64 -d.
async function uploadFile(filePath, fileKey, storage, node) {
  const base64 = fs.readFileSync(filePath).toString('base64');
  await runStorageQuery(insertFileSql(storage, fileKey, base64), storage, node);
}

// Write a JSON manifest alongside the backup
async function writeManifest(manifest, manifestKey, storage, node) {
  const json = JSON.stringify(manifest, null, 2);
  await runStorageQuery(insertFileSql(storage, manifestKey, json), storage, node);
}

// Create and upload a backup to the selected storage profile
export async function createAppBackup(profileName, backupType) {
  const profiles = getStorageProfiles();
  const profile = profiles.find((p) => p.name === profileName);

  if (!profile) {
    throw new Error(`Storage profile "${profileName}" not found`);
  }

  if (!fs.existsSync(CRYPTO_SALT_PATH)) {
    throw new Error(
      "Encryption salt file not found. Cannot create a restorable backup.",
    );
  }

  const nodes = getClusterNodes();

  if (!nodes.length) {
    throw new Error(
      "No cluster nodes configured. Need at least one node to upload via ClickHouse S3 function.",
    );
  }

  const node = nodes[0];
  const storage = getStorage(profile);
  const now = new Date();
  const ts = buildTimestamp(now);
  const backupKey = `chops-app-backups/${ts}.db`;
  const saltKey = `chops-app-backups/${ts}.salt`;
  const manifestKey = `chops-app-backups/${ts}.json`;

  // Create the WAL-safe database snapshot.
  const snapshot = createSnapshot();

  // Keep temporary files in the application's temp directory.
  if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }

  const saltSnapshotPath = path.join(TEMP_DIR, `crypto-salt-${ts}.salt`);

  try {
    // Capture the matching salt before uploading either artifact.
    fs.copyFileSync(CRYPTO_SALT_PATH, saltSnapshotPath);

    const saltSize = fs.statSync(saltSnapshotPath).size;

    // Upload database and salt.
    await uploadFile(snapshot.path, backupKey, storage, node);
    await uploadFile(saltSnapshotPath, saltKey, storage, node);

    // Publish the manifest only after both uploads succeed.
    const appVersion = getAppVersion();

    const manifest = {
      backup_id: ts,
      created_at: now.toISOString(),
      app_version: appVersion.version ? formatVersion(appVersion.version, appVersion.channel) : "unknown",
      file_size_bytes: snapshot.size,
      file_size_display:
        snapshot.size < 1024 * 1024
          ? `${(snapshot.size / 1024).toFixed(1)} KB`
          : `${(snapshot.size / (1024 * 1024)).toFixed(2)} MB`,
      profile_name: profileName,
      s3_path: storageLocation(storage, backupKey),
      crypto_salt_s3_path: storageLocation(storage, saltKey),
      crypto_salt_size_bytes: saltSize,
      table_counts: getTableCounts(),
      backup_type: backupType,
    };

    await writeManifest(manifest, manifestKey, storage, node);

    return manifest;
  } finally {
    // Always clean up both temporary files.
    try {
      fs.unlinkSync(snapshot.path);
    } catch {
      // The file is already gone.
    }

    try {
      fs.unlinkSync(saltSnapshotPath);
    } catch {
      // The file is already gone.
    }
  }
}

// List existing app backups by reading their manifests
export async function listAppBackups(profileName) {
  const profiles = getStorageProfiles();
  const profile = profiles.find(p => p.name === profileName);
  if (!profile) throw new Error(`Storage profile "${profileName}" not found`);

  const nodes = getClusterNodes();
  if (!nodes.length) throw new Error('No cluster nodes configured');
  const node = nodes[0];

  const storage = getStorage(profile);

  try {
    const sql = `SELECT data FROM ${rawBlobFunction(storage, 'chops-app-backups/*.json')} ORDER BY _path DESC`;
    const r = await runStorageQuery(sql, storage, node);

    if (!r.rows?.length) return [];

    return r.rows.map(row => {
      try { return JSON.parse(row.data); } catch { return null; }
    }).filter(Boolean);
  } catch (err) {
    // No backups yet or path not found
    if (err.message?.includes('not found') || err.message?.includes('NoSuchKey') || err.message?.includes('no objects')) return [];
    throw err;
  }
}

// Scheduled app backup - called from the backup scheduler
let schedulerInterval = null;

export function startAppBackupScheduler() {
  if (schedulerInterval) return;

  async function tick() {
    const now = new Date();
    if (now.getMinutes() !== 0) return; // only run at top of hour

    try {
      const configRow = db.select().from(appSettings).where(eq(appSettings.key, 'app_backup_config')).get();
      if (!configRow?.value) return;

      const config = JSON.parse(configRow.value);
      if (!config.enabled || !config.profileName) return;

      const hour = now.getHours();
      const day = now.getDay();

      // Check if it's time to run
      if (hour !== (Number.isInteger(config.backupHour) ? config.backupHour : 2)) return;
      if (config.frequency === 'weekly' && day !== (config.weekday || 0)) return;

      // Check if already ran this hour
      if (config.lastRunAt) {
        const last = new Date(config.lastRunAt);
        if (last.getHours() === hour && last.getDate() === now.getDate() && last.getMonth() === now.getMonth()) return;
      }

      log.info('Starting scheduled app backup', { profile: config.profileName });
      const manifest = await createAppBackup(config.profileName,"scheduled");

      // Update last run info
      const updated = { ...config, lastRunAt: now.toISOString(), lastRunStatus: 'ok', lastRunError: null, lastBackupId: manifest.backup_id };
      db.update(appSettings).set({ value: JSON.stringify(updated) }).where(eq(appSettings.key, 'app_backup_config')).run();

      log.info('App backup completed', { backupId: manifest.backup_id, size: manifest.file_size_display });
    } catch (err) {
      log.error('App backup failed', { error: err.message });
      try {
        const configRow = db.select().from(appSettings).where(eq(appSettings.key, 'app_backup_config')).get();
        if (configRow?.value) {
          const config = JSON.parse(configRow.value);
          const updated = { ...config, lastRunAt: now.toISOString(), lastRunStatus: 'error', lastRunError: err.message?.substring(0, 500) };
          db.update(appSettings).set({ value: JSON.stringify(updated) }).where(eq(appSettings.key, 'app_backup_config')).run();
        }
      } catch {
        // Saving the backup status is optional.
      }
    }
  }

  tick();
  schedulerInterval = setInterval(tick, 60000);
  log.info('App backup scheduler started (60s interval)');
}
