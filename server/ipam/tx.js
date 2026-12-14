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
