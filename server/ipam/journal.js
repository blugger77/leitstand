// Rückgängig/Wiederholen und Zeitmaschine für den Netzplan.
// SQLite-Trigger schreiben jede Änderung (alter und neuer Zeileninhalt) in "changes",
// gruppiert pro Aktion ("batches"). Rückgängig spielt eine Aktion rückwärts ab, Wiederholen vorwärts.
// Snapshots sichern den kompletten Stand und lassen sich (selbst rückgängig machbar) wiederherstellen.
import { transaction } from './tx.js';

const MAX_BATCHES = 300;
const MAX_AUTO_SNAPSHOTS = 30;
const AUTO_SNAPSHOT_HOURS = 24;

class JournalError extends Error {}

export function createJournal(db, tables) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS batches (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      at      TEXT NOT NULL,
      label   TEXT,
      undone  INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS changes (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      batch   INTEGER NOT NULL,
      tbl     TEXT NOT NULL,
      op      TEXT NOT NULL,
      old     TEXT,
      new     TEXT
    );
    CREATE INDEX IF NOT EXISTS changes_batch ON changes (batch);
    CREATE TABLE IF NOT EXISTS cur_batch (k INTEGER PRIMARY KEY CHECK (k = 1), batch INTEGER);
    INSERT OR IGNORE INTO cur_batch (k, batch) VALUES (1, NULL);
    UPDATE cur_batch SET batch = NULL;
    CREATE TABLE IF NOT EXISTS snapshots (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      at      TEXT NOT NULL,
      name    TEXT NOT NULL,
      auto    INTEGER NOT NULL DEFAULT 0,
      counts  TEXT NOT NULL DEFAULT '{}',
      data    TEXT NOT NULL
    );
  `);

  const columns = tbl => db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
  // Wer hat die Aktion ausgeführt, welche Bereiche (Mandanten/global) betrifft sie, wann rückgängig gemacht
  for (const [col, def] of [['user', "TEXT NOT NULL DEFAULT ''"], ['scope', "TEXT NOT NULL DEFAULT '[]'"], ['undone_at', 'TEXT']]) {
    if (!columns('batches').includes(col)) db.exec(`ALTER TABLE batches ADD COLUMN ${col} ${def}`);
  }

  // Rechte der laufenden Anfrage: { user, check(scopes), allowed(scopes) } – ohne (Taktgeber, Tests) ist alles erlaubt
  let ctx = null;
  let scoper = () => [];
  const withContext = (c, fn) => { const prev = ctx; ctx = c; try { return fn(); } finally { ctx = prev; } };
  const setScoper = fn => { scoper = fn; };
  // Aktionen von vor der Rechteverwaltung haben keinen Bereich – die darf nur der Superuser rückgängig machen
  const scopeList = b => { const l = JSON.parse(b.scope || '[]'); return l.length ? l : ['su']; };
  const allowed = b => !ctx || ctx.allowed(scopeList(b));

  // Trigger bei jedem Start neu anlegen, damit neue Spalten automatisch mitgeschrieben werden
  tables = [...tables];
  const addTriggers = list => { for (const tbl of list) {
    const cols = columns(tbl);
    const obj = prefix => `json_object(${cols.map(c => `'${c}', ${prefix}.${c}`).join(', ')})`;
    const when = 'WHEN (SELECT batch FROM cur_batch) IS NOT NULL';
    const ins = `INSERT INTO changes (batch, tbl, op, old, new) VALUES ((SELECT batch FROM cur_batch), '${tbl}'`;
    db.exec(`
      DROP TRIGGER IF EXISTS j_${tbl}_i; DROP TRIGGER IF EXISTS j_${tbl}_u; DROP TRIGGER IF EXISTS j_${tbl}_d;
      CREATE TRIGGER j_${tbl}_i AFTER INSERT ON ${tbl} ${when} BEGIN ${ins}, 'I', NULL, ${obj('NEW')}); END;
      CREATE TRIGGER j_${tbl}_u AFTER UPDATE ON ${tbl} ${when} BEGIN ${ins}, 'U', ${obj('OLD')}, ${obj('NEW')}); END;
      CREATE TRIGGER j_${tbl}_d AFTER DELETE ON ${tbl} ${when} BEGIN ${ins}, 'D', ${obj('OLD')}, NULL); END;
    `);
  } };
  addTriggers(tables);
  // weitere Tabellen später aufnehmen (z. B. Rack-Doku, deren Tabellen erst nach dem Journal entstehen)
  // snapshot: false – nur Rückgängig, nicht Zeitmaschine (z. B. Probe-Registrierung, Zugangsdaten: ein alter Stand würde Schlüssel zurückdrehen)
  const noSnap = new Set();
  function addTables(list, { snapshot = true } = {}) {
    const fresh = list.filter(tb => !tables.includes(tb));
    addTriggers(fresh);
    tables.push(...fresh);
    if (!snapshot) for (const tb of list) noSnap.add(tb);
  }
  const snapTables = () => tables.filter(tb => !noSnap.has(tb));

  const setBatch = id => db.prepare('UPDATE cur_batch SET batch = ?').run(id);
  const currentBatch = () => db.prepare('SELECT batch FROM cur_batch').get().batch;

  function insertRow(tbl, row) {
    const cols = columns(tbl).filter(c => c in row);
    db.prepare(`INSERT INTO ${tbl} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => row[c]));
  }

  // Nur die Spalten zurücksetzen, die sich in dieser Aktion geändert haben – spätere Änderungen
  // an anderen Spalten (z. B. Ping-Ergebnisse) bleiben so erhalten
  function updateRow(tbl, id, values, other) {
    const cols = columns(tbl).filter(c => c !== 'id' && c in values && values[c] !== other[c]);
    if (!cols.length) return;
    db.prepare(`UPDATE ${tbl} SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(c => values[c]), id);
  }

  function apply(batchId, direction) {
    const rows = db.prepare(`SELECT tbl, op, old, new FROM changes WHERE batch = ? ORDER BY id ${direction === 'undo' ? 'DESC' : 'ASC'}`).all(batchId);
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const r of rows) {
      const oldRow = r.old ? JSON.parse(r.old) : null;
      const newRow = r.new ? JSON.parse(r.new) : null;
      if (direction === 'undo') {
        if (r.op === 'I') db.prepare(`DELETE FROM ${r.tbl} WHERE id = ?`).run(newRow.id);
        else if (r.op === 'D') insertRow(r.tbl, oldRow);
        else updateRow(r.tbl, oldRow.id, oldRow, newRow);
      } else if (r.op === 'I') insertRow(r.tbl, newRow);
      else if (r.op === 'D') db.prepare(`DELETE FROM ${r.tbl} WHERE id = ?`).run(oldRow.id);
      else updateRow(r.tbl, newRow.id, newRow, oldRow);
    }
  }

  // ---------- Zeitmaschine ----------

  function dumpAll() {
    return Object.fromEntries(snapTables().map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
  }

  function createSnapshot(name, auto = false) {
    const data = dumpAll();
    const counts = Object.fromEntries(snapTables().map(t => [t, data[t].length]));
    const info = db.prepare('INSERT INTO snapshots (at, name, auto, counts, data) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), String(name || '').trim().slice(0, 120) || 'Gesicherter Stand', auto ? 1 : 0, JSON.stringify(counts), JSON.stringify(data));
    if (auto) {
      db.prepare(`DELETE FROM snapshots WHERE auto = 1 AND id NOT IN (SELECT id FROM snapshots WHERE auto = 1 ORDER BY id DESC LIMIT ${MAX_AUTO_SNAPSHOTS})`).run();
    }
    return Number(info.lastInsertRowid);
  }

  // Einmal am Tag vor der ersten Änderung automatisch sichern
  function autoSnapshot() {
    const last = db.prepare('SELECT at FROM snapshots WHERE auto = 1 ORDER BY id DESC LIMIT 1').get();
    if (last && Date.now() - Date.parse(last.at) < AUTO_SNAPSHOT_HOURS * 3600 * 1000) return;
    const hasData = tables.some(t => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get());
    if (hasData) createSnapshot(`Automatisch ${new Date().toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' })}`, true);
  }

  // ---------- Aktionen ----------

  // Eine Aktion ausführen und aufzeichnen; label kann während der Aktion mit setLabel verfeinert werden
  function run(label, fn) {
    if (currentBatch() !== null) return fn(); // schon innerhalb einer Aktion
    autoSnapshot();
    return transaction(db, () => {
      // Neue Aktion verwirft, was dieser Benutzer rückgängig gemacht und nicht wiederholt hat (eigene Bereiche)
      for (const b of db.prepare('SELECT id, scope FROM batches WHERE undone = 1').all().filter(allowed)) {
        db.prepare('DELETE FROM changes WHERE batch = ?').run(b.id);
        db.prepare('DELETE FROM batches WHERE id = ?').run(b.id);
      }
      const id = Number(db.prepare('INSERT INTO batches (at, label) VALUES (?, ?)').run(new Date().toISOString(), label || null).lastInsertRowid);
      setBatch(id);
      try {
        const result = fn();
        if (!db.prepare('SELECT 1 FROM changes WHERE batch = ? LIMIT 1').get(id)) db.prepare('DELETE FROM batches WHERE id = ?').run(id);
        else {
          // Rechte prüfen, bevor gespeichert wird (Fehler macht die ganze Aktion rückgängig)
          const scopes = scoper(id);
          ctx?.check(scopes);
          db.prepare('UPDATE batches SET user = ?, scope = ? WHERE id = ?').run(ctx?.user || '', JSON.stringify(scopes), id);
        }
        return result;
      } finally {
        setBatch(null);
        prune();
      }
    });
  }

  // Bereiche, deren Netze/Adressen in der laufenden Aktion geändert wurden
  function touchedSpaces() {
    const id = currentBatch();
    if (id === null) return new Set();
    return new Set(db.prepare("SELECT DISTINCT json_extract(coalesce(new, old), '$.space_id') AS s FROM changes WHERE batch = ? AND tbl IN ('nets', 'addresses')").all(id).map(r => r.s));
  }

  function setLabel(text) {
    const id = currentBatch();
    if (id !== null) db.prepare('UPDATE batches SET label = ? WHERE id = ? AND label IS NULL').run(text, id);
  }

  function prune() {
    const cut = db.prepare(`SELECT id FROM batches ORDER BY id DESC LIMIT 1 OFFSET ${MAX_BATCHES}`).get();
    if (!cut) return;
    db.prepare('DELETE FROM changes WHERE batch <= ?').run(cut.id);
    db.prepare('DELETE FROM batches WHERE id <= ?').run(cut.id);
  }

  // Rückgängig/Wiederholen je Benutzer: nur Aktionen in den eigenen Bereichen (Mandanten mit Schreibrecht)
  const lastDone = () => db.prepare('SELECT id, at, label, user, scope FROM batches WHERE undone = 0 ORDER BY id DESC').all().find(allowed);
  const nextRedo = () => db.prepare('SELECT id, at, label, user, scope FROM batches WHERE undone = 1 ORDER BY undone_at DESC, id ASC').all().find(allowed);
  const pub = b => (b ? { id: b.id, at: b.at, label: b.label, user: b.user } : null);

  // Zeilen einer Aktion; eine spätere, noch gültige Aktion an denselben Zeilen verhindert das Rückgängigmachen
  const rowsOf = id => new Set(db.prepare("SELECT tbl || ':' || json_extract(coalesce(new, old), '$.id') AS k FROM changes WHERE batch = ?").all(id).map(r => r.k));
  function blockedBy(b, laterThan, undoneState) {
    const mine = rowsOf(b.id);
    const others = db.prepare('SELECT id FROM batches WHERE undone = ? AND id > ? ORDER BY id').all(undoneState, laterThan);
    return others.some(o => [...rowsOf(o.id)].some(k => mine.has(k)));
  }

  // Rückgängig – die letzte eigene Aktion, optional alle bis einschließlich Aktion "to" (dann müssen alle erlaubt sein)
  function undo(to = null) {
    let list;
    if (to) {
      list = db.prepare('SELECT * FROM batches WHERE undone = 0 AND id >= ? ORDER BY id DESC').all(Number(to));
      if (list.some(b => !allowed(b))) throw new JournalError('Dazwischen liegen Änderungen in Bereichen ohne deine Schreibrechte');
    } else {
      const b = lastDone();
      if (b && blockedBy(b, b.id, 0)) throw new JournalError('Diese Einträge wurden danach von jemand anderem geändert – Rückgängig nicht möglich');
      list = [b].filter(Boolean);
    }
    if (!list.length) throw new JournalError('Nichts zum Rückgängigmachen');
    transaction(db, () => {
      for (const b of list) {
        apply(b.id, 'undo');
        db.prepare('UPDATE batches SET undone = 1, undone_at = ? WHERE id = ?').run(new Date().toISOString(), b.id);
      }
    });
    return { undone: list.length, history: history() };
  }

  function redo() {
    const b = nextRedo();
    if (!b) throw new JournalError('Nichts zum Wiederholen');
    if (blockedBy(b, b.id, 0)) throw new JournalError('Diese Einträge wurden inzwischen geändert – Wiederholen nicht möglich');
    transaction(db, () => {
      apply(b.id, 'redo');
      db.prepare('UPDATE batches SET undone = 0, undone_at = NULL WHERE id = ?').run(b.id);
    });
    return { redone: 1, history: history() };
  }

  // Verlauf: nur Aktionen, die der Benutzer sehen darf (ctx.readable)
  function history(limit = 0) {
    const out = { undo: pub(lastDone()), redo: pub(nextRedo()) };
    if (limit) {
      out.list = db.prepare('SELECT id, at, label, undone, user, scope FROM batches ORDER BY id DESC LIMIT ?').all(limit * 4)
        .filter(b => !ctx || ctx.readable(scopeList(b))).slice(0, limit)
        .map(b => ({ id: b.id, at: b.at, label: b.label, undone: b.undone, user: b.user, mine: allowed(b) }));
    }
    return out;
  }

  function listSnapshots() {
    return db.prepare('SELECT id, at, name, auto, counts FROM snapshots ORDER BY id DESC').all()
      .map(s => ({ ...s, auto: !!s.auto, counts: JSON.parse(s.counts) }));
  }

  function restoreSnapshot(id) {
    const snap = db.prepare('SELECT * FROM snapshots WHERE id = ?').get(Number(id));
    if (!snap) throw new JournalError('Gesicherter Stand nicht gefunden');
    const data = JSON.parse(snap.data);
    createSnapshot(`Automatisch vor Rückkehr zu „${snap.name}“`, true);
    run(`Zeitmaschine: zurück zu „${snap.name}“`, () => {
      db.exec('PRAGMA defer_foreign_keys = ON');
      const inSnap = snapTables().filter(t => Array.isArray(data[t]));
      for (const t of [...inSnap].reverse()) db.prepare(`DELETE FROM ${t}`).run();
      for (const t of inSnap) for (const row of data[t]) insertRow(t, row);
    });
    return { restored: snap.name };
  }

  function removeSnapshot(id) {
    const info = db.prepare('DELETE FROM snapshots WHERE id = ?').run(Number(id));
    if (!info.changes) throw new JournalError('Gesicherter Stand nicht gefunden');
  }

  return {
    run, setLabel, touchedSpaces, undo, redo, history, withContext, setScoper, currentUser: () => ctx?.user || '',
    createSnapshot, listSnapshots, restoreSnapshot, removeSnapshot, addTables,
    isUserError: e => e instanceof JournalError
  };
}
