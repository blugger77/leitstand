// Netzplan (IPAM) – Datenhaltung: Bereiche, Netze und Adressen.
// Die Baumstruktur entsteht im Browser aus dem Enthaltensein der Netze (keine parent_id),
// dadurch funktionieren Einfügen, Entfernen und Zusammenführen ohne Umhängen.
import {
  FAM, parseCidr, parseAddr, parseNetwork, keyOf, lastOf, cidrText, fmt, maskOf
} from '../../public/ipcore.js';
import { transaction } from './tx.js';
import { createExtras } from './extras.js';
import { createTenancy } from './tenancy.js';
import { normDomain } from '../../public/ipam/dnsname.js';
import { T, raw } from './i18n.js';

export const NET_STATUS = ['free', 'planned', 'reserved', 'assigned'];
// free = Eintrag bleibt (Name, MAC, Notizen), die Adresse gilt aber als frei – z. B. „lange nicht gesehen“
export const ADDR_STATUS = ['used', 'dhcp', 'reserved', 'free'];
const MAX_SPLIT = 4096;
const MAX_ADDRESSES = 16384; // Adressen pro Vorgang (z. B. ein ganzes /18)

const str = (v, max = 200) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const text = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const now = () => new Date().toISOString();

class IpamError extends Error {
  constructor(msg) {
    super(String(msg));
    this.msg = msg; // Msg mit Schlüssel/Werten für die Übersetzung
  }
}
const fail = msg => { throw new IpamError(msg); };

function vlanOf(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 4094) fail(T('VLAN-ID muss zwischen 1 und 4094 liegen'));
  return n;
}

function statusOf(v, list, fallback) {
  const s = String(v ?? '').toLowerCase();
  return list.includes(s) ? s : fallback;
}

// Status aus fremden Exporten (EasyIP: "Free", "Assigned" …)
function importStatus(v) {
  const s = String(v ?? '').toLowerCase().trim();
  if (!s) return null;
  if (/not ?assigned|unassigned|nicht ?zugewiesen/.test(s)) return 'free';
  if (/assign|used|belegt|zugewiesen|in betrieb|aktiv/.test(s)) return 'assigned';
  if (/reserv/.test(s)) return 'reserved';
  if (/plan/.test(s)) return 'planned';
  if (/free|frei/.test(s)) return 'free';
  return null;
}

