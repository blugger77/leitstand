// Vorlagen für den Netzplan.
// Eine Vorlage ist ein Netz im Bereich „Vorlagen“ – samt Unternetzen und Adressen, bearbeitbar wie jedes Netz.
// Angewendet auf ein gleich großes Netz entstehen dort die Unternetze und Adressen, um den Abstand verschoben.
// Texte dürfen Variablen <name> enthalten (Werte pro Zielnetz) und Platzhalter {o1}–{o4}, {net},
// {name} (Name des Netzes, auf das die Vorlage angewendet ist) und {parent} (Name des Netzes darüber).
// Nur Felder, die die Vorlage ausfüllt, werden gesteuert; alles andere bleibt am Zielnetz frei.
import { parseAddr, keyOf, fmt } from '../../public/ipcore.js';
import { transaction } from './tx.js';
import { T } from './i18n.js';

const VAR_RE = /<([A-Za-z_][\w-]*)>/g;
const TEXT_NET = ['name', 'description', 'vlan_name', 'location', 'vlan_tpl'];
const TEXT_ADDR = ['hostname', 'description'];
const MAX_SEARCH = 200000;

export function createTemplates(db, store) {
  const { fail, log, requireNet, famOf, bigOf, insertNet, insideOf, applyUpdate, applyAddress, now, tenancy } = store.internal;

  const templateSpace = () => db.prepare('SELECT * FROM spaces WHERE is_template = 1 ORDER BY id LIMIT 1').get();
  const isTemplateNet = net => !!db.prepare('SELECT 1 FROM spaces WHERE id = ? AND is_template = 1').get(net.space_id);

  function ensureTemplateSpace() {
    const existing = templateSpace();
    if (existing) return existing;
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM spaces').get().m ?? 0) + 1;
    const id = Number(db.prepare("INSERT INTO spaces (name, description, sort, is_template) VALUES ('Templates', 'Networks here are templates – texts may contain variables such as <hostname>.', ?, 1)").run(sort).lastInsertRowid);
    return db.prepare('SELECT * FROM spaces WHERE id = ?').get(id);
  }

  // Variablen und Platzhalter ersetzen. Unbekannte Variablen bleiben sichtbar stehen.
  function render(textValue, vars, address, fam, names = {}) {
    let out = String(textValue ?? '').replace(VAR_RE, (m, key) => (Object.hasOwn(vars, key) && vars[key] !== '' ? String(vars[key]) : m));
    out = out.replace(/\{(name|parent)\}/g, (m, key) => names[key] ?? '');
    out = out.replace(/\{(o1|o2|o3|o4|net)([+-]\d+)?\}/g, (m, key, offset) => {
      if (key === 'net') return address;
      if (fam.v !== 4) return m;
      return String(Number(address.split('.')[Number(key[1]) - 1]) + Number(offset || 0));
    });
    return out;
  }

  // VLAN-Muster nach dem Einsetzen ausrechnen: „200+10“ → 210; muss 1–4094 ergeben
  function vlanFrom(textValue) {
    const t = String(textValue).replace(/\s+/g, '');
    if (/<[A-Za-z_][\w-]*>/.test(t)) return { ok: false, error: 'Variable ohne Wert' };
    if (!/^\d+([+-]\d+)*$/.test(t)) return { ok: false, error: `„${t}“ ist keine Zahl` };
    const value = t.match(/[+-]?\d+/g).reduce((sum, part) => sum + Number(part), 0);
    if (value < 1 || value > 4094) return { ok: false, error: `${value} liegt nicht zwischen 1 und 4094` };
    return { ok: true, value };
  }

  // Alle Variablennamen, die in einer Vorlage vorkommen
  function variablesOf(tpl) {
    const names = new Set();
    const scan = v => { for (const m of String(v ?? '').matchAll(VAR_RE)) names.add(m[1]); };
    for (const n of [tpl, ...insideOf(tpl)]) TEXT_NET.forEach(f => scan(n[f]));
    for (const a of addressesIn(tpl)) TEXT_ADDR.forEach(f => scan(a[f]));
    return [...names];
  }

  const addressesIn = net => db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? ORDER BY skey')
    .all(net.space_id, net.family, net.skey, net.ekey);

  const overlapsIn = (spaceId, family, skey, ekey) => !!db.prepare('SELECT 1 FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? LIMIT 1')
    .get(spaceId, family, ekey, skey);

  // ---------- Als Vorlage speichern ----------

  function saveAsTemplate(netId, body) {
    const src = requireNet(netId);
    if (isTemplateNet(src)) fail(T('Das ist bereits eine Vorlage'));
    const fam = famOf(src);
    const space = ensureTemplateSpace();
    // Freien, gleich großen Block im Vorlagen-Bereich suchen (bevorzugt dieselbe Adresse)
    const size = 1n << BigInt(fam.bits - src.prefix);
    let base = bigOf(src);
    const max = (1n << BigInt(fam.bits)) - size;
    let tries = 0;
    while (overlapsIn(space.id, fam.v, keyOf(base), keyOf(base + size - 1n))) {
      base = base >= max ? 0n : base + size;
      if (++tries > MAX_SEARCH) fail(T('Im Vorlagen-Bereich ist kein Platz für ein Netz dieser Größe'));
    }
    const delta = base - bigOf(src);
    const shift = t => { const a = t ? parseAddr(t) : null; return a ? fmt(fam, a.value + delta) : ''; };
    const attrsOf = n => ({ name: n.name, description: n.description, status: n.status, vlan_id: n.vlan_id, vlan_tpl: n.vlan_tpl, vlan_name: n.vlan_name, location: n.location, gateway: shift(n.gateway) });
    let root;
    transaction(db, () => {
      root = insertNet(space.id, fam, base, src.prefix, { ...attrsOf(src), name: String(body.name || src.name || 'Vorlage').slice(0, 200) });
      // Mandant der Vorlage: wie gewählt, sonst der des Quell-Bereichs (leer = für alle Mandanten)
      const tenant = 'tenant_id' in body ? tenancy.tenantRef(body.tenant_id) : tenancy.spaceTenant(src.space_id);
      db.prepare('UPDATE nets SET tenant_id = ? WHERE id = ?').run(tenant, root.id);
      root = { ...root, tenant_id: tenant };
      for (const k of insideOf(src)) insertNet(space.id, fam, bigOf(k) + delta, k.prefix, attrsOf(k));
      const ins = db.prepare('INSERT INTO addresses (space_id, family, address, skey, hostname, description, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const a of addressesIn(src)) {
        const v = parseAddr(a.address).value + delta;
        ins.run(space.id, fam.v, fmt(fam, v), keyOf(v), a.hostname, a.description, a.status, now());
      }
    });
    log('Vorlage erstellt', `${root.name} (${root.network}/${root.prefix}) aus ${src.network}/${src.prefix}`);
    return root;
  }

  // ---------- Anwenden und abgleichen ----------

  function linkOf(netId) {
    const l = db.prepare('SELECT * FROM tpl_links WHERE net_id = ?').get(Number(netId));
    return l ? { ...l, vars: JSON.parse(l.vars || '{}') } : null;
  }

  function cleanVars(vars) {
    const out = {};
    for (const [k, v] of Object.entries(vars && typeof vars === 'object' ? vars : {})) {
      if (/^[A-Za-z_][\w-]*$/.test(k)) out[k] = String(v ?? '').slice(0, 200);
    }
    return out;
  }

  function applyTemplate(netId, body) {
    const target = requireNet(netId);
    const tpl = requireNet(body.tpl_id);
    if (!isTemplateNet(tpl)) fail(T('Das gewählte Netz ist keine Vorlage'));
    if (isTemplateNet(target)) fail(T('Vorlagen lassen sich nicht auf Vorlagen anwenden'));
    if (tpl.family !== target.family || tpl.prefix !== target.prefix) fail(T('Die Vorlage passt nur auf /{0}-Netze', tpl.prefix));
    if (!tenancy.compatible(tenancy.spaceTenant(target.space_id), tpl.tenant_id ?? null)) fail(T('Die Vorlage gehört zu Mandant „{0}“', tenancy.tenantName(tpl.tenant_id)));
    const vars = cleanVars(body.vars);
    const existing = linkOf(target.id);
    if (existing) db.prepare('UPDATE tpl_links SET tpl_id = ?, vars = ? WHERE net_id = ?').run(tpl.id, JSON.stringify(vars), target.id);
    else db.prepare('INSERT INTO tpl_links (net_id, tpl_id, vars) VALUES (?, ?, ?)').run(target.id, tpl.id, JSON.stringify(vars));
    const result = syncLink(target.id);
    if (result.warnings.length) log('Vorlage: Hinweise', result.warnings.slice(0, 10).join('; '));
    log('Vorlage angewendet', `${tpl.name || `${tpl.network}/${tpl.prefix}`} → ${target.network}/${target.prefix}: ${result.nets} Netze, ${result.addresses} Adressen`);
    return result;
  }

  function setVariables(netId, body) {
    const link = linkOf(netId);
    if (!link) fail(T('Dieses Netz ist mit keiner Vorlage verknüpft'));
    db.prepare('UPDATE tpl_links SET vars = ? WHERE net_id = ?').run(JSON.stringify(cleanVars(body.vars)), link.net_id);
    const result = syncLink(link.net_id);
    if (result.warnings.length) log('Vorlage: Hinweise', result.warnings.slice(0, 10).join('; '));
    const target = requireNet(link.net_id);
    log('Vorlagen-Variablen geändert', `${target.network}/${target.prefix}`);
    return result;
  }

  // Verknüpfung lösen: erzeugte Netze/Adressen bleiben (als normale Einträge) oder werden entfernt
  function unlink(netId, body) {
    const link = linkOf(netId);
    if (!link) fail(T('Dieses Netz ist mit keiner Vorlage verknüpft'));
    const target = requireNet(link.net_id);
    transaction(db, () => {
      if (body.remove) {
        db.prepare('DELETE FROM nets WHERE tpl_link = ?').run(link.net_id);
        db.prepare('DELETE FROM addresses WHERE tpl_link = ?').run(link.net_id);
      } else {
        db.prepare('UPDATE nets SET tpl_link = NULL, tpl_src = NULL WHERE tpl_link = ?').run(link.net_id);
        db.prepare('UPDATE addresses SET tpl_link = NULL, tpl_src = NULL WHERE tpl_link = ?').run(link.net_id);
      }
      db.prepare('DELETE FROM tpl_links WHERE net_id = ?').run(link.net_id);
    });
    log('Vorlage gelöst', `${target.network}/${target.prefix}${body.remove ? ' (erzeugte Einträge entfernt)' : ''}`);
    return { ok: true };
  }

  // Namen für {name} und {parent}: Zielnetz und das nächstgrößere Netz darüber
  function namesOf(target) {
    const parent = db.prepare('SELECT name FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? AND prefix < ? ORDER BY prefix DESC LIMIT 1')
      .get(target.space_id, target.family, target.skey, target.ekey, target.prefix);
    return { name: target.name || '', parent: parent?.name || '' };
  }

  // Zielnetz an seine Vorlage angleichen
  function syncLink(netId) {
    const link = linkOf(netId);
    if (!link) return { nets: 0, addresses: 0 };
    const target = db.prepare('SELECT * FROM nets WHERE id = ?').get(link.net_id);
    const tpl = db.prepare('SELECT * FROM nets WHERE id = ?').get(link.tpl_id);
    if (!target || !tpl || target.family !== tpl.family || target.prefix !== tpl.prefix) return { nets: 0, addresses: 0 };
    const fam = famOf(tpl);
    const names = namesOf(target);
    db.prepare('UPDATE tpl_links SET names = ? WHERE net_id = ? AND names IS NOT ?').run(JSON.stringify(names), link.net_id, JSON.stringify(names));
    const delta = bigOf(target) - bigOf(tpl);
    const shift = t => { const a = t ? parseAddr(t) : null; return a ? fmt(fam, a.value + delta) : ''; };
    const seenNets = new Set();
    const seenAddrs = new Set();
    const warnings = [];
    transaction(db, () => {
      for (const k of insideOf(tpl)) {
        const network = bigOf(k) + delta;
        const address = fmt(fam, network);
        const managed = {};
        for (const f of TEXT_NET) if (f !== 'vlan_tpl' && k[f]) managed[f] = render(k[f], link.vars, address, fam, names);
        if (k.vlan_tpl) {
          const vid = vlanFrom(render(k.vlan_tpl, link.vars, address, fam, names));
          if (vid.ok) managed.vlan_id = vid.value;
          else warnings.push(`${address}/${k.prefix}: VLAN „${k.vlan_tpl}“ → ${vid.error}`);
        } else if (k.vlan_id !== null && k.vlan_id !== undefined) managed.vlan_id = k.vlan_id;
        if (k.status && k.status !== 'free') managed.status = k.status;
        if (k.gateway) managed.gateway = shift(k.gateway);
        let row = db.prepare('SELECT * FROM nets WHERE tpl_link = ? AND tpl_src = ?').get(link.net_id, k.id)
          || db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey = ? AND prefix = ?').get(target.space_id, fam.v, keyOf(network), k.prefix);
        if (row) applyUpdate(row, managed);
        else row = insertNet(target.space_id, fam, network, k.prefix, { name: '', description: '', status: 'free', vlan_id: null, vlan_name: '', location: '', gateway: '', ...managed });
        db.prepare('UPDATE nets SET tpl_link = ?, tpl_src = ? WHERE id = ?').run(link.net_id, k.id, row.id);
        seenNets.add(row.id);
      }
      for (const a of addressesIn(tpl)) {
        const value = parseAddr(a.address).value + delta;
        const address = fmt(fam, value);
        const managed = {};
        for (const f of TEXT_ADDR) if (a[f]) managed[f] = render(a[f], link.vars, address, fam, names);
        if (a.status) managed.status = a.status;
        let row = db.prepare('SELECT * FROM addresses WHERE tpl_link = ? AND tpl_src = ?').get(link.net_id, a.id)
          || db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey = ?').get(target.space_id, fam.v, keyOf(value));
        if (row) applyAddress(row, managed);
        else {
          const id = Number(db.prepare('INSERT INTO addresses (space_id, family, address, skey, hostname, description, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(target.space_id, fam.v, address, keyOf(value), managed.hostname || '', managed.description || '', managed.status || 'used', now()).lastInsertRowid);
          row = { id };
        }
        db.prepare('UPDATE addresses SET tpl_link = ?, tpl_src = ? WHERE id = ?').run(link.net_id, a.id, row.id);
        seenAddrs.add(row.id);
      }
      // Was die Vorlage nicht mehr enthält, verschwindet auch im Zielnetz
      for (const r of db.prepare('SELECT id FROM nets WHERE tpl_link = ?').all(link.net_id)) if (!seenNets.has(r.id)) db.prepare('DELETE FROM nets WHERE id = ?').run(r.id);
      for (const r of db.prepare('SELECT id FROM addresses WHERE tpl_link = ?').all(link.net_id)) if (!seenAddrs.has(r.id)) db.prepare('DELETE FROM addresses WHERE id = ?').run(r.id);
    });
    return { nets: seenNets.size, addresses: seenAddrs.size, warnings };
  }

  // Nach jeder Änderung: betraf sie den Vorlagen-Bereich, alle verknüpften Netze angleichen
  // Außerdem: hat sich der Name eines Zielnetzes oder des Netzes darüber geändert, {name}/{parent} nachziehen
  function afterWrite(touchedSpaceIds) {
    const tplSpaces = new Set(db.prepare('SELECT id FROM spaces WHERE is_template = 1').all().map(r => r.id));
    const touched = [...touchedSpaceIds];
    for (const l of db.prepare(`SELECT l.net_id, l.names, n.* FROM tpl_links l JOIN nets n ON n.id = l.net_id WHERE n.space_id IN (${touched.map(() => '?').join(',') || 'NULL'})`).all(...touched)) {
      if (JSON.stringify(namesOf(l)) !== l.names) syncLink(l.net_id);
    }
    if (!touched.some(id => tplSpaces.has(id))) return;
    const links = db.prepare('SELECT net_id FROM tpl_links').all();
    const warnings = links.flatMap(l => syncLink(l.net_id).warnings);
    if (warnings.length) log('Vorlage: Hinweise', warnings.slice(0, 10).join('; '));
    if (links.length) log('Vorlagen abgeglichen', `${links.length} verknüpfte Netze`);
  }

  // Vorlagen mit ihren Variablen und Verwendungen (für Dialoge)
  function list() {
    const space = templateSpace();
    if (!space) return [];
    // Nur Netze auf oberster Ebene des Vorlagen-Bereichs sind Vorlagen
    return db.prepare(`SELECT * FROM nets n WHERE space_id = ? AND NOT EXISTS (
        SELECT 1 FROM nets p WHERE p.space_id = n.space_id AND p.family = n.family AND p.prefix < n.prefix AND p.skey <= n.skey AND p.ekey >= n.ekey)
      ORDER BY family, skey, prefix`).all(space.id).map(n => ({
      id: n.id, network: n.network, prefix: n.prefix, family: n.family, name: n.name, tenant_id: n.tenant_id ?? null,
      variables: variablesOf(n),
      used: db.prepare('SELECT COUNT(*) AS c FROM tpl_links WHERE tpl_id = ?').get(n.id).c
    }));
  }

  return { list, saveAsTemplate, applyTemplate, setVariables, unlink, afterWrite, ensureTemplateSpace };
}
