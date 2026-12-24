// Verschachtelbare Transaktionen: Nur die äußerste öffnet und schließt wirklich,
// innere laufen einfach mit (so können Aktionen andere Aktionen aufrufen).
const depth = new WeakMap();

export function transaction(db, fn) {
  const d = depth.get(db) || 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try {
      return fn();
    } finally {
      depth.set(db, d);
    }
  }
  db.exec('BEGIN');
  depth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth.set(db, 0);
  }
}

// Dasselbe für Code mit BEGIN/COMMIT/ROLLBACK in Blöcken: nur die äußerste Ebene öffnet, schließt bzw. verwirft wirklich.
// Eine innere Ebene verwirft nichts selbst – der Fehler läuft weiter und die äußerste Ebene macht ROLLBACK.
export function begin(db) {
  const d = depth.get(db) || 0;
  if (d === 0) db.exec('BEGIN');
  depth.set(db, d + 1);
}
export function commit(db) {
  const d = depth.get(db) || 1;
  depth.set(db, d - 1);
  if (d === 1) db.exec('COMMIT');
}
export function rollback(db) {
  const d = depth.get(db) || 1;
  depth.set(db, d - 1);
  if (d === 1) db.exec('ROLLBACK');
}
