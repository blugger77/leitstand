// Datenbank der Benutzerverwaltung (DATA_DIR/iam.db): Benutzer, Gruppen, Berechtigungen, Sitzungen,
// API-Schlüssel, Einstellungen (Entra ID) und Audit-Protokoll.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL DEFAULT '',
    email         TEXT NOT NULL DEFAULT '',
    source        TEXT NOT NULL DEFAULT 'local',   -- local | entra
    ext_id        TEXT,                            -- Entra: Object-ID (oid)
    pw_hash       TEXT,
    totp_secret   TEXT,                            -- verschlüsselt
    totp_enabled  INTEGER NOT NULL DEFAULT 0,
    totp_step     INTEGER NOT NULL DEFAULT 0,
    superuser     INTEGER NOT NULL DEFAULT 0,
    disabled      INTEGER NOT NULL DEFAULT 0,
    builtin       INTEGER NOT NULL DEFAULT 0,      -- admin (Notfallzugang über ADMIN_PASSWORD)
    created_at    TEXT NOT NULL,
    last_login    TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_ext ON users (source, ext_id) WHERE ext_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS groups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    ext_id      TEXT                               -- verknüpfte Entra-Gruppe (Object-ID)
  );
  CREATE TABLE IF NOT EXISTS members (
    group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    via       TEXT NOT NULL DEFAULT 'local',       -- local | entra
    PRIMARY KEY (group_id, user_id, via)
  );
  -- Berechtigung: Benutzer oder Gruppe × Bereich (app | ipam | tenant) × Rolle
  CREATE TABLE IF NOT EXISTS grants (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    principal_kind TEXT NOT NULL,                  -- user | group
    principal_id   INTEGER NOT NULL,
    scope          TEXT NOT NULL,                  -- app | ipam | tenant
    scope_id       INTEGER,                        -- Mandant bei scope = tenant
    role           TEXT NOT NULL,
    UNIQUE (principal_kind, principal_id, scope, scope_id)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    expires_at  INTEGER NOT NULL,
    ip          TEXT NOT NULL DEFAULT '',
    agent       TEXT NOT NULL DEFAULT '',
    method      TEXT NOT NULL DEFAULT 'password'
  );
  CREATE TABLE IF NOT EXISTS api_keys (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    scope       TEXT NOT NULL,                     -- app | ipam | tenant
    scope_id    INTEGER,
    role        TEXT NOT NULL,
    expires_at  TEXT,
    created_at  TEXT NOT NULL,
    last_used   TEXT,
    revoked     INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at      TEXT NOT NULL,
    actor   TEXT NOT NULL DEFAULT '',
    ip      TEXT NOT NULL DEFAULT '',
    action  TEXT NOT NULL,
    detail  TEXT NOT NULL DEFAULT ''
  );
`;

export function openIamDb(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'iam.db'));
  db.exec(SCHEMA);
  // Ansicht als (Superuser testet Rechte): je Sitzung
  if (!db.prepare('PRAGMA table_info(sessions)').all().some(c => c.name === 'view_as')) db.exec('ALTER TABLE sessions ADD COLUMN view_as TEXT');
  return db;
}
