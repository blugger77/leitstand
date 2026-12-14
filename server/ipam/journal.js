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

  // Trigger bei jedem Start neu anlegen, damit neue Spalten automatisch mitgeschrieben werden
  for (const tbl of tables) {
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
  }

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
    return Object.fromEntries(tables.map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
  }

  function createSnapshot(name, auto = false) {
    const data = dumpAll();
    const counts = Object.fromEntries(tables.map(t => [t, data[t].length]));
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
      // Neue Aktion verwirft, was rückgängig gemacht und nicht wiederholt wurde
      db.prepare('DELETE FROM changes WHERE batch IN (SELECT id FROM batches WHERE undone = 1)').run();
      db.prepare('DELETE FROM batches WHERE undone = 1').run();
      const id = Number(db.prepare('INSERT INTO batches (at, label) VALUES (?, ?)').run(new Date().toISOString(), label || null).lastInsertRowid);
      setBatch(id);
      try {
        const result = fn();
        if (!db.prepare('SELECT 1 FROM changes WHERE batch = ? LIMIT 1').get(id)) db.prepare('DELETE FROM batches WHERE id = ?').run(id);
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

  const lastDone = () => db.prepare('SELECT id, at, label FROM batches WHERE undone = 0 ORDER BY id DESC LIMIT 1').get();
  const nextRedo = () => db.prepare('SELECT id, at, label FROM batches WHERE undone = 1 ORDER BY id ASC LIMIT 1').get();

  // Rückgängig – optional bis einschließlich Aktion "to"
  function undo(to = null) {
    const list = to
      ? db.prepare('SELECT id FROM batches WHERE undone = 0 AND id >= ? ORDER BY id DESC').all(Number(to))
      : [lastDone()].filter(Boolean);
    if (!list.length) throw new JournalError('Nichts zum Rückgängigmachen');
    transaction(db, () => {
      for (const b of list) {
        apply(b.id, 'undo');
        db.prepare('UPDATE batches SET undone = 1 WHERE id = ?').run(b.id);
      }
    });
    return { undone: list.length, history: history() };
  }

  function redo() {
    const b = nextRedo();
    if (!b) throw new JournalError('Nichts zum Wiederholen');
    transaction(db, () => {
      apply(b.id, 'redo');
      db.prepare('UPDATE batches SET undone = 0 WHERE id = ?').run(b.id);
    });
    return { redone: 1, history: history() };
  }

  function history(limit = 0) {
    const out = { undo: lastDone() || null, redo: nextRedo() || null };
    if (limit) out.list = db.prepare('SELECT id, at, label, undone FROM batches ORDER BY id DESC LIMIT ?').all(limit);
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
      for (const t of [...tables].reverse()) db.prepare(`DELETE FROM ${t}`).run();
      for (const t of tables) for (const row of data[t] || []) insertRow(t, row);
    });
    return { restored: snap.name };
  }

  function removeSnapshot(id) {
    const info = db.prepare('DELETE FROM snapshots WHERE id = ?').run(Number(id));
    if (!info.changes) throw new JournalError('Gesicherter Stand nicht gefunden');
  }

  return {
    run, setLabel, touchedSpaces, undo, redo, history,
    createSnapshot, listSnapshots, restoreSnapshot, removeSnapshot,
    isUserError: e => e instanceof JournalError
  };
}
