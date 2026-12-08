// Copyright (C) 2026 Quantrail™ Data Private Limited
// author -> (kathir Moorthy, kathir dhasan, Praveen kumar)
// Initializes Drizzle ORM over SQLite, enabling WAL mode for concurrent operations and enforcing foreign keys.

import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import fs from 'fs';
import path from 'path';
import * as schema from './schema.js';

const DB_DIR = path.join(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH || path.join(DB_DIR, 'chops.db');

if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });

let sqlite;
try {
  sqlite = new Database(DB_PATH, { create: true });
  // Wait up to 30 s when another process (for example a second copy that runs
  // the migrations) has the write lock. This must be the first statement.
  sqlite.exec('PRAGMA busy_timeout = 30000');
  sqlite.exec('PRAGMA journal_mode = WAL');
  sqlite.exec('PRAGMA foreign_keys = ON');
} catch (err) {
  console.error(`Cannot open the CHOps database at ${DB_PATH}`);
  console.error(`  ${err.message}`);
  if (/locked|busy/i.test(err.message)) {
    console.error('  Another process kept the database locked for 30 seconds.');
    console.error('  Stop the other CHOps copies or tools that use this file, then start again.');
  } else {
    console.error('  The file exists but is not a SQLite database.');
    console.error('  Check the volume mount, or restore from a backup.');
  }
  process.exit(1);
}

// Schema changes are numbered migrations (db/migrations.js). migrate.js runs
// them at start, before the server takes requests.

export const db = drizzle(sqlite, { schema });

// Re-export schema tables for convenience.
// Explicit individual exports are used (instead of `export { } from './schema.js'`)

export const appSettings = schema.appSettings;
export const alertRules = schema.alertRules;
export const alertRuleNodeStates = schema.alertRuleNodeStates;
export const alertChannels = schema.alertChannels;
export const alertRuleChannels = schema.alertRuleChannels;
export const dashboards = schema.dashboards;
export const charts = schema.charts;
export const appUsers = schema.appUsers;

// Kubernetes support.
export const clusters = schema.clusters;
export const clusterNodes = schema.clusterNodes;
export const k8sConnections = schema.k8sConnections;
export const k8sHealthState = schema.k8sHealthState;
export const k8sHealthAlertConfigs = schema.k8sHealthAlertConfigs;
export const trustedCas = schema.trustedCas;
export const otelSources = schema.otelSources;
export const otelMappings = schema.otelMappings;
export const otelSavedViews = schema.otelSavedViews;

// The raw handle, for the cluster storage migration.
export const rawSqlite = sqlite;
export function assertDatabaseReadable(handle = sqlite) {
  const val = handle.query('SELECT 1').get();
  return val;
}