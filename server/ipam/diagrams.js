// Netzwerk-Diagramme: ein Diagramm = Bausteine mit Varianten + Werte für die Platzhalter.
// Gespeichert wird nur die Zusammenstellung (config) und die von Hand gesetzten Werte (vals);
// gezeichnet wird im Browser aus diesen Angaben und den Daten des Netzplans.

export const DIAGRAM_SCHEMA = `
  CREATE TABLE IF NOT EXISTS diagrams (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    location_id INTEGER,
    tenant_id   INTEGER,
    config      TEXT NOT NULL DEFAULT '{}',
    vals        TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT '',
    updated_by  TEXT NOT NULL DEFAULT ''
  );
`;

const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const MAX_JSON = 200000;

export function createDiagrams({ db, acl, fail, T, AccessError }) {
  db.exec(DIAGRAM_SCHEMA);
  const scope = tid => (tid ? `t:${tid}` : 'g');
  const row = id => db.prepare('SELECT * FROM diagrams WHERE id = ?').get(Number(id));
  const pub = r => ({ id: r.id, name: r.name, location_id: r.location_id, tenant_id: r.tenant_id, config: json(r.config, {}), vals: json(r.vals, {}), created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by });
  const tenantOfLoc = id => (id ? db.prepare('SELECT tenant_id FROM locations WHERE id = ?').get(Number(id))?.tenant_id ?? null : null);
  const needWrite = (acc, tid) => { if (!acl.canWrite(acc, scope(tid))) throw new AccessError(T('Keine Schreibrechte für {0}', acl.describe(scope(tid)))); };
  const obj = (v, what) => {
    if (v === undefined) return undefined;
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail(T('{0} ungültig', what));
    const s = JSON.stringify(v);
    if (s.length > MAX_JSON) fail(T('{0} zu groß', what));
    return s;
  };
  const nameIn = v => { const s = String(v ?? '').trim().slice(0, 120); if (!s) fail(T('Name fehlt')); return s; };
  const locIn = v => {
    if (v === null || v === undefined || v === '') return null;
    const id = Number(v);
    if (!db.prepare('SELECT 1 FROM locations WHERE id = ?').get(id)) fail(T('Standort nicht gefunden'));
    return id;
  };

  function list(acc) {
    return db.prepare('SELECT * FROM diagrams ORDER BY name COLLATE NOCASE, id').all().filter(r => acl.canRead(acc, r.tenant_id ?? null)).map(pub);
  }
  function get(acc, id) {
    const r = row(id);
    if (!r || !acl.canRead(acc, r.tenant_id ?? null)) fail(T('Diagramm nicht gefunden'));
    return pub(r);
  }
  function create(acc, b, user) {
    const location_id = locIn(b.location_id);
    const tenant_id = location_id ? tenantOfLoc(location_id) : (b.tenant_id ? Number(b.tenant_id) : null);
    needWrite(acc, tenant_id);
    const now = new Date().toISOString();
    const r = db.prepare('INSERT INTO diagrams (name, location_id, tenant_id, config, vals, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(nameIn(b.name), location_id, tenant_id, obj(b.config ?? {}, T('Aufbau')), obj(b.vals ?? {}, T('Werte')), now, now, String(user || ''));
    return get(acc, r.lastInsertRowid);
  }
  function update(acc, id, b, user) {
    const cur = row(id);
    if (!cur || !acl.canRead(acc, cur.tenant_id ?? null)) fail(T('Diagramm nicht gefunden'));
    needWrite(acc, cur.tenant_id);
    const location_id = 'location_id' in b ? locIn(b.location_id) : cur.location_id;
    const tenant_id = 'location_id' in b ? (location_id ? tenantOfLoc(location_id) : cur.tenant_id) : cur.tenant_id;
    if (tenant_id !== cur.tenant_id) needWrite(acc, tenant_id);
    db.prepare('UPDATE diagrams SET name = ?, location_id = ?, tenant_id = ?, config = ?, vals = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
      'name' in b ? nameIn(b.name) : cur.name, location_id, tenant_id,
      obj(b.config, T('Aufbau')) ?? cur.config, obj(b.vals, T('Werte')) ?? cur.vals,
      new Date().toISOString(), String(user || ''), cur.id);
    return get(acc, cur.id);
  }
  function remove(acc, id) {
    const cur = row(id);
    if (!cur) return { ok: true };
    needWrite(acc, cur.tenant_id);
    db.prepare('DELETE FROM diagrams WHERE id = ?').run(cur.id);
    return { ok: true };
  }
  return { list, get, create, update, remove };
}
