// Geräte im Netzplan: ein Gerät (z. B. „iPhone Benjamin“) hat einen eindeutigen Namen und eine oder mehrere MACs
// (z. B. eine je WLAN). Adressen gehören zu einem Gerät – fest (Reservierung) oder dynamisch (irgendeine IP aus dem Pool).
// Der Name des Geräts ist der Hostname seiner Adressen (und damit der DNS-Name).
//
// Wandert eine MAC auf eine neue IP, wird die alte dynamische Adresse nach einer Frist wieder frei („Bereinigung“).
// Reservierungen werden nie bereinigt.
import { T, raw } from './i18n.js';
import { cleanHost } from '../../public/ipam/dnsname.js';
import { parseAddr, keyOf } from '../../public/ipcore.js';

export const DEVICE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS devices (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id    INTEGER NOT NULL,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT '',
    owner       TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    macs        TEXT NOT NULL DEFAULT '[]',
    dynamic_dns INTEGER NOT NULL DEFAULT 1,
    updated_at  TEXT NOT NULL DEFAULT ''
  );
`;
// Standort, Hersteller, Modell und Seriennummer: das Gerät ist der eine Stammsatz für IPAM, Rack-Doku und Monitoring
export const DEVICE_COLUMNS = { addresses: { device_id: 'INTEGER' }, devices: { location_id: 'INTEGER', vendor: "TEXT NOT NULL DEFAULT ''", model: "TEXT NOT NULL DEFAULT ''", serial: "TEXT NOT NULL DEFAULT ''", lifecycle: "TEXT NOT NULL DEFAULT 'active'" } };
// Lebenszyklus (ITIL: Lifecycle eines CI): in Betrieb, Lager, ausgemustert
export const LIFECYCLES = ['active', 'stock', 'retired'];
export const DEVICE_KINDS = ['', 'phone', 'tablet', 'laptop', 'pc', 'server', 'vm', 'tv', 'printer', 'iot', 'network', 'camera', 'other'];

const hexOf = v => String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const macText = h => h.match(/../g).join(':');
const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const HOUR = 3600 * 1000;

export function createDevices({ db, store, journal, logger = console }) {
  const { fail } = store.internal;
  const pref = (k, d) => json(db.prepare('SELECT v FROM sync_prefs WHERE k = ?').get(k)?.v, d);
  const setPref = (k, v) => db.prepare('INSERT INTO sync_prefs (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));

  const requireDevice = id => db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(id)) || fail(T('Gerät nicht gefunden'));
  const publicOf = d => ({ ...d, macs: json(d.macs, []), dynamic_dns: !!d.dynamic_dns, lifecycle: d.lifecycle || 'active' });
  const list = () => db.prepare('SELECT * FROM devices ORDER BY space_id, name COLLATE NOCASE').all().map(publicOf);

  // MACs prüfen und vereinheitlichen (aa:bb:cc:dd:ee:ff), doppelte raus
  function cleanMacs(v) {
    const arr = Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/);
    const out = [];
    for (const m of arr) {
      const h = hexOf(m);
      if (!h) continue;
      if (h.length !== 12) fail(T('Ungültige MAC: {0}', raw(m)));
      if (!out.includes(macText(h))) out.push(macText(h));
    }
    return out.slice(0, 16);
  }
  // Name eindeutig im Bereich (verglichen wird der DNS-Name: „iPhone Benjamin“ = „iphone-benjamin“)
  function checkName(spaceId, name, selfId = null) {
    const n = String(name || '').trim();
    if (!n) fail(T('Name angeben'));
    if (n.length > 100) fail(T('Name zu lang'));
    const key = cleanHost(n);
    for (const d of db.prepare('SELECT id, name FROM devices WHERE space_id = ?').all(spaceId)) {
      if (d.id !== selfId && cleanHost(d.name) === key) fail(T('Den Namen „{0}“ hat schon das Gerät „{1}“', raw(n), raw(d.name)));
    }
    return n;
  }
  // Jede MAC nur an einem Gerät (im selben Bereich)
  function checkMacs(spaceId, macs, selfId = null) {
    for (const d of db.prepare('SELECT id, name, macs FROM devices WHERE space_id = ?').all(spaceId)) {
      if (d.id === selfId) continue;
      const other = json(d.macs, []);
      const dup = macs.find(m => other.includes(m));
      if (dup) fail(T('Die MAC {0} gehört schon zum Gerät „{1}“', dup, raw(d.name)));
    }
  }
  // Standort muss zum Mandanten des Bereichs passen: eigener oder globaler (globale nicht bei autarken Mandanten)
  const locOf = (v, spaceId) => {
    if (v === null || v === undefined || v === '') return null;
    const l = db.prepare('SELECT id, tenant_id FROM locations WHERE id = ?').get(Number(v)) || fail(T('Standort nicht gefunden'));
    const tid = db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(spaceId)?.tenant_id ?? null;
    const autark = tid ? !!db.prepare('SELECT autark FROM tenants WHERE id = ?').get(tid)?.autark : false;
    const lt = l.tenant_id ?? null;
    if (lt === tid || (lt === null && tid && !autark)) return l.id;
    fail(T('Der Standort gehört zu einem anderen Mandanten'));
  };
  function attrs(body, cur = {}) {
    const spaceId = Number(body.space_id ?? cur.space_id);
    if (!db.prepare('SELECT 1 FROM spaces WHERE id = ? AND is_template = 0').get(spaceId)) fail(T('Bereich nicht gefunden'));
    const name = checkName(spaceId, 'name' in body ? body.name : cur.name, cur.id ?? null);
    const macs = 'macs' in body ? cleanMacs(body.macs) : json(cur.macs, []);
    checkMacs(spaceId, macs, cur.id ?? null);
    const kind = 'kind' in body ? String(body.kind || '') : cur.kind || '';
    if (!DEVICE_KINDS.includes(kind)) fail(T('Unbekannte Geräteart'));
    return {
      space_id: spaceId, name, kind, macs: JSON.stringify(macs),
      owner: String('owner' in body ? body.owner || '' : cur.owner || '').trim().slice(0, 100),
      description: String('description' in body ? body.description || '' : cur.description || '').trim().slice(0, 500),
      dynamic_dns: 'dynamic_dns' in body ? (body.dynamic_dns ? 1 : 0) : cur.dynamic_dns ?? 1,
      location_id: 'location_id' in body ? locOf(body.location_id, spaceId) : cur.location_id ?? null,
      vendor: String('vendor' in body ? body.vendor || '' : cur.vendor || '').trim().slice(0, 80),
      model: String('model' in body ? body.model || '' : cur.model || '').trim().slice(0, 80),
      serial: String('serial' in body ? body.serial || '' : cur.serial || '').trim().slice(0, 80),
      lifecycle: 'lifecycle' in body ? (LIFECYCLES.includes(body.lifecycle) ? body.lifecycle : fail(T('Unbekannter Status'))) : cur.lifecycle || 'active'
    };
  }

  // Name des Geräts an allen seinen Adressen (Hostname = Gerätename)
  const syncNames = d => db.prepare("UPDATE addresses SET hostname = ?, updated_at = ? WHERE device_id = ? AND hostname != ?").run(d.name, nowIso(), d.id, d.name).changes;

  function create(body) {
    const a = attrs(body);
    return journal.run(`Gerät „${a.name}“ angelegt`, () => {
      const id = Number(db.prepare('INSERT INTO devices (space_id, name, kind, owner, description, macs, dynamic_dns, location_id, vendor, model, serial, lifecycle, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(a.space_id, a.name, a.kind, a.owner, a.description, a.macs, a.dynamic_dns, a.location_id, a.vendor, a.model, a.serial, a.lifecycle, nowIso()).lastInsertRowid);
      const d = requireDevice(id);
      if (Array.isArray(body.address_ids) && body.address_ids.length) link(d, body.address_ids);
      linkByMac(d);
      store.note('Gerät angelegt', a.name);
      return publicOf(requireDevice(id));
    });
  }

  function update(id, body) {
    const cur = requireDevice(id);
    const a = attrs(body, cur);
    return journal.run(`Gerät „${a.name}“ geändert`, () => {
      db.prepare('UPDATE devices SET space_id = ?, name = ?, kind = ?, owner = ?, description = ?, macs = ?, dynamic_dns = ?, location_id = ?, vendor = ?, model = ?, serial = ?, lifecycle = ?, updated_at = ? WHERE id = ?')
        .run(a.space_id, a.name, a.kind, a.owner, a.description, a.macs, a.dynamic_dns, a.location_id, a.vendor, a.model, a.serial, a.lifecycle, nowIso(), cur.id);
      const d = requireDevice(cur.id);
      // anderer Mandant: Geräte-Tests passen nicht mehr – Verknüpfung lösen, die Messung läuft eigenständig weiter
      const tenOf = sid => db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(sid)?.tenant_id ?? null;
      if (a.space_id !== cur.space_id && hasTable('probe_tests')) {
        const tn = tenOf(a.space_id);
        const r = db.prepare('UPDATE probe_tests SET device_id = NULL WHERE device_id = ? AND (tenant_id IS NOT ? )').run(cur.id, tn);
        if (r.changes) store.note('Geräte-Tests gelöst (anderer Mandant)', `${a.name}: ${r.changes}`);
      }
      // ausgemustert: Rack-Einbau mit ausmustern (Port-Alarme entfallen); wieder in Betrieb: Einbau wieder aktiv
      if (a.lifecycle !== (cur.lifecycle || 'active')) {
        if (a.lifecycle === 'retired') db.prepare("UPDATE rack_items SET status = 'retired' WHERE device_id = ? AND status != 'retired'").run(cur.id);
        else if ((cur.lifecycle || 'active') === 'retired') db.prepare("UPDATE rack_items SET status = 'active' WHERE device_id = ? AND status = 'retired'").run(cur.id);
      }
      const renamed = syncNames(d);
      linkByMac(d);
      store.note('Gerät geändert', `${a.name}${cur.name !== a.name ? ` (vorher ${cur.name}${renamed ? `, ${renamed} Adressen umbenannt` : ''})` : ''}`);
      return publicOf(d);
    });
  }

  // Gerät löschen – die Adressen bleiben (mit ihrem Hostnamen), gehören aber zu keinem Gerät mehr
  const hasTable = n => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(n);
  function remove(id) {
    const cur = requireDevice(id);
    return journal.run(`Gerät „${cur.name}“ gelöscht`, () => {
      db.prepare('UPDATE addresses SET device_id = NULL WHERE device_id = ?').run(cur.id);
      // Geräte-Tests der Probes laufen als eigenständige Messung weiter (ohne Gerätebezug); Rückgängig stellt ihn wieder her
      if (hasTable('probe_tests')) db.prepare('UPDATE probe_tests SET device_id = NULL WHERE device_id = ?').run(cur.id);
      db.prepare('DELETE FROM devices WHERE id = ?').run(cur.id);
      store.note('Gerät gelöscht', cur.name);
      return { ok: true };
    });
  }

  // Adressen an ein Gerät hängen: Hostname = Gerätename, MAC der Adresse kommt zu den MACs des Geräts
  function link(d, addressIds) {
    const macs = json(d.macs, []);
    let n = 0;
    for (const id of addressIds) {
      const a = db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(id));
      if (!a) continue;
      if (a.space_id !== d.space_id) fail(T('{0} liegt in einem anderen Bereich als das Gerät', a.address));
      const h = hexOf(a.mac);
      if (h.length === 12 && !macs.includes(macText(h))) {
        checkMacs(d.space_id, [macText(h)], d.id);
        macs.push(macText(h));
      }
      db.prepare('UPDATE addresses SET device_id = ?, hostname = ?, updated_at = ? WHERE id = ?').run(d.id, d.name, nowIso(), a.id);
      n++;
    }
    db.prepare('UPDATE devices SET macs = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(macs), nowIso(), d.id);
    return n;
  }
  // Adressen im Bereich, deren MAC zum Gerät gehört, ebenfalls zuordnen
  function linkByMac(d) {
    const macs = new Set(json(d.macs, []).map(hexOf));
    if (!macs.size) return 0;
    const ids = db.prepare("SELECT id, mac FROM addresses WHERE space_id = ? AND mac != '' AND (device_id IS NULL OR device_id != ?)").all(d.space_id, d.id)
      .filter(a => macs.has(hexOf(a.mac)) && !db.prepare('SELECT device_id FROM addresses WHERE id = ?').get(a.id).device_id).map(a => a.id);
    return ids.length ? link(requireDevice(d.id), ids) : 0;
  }

  // Adresse (IP) dem Gerät zuordnen, wenn sie im IPAM im Bereich des Geräts steht – z. B. die IP, die ein Geräte-Test misst.
  // Die MAC der Adresse kommt mit ans Gerät; die Adresse trägt danach den Gerätenamen als Hostnamen (wie bei „Zu Gerät …“).
  function attachAddress(deviceId, ip, { force = false } = {}) {
    const d = requireDevice(deviceId);
    const v = String(ip || '').trim();
    if (!v) return { ok: false, reason: 'leer' };
    let a = db.prepare('SELECT id, device_id, hostname, mac FROM addresses WHERE space_id = ? AND lower(address) = lower(?)').get(d.space_id, v);
    let created = '';
    if (!a) {
      // noch nicht im IPAM: im kleinsten passenden Netz des Bereichs anlegen (mit dem Gerätenamen als Hostnamen)
      const ad = parseAddr(v);
      if (!ad) return { ok: false, reason: 'keine IP-Adresse', address: v };
      const k = keyOf(ad.value);
      const net = db.prepare('SELECT id, network, prefix FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? ORDER BY prefix DESC LIMIT 1').get(d.space_id, ad.fam.v, k, k);
      if (!net) return { ok: false, reason: 'kein passendes Netz im IPAM', address: v };
      const row = store.createAddress({ space_id: d.space_id, address: v, hostname: d.name, status: 'used', description: '' });
      a = { id: row.id, device_id: null };
      created = `${net.network}/${net.prefix}`;
    }
    if (a.device_id === d.id) return { ok: true, already: true, address: v };
    if (a.device_id) return { ok: false, reason: 'gehört schon zu einem anderen Gerät', address: v, other: db.prepare('SELECT name FROM devices WHERE id = ?').get(a.device_id)?.name || '' };
    // Schutz: trägt die Adresse im IPAM einen anderen Namen oder eine fremde MAC, gehört sie vermutlich zu etwas anderem –
    // dann nur nach ausdrücklicher Bestätigung (force), sonst würde z. B. ein Handy umbenannt und seine MAC ans Gerät gehängt
    if (!created && !force) {
      const short = x => String(x || '').trim().toLowerCase().replace(/\.$/, '').split('.')[0];
      const nameOther = a.hostname && short(a.hostname) !== short(d.name);
      const devMacs = json(d.macs, []).map(hexOf);
      const macOther = a.mac && devMacs.length && !devMacs.includes(hexOf(a.mac));
      if (nameOther || macOther) return { ok: false, conflict: true, reason: 'Adresse gehört im IPAM zu etwas anderem', address: v, hostname: a.hostname || '', mac: a.mac || '' };
    }
    link(d, [a.id]);
    linkByMac(requireDevice(d.id));
    store.note('Adresse zum Gerät', `${d.name}: ${v}${created ? ` (neu in ${created})` : ''}`);
    return { ok: true, address: v, created };
  }
  // Aus markierten Adressen ein Gerät machen (oder an ein bestehendes hängen)
  function fromAddresses(body) {
    const ids = (body.address_ids || []).map(Number).filter(Boolean);
    if (!ids.length) fail(T('Keine Adressen ausgewählt'));
    const rows = ids.map(id => db.prepare('SELECT * FROM addresses WHERE id = ?').get(id)).filter(Boolean);
    if (!rows.length) fail(T('Keine Adressen ausgewählt'));
    if (new Set(rows.map(r => r.space_id)).size > 1) fail(T('Die Adressen liegen in verschiedenen Bereichen'));
    if (body.device_id) {
      const d = requireDevice(body.device_id);
      return journal.run(`Adressen zu „${d.name}“`, () => {
        const n = link(d, ids);
        store.note('Adressen zum Gerät', `${d.name}: ${n}`);
        return publicOf(requireDevice(d.id));
      });
    }
    const name = String(body.name || rows.find(r => r.hostname)?.hostname || '').trim();
    return create({ space_id: rows[0].space_id, name, kind: body.kind || '', owner: body.owner || '', macs: [], address_ids: ids });
  }
  // Bereiche der Adressen (für die Rechteprüfung)
  const spacesOfAddresses = ids => [...new Set((ids || []).map(id => db.prepare('SELECT space_id FROM addresses WHERE id = ?').get(Number(id))?.space_id).filter(Boolean))];
  function unlink(addressIds) {
    return journal.run('Adressen vom Gerät gelöst', () => {
      let n = 0;
      for (const id of addressIds || []) n += db.prepare('UPDATE addresses SET device_id = NULL, updated_at = ? WHERE id = ? AND device_id IS NOT NULL').run(nowIso(), Number(id)).changes;
      store.note('Adressen vom Gerät gelöst', String(n));
      return { unlinked: n };
    });
  }

  // Vorschläge: gleiche Namen bzw. gleiche MAC an mehreren Adressen ohne Gerät → zu einem Gerät zusammenfassen
  function suggestions(spaceId = null) {
    const rows = db.prepare(`SELECT id, space_id, address, hostname, mac, status, dhcp_res FROM addresses
      WHERE device_id IS NULL AND status != 'free' AND space_id IN (SELECT id FROM spaces WHERE is_template = 0) ${spaceId ? 'AND space_id = ?' : ''}`).all(...(spaceId ? [Number(spaceId)] : []));
    const groups = new Map();
    for (const a of rows) {
      const keys = [];
      if (a.hostname) keys.push(`n|${a.space_id}|${cleanHost(a.hostname)}`);
      if (hexOf(a.mac).length === 12) keys.push(`m|${a.space_id}|${hexOf(a.mac)}`);
      for (const k of keys) (groups.get(k) || groups.set(k, []).get(k)).push(a);
    }
    const devMacs = new Map();
    for (const d of db.prepare('SELECT * FROM devices').all()) for (const m of json(d.macs, [])) devMacs.set(`${d.space_id}|${hexOf(m)}`, d);
    const seen = new Set();
    const out = [];
    for (const [k, list] of groups) {
      // MAC gehört schon zu einem Gerät → zuordnen
      if (k.startsWith('m|')) {
        const dev = devMacs.get(k.slice(2));
        if (dev) { out.push({ kind: 'link', device_id: dev.id, device: dev.name, addresses: list.map(a => ({ id: a.id, address: a.address, hostname: a.hostname })) }); continue; }
      }
      if (list.length < 2) continue;
      const ids = list.map(a => a.id).sort((x, y) => x - y).join(',');
      if (seen.has(ids)) continue;
      seen.add(ids);
      out.push({ kind: 'merge', by: k.startsWith('n|') ? 'name' : 'mac', space_id: list[0].space_id, name: list.find(a => a.hostname)?.hostname || '', addresses: list.map(a => ({ id: a.id, address: a.address, hostname: a.hostname, mac: a.mac, dhcp_res: !!a.dhcp_res })) });
    }
    return out;
  }

  // ---------- Bereinigung: Gerät/MAC ist auf eine neue IP gewandert ----------

  // Einstellung je Bereich (damit jeder Mandant seine eigene Frist hat)
  const spaceIdsReal = () => db.prepare('SELECT id FROM spaces WHERE is_template = 0').all().map(r => r.id);
  const cleanupCfg = spaceId => {
    const c = pref(`cleanup:${Number(spaceId)}`, null) || pref('cleanup', {});
    return { enabled: c.enabled !== false, hours: Math.min(720, Math.max(1, Number(c.hours) || 24)) };
  };
  function setCleanup(spaceId, body) {
    const sp = db.prepare('SELECT id, name FROM spaces WHERE id = ? AND is_template = 0').get(Number(spaceId));
    if (!sp) fail(T('Bereich nicht gefunden'));
    const hours = Number(body.hours);
    if (!(hours >= 1 && hours <= 720)) fail(T('Frist zwischen 1 Stunde und 30 Tagen'));
    // Rechte prüft die Route (Bereich des Mandanten); im Journal/Accounting nachvollziehbar
    return journal.run(`Bereinigung „${sp.name}“: ${body.enabled === false ? 'aus' : `${hours} h`}`, () => {
      setPref(`cleanup:${sp.id}`, { enabled: body.enabled !== false, hours });
      store.note('Bereinigung eingestellt', `${sp.name}: ${body.enabled === false ? 'aus' : `${hours} h`}`);
      return cleanupCfg(sp.id);
    });
  }

  // Zuletzt gesehen je Adresse (aus den Beobachtungen aller Integrationen)
  function lastSeenMap() {
    const m = new Map();
    for (const r of db.prepare(`SELECT i.space_id, o.family, o.skey, MAX(o.last_seen) AS t FROM observations o JOIN integrations i ON i.id = o.integration_id
      GROUP BY i.space_id, o.family, o.skey`).all()) m.set(`${r.space_id}|${r.family}|${r.skey}`, r.t);
    return m;
  }

  // Kandidaten: je Gerät (sonst je MAC) die Adressen; die zuletzt gesehene bleibt, die übrigen dynamischen werden frei,
  // wenn sie länger als die Frist nicht mehr gesehen wurden und das Gerät inzwischen woanders gesehen wurde
  // Plan für einen Bereich (Vorlagen-Bereiche nie)
  function cleanupPlan(spaceId) {
    spaceId = Number(spaceId);
    const cfg = cleanupCfg(spaceId);
    if (!db.prepare('SELECT 1 FROM spaces WHERE id = ? AND is_template = 0').get(spaceId)) return { space_id: spaceId, cfg, items: [] };
    const seenAt = lastSeenMap();
    const cut = Date.now() - cfg.hours * HOUR;
    const devMac = new Map();
    for (const d of db.prepare('SELECT id, space_id, macs FROM devices WHERE space_id = ?').all(spaceId)) for (const m of json(d.macs, [])) devMac.set(`${d.space_id}|${hexOf(m)}`, d.id);
    const groups = new Map();
    // Gateways der Netze nie (Router haben in jedem VLAN dieselbe MAC)
    const gateways = new Set(db.prepare("SELECT gateway FROM nets WHERE space_id = ? AND gateway != ''").all(spaceId).map(n => n.gateway));
    // auch schon freie Adressen, die noch MAC, Namen oder Gerät der früheren Vergabe tragen (Lease abgelaufen)
    for (const a of db.prepare("SELECT id, space_id, family, skey, address, hostname, mac, status, dhcp_res, device_id, field_src FROM addresses WHERE space_id = ? AND (status IN ('used', 'dhcp') OR (status = 'free' AND (mac != '' OR hostname != '' OR device_id IS NOT NULL)))").all(spaceId)) {
      // Nur Adressen eines Geräts (vom Benutzer angelegt) – gleiche MAC allein heißt nicht „gleiches, umgezogenes Gerät“
      // (Router, Server mit mehreren VLANs auf einer Netzwerkkarte)
      const h = hexOf(a.mac);
      const dev = a.device_id || (h.length === 12 ? devMac.get(`${a.space_id}|${h}`) : null);
      if (!dev || gateways.has(a.address)) continue;
      // Nur dynamisch gelernte Adressen: Status DHCP oder vom Abgleich gesetzt – nie von Hand gepflegte
      const fs = json(a.field_src, {});
      if (a.status === 'free' ? !(fs.status || fs.mac || fs.hostname) : a.status !== 'dhcp' && !fs.status) continue;
      const key = `d|${dev}`;
      (groups.get(key) || groups.set(key, []).get(key)).push({ ...a, seen: seenAt.get(`${a.space_id}|${a.family}|${a.skey}`) || '' });
    }
    const out = [];
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const newest = list.reduce((x, a) => (a.seen > x.seen ? a : x), list[0]);
      if (!newest.seen) continue;
      for (const a of list) {
        if (a === newest || a.dhcp_res) continue;               // Reservierungen nie
        if (a.family !== newest.family) continue;               // IPv4 und IPv6 gelten nebeneinander
        if (!a.seen) continue;                                   // nie beobachtet (von Hand eingetragen): nicht anfassen
        // schon frei (Lease abgelaufen): Reste gleich wegräumen; sonst erst nach der Frist
        if (a.status !== 'free' && Date.parse(a.seen) > cut) continue;
        if (a.seen >= newest.seen) continue;
        out.push({ id: a.id, address: a.address, hostname: a.hostname, seen: a.seen || null, now: newest.address, now_seen: newest.seen, free: a.status === 'free' });
      }
    }
    return { space_id: spaceId, cfg, items: out };
  }

  // Bereinigen: ein Bereich (von Hand) oder alle Bereiche mit eingeschalteter Bereinigung (automatisch)
  function cleanup({ spaceId = null, force = false } = {}) {
    let freed = 0;
    const all = [];
    for (const id of spaceId ? [Number(spaceId)] : spaceIdsReal()) {
      const r = cleanupSpace(id, force);
      freed += r.freed;
      all.push(...r.items);
    }
    return { freed, items: all };
  }
  function cleanupSpace(spaceId, force) {
    const plan = cleanupPlan(spaceId);
    const { cfg } = plan;
    // Reste an schon freien Adressen räumen wir immer weg (die Vergabe ist vorbei), belegte nur mit eingeschalteter Bereinigung
    const items = cfg.enabled || force ? plan.items : plan.items.filter(x => x.free);
    if (!items.length) return { freed: 0, items: [] };
    journal.run(`Bereinigt: ${items.length} ${items.length === 1 ? 'alte Adresse' : 'alte Adressen'} (Gerät woanders gesehen)`, () => {
      for (const it of items) {
        db.prepare("UPDATE addresses SET status = 'free', mac = '', hostname = '', device_id = NULL, field_src = '{}', updated_at = ? WHERE id = ?").run(nowIso(), it.id);
      }
      store.note('Alte Adressen bereinigt', items.slice(0, 8).map(x => `${x.address} (${x.hostname || '–'}) → jetzt ${x.now}`).join(', ') + (items.length > 8 ? ' …' : ''));
    });
    return { freed: items.length, items };
  }

  // Beim Abgleich: neue/geänderte Adressen mit einer MAC eines Geräts bekommen Gerät und Namen
  function autoLink() {
    let n = 0;
    for (const d of db.prepare('SELECT * FROM devices').all()) {
      const macs = new Set(json(d.macs, []).map(hexOf));
      if (!macs.size) continue;
      const ids = db.prepare("SELECT id, mac FROM addresses WHERE space_id = ? AND device_id IS NULL AND mac != '' AND status != 'free'").all(d.space_id)
        .filter(a => macs.has(hexOf(a.mac))).map(a => a.id);
      if (ids.length) {
        journal.run(`Gerät „${d.name}“ erkannt`, () => { n += link(d, ids); store.note('Gerät erkannt', `${d.name}: ${ids.length} Adressen`); });
      }
    }
    return n;
  }

  return { list, create, update, remove, fromAddresses, attachAddress, unlink, spacesOfAddresses, spaceIdsReal, suggestions, cleanupCfg, setCleanup, cleanupPlan, cleanup, autoLink, requireDevice, KINDS: DEVICE_KINDS };
}