// hooks.onLog(action, detail): wird bei jeder protokollierten Änderung aufgerufen (Beschriftung fürs Rückgängigmachen)
export function createStore(db, hooks = {}) {
  const q = {
    spaces: db.prepare('SELECT id, name, description, sort, is_template, split_private, vlan_group_id, asn_id, ad_site_id, location_id, vrf_id, tenant_id, dns_domain FROM spaces ORDER BY is_template, sort, id'),
    space: db.prepare('SELECT * FROM spaces WHERE id = ?'),
    nets: db.prepare(`SELECT id, space_id, family, network, prefix, name, description, status, vlan_id, vlan_tpl, vlan_name, location, gateway, vlan_group_id, asn_id, ad_site_id,
      location_id, loc_mode, vrf_id, custom, origin_id, edges_usable, zone_id, tenant_id, field_src, updated_at, tpl_link, tpl_src, dns_domain FROM nets ORDER BY space_id, family, skey, prefix`),
    net: db.prepare('SELECT * FROM nets WHERE id = ?'),
    netByKey: db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey = ? AND prefix = ?'),
    inside: db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? AND prefix > ? ORDER BY skey, prefix'),
    addresses: db.prepare(`SELECT id, space_id, family, address, hostname, mac, description, status, updated_at, tpl_link, tpl_src,
      ping_ok, ping_ms, ping_at, dns_name, dns_at, location_id, loc_mode, custom, origin_id, field_src, web_proto, web_port, dhcp_res, dns_domain, dns_alias, dns_fwd, dns_fqdn, dns_fwd_at, device_id FROM addresses ORDER BY space_id, family, skey`),
    address: db.prepare('SELECT * FROM addresses WHERE id = ?'),
    insertNet: db.prepare(`INSERT INTO nets (space_id, family, network, prefix, skey, ekey, name, description, status, vlan_id, vlan_tpl, vlan_name, location, gateway,
      vlan_group_id, asn_id, ad_site_id, vrf_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    log: db.prepare('INSERT INTO log (at, action, detail, user) VALUES (?, ?, ?, ?)'),
    logList: db.prepare('SELECT at, action, detail, user FROM log ORDER BY id DESC LIMIT ?'),
    logTrim: db.prepare('DELETE FROM log WHERE id < (SELECT MIN(id) FROM (SELECT id FROM log ORDER BY id DESC LIMIT 5000))')
  };

  const tenancy = createTenancy(db, { fail });
  const extras = createExtras(db, { fail, tenancy });
  const log = (action, detail) => {
    q.log.run(now(), action, detail, hooks.user?.() || '');
    hooks.onLog?.(action, detail);
  };
  const label = n => `${n.network}/${n.prefix}${n.name ? ` (${n.name})` : ''}`;

  function requireSpace(id) {
    const space = q.space.get(Number(id));
    if (!space) fail(T('Bereich nicht gefunden'));
    return space;
  }

  function requireNet(id) {
    const net = q.net.get(Number(id));
    if (!net) fail(T('Netz nicht gefunden'));
    return net;
  }

  const famOf = net => FAM[net.family];
  const bigOf = net => parseAddr(net.network).value;

  // Netz-Attribute aus einer Anfrage (ohne das Netz selbst, das ist unveränderlich)
  const isTemplateSpace = spaceId => !!db.prepare('SELECT 1 FROM spaces WHERE id = ? AND is_template = 1').get(spaceId);

  // VLAN-ID: normal eine Zahl 1–4094. In Vorlagen darf sie ein Muster sein (z. B. <vlan>, <basis>+10, {o3}),
  // das erst beim Anwenden zur Zahl wird – gespeichert in vlan_tpl.
  function vlanAttrs(body, spaceId, current) {
    // Muster direkt übergeben (Kopieren innerhalb der Vorlagen)
    if (body.vlan_tpl && isTemplateSpace(spaceId)) return { vlan_id: null, vlan_tpl: String(body.vlan_tpl).slice(0, 60) };
    if (!('vlan_id' in body)) return { vlan_id: current.vlan_id ?? null, vlan_tpl: current.vlan_tpl ?? '' };
    const raw = String(body.vlan_id ?? '').trim();
    if (/^\d+$/.test(raw) || raw === '') return { vlan_id: vlanOf(raw), vlan_tpl: '' };
    if (!isTemplateSpace(spaceId)) fail(T('VLAN-ID muss eine Zahl zwischen 1 und 4094 sein (Variablen nur in Vorlagen)'));
    if (raw.length > 60 || !/^[\w<>{}+\-\s]+$/.test(raw)) fail(T('VLAN-Muster ungültig – erlaubt sind z. B. <vlan>, <basis>+10, {o3}'));
    return { vlan_id: null, vlan_tpl: raw };
  }

  // VLAN-Gruppe / ASN / AD-Site eines Netzes oder Bereichs: leer = vom übergeordneten Netz bzw. Bereich übernehmen
  function refOf(body, key, current, table, what) {
    if (!(key in body)) return current[key] ?? null;
    const v = body[key];
    if (v === null || v === '' || v === undefined) return null;
    const id = Number(v);
    if (!Number.isInteger(id) || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) fail(T('{0} nicht gefunden', what));
    return id;
  }
  const refAttrs = (body, current = {}) => ({
    vlan_group_id: refOf(body, 'vlan_group_id', current, 'vlan_groups', 'VLAN-Gruppe'),
    asn_id: refOf(body, 'asn_id', current, 'asns', 'ASN'),
    ad_site_id: refOf(body, 'ad_site_id', current, 'ad_sites', 'AD-Site'),
    vrf_id: refOf(body, 'vrf_id', current, 'vrfs', 'VRF')
  });
  // Bereich: Standort direkt (ohne Modi)
  const spaceLocation = (body, current = {}) => refOf(body, 'location_id', current, 'locations', 'Standort');

  function netAttrs(body, fam, network, prefix, current = {}, spaceId = current.space_id) {
    const attrs = {
      name: 'name' in body ? str(body.name) : current.name ?? '',
      description: 'description' in body ? text(body.description) : current.description ?? '',
      status: 'status' in body ? statusOf(body.status, NET_STATUS, 'free') : current.status ?? 'free',
      ...vlanAttrs(body, spaceId, current),
      vlan_name: 'vlan_name' in body ? str(body.vlan_name, 100) : current.vlan_name ?? '',
      location: 'location' in body ? str(body.location) : current.location ?? '',
      gateway: 'gateway' in body ? str(body.gateway, 60) : current.gateway ?? '',
      ...refAttrs(body, current)
    };
    // Mandant: nur gemeinsame oder eigene VLAN-Gruppen, ASNs, AD-Sites, VRFs (Vorlagen sind frei)
    if (spaceId && !tenancy.isTemplateSpace(spaceId)) tenancy.checkRefs(tenancy.spaceTenant(spaceId), attrs);
    if (attrs.gateway) {
      const gw = parseAddr(attrs.gateway);
      if (!gw || gw.fam !== fam || (gw.value & maskOf(fam, prefix)) !== network) fail(T('Gateway muss eine Adresse in diesem Netz sein'));
      attrs.gateway = fmt(fam, gw.value);
    }
    return attrs;
  }

  function insertNet(spaceId, fam, network, prefix, attrs) {
    if (q.netByKey.get(spaceId, fam.v, keyOf(network), prefix)) fail(T('{0} ist bereits angelegt', cidrText(fam, network, prefix)));
    const info = q.insertNet.run(spaceId, fam.v, fmt(fam, network), prefix, keyOf(network), keyOf(lastOf(fam, network, prefix)),
      attrs.name, attrs.description, attrs.status, attrs.vlan_id, attrs.vlan_tpl || '', attrs.vlan_name, attrs.location, attrs.gateway,
      attrs.vlan_group_id ?? null, attrs.asn_id ?? null, attrs.ad_site_id ?? null, attrs.vrf_id ?? null, now());
    return q.net.get(Number(info.lastInsertRowid));
  }

  const insideOf = net => q.inside.all(net.space_id, net.family, net.skey, net.ekey, net.prefix);

  // ---------- Bereiche ----------

  // DNS-Domain des Bereichs: gilt für alle Netze/Adressen ohne eigene Angabe ('-' = kein DNS)
  function spaceDomain(id, value) {
    const d = normDomain(value);
    if (d.error) fail(T('DNS-Domain „{0}“ ist ungültig', raw(value)));
    db.prepare('UPDATE spaces SET dns_domain = ? WHERE id = ?').run(d.value, id);
  }

  function createSpace(body) {
    const name = str(body.name);
    if (!name) fail(T('Name fehlt'));
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM spaces').get().m ?? 0) + 1;
    const r = refAttrs(body);
    const tenant = tenancy.tenantRef(body.tenant_id);
    const loc = spaceLocation(body);
    tenancy.checkRefs(tenant, { ...r, location_id: loc });
    const info = db.prepare('INSERT INTO spaces (name, description, sort, vlan_group_id, asn_id, ad_site_id, vrf_id, location_id, tenant_id, split_private) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, text(body.description), sort, r.vlan_group_id, r.asn_id, r.ad_site_id, r.vrf_id, loc, tenant, body.split_private ? 1 : 0);
    if ('dns_domain' in body) spaceDomain(Number(info.lastInsertRowid), body.dns_domain);
    log('Bereich angelegt', name);
    return q.space.get(Number(info.lastInsertRowid));
  }

  // Was passt nicht mehr, wenn der Bereich zu Mandant "tenantId" wechselt?
  function tenantCheck(id, tenantId) {
    const space = requireSpace(id);
    const to = tenancy.tenantRef(tenantId);
    const list = (space.tenant_id ?? null) === to ? [] : tenancy.spaceConflicts(space.id, to);
    return { conflicts: list.slice(0, 200).map(c => ({ label: String(c.label), what: c.what, name: c.name })), total: list.length };
  }

  // Mandant wechseln: unpassende Zuordnungen verhindern das, außer resolve = 'clear' (dann werden sie entfernt)
  function updateSpace(id, body) {
    let space = requireSpace(id);
    const name = 'name' in body ? str(body.name) : space.name;
    if (!name) fail(T('Name fehlt'));
    const tenant = 'tenant_id' in body && !space.is_template ? tenancy.tenantRef(body.tenant_id) : space.tenant_id ?? null;
    if (tenant !== (space.tenant_id ?? null)) {
      const conflicts = tenancy.spaceConflicts(space.id, tenant);
      if (conflicts.length && body.resolve !== 'clear') {
        fail(T('{0} Zuordnungen in „{1}“ gehören zu einem anderen Mandanten (z. B. {2}) – entfernen oder vorher ändern', conflicts.length, raw(space.name), raw(conflicts.slice(0, 3).map(c => `${c.label}: ${c.ref}`).join('; '))));
      }
      if (conflicts.length) tenancy.clearConflicts(conflicts);
      space = requireSpace(space.id);
    }
    const r = refAttrs(body, space);
    const loc = spaceLocation(body, space);
    if (!space.is_template) tenancy.checkRefs(tenant, { ...r, location_id: loc });
    db.prepare('UPDATE spaces SET name = ?, description = ?, vlan_group_id = ?, asn_id = ?, ad_site_id = ?, vrf_id = ?, location_id = ?, tenant_id = ? WHERE id = ?')
      .run(name, 'description' in body ? text(body.description) : space.description, r.vlan_group_id, r.asn_id, r.ad_site_id, r.vrf_id,
        loc, tenant, space.id);
    if (Number.isInteger(body.sort)) db.prepare('UPDATE spaces SET sort = ? WHERE id = ?').run(body.sort, space.id);
    // Darstellung: private und öffentliche Netze getrennt (eigene Äste im Baum)
    if ('split_private' in body) db.prepare('UPDATE spaces SET split_private = ? WHERE id = ?').run(body.split_private ? 1 : 0, space.id);
    if ('dns_domain' in body) spaceDomain(space.id, body.dns_domain);
    log(name !== space.name ? 'Bereich umbenannt' : 'Bereich geändert', name !== space.name ? `${space.name} → ${name}` : name);
    return q.space.get(space.id);
  }

  function removeSpace(id) {
    const space = requireSpace(id);
    db.prepare('DELETE FROM spaces WHERE id = ?').run(space.id);
    log('Bereich gelöscht', space.name);
  }

  // ---------- Netze ----------

  function createNet(body) {
    const space = requireSpace(body.space_id);
    const c = parseCidr(String(body.cidr ?? ''));
    if (c.error) fail(c.error);
    const net = insertNet(space.id, c.fam, c.network, c.prefix, netAttrs(body, c.fam, c.network, c.prefix, {}, space.id));
    extras.write('nets', net, body);
    log('Netz angelegt', `${label(net)} in ${space.name}`);
    return net;
  }

  function applyUpdate(net, body) {
    const a = netAttrs(body, famOf(net), bigOf(net), net.prefix, net);
    db.prepare(`UPDATE nets SET name = ?, description = ?, status = ?, vlan_id = ?, vlan_tpl = ?, vlan_name = ?, location = ?, gateway = ?,
      vlan_group_id = ?, asn_id = ?, ad_site_id = ?, vrf_id = ?, updated_at = ? WHERE id = ?`)
      .run(a.name, a.description, a.status, a.vlan_id, a.vlan_tpl, a.vlan_name, a.location, a.gateway, a.vlan_group_id, a.asn_id, a.ad_site_id, a.vrf_id, now(), net.id);
    extras.write('nets', net, body, { userEdit: !body.__sync });
    return { ...net, ...a };
  }

  function updateNet(id, body) {
    const net = requireNet(id);
    log('Netz geändert', label(applyUpdate(net, body)));
    return q.net.get(net.id);
  }

  // Mehrere Netze auf einmal: items = [{ id, name?, status?, vlan_id?, … }] – alles oder nichts
  function updateMany(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine Netze ausgewählt'));
    if (items.length > MAX_SPLIT) fail(T('Höchstens {0} Netze auf einmal', MAX_SPLIT));
    const changed = transaction(db, () => items.map(item => {
      const net = requireNet(item?.id);
      try {
        return applyUpdate(net, item);
      } catch (err) {
        if (err instanceof IpamError) fail(T('{0}/{1}: {2}', net.network, net.prefix, err.msg ?? err.message));
        throw err;
      }
    }));
    log('Netze geändert', `${changed.length}: ${changed.slice(0, 5).map(label).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length, nets: changed.map(n => q.net.get(n.id)) };
  }

  // mode: 'net' = nur dieses Netz (Unternetze rücken nach oben), 'all' = samt Unternetzen und Adressen
  function removeNet(id, mode = 'net') {
    const net = requireNet(id);
    transaction(db, () => {
      if (mode === 'all') {
        db.prepare('DELETE FROM nets WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? AND prefix > ?').run(net.space_id, net.family, net.skey, net.ekey, net.prefix);
        db.prepare('DELETE FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ?').run(net.space_id, net.family, net.skey, net.ekey);
      }
      db.prepare('DELETE FROM nets WHERE id = ?').run(net.id);
    });
    log(mode === 'all' ? 'Netz samt Inhalt gelöscht' : 'Netz entfernt', label(net));
  }

  function removeMany(ids, mode = 'net') {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Netze ausgewählt'));
    const nets = ids.map(requireNet);
    transaction(db, () => {
      for (const net of nets) {
        if (mode === 'all') {
          db.prepare('DELETE FROM nets WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? AND prefix > ?').run(net.space_id, net.family, net.skey, net.ekey, net.prefix);
          db.prepare('DELETE FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ?').run(net.space_id, net.family, net.skey, net.ekey);
        }
        db.prepare('DELETE FROM nets WHERE id = ?').run(net.id);
      }
    });
    log(mode === 'all' ? 'Netze samt Inhalt gelöscht' : 'Netze entfernt', `${nets.length}: ${nets.slice(0, 5).map(label).join(', ')}${nets.length > 5 ? ' …' : ''}`);
    return { deleted: nets.length };
  }

  // Alle Unternetze löschen. mode 'keep': ihre Adressen bleiben und gehören danach direkt zu diesem Netz,
  // 'all': Adressen, die in einem Unternetz lagen, werden mit gelöscht (Adressen direkt im Netz bleiben)
  function removeChildren(id, mode = 'keep') {
    const net = requireNet(id);
    return transaction(db, () => {
      const kids = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? AND prefix > ?').all(net.space_id, net.family, net.skey, net.ekey, net.prefix);
      let addresses = 0;
      if (mode === 'all') {
        for (const k of kids) {
          addresses += db.prepare('DELETE FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ?').run(net.space_id, net.family, k.skey, k.ekey).changes;
        }
      }
      const info = db.prepare('DELETE FROM nets WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? AND prefix > ?').run(net.space_id, net.family, net.skey, net.ekey, net.prefix);
      log('Unternetze gelöscht', `${info.changes} in ${label(net)}${mode === 'all' ? ` (${addresses} Adressen gelöscht)` : ''}`);
      return { deleted: info.changes, addresses };
    });
  }

  // Unternetze anlegen: mode 'all' = alle Netze der neuen Länge, 'list' = ausgewählte/eingegebene
  function split(id, body) {
    const parent = requireNet(id);
    const fam = famOf(parent);
    const base = bigOf(parent);
    const status = statusOf(body.status, NET_STATUS, 'free');
    let targets = [];
    if (body.mode === 'list') {
      for (const item of (Array.isArray(body.list) ? body.list : []).slice(0, MAX_SPLIT)) {
        const c = parseCidr(String(item));
        if (c.error) fail(T('{0}: {1}', item, c.error));
        if (c.fam !== fam || c.prefix <= parent.prefix || (c.network & maskOf(fam, parent.prefix)) !== base) fail(T('{0} liegt nicht in {1}/{2}', item, parent.network, parent.prefix));
        targets.push([c.network, c.prefix]);
      }
    } else {
      const prefix = Number(body.prefix);
      if (!Number.isInteger(prefix) || prefix <= parent.prefix || prefix > fam.bits) fail(T('Ungültige Präfixlänge'));
      if (prefix - parent.prefix > 12) fail(T('Höchstens {0} Unternetze auf einmal', MAX_SPLIT));
      const size = 1n << BigInt(fam.bits - prefix);
      const count = 1 << (prefix - parent.prefix);
      for (let i = 0; i < count; i++) targets.push([base + BigInt(i) * size, prefix]);
    }
    if (!targets.length) fail(T('Keine Unternetze ausgewählt'));
    let created = 0;
    const skipped = [];
    // Optional gemeinsame Angaben für alle neuen Netze; im Namen zählt {n} hoch (1, 2, 3 …), VLAN-ID mit vlan_step
    const extra = body.attrs && typeof body.attrs === 'object' ? { ...body.attrs } : null;
    if (extra) delete extra.gateway;
    const vlanStart = extra && extra.vlan_id !== undefined && extra.vlan_id !== '' ? vlanOf(extra.vlan_id) : null;
    const vlanStep = Number.isInteger(Number(extra?.vlan_step)) ? Number(extra.vlan_step) : 0;
    transaction(db, () => {
      let i = 0;
      for (const [network, prefix] of targets) {
        if (q.netByKey.get(parent.space_id, fam.v, keyOf(network), prefix)) { skipped.push(cidrText(fam, network, prefix)); continue; }
        i++;
        if (!extra) {
          insertNet(parent.space_id, fam, network, prefix, { name: '', description: '', status, vlan_id: null, vlan_name: '', location: '', gateway: '' });
        } else {
          const own = { ...extra, status, name: String(extra.name ?? '').replace(/\{n\}/g, String(i)) };
          if (vlanStart) {
            const vid = vlanStart + (i - 1) * vlanStep;
            if (vid > 4094) fail(T('VLAN-ID {0} wäre größer als 4094', vid));
            own.vlan_id = String(vid);
          }
          delete own.vlan_step;
          const net = insertNet(parent.space_id, fam, network, prefix, netAttrs(own, fam, network, prefix, {}, parent.space_id));
          extras.write('nets', net, own);
        }
        created++;
      }
    });
    log('Unternetze angelegt', `${created} in ${label(parent)}`);
    return { created, skipped };
  }

  // Unternetze zu einem neuen Netz zusammenfassen (preserve: Unternetze bleiben darunter erhalten)
  function merge(id, body) {
    const parent = requireNet(id);
    const fam = famOf(parent);
    const c = parseCidr(String(body.cidr ?? ''));
    if (c.error) fail(c.error);
    if (c.fam !== fam || c.prefix <= parent.prefix || (c.network & maskOf(fam, parent.prefix)) !== bigOf(parent)) fail(T('{0} liegt nicht in {1}/{2}', body.cidr, parent.network, parent.prefix));
    let net;
    let removed = 0;
    transaction(db, () => {
      const probe = { space_id: parent.space_id, family: fam.v, skey: keyOf(c.network), ekey: keyOf(lastOf(fam, c.network, c.prefix)), prefix: c.prefix };
      const contained = insideOf(probe);
      if (!body.preserve) {
        for (const n of contained) db.prepare('DELETE FROM nets WHERE id = ?').run(n.id);
        removed = contained.length;
      }
      net = insertNet(parent.space_id, fam, c.network, c.prefix, netAttrs(body, fam, c.network, c.prefix, {}, parent.space_id));
    });
    log('Unternetze zusammengeführt', `${label(net)}${body.preserve ? ' (Unternetze behalten)' : ` (${removed} ersetzt)`}`);
    return net;
  }

  // Unternetz-Struktur (und optional Adressen) von einem Netz auf ein gleich großes Netz übertragen.
  // Alles wird um den Abstand der beiden Netze verschoben; vorhandene Netze/Adressen werden aktualisiert.
  function copyStructure(targetId, body) {
    const target = requireNet(targetId);
    const src = requireNet(body.source_id);
    if (src.id === target.id) fail(T('Quelle und Ziel sind dasselbe Netz'));
    if (src.family !== target.family || src.prefix !== target.prefix) fail(T('Nur zwischen gleich großen Netzen möglich (Quelle /{0}, Ziel /{1})', src.prefix, target.prefix));
    const fam = famOf(src);
    const delta = bigOf(target) - bigOf(src);
    const shift = text => {
      const a = text ? parseAddr(text) : null;
      return a ? fmt(fam, a.value + delta) : '';
    };
    const withAttrs = body.attrs !== false;
    const result = { created: 0, updated: 0, addresses: 0 };
    transaction(db, () => {
      for (const k of insideOf(src)) {
        const network = bigOf(k) + delta;
        const attrs = withAttrs
          ? { name: k.name, description: k.description, status: k.status, vlan_id: k.vlan_id, vlan_tpl: k.vlan_tpl, vlan_name: k.vlan_name, location: k.location, gateway: shift(k.gateway),
            vlan_group_id: k.vlan_group_id, asn_id: k.asn_id, ad_site_id: k.ad_site_id, vrf_id: k.vrf_id }
          : { name: '', description: '', status: 'free', vlan_id: null, vlan_name: '', location: '', gateway: '' };
        const existing = q.netByKey.get(target.space_id, fam.v, keyOf(network), k.prefix);
        if (existing) {
          if (withAttrs) { applyUpdate(existing, attrs); extras.copy('nets', k, existing.id); result.updated++; }
        } else {
          const row = insertNet(target.space_id, fam, network, k.prefix, attrs);
          if (withAttrs) extras.copy('nets', k, row.id);
          result.created++;
        }
      }
      if (body.addresses) {
        const list = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ?').all(src.space_id, src.family, src.skey, src.ekey);
        for (const a of list) {
          const value = parseAddr(a.address).value + delta;
          const values = { hostname: a.hostname, description: a.description, status: a.status };
          const existing = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey = ?').get(target.space_id, fam.v, keyOf(value));
          if (existing) { applyAddress(existing, values); extras.copy('addresses', a, existing.id); } else {
            const id = Number(db.prepare('INSERT INTO addresses (space_id, family, address, skey, hostname, description, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
              .run(target.space_id, fam.v, fmt(fam, value), keyOf(value), values.hostname, values.description, values.status, now()).lastInsertRowid);
            extras.copy('addresses', a, id);
          }
          result.addresses++;
        }
      }
    });
    log('Struktur kopiert', `${label(src)} → ${label(target)}: ${result.created} neu, ${result.updated} aktualisiert${body.addresses ? `, ${result.addresses} Adressen` : ''}`);
    return result;
  }

  // ---------- Adressen ----------

  function addrAttrs(body, current = {}) {
    const a = {
      hostname: 'hostname' in body ? str(body.hostname, 253) : current.hostname ?? '',
      mac: 'mac' in body ? str(body.mac, 40) : current.mac ?? '',
      description: 'description' in body ? text(body.description) : current.description ?? '',
      status: 'status' in body ? statusOf(body.status, ADDR_STATUS, 'used') : current.status ?? 'used',
      // Web-Link neben der IP: http/https und optional ein Port
      web_proto: 'web_proto' in body ? (['http', 'https'].includes(body.web_proto) ? body.web_proto : '') : current.web_proto ?? '',
      web_port: 'web_port' in body ? (body.web_port === '' || body.web_port === null || body.web_port === undefined ? null : Number(body.web_port)) : current.web_port ?? null
    };
    if (a.web_port !== null && !(Number.isInteger(a.web_port) && a.web_port >= 1 && a.web_port <= 65535)) fail(T('Port zwischen 1 und 65535'));
    if (a.mac) {
      const hex = a.mac.replace(/[^0-9a-f]/gi, '');
      if (hex.length !== 12) fail(T('Ungültige MAC-Adresse'));
      a.mac = hex.toLowerCase().match(/../g).join(':');
    }
    return a;
  }

  function createAddress(body) {
    const space = requireSpace(body.space_id);
    const ad = parseAddr(String(body.address ?? ''));
    if (!ad) fail(T('Ungültige IP-Adresse'));
    const a = addrAttrs(body);
    if (db.prepare('SELECT id FROM addresses WHERE space_id = ? AND family = ? AND skey = ?').get(space.id, ad.fam.v, keyOf(ad.value))) fail(T('{0} ist bereits eingetragen', fmt(ad.fam, ad.value)));
    const info = db.prepare('INSERT INTO addresses (space_id, family, address, skey, hostname, mac, description, status, web_proto, web_port, updated_at, origin_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(space.id, ad.fam.v, fmt(ad.fam, ad.value), keyOf(ad.value), a.hostname, a.mac, a.description, a.status, a.web_proto, a.web_port, now(), body.__origin ?? null);
    const row = q.address.get(Number(info.lastInsertRowid));
    extras.write('addresses', row, body, { userEdit: false });
    if (!body.__origin) log('Adresse eingetragen', `${fmt(ad.fam, ad.value)}${a.hostname ? ` (${a.hostname})` : ''}`);
    return q.address.get(row.id);
  }

  // Mehrere Adressen eines Netzes auf einmal: mode 'all' (alle fehlenden), 'range' (low–high), 'list'
  function addAddresses(netId, body) {
    const net = requireNet(netId);
    const fam = famOf(net);
    const base = bigOf(net);
    const last = lastOf(fam, base, net.prefix);
    // Netz- und Broadcast-Adresse nur bei IPv4 bis /30 ausnehmen – außer das Netz erlaubt sie (z. B. NAT-Pool)
    const skipEdges = fam.v === 4 && net.prefix < 31 && !net.edges_usable;
    const hostLow = skipEdges ? base + 1n : base;
    const hostHigh = skipEdges ? last - 1n : last;
    const inNet = v => v >= base && v <= last;
    let values = [];
    if (body.mode === 'list') {
      for (const item of (Array.isArray(body.list) ? body.list : []).slice(0, MAX_SPLIT)) {
        const ad = parseAddr(String(item));
        if (!ad || ad.fam !== fam || !inNet(ad.value)) fail(T('{0} liegt nicht in {1}/{2}', item, net.network, net.prefix));
        values.push(ad.value);
      }
    } else {
      let low = hostLow;
      let high = hostHigh;
      if (body.mode === 'range') {
        const a = parseAddr(String(body.low ?? ''));
        const b = parseAddr(String(body.high ?? ''));
        if (!a || !b || a.fam !== fam || b.fam !== fam || !inNet(a.value) || !inNet(b.value)) fail(T('Bereich muss im Netz liegen'));
        if (b.value < a.value) fail(T('Ende liegt vor dem Anfang'));
        low = a.value;
        high = b.value;
      }
      if (high - low + 1n > BigInt(MAX_ADDRESSES)) fail(T('Höchstens {0} Adressen auf einmal', MAX_ADDRESSES));
      for (let v = low; v <= high; v++) values.push(v);
    }
    if (!values.length) fail(T('Keine Adressen ausgewählt'));
    const status = statusOf(body.status, ADDR_STATUS, 'used');
    const exists = db.prepare('SELECT id FROM addresses WHERE space_id = ? AND family = ? AND skey = ?');
    const insert = db.prepare('INSERT INTO addresses (space_id, family, address, skey, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    let created = 0;
    transaction(db, () => {
      for (const v of new Set(values)) {
        if (exists.get(net.space_id, fam.v, keyOf(v))) continue;
        insert.run(net.space_id, fam.v, fmt(fam, v), keyOf(v), status, now());
        created++;
      }
    });
    log('Adressen eingetragen', `${created} in ${label(net)}`);
    return { created, skipped: values.length - created };
  }

  function requireAddress(id) {
    const cur = q.address.get(Number(id));
    if (!cur) fail(T('Adresse nicht gefunden'));
    return cur;
  }

  function applyAddress(cur, body) {
    // Gehört die Adresse zu einem Gerät, kommt der Hostname vom Gerät (Abgleich lässt ihn stehen, von Hand: im Gerät umbenennen)
    if (cur.device_id && 'hostname' in body && String(body.hostname ?? '') !== String(cur.hostname ?? '')) {
      if (body.__sync || body.status === 'free') body = { ...body, hostname: body.status === 'free' ? '' : cur.hostname };
      else {
        const dev = db.prepare('SELECT name FROM devices WHERE id = ?').get(cur.device_id);
        if (dev) fail(T('Der Name kommt vom Gerät „{0}“ – dort umbenennen oder die Adresse vom Gerät lösen', dev.name));
      }
    }
    const a = addrAttrs(body, cur);
    // frei → gehört zu keinem Gerät mehr
    if (cur.device_id && a.status === 'free') db.prepare('UPDATE addresses SET device_id = NULL WHERE id = ?').run(cur.id);
    db.prepare('UPDATE addresses SET hostname = ?, mac = ?, description = ?, status = ?, web_proto = ?, web_port = ?, updated_at = ? WHERE id = ?').run(a.hostname, a.mac, a.description, a.status, a.web_proto, a.web_port, now(), cur.id);
    extras.write('addresses', cur, body, { userEdit: !body.__sync });
    return { ...cur, ...a };
  }

  const addrLabel = a => `${a.address}${a.hostname ? ` (${a.hostname})` : ''}`;

  function updateAddress(id, body) {
    const cur = requireAddress(id);
    log('Adresse geändert', addrLabel(applyAddress(cur, body)));
    return q.address.get(cur.id);
  }

  // Mehrere Adressen auf einmal: items = [{ id, hostname?, mac?, … }] – alles oder nichts
  function updateAddresses(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine Adressen ausgewählt'));
    if (items.length > MAX_ADDRESSES) fail(T('Höchstens {0} Adressen auf einmal', MAX_ADDRESSES));
    const changed = transaction(db, () => items.map(item => {
      const cur = requireAddress(item?.id);
      try {
        return applyAddress(cur, item);
      } catch (err) {
        if (err instanceof IpamError) fail(T('{0}: {1}', cur.address, err.msg ?? err.message));
        throw err;
      }
    }));
    log('Adressen geändert', `${changed.length}: ${changed.slice(0, 5).map(addrLabel).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length, addresses: changed.map(a => q.address.get(a.id)) };
  }

  // Bereinigen: die Adresse bleibt im Plan, ist aber wieder frei – wie nie benutzt
  // (Hostname, MAC, Gerät, Reservierung, weitere Namen, Web-Link, Prüfergebnisse, Herkunft).
  // full: auch Beschreibung, Standort und Attribute leeren.
  function clearAddresses(ids, { full = false } = {}) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Adressen ausgewählt'));
    if (ids.length > MAX_ADDRESSES) fail(T('Höchstens {0} Adressen auf einmal', MAX_ADDRESSES));
    const list = ids.map(requireAddress);
    const at = now();
    const sql = `UPDATE addresses SET status = 'free', hostname = '', mac = '', device_id = NULL, dhcp_res = 0, dns_alias = '', web_proto = '', web_port = NULL,
      ping_ok = NULL, ping_ms = NULL, ping_at = NULL, dns_name = NULL, dns_at = NULL, dns_fwd = NULL, dns_fqdn = NULL, dns_fwd_at = NULL,
      origin_id = NULL, field_src = '{}', updated_at = ?${full ? ", description = '', location_id = NULL, loc_mode = '', custom = '{}'" : ''} WHERE id = ?`;
    transaction(db, () => { for (const a of list) db.prepare(sql).run(at, a.id); });
    log('Adressen bereinigt', `${list.length}: ${list.slice(0, 5).map(addrLabel).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { cleared: list.length };
  }

  function removeAddress(id) {
    const cur = requireAddress(id);
    db.prepare('DELETE FROM addresses WHERE id = ?').run(cur.id);
    log('Adresse gelöscht', cur.address);
  }

  function removeAddresses(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Adressen ausgewählt'));
    const list = ids.map(requireAddress);
    transaction(db, () => { for (const a of list) db.prepare('DELETE FROM addresses WHERE id = ?').run(a.id); });
    log('Adressen gelöscht', `${list.length}: ${list.slice(0, 5).map(a => a.address).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { deleted: list.length };
  }

  // ---------- Import / Export ----------

  // Tabelle lesen (RFC 4180): Trenner ; Tab oder , (aus der ersten Zeile), Felder in "…" dürfen Trenner,
  // verdoppelte "" und Zeilenumbrüche enthalten (Micetro-Report: mehrzeilige Description).
  function parseTable(input) {
    const textIn = input.replace(/^\uFEFF/, '').replace(/^\s*\n/, '');
    if (!textIn.trim()) return [];
    const firstLine = textIn.slice(0, textIn.search(/\r?\n|$/));
    const delim = [';', '\t', ','].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < textIn.length; i++) {
      const ch = textIn[i];
      if (quoted) {
        if (ch === '"') {
          if (textIn[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
        } else cur += ch;
      } else if (ch === '"' && cur.trim() === '') { quoted = true; cur = ''; }
      else if (ch === delim) { row.push(cur.trim()); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && textIn[i + 1] === '\n') i++;
        row.push(cur.trim()); cur = '';
        if (row.some(v => v !== '')) rows.push(row);
        row = [];
      } else cur += ch;
    }
    row.push(cur.trim());
    if (row.some(v => v !== '')) rows.push(row);
    // Zeilenumbrüche innerhalb eines Feldes als „ / “ (Netzplan-Felder sind einzeilig, Beschreibung bleibt lesbar)
    return rows.map(r => r.map(v => v.replace(/\s*\r?\n\s*/g, ' / ')));
  }

  // Spaltennamen (klein, „_“/„-“ und CamelCase als Leerzeichen) → Felder; deckt auch CSV/XML aus EasyIP ab
  const COLUMNS = {
    net: /^(subnet|netz|netzwerk|network|cidr|prefix ?list|ip ?subnet|subnet ?address|network ?address|net ?address|subnet ?ip|subnet ?start|range|network ?range|ip ?range|ip ?address ?range|iprange|address ?range)$/,
    mask: /^(mask|maske|netmask|net ?mask|netzmaske|subnet ?mask|network ?mask|prefix|präfix|cidr ?länge|mask ?bits|bits|prefix ?length|subnet ?bits|cidr ?bits)$/,
    name: /^(name|bezeichnung|netzname|title|subnet ?name|network ?name)$/,
    description: /^(description|beschreibung|comment|comments|kommentar|notiz|notes?|remarks?)$/,
    status: /^(status|type|typ|subnet ?type|ip ?status|address ?status|state|ipam ?status)$/,
    vlan_id: /^(vlan|vlan ?id|vlan ?number|vlan ?no)$/,
    vlan_name: /^(vlan ?name|vlan ?name ?or ?purpose|vlan ?purpose)$/,
    location: /^(interface|interface ?name|if)$/,
    loc_code: /^(location ?short ?name|location ?code|site ?code|standort ?kürzel|standortkürzel|standort ?code|kürzel)$/,
    loc_name: /^(location|location ?name|standort|standort ?name|ort|site)$/,
    gateway: /^(gateway|gw|router|default ?gateway)$/,
    address: /^(ip|ip ?address|ipaddress|ipv4 ?address|ip ?adresse|adresse|address|host ?ip)$/,
    hostname: /^(hostname|host ?name|host|dns ?names?|dns ?hosts?|dns ?host ?names?|fqdn|device ?name)$/,
    mac: /^(mac|mac ?address|mac ?adresse|hw ?address|hardware ?address|last ?known ?mac( ?address)?|client ?identifier)$/,
    zone: /^(zone|sec ?zone|security ?zone|sicherheitszone|zone ?name)$/,
    vrf: /^(vrf|vr|vrf ?name|routing ?instance|virtual ?router)$/
  };
  // Verwaltungs-Spalten aus DDI-Exporten (Micetro u. a.): nie automatisch als Name/Hostname nehmen
  const IGNORE_HEAD = /^(utili[sz]ation|ptr ?status|locked|container\??|is ?container|last ?seen.*|first ?seen|last ?discover.*|first ?discovery|most ?recent ?discovery|discovery.*|pool|lease.*|folder|dhcp ?scope|allow ?auto ?assign.*|from|to|from ?ip ?address|to ?ip ?address|has ?.*|is ?.*|free|used|usage|claimed|dynamic|rfc ?1918|nat ?ip|public ?ip ?address.*|private ?dns ?name.*|platform|device ?id|interface ?(id|name)|range ?type|cmdb ?status)$/;
  // Bevorzugte Spalten, wenn mehrere passen (Micetro: „IPAM Status“ statt „type“/„state“)
  const PREFER = { status: /^ipam ?status$/, hostname: /^dns ?host ?names?$/ };
  // Platzhalter für „nicht gesetzt“ (Micetro: None, -)
  const PLACEHOLDER = /^(none|-|n\/a|na|null|undefined)$/i;
  // Bereich von–bis (Micetro „from-to“), z. B. 10.1.1.0-10.1.1.255
  const RE_RANGE = /^\d{1,3}(\.\d{1,3}){3}\s*[-–]\s*\d{1,3}(\.\d{1,3}){3}$/;
  const normHead = h => String(h).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Status einer Adresse aus Fremdsystemen
  const addrStatus = v => {
    const x = String(v ?? '').toLowerCase().trim();
    if (!x) return null;
    if (/not ?assigned|unassigned|nicht ?zugewiesen|free|frei|available|unused|verfügbar/.test(x)) return 'free';
    if (/reserv|claim/.test(x)) return 'reserved';
    if (/dhcp|dynam|lease/.test(x)) return 'dhcp';
    if (/used|assign|belegt|static|statisch|in use|aktiv|active|online/.test(x)) return 'used';
    return null;
  };

  // Spalten erkennen: zuerst über den Namen, dann über den Inhalt (CIDR, Maske, MAC, IP auf Netzgrenze …).
  // mapping (vom Benutzer korrigiert): { Spaltenindex: Feld | '' } hat Vorrang.
  const RE_CIDR = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$|^[0-9a-f:]+:[0-9a-f:]*\/\d{1,3}$/i;
  const RE_V4 = /^\d{1,3}(\.\d{1,3}){3}$/;
  const RE_MASK = /^(255|254|252|248|240|224|192|128|0)\.(255|254|252|248|240|224|192|128|0)\.(255|254|252|248|240|224|192|128|0)\.(255|254|252|248|240|224|192|128|0)$|^\/?\d{1,2}$/;
  const RE_MAC = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^([0-9a-f]{4}\.){2}[0-9a-f]{4}$|^[0-9a-f]{12}$/i;
  const RE_HOST = /^(?=.*[a-z])[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9-]{1,63})*\.?$/i;
  const IMPORT_FIELDS = ['net', 'mask', 'name', 'description', 'status', 'vlan_id', 'vlan_name', 'location', 'loc_name', 'loc_code', 'gateway', 'address', 'hostname', 'mac'];

  // „a.b.c.d-e.f.g.h“ → CIDR, wenn der Bereich genau ein Netz ist (sonst null)
  function rangeToCidr(text) {
    const [a, b] = text.split(/\s*[-–]\s*/);
    const num = x => x.split('.').reduce((n, o) => n * 256 + Number(o), 0);
    const from = num(a);
    const size = num(b) - from + 1;
    if (!(size > 0) || !Number.isInteger(Math.log2(size))) return null;
    const bits = 32 - Math.log2(size);
    if (from % size !== 0) return null;
    return `${a}/${bits}`;
  }

  function detectColumns(rows, mapping = null) {
    const head = rows[0].map(normHead);
    const col = {};
    const by = {};
    // Spalten ohne jeden Wert (Micetro: deviceName, clientIdentifier …) verlieren gegen gleichnamige mit Inhalt
    const filled = i => rows.slice(1, 400).some(r => { const v = String(r[i] ?? '').trim(); return v && !PLACEHOLDER.test(v); });
    for (const [key, re] of Object.entries(PREFER)) { const i = head.findIndex((x, k) => re.test(x) && filled(k)); if (i >= 0) { col[key] = i; by[i] = 'name'; } }
    head.forEach((hname, i) => {
      if (Object.values(col).includes(i) || IGNORE_HEAD.test(hname)) return;
      for (const [key, re] of Object.entries(COLUMNS)) {
        if (!re.test(hname)) continue;
        if (col[key] === undefined) { col[key] = i; by[i] = 'name'; break; }
        if (!filled(col[key]) && filled(i)) { delete by[col[key]]; col[key] = i; by[i] = 'name'; break; }
      }
    });
    let hasHeader = Object.keys(col).length > 0 || !rows[0].some(v => RE_V4.test(v) || RE_CIDR.test(v));
    const data = hasHeader ? rows.slice(1) : rows;
    // über den Namen erkannte Spalten am Inhalt prüfen (Micetro „subnet“ ist z. B. 0/1, kein Netz)
    {
      const smp = i => data.slice(0, 200).map(r => String(r[i] ?? '').trim()).filter(x => x && !PLACEHOLDER.test(x));
      const ok = (i, test) => { const v = smp(i); return !v.length || v.filter(test).length / v.length >= 0.5; };
      const RE_ANYIP = x => RE_V4.test(x) || /^[0-9a-f:]+:[0-9a-f:]*$/i.test(x);
      const checks = {
        net: x => RE_CIDR.test(x) || RE_RANGE.test(x) || RE_V4.test(x) || /:/.test(x), address: RE_ANYIP, gateway: RE_ANYIP,
        mac: x => RE_MAC.test(x), mask: x => RE_MASK.test(x), vlan_id: x => /^\d+$/.test(x)
      };
      for (const [key, test] of Object.entries(checks)) {
        if (col[key] !== undefined && by[col[key]] === 'name' && !ok(col[key], test)) { delete by[col[key]]; delete col[key]; }
      }
    }
    // Inhalt: Anteil passender Werte in den ersten 200 Zeilen
    const sample = i => data.slice(0, 200).map(r => String(r[i] ?? '').trim()).filter(Boolean);
    const share = (i, re) => { const v = sample(i); return v.length ? v.filter(x => re.test(x)).length / v.length : 0; };
    const ignored = i => hasHeader && IGNORE_HEAD.test(head[i] || '');
    const free = i => !Object.values(col).includes(i) && !ignored(i);
    const width = Math.max(...rows.slice(0, 50).map(r => r.length));
    const take = (key, i) => { if (col[key] === undefined && free(i)) { col[key] = i; by[i] = 'content'; } };
    const netLike = x => RE_CIDR.test(x) || RE_RANGE.test(x);
    // Micetro u. a.: Spalte „Name“ enthält das Netz (CIDR oder von–bis) → Netz statt Name
    if (col.net === undefined && col.name !== undefined) {
      const v = sample(col.name);
      if (v.length && v.filter(netLike).length / v.length > 0.8) {
        col.net = col.name; delete col.name; by[col.net] = 'content';
        // anderen Namen suchen (Micetro: „Title“)
        const alt = head.findIndex((x, i) => i !== col.net && COLUMNS.name.test(x) && !Object.values(col).includes(i));
        if (alt >= 0) { col.name = alt; by[alt] = 'name'; }
      }
    }
    for (let i = 0; i < width; i++) { const v = sample(i); if (v.length && v.filter(netLike).length / v.length > 0.8) take('net', i); }
    for (let i = 0; i < width; i++) if (share(i, RE_MAC) > 0.8) take('mac', i);
    for (let i = 0; i < width; i++) {
      if (!free(i)) continue;
      const v = sample(i);
      if (v.length && v.every(x => /^(255|254|252|248|240|224|192|128|0)\./.test(x)) && share(i, RE_MASK) > 0.9) take('mask', i);
    }
    // Präfix-Spalte: Zahlen 8–32 (auch „/24“)
    const isPrefixCol = i => { const v = sample(i); return v.length > 0 && v.every(x => /^\/?\d{1,2}$/.test(x) && Number(x.replace('/', '')) >= 8 && Number(x.replace('/', '')) <= 32); };
    const bitsOf = m => {
      const x = String(m).replace('/', '');
      if (/^\d{1,2}$/.test(x)) return Number(x);
      return x.split('.').reduce((n, o) => n + (Number(o) >>> 0).toString(2).replace(/0/g, '').length, 0);
    };
    const v4num = x => x.split('.').reduce((n, o) => n * 256 + Number(o), 0);
    // IP-Spalte auf Netzgrenze passend zu einer Masken-/Präfixspalte → Netz + Maske
    const aligned = (ipCol, maskCol) => {
      const rowsS = data.slice(0, 200).filter(r => RE_V4.test(String(r[ipCol] ?? '').trim()) && String(r[maskCol] ?? '').trim());
      if (!rowsS.length) return 0;
      return rowsS.filter(r => {
        const b = bitsOf(String(r[maskCol]).trim());
        const ip = v4num(String(r[ipCol]).trim());
        return b >= 0 && b <= 32 && (b === 32 || ip % 2 ** (32 - b) === 0);
      }).length / rowsS.length;
    };
    if (col.net === undefined) {
      const maskCands = col.mask !== undefined ? [col.mask] : Array.from({ length: width }, (_, i) => i).filter(i => free(i) && isPrefixCol(i));
      outer: for (let i = 0; i < width; i++) {
        if (!free(i) || share(i, RE_V4) < 0.8) continue;
        for (const m of maskCands) {
          if (m !== i && aligned(i, m) > 0.8) { take('net', i); if (col.mask === undefined) take('mask', m); break outer; }
        }
      }
    }
    // übrige IPv4-Spalten: in einer Netzliste (jedes Netz einmal, keine MAC) ist eine IP-Spalte das Gateway,
    // in einer Adressliste (Netz wiederholt sich je Adresse, oder MAC vorhanden) die Adresse
    const netRepeats = col.net !== undefined && (() => { const v = sample(col.net); return v.length > 1 && new Set(v).size < v.length * 0.8; })();
    const looksLikeNetList = col.net !== undefined && !netRepeats && col.mac === undefined;
    for (let i = 0; i < width; i++) {
      if (!free(i) || share(i, RE_V4) < 0.8) continue;
      if (looksLikeNetList && col.gateway === undefined) take('gateway', i);
      else if (col.address === undefined) take('address', i);
      else if (col.gateway === undefined) take('gateway', i);
    }
    // Netz (CIDR) ohne Maske: Zahlenspalte 8–32 → Präfix
    if (col.net !== undefined && col.mask === undefined) {
      for (let i = 0; i < width; i++) if (free(i) && isPrefixCol(i)) { take('mask', i); break; }
    }
    // Netzliste: erste freie Textspalte → Name, wenn keine benannt ist
    if (col.net !== undefined && col.address === undefined && col.name === undefined && col.description === undefined) {
      for (let i = 0; i < width; i++) if (free(i) && sample(i).length && !sample(i).every(x => /^\d+$/.test(x))) { take('name', i); break; }
    }
    // Adressliste ohne Hostname-Spalte: erste Textspalte mit Hostnamen
    if (col.address !== undefined && col.hostname === undefined) {
      for (let i = 0; i < width; i++) if (free(i) && share(i, RE_HOST) > 0.8 && !sample(i).every(x => /^\d+$/.test(x))) { take('hostname', i); break; }
    }
    // EasyIP führt den Netznamen in „Comment“ – ohne eigene Namensspalte wird er zum Namen
    if (col.name === undefined && col.description !== undefined && col.address === undefined) { col.name = col.description; delete col.description; }
    if (!Object.keys(col).length && !mapping) Object.assign(col, { net: 0, name: 1, description: 2 });
    const width2 = width;
    // Zuordnung je Spalte (Ziel als Text): automatisch erkannt oder aus der Vorschau
    let assign = Array.from({ length: width2 }, (_, i) => Object.entries(col).find(([, c]) => c === i)?.[0] || '');
    // weitere Text-Spalten wie „Notes“ ergänzen die Beschreibung (mehrere Spalten werden verbunden)
    if (hasHeader) head.forEach((hn, i) => { if (!assign[i] && COLUMNS.description.test(hn)) { assign[i] = 'description'; by[i] = 'name'; } });
    // weitere Hostname-Spalte (Micetro: DNS-Name + eigenes Feld „Hostname“) ergänzt die Beschreibung
    if (hasHeader && col.hostname !== undefined) head.forEach((hn, i) => { if (!assign[i] && COLUMNS.hostname.test(hn) && !IGNORE_HEAD.test(hn) && filled(i)) { assign[i] = 'description'; by[i] = 'name'; } });
    if (mapping?.cols) {
      assign = Array.from({ length: width2 }, (_, i) => String(mapping.cols[i] ?? ''));
      for (let i = 0; i < width2; i++) if (assign[i]) by[i] = by[i] && fieldOfAuto(i) === assign[i] ? by[i] : 'manual';
      hasHeader = mapping.header !== false;
    }
    function fieldOfAuto(i) { return Object.entries(col).find(([, c]) => c === i)?.[0] || ''; }
    const dataRows = hasHeader ? rows.slice(1) : rows;
    const first = f => assign.indexOf(f);
    const has = f => first(f) >= 0;
    // Adresslisten enthalten oft auch das Netz als Spalte: mit Hostname/MAC ist es eine Adressliste
    const addressMode = has('address') && (!has('net') || has('hostname') || has('mac'));
    // vorkommende Werte je Spalte (für Entscheidungen „welche Werte, wie übernehmen“)
    const valuesOf = i => {
      const m = new Map();
      for (const r of dataRows) { const v = String(r[i] ?? '').trim(); m.set(v, (m.get(v) || 0) + 1); }
      return m.size <= 300 ? [...m.entries()].sort((a, b) => b[1] - a[1]).map(([v, n]) => ({ v, n })) : null;
    };
    const columns = Array.from({ length: width2 }, (_, i) => ({
      index: i, header: hasHeader ? rows[0][i] ?? '' : '', field: assign[i], by: assign[i] ? by[i] || 'name' : '',
      sample: dataRows.slice(0, 200).map(r => String(r[i] ?? '').trim()).filter(Boolean).slice(0, 3), values: valuesOf(i)
    }));
    return { assign, hasHeader, data: dataRows, addressMode, columns };
  }

  // Import aus Tabelle (CSV/Text; XML wandelt der Browser vorher um). dryRun: nur zählen und prüfen, nichts schreiben.
  // mapping: { header, cols: { i: Ziel }, values: { i: { Wert: Status | '__skip' } }, createRefs }
  //   Ziele: Netzplan-Felder, 'zone', 'vrf', 'cf:<schlüssel>' (eigenes Feld), 'new' (eigenes Feld aus der Spalte anlegen);
  //   Name und Beschreibung dürfen aus mehreren Spalten kommen (werden mit „ · “ verbunden).
  function importCsv(spaceId, input, { dryRun = false, mapping = null } = {}) {
    const space = requireSpace(spaceId);
    const rows = parseTable(String(input || '').slice(0, 60 * 1024 * 1024));
    if (!rows.length) fail(T('Keine Daten'));
    const { assign, data, addressMode, columns, hasHeader } = detectColumns(rows, mapping);
    const kindTbl = addressMode ? 'addresses' : 'nets';
    const holder = tenancy.isTemplateSpace(space.id) ? undefined : tenancy.spaceTenant(space.id);
    // eigene Felder, die hier verwendet werden dürfen
    const cfs = extras.fields().filter(f => (f.target === kindTbl || f.target === 'both') && (holder === undefined || tenancy.compatible(holder, f.tenant_id ?? null)));
    const result = {
      nets: 0, updated: 0, addresses: 0, addrNew: 0, addrUpdated: 0, skipped: 0, errors: [], columns, kind: kindTbl, rows: data.length,
      customFields: cfs.map(f => ({ key: f.key, name: f.name })),
      // autarker Mandant: neue eigene Felder müssen beim Mandanten liegen, globale sieht er nicht
      // neue eigene Felder gehören dem Mandanten des Zielbereichs (sonst sähen sie alle anderen Mandanten)
      fieldTenant: holder ?? null, missing: { zone: [], vrf: [], location: [] }, newFields: []
    };
    const err = (row, msg) => { if (result.errors.length < 25) result.errors.push(`Zeile ${row}: ${msg}`); };
    result.warnings = [];
    const warn = (row, msg) => { result.warningCount = (result.warningCount || 0) + 1; if (result.warnings.length < 25) result.warnings.push(`Zeile ${row}: ${msg}`); };
    const idx = f => assign.indexOf(f);
    // Vorschlag je Status-Wert (Assigned → zugewiesen …); leer = Standard des Netzplans
    if (idx('status') >= 0 && columns[idx('status')].values) {
      for (const x of columns[idx('status')].values) x.s = (addressMode ? addrStatus(x.v) : importStatus(x.v)) || '';
    }
    result.statuses = addressMode ? ADDR_STATUS : NET_STATUS;
    // auffällige Werte markieren (VLAN-ID außerhalb 1–4094)
    for (const i of assign.map((a, k) => (a === 'vlan_id' ? k : -1)).filter(k => k >= 0)) {
      for (const x of columns[i].values || []) if (x.v !== '' && !(/^\d+$/.test(x.v) && Number(x.v) >= 1 && Number(x.v) <= 4094)) x.bad = T('keine VLAN-ID (1–4094)');
    }
    const all = f => assign.map((a, i) => (a === f ? i : -1)).filter(i => i >= 0);
    // Wert-Entscheidungen je Spalte: '=neu' ersetzt, '__empty' leert, '__skip' lässt die Zeile aus
    const rawCell = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
    const cell = (r, i) => {
      const raw = rawCell(r, i);
      const m = i >= 0 ? (mapping?.values || {})[i]?.[raw] : undefined;
      if (typeof m === 'string' && m.startsWith('=')) return m.slice(1).trim();
      if (m === '__empty') return '';
      return PLACEHOLDER.test(raw) ? '' : raw;
    };
    const joined = (r, f) => all(f).map(i => cell(r, i)).filter(Boolean).join(' · ');
    const valMap = mapping?.values || {};
    const statusIdx = idx('status');
    const heads = columns.map(c => normHead(c.header || ''));
    const headIdx = name => heads.indexOf(name);
    // Adresslisten mit einer Zeile je DNS-Name (Micetro: mehrere A-Records je IP): Zeilen je IP zusammenführen –
    // Hostnamen werden gesammelt (erster = Hostname, weitere in die Beschreibung), sonst gilt der erste gefüllte Wert
    if (addressMode) {
      const ai = idx('address');
      const hostCols = all('hostname');
      const byIp = new Map();
      const merged = [];
      for (const r of data) {
        const key = rawCell(r, ai).toLowerCase();
        const prev = key ? byIp.get(key) : null;
        if (!prev) { const copy = [...r]; if (key) byIp.set(key, copy); merged.push(copy); continue; }
        result.mergedRows = (result.mergedRows || 0) + 1;
        r.forEach((v, k) => {
          if (!v) return;
          if (hostCols.includes(k)) { if (prev[k] && !prev[k].split(/,\s*/).includes(v)) prev[k] = `${prev[k]}, ${v}`; else if (!prev[k]) prev[k] = v; }
          else if (!prev[k] || PLACEHOLDER.test(prev[k])) prev[k] = v;
        });
      }
      data.splice(0, data.length, ...merged);
    }

    // Sicherheitszonen und VRFs über den Namen (fehlende auf Wunsch anlegen)
    // nur Einträge, die in diesem Bereich erlaubt sind (global oder vom selben Mandanten); sonst wie „fehlt“
    const findByName = (tbl, name) => {
      const list = db.prepare(`SELECT id, tenant_id FROM ${tbl} WHERE lower(name) = lower(?)`).all(name);
      const ok = list.filter(x => holder === undefined || tenancy.compatible(holder, x.tenant_id ?? null));
      return (ok.find(x => (x.tenant_id ?? null) === (holder ?? null)) || ok[0])?.id ?? null;
    };
    const refId = (tbl, name, kind) => {
      if (!name || /^(none|kein|keine|-)$/i.test(name)) return null;
      const id = findByName(tbl, name);
      if (id) return id;
      if (!result.missing[kind].includes(name)) result.missing[kind].push(name);
      if (dryRun || !mapping?.createRefs) return undefined;
      const now2 = now();
      return Number(db.prepare(`INSERT INTO ${tbl === 'zones' ? 'zones' : 'vrfs'} (name, tenant_id, updated_at) VALUES (?, ?, ?)`).run(name, holder ?? null, now2).lastInsertRowid);
    };
    // Standort-Objekte über Kürzel bzw. Name (Micetro: „Location“ + „Location Shortname“); fehlende auf Wunsch anlegen
    const locCache = new Map();
    const locWarned = new Set();
    const locRef = (name, code, rowNo) => {
      name = PLACEHOLDER.test(name) ? '' : name;
      code = PLACEHOLDER.test(code) ? '' : code;
      if (!name && !code) return null;
      const key = `${code.toLowerCase()}|${name.toLowerCase()}`;
      if (locCache.has(key)) return locCache.get(key);
      const ok = list => list.filter(x => holder === undefined || tenancy.compatible(holder, x.tenant_id ?? null));
      let hit = code ? ok(db.prepare("SELECT id, name, code, tenant_id FROM locations WHERE code != '' AND lower(code) = lower(?)").all(code))[0] : null;
      if (!hit && name) hit = ok(db.prepare('SELECT id, name, code, tenant_id FROM locations WHERE lower(name) = lower(?)').all(name))[0];
      if (hit) {
        // gleiches Kürzel, anderer Name (oder umgekehrt): Hinweis, vorhandener Standort bleibt
        const clash = (code && hit.code && hit.code.toLowerCase() !== code.toLowerCase()) || (name && code && hit.name.toLowerCase() !== name.toLowerCase());
        if (clash && !locWarned.has(key)) { locWarned.add(key); warn(rowNo, T('Standort „{0}“ ({1}) weicht ab vom vorhandenen „{2}“ ({3}) – vorhandener wird verwendet', name || '–', code || '–', hit.name, hit.code || '–')); }
        locCache.set(key, hit.id);
        return hit.id;
      }
      const label = code && name ? `${name} (${code})` : name || code;
      if (!result.missing.location.includes(label)) result.missing.location.push(label);
      if (dryRun || !mapping?.createRefs) { locCache.set(key, undefined); return undefined; }
      const id = Number(db.prepare('INSERT INTO locations (name, code, tenant_id, updated_at) VALUES (?, ?, ?, ?)').run(name || code, code, holder ?? null, now()).lastInsertRowid);
      locCache.set(key, id);
      return id;
    };
    const locNets = []; // Netze mit Standort aus dem Import (danach: wo möglich vom Elternnetz erben)

    // Spalten als neue eigene Felder (Text)
    const newCols = all('new');
    const newKeys = {};
    for (const i of newCols) {
      const label = (columns[i].header || `Spalte ${i + 1}`).trim();
      const base = label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `feld_${i + 1}`;
      let key = base;
      for (let k = 2; db.prepare('SELECT 1 FROM custom_fields WHERE key = ?').get(key) && !cfs.some(f => f.key === key && f.name === label); k++) key = `${base}_${k}`;
      newKeys[i] = key;
      result.newFields.push(label);
      if (!dryRun && !db.prepare('SELECT 1 FROM custom_fields WHERE key = ?').get(key)) {
        db.prepare('INSERT INTO custom_fields (key, name, target, type, sort, tenant_id) VALUES (?, ?, ?, ?, ?, ?)').run(key, label, kindTbl, 'text', 100 + i, holder ?? null);
      }
    }
    // eigene Felder + Zone/VRF einer Zeile
    const extrasOf = (r, rowNo) => {
      const b = {};
      assign.forEach((a, i) => {
        const v = cell(r, i);
        if (a.startsWith('cf:') && v !== '') b[a] = v;
        if (a === 'new' && v !== '') b[`cf:${newKeys[i]}`] = v;
      });
      if (!addressMode && (idx('loc_name') >= 0 || idx('loc_code') >= 0)) {
        const id = locRef(cell(r, idx('loc_name')), cell(r, idx('loc_code')), rowNo);
        if (id === undefined) { if (!mapping?.createRefs) warn(rowNo, T('Standort „{0}“ gibt es nicht – ohne Standort übernommen (oder „Fehlende anlegen“)', cell(r, idx('loc_name')) || cell(r, idx('loc_code'))));
        } else if (id !== null) b.location_ref = id;
      }
      if (!addressMode && idx('zone') >= 0) {
        const z = refId('zones', cell(r, idx('zone')), 'zone');
        if (z === undefined) { if (!mapping?.createRefs) warn(rowNo, T('Sicherheitszone „{0}“ gibt es nicht – ohne Zone übernommen (oder „Fehlende anlegen“)', cell(r, idx('zone')))); } else if (z !== null) b.zone_id = z;
      }
      return b;
    };

    transaction(db, () => {
      data.forEach((r, i) => {
        const rowNo = i + (hasHeader ? 2 : 1);
        try {
          // Werte-Entscheidungen: Zeilen mit abgewählten Werten auslassen
          for (const [ci, m] of Object.entries(valMap)) {
            if (Number(ci) === statusIdx) continue;
            if (m?.[rawCell(r, Number(ci))] === '__skip') { result.skipped++; return; }
          }
          const rawStatus = statusIdx >= 0 ? rawCell(r, statusIdx) : '';
          const flag = name => { const k = headIdx(name); return k >= 0 && /^(1|true|yes|ja)$/i.test(rawCell(r, k)); };
          const statusChoice = statusIdx >= 0 ? valMap[statusIdx]?.[rawStatus] : undefined;
          if (statusChoice === '__skip') { result.skipped++; return; }

          if (addressMode) {
            const ad = parseAddr(cell(r, idx('address')));
            if (!ad) return err(rowNo, 'keine gültige Adresse');
            // mehrere DNS-Namen (Micetro „DNS names“): erster wird Hostname, weitere in die Beschreibung
            const names = joined(r, 'hostname').split(/[\s,;]+|\s·\s/).map(x => x.trim().replace(/\.$/, '')).filter(Boolean);
            const more = names.length > 1 ? `${T('weitere DNS-Namen')}: ${names.slice(1).join(', ')}` : '';
            const body = { hostname: names[0] || '', mac: cell(r, idx('mac')), description: [joined(r, 'description'), more].filter(Boolean).join(' · ') };
            for (const k of Object.keys(body)) if (body[k] === '') delete body[k];
            // ohne eigenen Status: Micetro-Merkmale „claimed“ (reserviert) und „dynamic“/„hasLease“ (DHCP)
            const st = statusChoice || addrStatus(rawStatus) || (flag('claimed') ? 'reserved' : flag('dynamic') || flag('has lease') ? 'dhcp' : null);
            if (st && ADDR_STATUS.includes(st)) body.status = st;
            const extra = extrasOf(r, rowNo);
            // freie Adressen ohne jeden Inhalt (DDI-Exporte listen oft das ganze Netz) nicht anlegen
            if (st === 'free' && !Object.keys(body).some(k => k !== 'status') && !Object.keys(extra).length
              && !db.prepare('SELECT 1 FROM addresses WHERE space_id = ? AND family = ? AND skey = ?').get(space.id, ad.fam.v, keyOf(ad.value))) {
              result.freeSkipped = (result.freeSkipped || 0) + 1;
              return;
            }
            const existing = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey = ?').get(space.id, ad.fam.v, keyOf(ad.value));
            if (existing) { if (!dryRun) updateAddress(existing.id, { ...body, ...extra }); result.addrUpdated++; } else { if (!dryRun) createAddress({ ...body, ...extra, space_id: space.id, address: fmt(ad.fam, ad.value) }); result.addrNew++; }
            result.addresses++;
            return;
          }
          let raw = cell(r, idx('net'));
          const mask = cell(r, idx('mask')).replace(/^\//, '').replace(/\s*\[.*\]$/, '');
          if (!raw) return;
          if (RE_RANGE.test(raw)) {
            // von–bis: nur übernehmen, wenn es genau ein CIDR-Netz ist
            const cidr = rangeToCidr(raw);
            if (!cidr) { result.rangesSkipped = (result.rangesSkipped || 0) + 1; return warn(rowNo, T('Bereich „{0}“ ist kein CIDR-Netz – nicht übernommen', raw)); }
            raw = cidr;
          }
          if (!raw.includes('/') && mask) raw = `${raw}/${mask}`;
          const n = parseNetwork(raw);
          if (!n || n.error || !n.given) return err(rowNo, `„${raw}“ ist kein Netz mit Präfix`);
          // Wurzel-Container (Micetro: 0.0.0.0/0 und ::/0) nicht übernehmen – der Netzplan hat eigene Bereiche
          if (n.prefix === 0) { result.rootSkipped = (result.rootSkipped || 0) + 1; return; }
          const network = n.addr & maskOf(n.fam, n.prefix);
          const body = {};
          for (const key of ['name', 'description']) { const v = joined(r, key); if (v) body[key] = v; }
          for (const key of ['vlan_name', 'location', 'gateway']) { const v = cell(r, idx(key)); if (v) body[key] = v; }
          // ungültige VLAN-ID (0, 4095, Text …): Netz trotzdem übernehmen, VLAN weglassen, Hinweis
          const vlan = cell(r, idx('vlan_id'));
          if (vlan) {
            if (/^\d+$/.test(vlan) && Number(vlan) >= 1 && Number(vlan) <= 4094) body.vlan_id = vlan;
            else warn(rowNo, T('VLAN-ID „{0}“ ist keine Zahl von 1 bis 4094 – Netz ohne VLAN übernommen', vlan));
          }
          const st = statusChoice || importStatus(rawStatus);
          if (st && NET_STATUS.includes(st)) body.status = st;
          if (idx('vrf') >= 0) {
            const v = refId('vrfs', cell(r, idx('vrf')), 'vrf');
            if (v === undefined) { if (!mapping?.createRefs) warn(rowNo, T('VRF „{0}“ gibt es nicht – ohne VRF übernommen (oder „Fehlende anlegen“)', cell(r, idx('vrf')))); } else if (v !== null) body.vrf_id = v;
          }
          const extra = extrasOf(r, rowNo);
          const existing = q.netByKey.get(space.id, n.fam.v, keyOf(network), n.prefix);
          if (dryRun) { if (existing) result.updated++; else result.nets++; return; }
          let row;
          if (existing) {
            const a = netAttrs(body, n.fam, network, n.prefix, existing);
            db.prepare('UPDATE nets SET name = ?, description = ?, status = ?, vlan_id = ?, vlan_name = ?, location = ?, gateway = ?, vrf_id = ?, updated_at = ? WHERE id = ?')
              .run(a.name, a.description, a.status, a.vlan_id, a.vlan_name, a.location, a.gateway, a.vrf_id ?? null, now(), existing.id);
            row = db.prepare('SELECT * FROM nets WHERE id = ?').get(existing.id);
            result.updated++;
          } else {
            const id = insertNet(space.id, n.fam, network, n.prefix, netAttrs(body, n.fam, network, n.prefix, {}, space.id));
            row = db.prepare('SELECT * FROM nets WHERE id = ?').get(typeof id === 'object' ? id.id : id) || q.netByKey.get(space.id, n.fam.v, keyOf(network), n.prefix);
            result.nets++;
          }
          if (Object.keys(extra).length && row) {
            // ungültiger Wert in einem Zusatzfeld: Netz bleibt übernommen, nur dieser Wert fehlt
            try { extras.write('nets', row, extra, { userEdit: false }); } catch (e) {
              if (!(e instanceof IpamError)) throw e;
              warn(rowNo, T('{0} – Netz ohne diese Angabe übernommen', e.message));
            }
          }
          if (row && extra.location_ref) locNets.push(row.id);
        } catch (e) {
          if (!(e instanceof IpamError)) throw e;
          err(rowNo, e.message);
        }
      });
      // Standort nur dort fest setzen, wo er vom Elternnetz abweicht – sonst erben (eine Änderung wirkt dann auf alle Unternetze)
      if (!dryRun && locNets.length) {
        const parentOf = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? AND prefix < ? ORDER BY prefix DESC LIMIT 1');
        const byId = db.prepare('SELECT * FROM nets WHERE id = ?');
        const effective = n => {
          for (let cur = parentOf.get(n.space_id, n.family, n.skey, n.ekey, n.prefix); cur; cur = parentOf.get(cur.space_id, cur.family, cur.skey, cur.ekey, cur.prefix)) {
            if (cur.loc_mode === 'none' || cur.loc_mode === 'multi') return cur.loc_mode;
            if (cur.location_id) return cur.location_id;
          }
          return db.prepare('SELECT location_id FROM spaces WHERE id = ?').get(n.space_id)?.location_id ?? null;
        };
        for (const id of locNets) {
          const n = byId.get(id);
          if (n && !n.loc_mode && n.location_id && effective(n) === n.location_id) {
            db.prepare('UPDATE nets SET location_id = NULL WHERE id = ?').run(id);
            result.locInherited = (result.locInherited || 0) + 1;
          }
        }
      }
    });
    if (!dryRun) log('Import', `${space.name}: ${result.nets} neu, ${result.updated} aktualisiert, ${result.addresses} Adressen${result.skipped ? `, ${result.skipped} ausgelassen` : ''}`);
    return result;
  }

  const csvCell = v => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  // allowed: Liste der Bereiche, die exportiert werden dürfen (ohne Angabe: alle)
  function exportCsv(spaceId, what = 'nets', allowed = null) {
    const spaces = new Map(q.spaces.all().map(s => [s.id, s.name]));
    const ok = allowed ? new Set(allowed) : null;
    const filter = r => (!spaceId || r.space_id === Number(spaceId)) && (!ok || ok.has(r.space_id));
    let rows;
    if (what === 'addresses') {
      rows = [['Bereich', 'Adresse', 'Hostname', 'MAC', 'Beschreibung', 'Status'],
        ...q.addresses.all().filter(filter).map(a => [spaces.get(a.space_id), a.address, a.hostname, a.mac, a.description, a.status])];
    } else {
      rows = [['Bereich', 'Netz', 'Name', 'Beschreibung', 'Status', 'VLAN-ID', 'VLAN-Name', 'Standort', 'Gateway'],
        ...q.nets.all().filter(filter).map(n => [spaces.get(n.space_id), `${n.network}/${n.prefix}`, n.name, n.description, n.status, n.vlan_id ?? '', n.vlan_name, n.location, n.gateway])];
    }
    return `﻿${rows.map(r => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
  }

  // ---------- Gesamtstand ----------

  function dump() {
    const spaces = q.spaces.all();
    if (!spaces.length) {
      // Erster Aufruf: ein leerer Bereich zum Loslegen
      createSpace({ name: 'My network' });
      return dump();
    }
    return {
      spaces: spaces.map(sp => ({ ...sp, is_template: !!sp.is_template })),
      nets: q.nets.all(), addresses: q.addresses.all(),
      links: db.prepare('SELECT net_id, tpl_id, vars FROM tpl_links').all().map(l => ({ ...l, vars: JSON.parse(l.vars || '{}') })),
      statuses: NET_STATUS, addressStatuses: ADDR_STATUS
    };
  }

  function logList(limit = 300) {
    q.logTrim.run();
    return q.logList.all(Math.min(1000, Math.max(1, Number(limit) || 300)));
  }

  return {
    // Bausteine für Erweiterungen (Vorlagen, Prüfungen)
    internal: { fail, log, tenancy, requireNet, requireAddress, famOf, bigOf, insertNet, insideOf, applyUpdate, applyAddress, netAttrs, now },
    dump, logList, note: log,
    createSpace, updateSpace, tenantCheck, removeSpace,
    createNet, updateNet, updateMany, removeNet, removeMany, removeChildren, split, merge, copyStructure,
    createAddress, addAddresses, updateAddress, updateAddresses, clearAddresses, removeAddress, removeAddresses,
    importCsv, exportCsv,
    isUserError: e => e instanceof IpamError
  };
}
