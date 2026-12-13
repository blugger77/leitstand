import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

export const DEFAULT_SETTINGS = {
  title: 'Leitstand',
  accent: 'slate',
  background: '',
  backgroundDim: 70,
  backgroundBlur: 0,
  glassBlur: 18,
  cardOpacity: 35,
  shadow: 50,
  weatherLat: '',
  weatherLon: '',
  weatherName: '',
  showClock: true,
  searchUrl: 'https://duckduckgo.com/?q=',
  newTab: false
};

export function openDb(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'leitstand.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tabs (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      name    TEXT NOT NULL,
      sort    INTEGER NOT NULL DEFAULT 0,
      columns INTEGER NOT NULL DEFAULT 4
    );

    CREATE TABLE IF NOT EXISTS groups (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      tab_id  INTEGER NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      name    TEXT NOT NULL,
      sort    INTEGER NOT NULL DEFAULT 0,
      layout  TEXT NOT NULL DEFAULT 'column',
      columns INTEGER NOT NULL DEFAULT 4
    );

    CREATE TABLE IF NOT EXISTS tiles (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id     INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      kind         TEXT NOT NULL DEFAULT 'service',
      name         TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      url          TEXT NOT NULL DEFAULT '',
      icon         TEXT NOT NULL DEFAULT '',
      new_tab      INTEGER,
      sort         INTEGER NOT NULL DEFAULT 0,
      monitor      TEXT NOT NULL DEFAULT 'none',
      monitor_url  TEXT NOT NULL DEFAULT '',
      insecure     INTEGER NOT NULL DEFAULT 0,
      tool         TEXT,
      integration  TEXT,
      refresh      INTEGER NOT NULL DEFAULT 30,
      config_enc   TEXT,
      legacy_type  TEXT,
      legacy_enc   TEXT
    );
  `);
  return db;
}

export function getSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try { out[row.key] = JSON.parse(row.value); } catch { /* ungültiger Eintrag wird ignoriert */ }
  }
  return out;
}

export function saveSettings(db, values) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in values) stmt.run(key, JSON.stringify(values[key]));
  }
}

export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
