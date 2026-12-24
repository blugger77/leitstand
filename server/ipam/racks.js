// Rack-Dokumentation: Racks (Standort, Raum, Höhe in HE, Maße, Budgets) und ihre Einbauten
// (Vorder-/Rückseite, Lage und Höhe in HE, volle oder halbe Tiefe, 0-HE-Geräte seitlich).
// Ein Einbau mit voller Tiefe belegt beide Seiten; Überschneidungen werden abgewiesen.

import { transaction } from './tx.js';

export const RACK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS racks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    location_id INTEGER,
    tenant_id   INTEGER,
    room        TEXT NOT NULL DEFAULT '',
    row_pos     TEXT NOT NULL DEFAULT '',
    height_u    INTEGER NOT NULL DEFAULT 42,
    width_mm    INTEGER NOT NULL DEFAULT 600,
    depth_mm    INTEGER NOT NULL DEFAULT 1000,
    numbering   TEXT NOT NULL DEFAULT 'bottom',
    max_kg      REAL,
    power_w     REAL,
    vendor      TEXT NOT NULL DEFAULT '',
    model       TEXT NOT NULL DEFAULT '',
    asset       TEXT NOT NULL DEFAULT '',
    notes       TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT '',
    updated_by  TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS rack_items (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    rack_id    INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'server',
    face       TEXT NOT NULL DEFAULT 'front',
    u_pos      INTEGER,
    u_height   INTEGER NOT NULL DEFAULT 1,
    depth      TEXT NOT NULL DEFAULT 'full',
    side       TEXT NOT NULL DEFAULT '',
    vendor     TEXT NOT NULL DEFAULT '',
    model      TEXT NOT NULL DEFAULT '',
    serial     TEXT NOT NULL DEFAULT '',
    asset      TEXT NOT NULL DEFAULT '',
    ip         TEXT NOT NULL DEFAULT '',
    ports      INTEGER,
    power_w    REAL,
    weight_kg  REAL,
    device_id  INTEGER,
    status     TEXT NOT NULL DEFAULT 'active',
    notes      TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS rack_items_rack ON rack_items(rack_id);
`;

export const RACK_KINDS = ['server', 'switch', 'router', 'firewall', 'patch', 'storage', 'ups', 'pdu', 'shelf', 'cable', 'blank', 'kvm', 'other'];
const STATUS = ['active', 'planned', 'spare', 'retired'];

export function createRacks({ db, acl, fail, T, AccessError }) {
  db.exec(RACK_SCHEMA);
  // Raumansicht: Reihenfolge im Raum, Boden- oder Wandmontage (Unterkante über dem Boden);
  // Einbauten: waagrechte Lage und Breite als Anteil der 19"-Breite (Geräte nebeneinander, auf Fachböden)
  const addCols = (table, cols) => { const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)); for (const [c, d] of Object.entries(cols)) if (!have.has(c)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${d}`); };
  addCols('racks', { order_idx: 'INTEGER NOT NULL DEFAULT 0', mount: "TEXT NOT NULL DEFAULT 'floor'", mount_mm: 'INTEGER', color: "TEXT NOT NULL DEFAULT 'dark'", model_key: "TEXT NOT NULL DEFAULT ''",
    space_top_mm: 'INTEGER NOT NULL DEFAULT 0', space_bot_mm: 'INTEGER NOT NULL DEFAULT 0', entry_top: "TEXT NOT NULL DEFAULT 'none'", entry_bot: "TEXT NOT NULL DEFAULT 'none'", roof: "TEXT NOT NULL DEFAULT 'perf'", floor: "TEXT NOT NULL DEFAULT 'slots'",
    dark_inside: 'INTEGER NOT NULL DEFAULT 0', back_wall: "TEXT NOT NULL DEFAULT 'plain'", rail_color: "TEXT NOT NULL DEFAULT ''", rear_rails: 'INTEGER NOT NULL DEFAULT 1', rail_f_mm: 'INTEGER', rail_gap_mm: 'INTEGER' });
  addCols('rack_items', { up: 'INTEGER NOT NULL DEFAULT 0', color: "TEXT NOT NULL DEFAULT ''", x_frac: 'REAL NOT NULL DEFAULT 0', w_frac: 'REAL NOT NULL DEFAULT 1', show_name: 'INTEGER NOT NULL DEFAULT 1', model_key: "TEXT NOT NULL DEFAULT ''",
    // frei stehend (auf Fachboden/Gerät): Höhe und Abstand zur Unterkante der HE in mm; Belegung der Ports (Patchfeld) als JSON
    h_mm: 'REAL', lift_mm: 'REAL NOT NULL DEFAULT 0', port_map: "TEXT NOT NULL DEFAULT '{}'", layout: "TEXT NOT NULL DEFAULT '{}'" });
  const scope = tid => (tid ? `t:${tid}` : 'g');
  const tenantOfLoc = id => (id ? db.prepare('SELECT tenant_id FROM locations WHERE id = ?').get(Number(id))?.tenant_id ?? null : null);
  const needWrite = (acc, tid) => { if (!acl.canWrite(acc, scope(tid))) throw new AccessError(T('Keine Schreibrechte für {0}', acl.describe(scope(tid)))); };
  const rackRow = id => db.prepare('SELECT * FROM racks WHERE id = ?').get(Number(id));
  const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
  const num = (v, min, max) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) fail(T('Wert außerhalb des Bereichs ({0}–{1})', min, max)); return n; };
  const int = (v, min, max, def) => { if (v === null || v === undefined || v === '') return def; const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) fail(T('Wert außerhalb des Bereichs ({0}–{1})', min, max)); return n; };
  const pick = (v, list, def) => (list.includes(v) ? v : def);
  const locIn = v => {
    if (v === null || v === undefined || v === '') return null;
    const id = Number(v);
    if (!db.prepare('SELECT 1 FROM locations WHERE id = ?').get(id)) fail(T('Standort nicht gefunden'));
    return id;
  };
  const itemsOf = rid => db.prepare('SELECT * FROM rack_items WHERE rack_id = ? ORDER BY face, u_pos DESC, id').all(rid);
  const pubRack = r => ({ ...r, items: itemsOf(r.id) });

  // Erreichbarkeit je Einbau aus dem Ping im IPAM (über Gerät oder IP): true/false, null = unbekannt bzw. älter als 24 h.
  // Nur aus Bereichen, die der Benutzer lesen darf. Spätere Quellen (z. B. Port-Status vom Controller) kommen dazu.
  function onlineOf(acc, it) {
    const since = new Date(Date.now() - 864e5).toISOString();
    const rows = [];
    try {
      if (it.device_id) rows.push(...db.prepare('SELECT space_id, ping_ok, ping_at FROM addresses WHERE device_id = ?').all(it.device_id));
      const ip = String(it.ip || '').trim();
      if (ip) rows.push(...db.prepare('SELECT space_id, ping_ok, ping_at FROM addresses WHERE address = ?').all(ip));
    } catch { return null; }
    const fresh = rows.filter(a => a.ping_ok !== null && a.ping_at && a.ping_at >= since && acl.readScope(acc, acl.scopeOfSpace(a.space_id)));
    if (!fresh.length) return null;
    return fresh.some(a => Number(a.ping_ok) === 1);
  }

  // Live-Zustand aus dem Geräte-Monitoring (je IPAM-Gerät): erreichbar und Ports – wird nach dem Start gesetzt
  let liveOf = () => new Map();
  const setLive = fn => { liveOf = fn; };
  function list(acc) {
    let live = new Map();
    try { live = liveOf(acc); } catch { /* Monitoring nicht verfügbar */ }
    return db.prepare('SELECT * FROM racks ORDER BY order_idx, name COLLATE NOCASE, id').all().filter(r => acl.canRead(acc, r.tenant_id ?? null))
      .map(r => ({ ...r, items: itemsOf(r.id).map(it => {
        const lv = it.device_id ? live.get(it.device_id) : null;
        // Monitoring vor Ping: dort ist der Zustand frisch und je Port bekannt
        return { ...it, online: lv && lv.online !== null && lv.online !== undefined ? lv.online : onlineOf(acc, it), live_ports: lv?.ports || null, live_src: lv?.source || null, live_at: lv?.seen_at || null, health: lv?.health || null };
      }) }));
  }
  function rackFields(b, cur = {}) {
    const has = k => k in b;
    return {
      name: has('name') ? (str(b.name, 120) || fail(T('Name fehlt'))) : cur.name,
      room: has('room') ? str(b.room, 120) : cur.room ?? '',
      row_pos: has('row_pos') ? str(b.row_pos, 60) : cur.row_pos ?? '',
      height_u: has('height_u') ? int(b.height_u, 1, 60, 42) : cur.height_u ?? 42,
      width_mm: has('width_mm') ? int(b.width_mm, 300, 1200, 600) : cur.width_mm ?? 600,
      depth_mm: has('depth_mm') ? int(b.depth_mm, 200, 1600, 1000) : cur.depth_mm ?? 1000,
      numbering: has('numbering') ? pick(b.numbering, ['bottom', 'top'], 'bottom') : cur.numbering ?? 'bottom',
      max_kg: has('max_kg') ? num(b.max_kg, 0, 10000) : cur.max_kg ?? null,
      power_w: has('power_w') ? num(b.power_w, 0, 200000) : cur.power_w ?? null,
      vendor: has('vendor') ? str(b.vendor, 80) : cur.vendor ?? '',
      model: has('model') ? str(b.model, 80) : cur.model ?? '',
      asset: has('asset') ? str(b.asset, 80) : cur.asset ?? '',
      notes: has('notes') ? str(b.notes, 2000) : cur.notes ?? '',
      order_idx: has('order_idx') ? int(b.order_idx, 0, 10000, 0) : cur.order_idx ?? 0,
      mount: has('mount') ? pick(b.mount, ['floor', 'wall'], 'floor') : cur.mount ?? 'floor',
      mount_mm: has('mount_mm') ? int(b.mount_mm, 0, 5000, null) : cur.mount_mm ?? null,
      color: has('color') ? pick(b.color, ['dark', 'anthracite', 'grey', 'light', 'light-dark'], 'dark') : cur.color ?? 'dark',
      // Freiraum im Schrank über bzw. unter den Profilschienen (z. B. Kabeleinführung)
      space_top_mm: has('space_top_mm') ? int(b.space_top_mm, 0, 1000, 0) : cur.space_top_mm ?? 0,
      space_bot_mm: has('space_bot_mm') ? int(b.space_bot_mm, 0, 1000, 0) : cur.space_bot_mm ?? 0,
      entry_top: has('entry_top') ? pick(b.entry_top, ['none', 'brush', 'open'], 'none') : cur.entry_top ?? 'none',
      // Innenraum dunkel (unabhängig von der Farbe), Schienen: Farbe, hintere Schienen, Lage in der Tiefe
      dark_inside: has('dark_inside') ? (b.dark_inside === true || b.dark_inside === 1 || b.dark_inside === '1' ? 1 : 0) : cur.dark_inside ?? 0,
      rail_color: has('rail_color') ? pick(b.rail_color, ['', 'metal', 'grey', 'black', 'anthracite'], '') : cur.rail_color ?? '',
      rear_rails: has('rear_rails') ? (b.rear_rails === false || b.rear_rails === 0 || b.rear_rails === '0' ? 0 : 1) : cur.rear_rails ?? 1,
      rail_f_mm: has('rail_f_mm') ? int(b.rail_f_mm, 0, 1600, null) : cur.rail_f_mm ?? null,
      rail_gap_mm: has('rail_gap_mm') ? int(b.rail_gap_mm, 50, 1600, null) : cur.rail_gap_mm ?? null,
      back_wall: has('back_wall') ? pick(b.back_wall, ['plain', 'perf', 'slots', 'hex'], 'plain') : cur.back_wall ?? 'plain',
      roof: has('roof') ? pick(b.roof, ['perf', 'slots', 'none', 'fan', 'brush'], 'perf') : cur.roof ?? 'perf',
      floor: has('floor') ? pick(b.floor, ['perf', 'slots', 'none', 'fan', 'brush'], 'slots') : cur.floor ?? 'slots',
      entry_bot: has('entry_bot') ? pick(b.entry_bot, ['none', 'brush', 'open'], 'none') : cur.entry_bot ?? 'none',
      model_key: has('model_key') ? String(b.model_key || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 80) : cur.model_key ?? ''
    };
  }
  function create(acc, b, user) {
    const location_id = locIn(b.location_id);
    const tenant_id = location_id ? tenantOfLoc(location_id) : null;
    needWrite(acc, tenant_id);
    const f = rackFields({ name: b.name, ...b });
    // neues Rack ans Ende seines Raums
    if (!('order_idx' in b)) f.order_idx = (db.prepare('SELECT MAX(order_idx) AS m FROM racks WHERE IFNULL(location_id, 0) = ? AND room = ?').get(location_id || 0, f.room)?.m ?? -1) + 1;
    const r = db.prepare(`INSERT INTO racks (name, location_id, tenant_id, room, row_pos, height_u, width_mm, depth_mm, numbering, max_kg, power_w, vendor, model, asset, notes, order_idx, mount, mount_mm, color, model_key, space_top_mm, space_bot_mm, entry_top, entry_bot, roof, floor, back_wall, dark_inside, rail_color, rear_rails, rail_f_mm, rail_gap_mm, updated_at, updated_by)
      VALUES (@name, @location_id, @tenant_id, @room, @row_pos, @height_u, @width_mm, @depth_mm, @numbering, @max_kg, @power_w, @vendor, @model, @asset, @notes, @order_idx, @mount, @mount_mm, @color, @model_key, @space_top_mm, @space_bot_mm, @entry_top, @entry_bot, @roof, @floor, @back_wall, @dark_inside, @rail_color, @rear_rails, @rail_f_mm, @rail_gap_mm, @at, @by)`)
      .run({ ...f, location_id, tenant_id, at: new Date().toISOString(), by: String(user || '') });
    return pubRack(rackRow(r.lastInsertRowid));
  }
  function update(acc, id, b, user) {
    const cur = rackRow(id);
    if (!cur || !acl.canRead(acc, cur.tenant_id ?? null)) fail(T('Rack nicht gefunden'));
    needWrite(acc, cur.tenant_id);
    const location_id = 'location_id' in b ? locIn(b.location_id) : cur.location_id;
    const tenant_id = 'location_id' in b ? tenantOfLoc(location_id) : cur.tenant_id;
    if (tenant_id !== cur.tenant_id) needWrite(acc, tenant_id);
    const f = rackFields(b, cur);
    // Höhe ändern: HE kommen oben oder unten dazu bzw. fallen dort weg; die Geräte bleiben physisch, wo sie sind.
    // Liegt die Kante auf der Seite von HE 1, verschieben sich die Nummern aller Einbauten um die Differenz.
    const delta = f.height_u - cur.height_u;
    const edge = b.resize_edge === 'bottom' ? 'bottom' : 'top';
    const origin = cur.numbering === 'top' ? 'top' : 'bottom';
    const shift = delta && edge === origin ? delta : 0;
    const placed = itemsOf(cur.id).filter(o => o.u_pos !== null && o.u_pos !== undefined);
    const out = placed.filter(o => o.u_pos + shift < 1 || o.u_pos + shift + Math.max(1, o.u_height) - 1 > f.height_u);
    if (out.length) fail(T('Im wegfallenden Bereich {0} sind noch Einbauten: {1}', edge === 'top' ? T('oben') : T('unten'), out.map(o => o.name).join(', ')));
    transaction(db, () => {
      db.prepare(`UPDATE racks SET name=@name, location_id=@location_id, tenant_id=@tenant_id, room=@room, row_pos=@row_pos, height_u=@height_u, width_mm=@width_mm, depth_mm=@depth_mm,
        numbering=@numbering, max_kg=@max_kg, power_w=@power_w, vendor=@vendor, model=@model, asset=@asset, notes=@notes, order_idx=@order_idx, mount=@mount, mount_mm=@mount_mm, color=@color, model_key=@model_key, space_top_mm=@space_top_mm, space_bot_mm=@space_bot_mm, entry_top=@entry_top, entry_bot=@entry_bot, roof=@roof, floor=@floor, back_wall=@back_wall, dark_inside=@dark_inside, rail_color=@rail_color, rear_rails=@rear_rails, rail_f_mm=@rail_f_mm, rail_gap_mm=@rail_gap_mm, updated_at=@at, updated_by=@by WHERE id=@id`)
        .run({ ...f, location_id, tenant_id, at: new Date().toISOString(), by: String(user || ''), id: cur.id });
      if (shift) db.prepare('UPDATE rack_items SET u_pos = u_pos + ? WHERE rack_id = ? AND u_pos IS NOT NULL').run(shift, cur.id);
    });
    return pubRack(rackRow(cur.id));
  }
  function remove(acc, id) {
    const cur = rackRow(id);
    if (!cur) return { ok: true };
    needWrite(acc, cur.tenant_id);
    db.prepare('DELETE FROM rack_items WHERE rack_id = ?').run(cur.id);
    db.prepare('DELETE FROM racks WHERE id = ?').run(cur.id);
    return { ok: true };
  }

  // Belegung je Port: { "3": { to: "Büro OG Dose 3", used: true, note: "" } }
  function portMap(v) {
    let o = v;
    if (typeof v === 'string') { try { o = JSON.parse(v || '{}'); } catch { o = {}; } }
    const out = {};
    for (const [k, x] of Object.entries(o && typeof o === 'object' ? o : {}).slice(0, 400)) {
      // Schlüssel: 1…512 vorne, r1… hinten, p1… Steckdosen
      const m = /^([rp]?)(\d{1,3})$/.exec(String(k));
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 512 || !x || typeof x !== 'object') continue;
      const e = { to: str(x.to, 120), used: !!x.used, note: str(x.note, 200) };
      // Gegenseite: anderer Einbau und dessen Port (bei Steckdosen: das versorgte Gerät, port 'power')
      const pid = Number(x.peer?.id), pp = String(x.peer?.port ?? '');
      if (Number.isInteger(pid) && pid > 0 && /^([rp]?\d{1,3}|power)$/.test(pp)) e.peer = { id: pid, port: pp };
      if (e.to || e.used || e.note || e.peer) out[`${m[1]}${Number(m[2])}`] = e;
    }
    return JSON.stringify(out);
  }
  // ---- Einbauten
  function itemFields(b, cur = {}) {
    const has = k => k in b;
    const kind = has('kind') ? pick(b.kind, RACK_KINDS, 'other') : cur.kind ?? 'server';
    // 0 HE: seitlich montiert (z. B. senkrechte PDU) – belegt keine Höheneinheit
    const side = has('side') ? pick(b.side, ['', 'left', 'right'], '') : cur.side ?? '';
    return {
      name: has('name') ? (str(b.name, 120) || fail(T('Name fehlt'))) : cur.name,
      kind,
      face: has('face') ? pick(b.face, ['front', 'rear'], 'front') : cur.face ?? 'front',
      u_pos: side ? null : has('u_pos') ? int(b.u_pos, 1, 60, null) : cur.u_pos ?? null,
      // 0 HE nur für Fachböden (dünner Boden an einer HE-Grenze)
      u_height: has('u_height') ? int(b.u_height, kind === 'shelf' || side ? 0 : 1, 60, 1) : cur.u_height ?? 1,
      x_frac: has('x_frac') ? Math.round((num(b.x_frac, 0, 0.95) ?? 0) * 1000) / 1000 : cur.x_frac ?? 0,
      // Gerät aus dem Hersteller-Katalog (Schlüssel, z. B. ubnt-usw-pro-max-16-poe) – bestimmt die Zeichnung
      model_key: has('model_key') ? String(b.model_key || '').replace(/[^a-z0-9-]/g, '').slice(0, 80) : cur.model_key ?? '',
      h_mm: has('h_mm') ? num(b.h_mm, 5, 2000) : cur.h_mm ?? null,
      lift_mm: has('lift_mm') ? (num(b.lift_mm, 0, 2000) ?? 0) : cur.lift_mm ?? 0,
      port_map: has('port_map') ? portMap(b.port_map) : cur.port_map ?? '{}',
      layout: has('layout') ? layoutOf(b.layout) : cur.layout ?? '{}',
      // Name auf der Front (Typenschild) und dem Etikett hinten zeigen
      // Fachboden mit Winkeln nach oben: Blech unten in der HE, Geräte stehen in derselben HE
      // Farbe für Patchfeld, Rangierfeld, Blende, Fachboden ('' = Standard)
      color: has('color') ? pick(b.color, ['', 'light', 'grey', 'anthracite', 'black'], '') : cur.color ?? '',
      up: has('up') ? (b.up === true || b.up === 1 || b.up === '1' ? 1 : 0) : cur.up ?? 0,
      show_name: has('show_name') ? (b.show_name === false || b.show_name === 0 || b.show_name === '0' ? 0 : 1) : cur.show_name ?? 1,
      w_frac: has('w_frac') ? Math.round((num(b.w_frac, 0.05, 1) ?? 1) * 1000) / 1000 : cur.w_frac ?? 1,
      depth: has('depth') ? pick(b.depth, ['full', 'half'], 'full') : cur.depth ?? (['patch', 'blank', 'cable', 'shelf', 'pdu'].includes(kind) ? 'half' : 'full'),
      side,
      vendor: has('vendor') ? str(b.vendor, 80) : cur.vendor ?? '',
      model: has('model') ? str(b.model, 80) : cur.model ?? '',
      serial: has('serial') ? str(b.serial, 80) : cur.serial ?? '',
      asset: has('asset') ? str(b.asset, 80) : cur.asset ?? '',
      ip: has('ip') ? str(b.ip, 60) : cur.ip ?? '',
      ports: has('ports') ? int(b.ports, 0, 512, null) : cur.ports ?? null,
      power_w: has('power_w') ? num(b.power_w, 0, 100000) : cur.power_w ?? null,
      weight_kg: has('weight_kg') ? num(b.weight_kg, 0, 2000) : cur.weight_kg ?? null,
      device_id: has('device_id') ? (b.device_id ? Number(b.device_id) : null) : cur.device_id ?? null,
      status: has('status') ? pick(b.status, STATUS, 'active') : cur.status ?? 'active',
      notes: has('notes') ? str(b.notes, 2000) : cur.notes ?? ''
    };
  }
  // passt der Einbau? Bereich im Rack, keine Überschneidung (volle Tiefe belegt beide Seiten)
  // Lage im Rack in mm ab Unterkante (HE 1 unten): HE-Geräte ganze HE, frei stehende ab der Unterkante ihrer HE plus Abstand
  const MMU = 44.45;
  const isFree = it => Number(it.h_mm) > 0 && it.u_pos !== null && it.u_pos !== undefined;
  // Patchfeld-Aufbau: Medium, Stecker, Fasertyp, Reihen, Gruppen, Nummerierung
  const layoutOf = v => {
    let o = v;
    if (typeof v === 'string') { try { o = JSON.parse(v || '{}'); } catch { o = {}; } }
    if (!o || typeof o !== 'object') o = {};
    const one = (k, list) => (list.includes(o[k]) ? o[k] : undefined);
    const r = { media: one('media', ['cu', 'fiber']), conn: one('conn', ['rj45', 'keystone', 'lc', 'sc', 'mpo']), fiber: one('fiber', ['sm-upc', 'sm-apc', 'om1', 'om2', 'om3', 'om4', 'om5']),
      rows: [1, 2, 3, 4].includes(Number(o.rows)) ? Number(o.rows) : undefined, group: [0, 4, 6, 8, 12].includes(Number(o.group)) ? Number(o.group) : undefined, order: one('order', ['row', 'col']) };
    return JSON.stringify(Object.fromEntries(Object.entries(r).filter(([, x]) => x !== undefined)));
  };
  const PLATE_MM = 11; // Bodenblech mit Vorderkante
  const rangeMM = (rack, it) => {
    const H = rack.height_u;
    if (isFree(it)) { const b = (rack.numbering === 'top' ? H - it.u_pos : it.u_pos - 1) * MMU + (Number(it.lift_mm) || 0); return [b, b + Number(it.h_mm)]; }
    const uh = Math.max(1, it.u_height);
    const b = (rack.numbering === 'top' ? H - (it.u_pos + uh - 1) : it.u_pos - 1) * MMU;
    // Winkel nach oben: belegt ist nur das Bodenblech
    if (it.kind === 'shelf' && it.u_height > 0) return Number(it.up) ? [b, b + PLATE_MM] : [b + uh * MMU - PLATE_MM, b + uh * MMU];
    return [b, b + uh * MMU];
  };
  function checkFit(rack, f, selfId = null) {
    if (f.u_pos === null) return;
    if (isFree(f)) f.u_height = Math.max(1, Math.ceil(((Number(f.lift_mm) || 0) + Number(f.h_mm)) / MMU - 0.02));
    else f.lift_mm = 0;
    if ((f.x_frac ?? 0) + (f.w_frac ?? 1) > 1.001) fail(T('Lage und Breite ragen über die Rackbreite hinaus'));
    const top = f.u_pos + Math.max(1, f.u_height) - 1;
    const [fb, ft] = rangeMM(rack, f);
    if (fb < -0.5 || ft > rack.height_u * MMU + 0.5) fail(T('Passt nicht: HE {0}–{1}, das Rack hat {2} HE', f.u_pos, top, rack.height_u));
    if (f.u_height === 0 && !isFree(f)) return; // Fachboden ohne HE belegt keinen Platz
    for (const o of itemsOf(rack.id)) {
      if (o.id === selfId || o.u_pos === null || (o.u_height === 0 && !isFree(o))) continue;
      const sameSide = o.face === f.face || o.depth === 'full' || f.depth === 'full';
      if (!sameSide) continue;
      // nebeneinander erlaubt, solange sich die Breiten nicht überdecken
      const ox1 = o.x_frac ?? 0, ox2 = ox1 + (o.w_frac ?? 1), fx1 = f.x_frac ?? 0, fx2 = fx1 + (f.w_frac ?? 1);
      if (fx1 >= ox2 - 0.001 || ox1 >= fx2 - 0.001) continue;
      const [ob, ot] = rangeMM(rack, o);
      // aufeinander stehen ist erlaubt (Berührung), Überdecken nicht
      if (fb < ot - 0.5 && ob < ft - 0.5) fail(T('Dort ist schon „{0}“', o.name));
    }
  }
  function addItem(acc, rackId, b) {
    const rack = rackRow(rackId);
    if (!rack || !acl.canRead(acc, rack.tenant_id ?? null)) fail(T('Rack nicht gefunden'));
    needWrite(acc, rack.tenant_id);
    const f = itemFields({ name: b.name, ...b });
    checkFit(rack, f);
    const r = db.prepare(`INSERT INTO rack_items (rack_id, name, kind, face, u_pos, u_height, depth, side, x_frac, w_frac, show_name, up, color, model_key, h_mm, lift_mm, port_map, layout, vendor, model, serial, asset, ip, ports, power_w, weight_kg, device_id, status, notes, updated_at)
      VALUES (@rack_id, @name, @kind, @face, @u_pos, @u_height, @depth, @side, @x_frac, @w_frac, @show_name, @up, @color, @model_key, @h_mm, @lift_mm, @port_map, @layout, @vendor, @model, @serial, @asset, @ip, @ports, @power_w, @weight_kg, @device_id, @status, @notes, @at)`)
      .run({ ...f, rack_id: rack.id, at: new Date().toISOString() });
    db.prepare('UPDATE racks SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), rack.id);
    return db.prepare('SELECT * FROM rack_items WHERE id = ?').get(r.lastInsertRowid);
  }
  function updateItem(acc, id, b) {
    const cur = db.prepare('SELECT * FROM rack_items WHERE id = ?').get(Number(id)) || fail(T('Einbau nicht gefunden'));
    let rack = rackRow(cur.rack_id);
    needWrite(acc, rack.tenant_id);
    if (b.rack_id && Number(b.rack_id) !== cur.rack_id) { rack = rackRow(b.rack_id) || fail(T('Rack nicht gefunden')); needWrite(acc, rack.tenant_id); }
    const f = itemFields(b, cur);
    checkFit(rack, f, cur.id);
    db.prepare(`UPDATE rack_items SET rack_id=@rack_id, name=@name, kind=@kind, face=@face, u_pos=@u_pos, u_height=@u_height, depth=@depth, side=@side, x_frac=@x_frac, w_frac=@w_frac, show_name=@show_name, up=@up, color=@color, model_key=@model_key, h_mm=@h_mm, lift_mm=@lift_mm, port_map=@port_map, layout=@layout, vendor=@vendor, model=@model, serial=@serial,
      asset=@asset, ip=@ip, ports=@ports, power_w=@power_w, weight_kg=@weight_kg, device_id=@device_id, status=@status, notes=@notes, updated_at=@at WHERE id=@id`)
      .run({ ...f, rack_id: rack.id, at: new Date().toISOString(), id: cur.id });
    return db.prepare('SELECT * FROM rack_items WHERE id = ?').get(cur.id);
  }
  function removeItem(acc, id) {
    const cur = db.prepare('SELECT * FROM rack_items WHERE id = ?').get(Number(id));
    if (!cur) return { ok: true };
    needWrite(acc, rackRow(cur.rack_id)?.tenant_id ?? null);
    db.prepare('DELETE FROM rack_items WHERE id = ?').run(cur.id);
    return { ok: true };
  }
  // Reihenfolge der Racks eines Raums (Raumansicht: ziehen)
  function reorder(acc, ids) {
    const list0 = (Array.isArray(ids) ? ids : []).map(Number).slice(0, 500);
    list0.forEach((id, i) => { const r = rackRow(id); if (!r) return; needWrite(acc, r.tenant_id); db.prepare('UPDATE racks SET order_idx = ? WHERE id = ?').run(i, r.id); });
    return { ok: true };
  }
  // Rack klonen: leer, mit allen oder mit ausgewählten Einbauten (ids)
  function clone(acc, id, b, user) {
    const src = rackRow(id) || fail(T('Rack nicht gefunden'));
    if (!acl.canRead(acc, src.tenant_id ?? null)) fail(T('Rack nicht gefunden'));
    const { id: _id, updated_at: _u, updated_by: _b, order_idx: _o, asset: _as, ...rest } = src; // Kopie ans Ende des Raums, ohne Inventarnummer
    const copy = create(acc, { ...rest, name: str(b.name, 80) || `${src.name} (${T('Kopie')})`, location_id: 'location_id' in b ? b.location_id : src.location_id, room: 'room' in b ? b.room : src.room }, user);
    const want = b.items === 'all' ? null : Array.isArray(b.items) ? new Set(b.items.map(Number)) : new Set();
    for (const it of itemsOf(src.id)) {
      if (want && !want.has(it.id)) continue;
      const { id: _i, rack_id: _r, updated_at: _a, ...f } = it;
      db.prepare(`INSERT INTO rack_items (rack_id, name, kind, face, u_pos, u_height, depth, side, x_frac, w_frac, show_name, up, color, model_key, h_mm, lift_mm, port_map, layout, vendor, model, serial, asset, ip, ports, power_w, weight_kg, device_id, status, notes, updated_at)
        VALUES (@rack_id, @name, @kind, @face, @u_pos, @u_height, @depth, @side, @x_frac, @w_frac, @show_name, @up, @color, @model_key, @h_mm, @lift_mm, @port_map, @layout, @vendor, @model, @serial, @asset, @ip, @ports, @power_w, @weight_kg, @device_id, @status, @notes, @at)`)
        // Seriennummer, Inventarnummer und Netzplan-Gerät gehören zum Original, nicht zur Kopie
        .run({ ...f, serial: '', asset: '', device_id: null, rack_id: copy.id, at: new Date().toISOString() });
    }
    return { ...rackRow(copy.id), items: itemsOf(copy.id) };
  }
  // mehrere Einbauten gemeinsam um du HE verschieben (alles oder nichts)
  function shiftItems(acc, rackId, b) {
    const rack = rackRow(rackId);
    if (!rack || !acl.canRead(acc, rack.tenant_id ?? null)) fail(T('Rack nicht gefunden'));
    needWrite(acc, rack.tenant_id);
    const du = int(b.du, -60, 60, 0);
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isFinite));
    const mine = itemsOf(rack.id).filter(o => ids.has(o.id) && o.u_pos !== null && o.u_pos !== undefined);
    if (!mine.length || !du) return { ok: true, moved: 0 };
    transaction(db, () => {
      const upd = db.prepare('UPDATE rack_items SET u_pos = ?, updated_at = ? WHERE id = ?');
      const at = new Date().toISOString();
      for (const o of mine) upd.run(o.u_pos + du, at, o.id);
      // jede verschobene Lage gegen den neuen Stand prüfen; ein Fehler macht alles rückgängig
      for (const o of mine) {
        const n = itemsOf(rack.id).find(x => x.id === o.id);
        checkFit(rack, { ...n }, n.id);
      }
      db.prepare('UPDATE racks SET updated_at = ? WHERE id = ?').run(at, rack.id);
    });
    return { ok: true, moved: mine.length };
  }
  return { setLive, list, create, update, remove, addItem, updateItem, removeItem, reorder, clone, shiftItems };
}
