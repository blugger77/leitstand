import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { WEATHER_PAGE_DEFAULTS } from './weather.js';

export const DEFAULT_SETTINGS = {
  title: 'Leitstand',
  accent: 'slate',
  tint: 0,                   // Farbton der Akzentfarbe auf Karten und Hintergrund (0–40 %)
  background: '',
  backgroundDim: 70,
  backgroundBlur: 0,
  glassBlur: 18,
  cardOpacity: 35,
  shadow: 50,
  weatherLat: '',
  weatherLon: '',
  weatherName: '',
  weatherDays: 3,
  showClock: true,
  searchUrl: 'https://duckduckgo.com/?q=',
  newTab: false,
  // Layout
  pageWidth: 'normal',       // normal | wide | full
  columnsMode: 'tab',        // tab = Spalten laut Tab, auto = Bildschirmbreite füllen
  minColumn: 300,
  gap: 20,
  // Kacheln
  tileStyle: 'list',         // list | cards | icons
  listDividers: false,       // feine Trennlinien zwischen Kacheln (Darstellung Liste)
  tileAlign: 'free',         // free | rows (Zeilen gruppenübergreifend angleichen) | uniform (alle gleich hoch)
  equalGroups: false,        // Gruppen in einer Zeile gleich hoch
  radius: 16,
  tileScale: 100,
  iconScale: 100,            // Größe der Icons in den Kacheln (unabhängig von der Kachelgröße)
  showDescriptions: true,
  hoverFx: 'lift',           // none | lift | glow | zoom
  // Schrift & Uhr
  uiScale: 100,
  textOutline: 0,
  clockStyle: 'both',        // simple | flip | analog | both
  clockSeconds: false,
  clockScale: 100,
  showIp: true,              // interne und öffentliche IP unter der Uhr
  // Hintergrund
  bgSaturation: 100,
  bgRotate: 0,               // Minuten, 0 = keine Diashow
  // Tab-Wechsel
  tabBgFx: 'fade',           // none | fade | zoom
  tabBgDuration: 900,        // ms
  tabTileFx: 'fade',         // none | fade | slide | rise | zoom
  tabTileDuration: 350,      // ms
  tabHoverFx: 'color',       // Tab-Knöpfe: none | soft | color | underline | lift | glow
  designProfiles: [],
  weatherPage: WEATHER_PAGE_DEFAULTS,
  familyCalendar: { entity: '' }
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

    -- Verschlüsselte Zugangsdaten (z. B. Home-Assistant-Token), nie an den Browser
    CREATE TABLE IF NOT EXISTS secrets (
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
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      tab_id        INTEGER NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      name          TEXT NOT NULL,
      sort          INTEGER NOT NULL DEFAULT 0,
      layout        TEXT NOT NULL DEFAULT 'column',
      columns       INTEGER NOT NULL DEFAULT 4,
      widget        TEXT,
      widget_config TEXT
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
  migrate(db);
  return db;
}

// Spalten nachrüsten, die in früheren Versionen noch fehlten
function migrate(db) {
  const addColumn = (table, column, definition) => {
    const exists = db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('groups', 'widget', 'TEXT');
  addColumn('groups', 'widget_config', 'TEXT');
  // Darstellung der Kacheln je Gruppe ('' = wie im Design) und Kennzeichnung eingebaut/extern
  addColumn('groups', 'tile_style', "TEXT NOT NULL DEFAULT ''");
  addColumn('groups', 'mark_origin', 'INTEGER NOT NULL DEFAULT 0');
  // Sichtbarkeit je Kachel: JSON-Liste von Gruppen-IDs der Benutzerverwaltung (leer = alle)
  addColumn('tiles', 'visible_groups', "TEXT NOT NULL DEFAULT ''");
  // Zusatzlinks je Kachel: JSON-Liste [{ name, url, icon, monitor }]
  addColumn('tiles', 'links', "TEXT NOT NULL DEFAULT '[]'");
  // angezeigte Werte der Integration: JSON-Liste von Schlüsseln (leer = alle)
  addColumn('tiles', 'show', "TEXT NOT NULL DEFAULT ''");
  // eigener Hintergrund je Tab (leer = globaler Hintergrund)
  addColumn('tabs', 'background', "TEXT NOT NULL DEFAULT ''");
  // Farbe je Tab: Akzent ('' = global, Name einer Akzentfarbe oder #rrggbb) und Farbton (-1 = global)
  addColumn('tabs', 'accent', "TEXT NOT NULL DEFAULT ''");
  addColumn('tabs', 'tint', 'INTEGER NOT NULL DEFAULT -1');
  // Effekt beim Darüberfahren über den Tab-Knopf ('' = global)
  addColumn('tabs', 'hover', "TEXT NOT NULL DEFAULT ''");
  // Tab als Link: Klick öffnet die Adresse statt Kacheln zu zeigen ('' = normaler Tab); Ziel new | same
  addColumn('tabs', 'link', "TEXT NOT NULL DEFAULT ''");
  addColumn('tabs', 'link_target', "TEXT NOT NULL DEFAULT 'new'");
}

export function getSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (!(row.key in DEFAULT_SETTINGS)) continue;
    try {
      const value = JSON.parse(row.value);
      const def = DEFAULT_SETTINGS[row.key];
      out[row.key] = def && typeof def === 'object' && !Array.isArray(def) && value && typeof value === 'object'
        ? { ...def, ...value, ...(def.entities ? { entities: { ...def.entities, ...value.entities } } : {}) }
        : value;
    } catch { /* ungültiger Eintrag wird ignoriert */ }
  }
  return out;
}

export function saveSettings(db, values) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in values) stmt.run(key, JSON.stringify(values[key]));
  }
}

export function getSecret(db, key) {
  return db.prepare('SELECT value FROM secrets WHERE key = ?').get(key)?.value ?? null;
}

export function setSecret(db, key, value) {
  db.prepare('INSERT INTO secrets (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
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
