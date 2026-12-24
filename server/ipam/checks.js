// Erreichbarkeit (Ping) und Namensauflösung (Reverse-DNS) von Adressen.
// Läuft auf dem Server, auf dem der Netzplan läuft – nicht im Browser des Benutzers.
import { execFile } from 'node:child_process';
import dns from 'node:dns';
import { parseAddr, keyOf, fmt } from '../../public/ipcore.js';
import { T } from './i18n.js';

const CONCURRENCY = 32;
const MAX_SCAN = 4096;

export function ping(address, v6, wait = 1) {
  return new Promise(resolve => {
    const args = ['-c', '1', '-W', String(wait), ...(v6 ? ['-6'] : []), address];
    execFile('ping', args, { timeout: 4000 }, (err, stdout) => {
      const m = /time[=<]\s*([\d.]+)\s*ms/.exec(String(stdout || ''));
      resolve(!err && m ? { ok: true, ms: Number(m[1]) } : { ok: !err, ms: null });
    });
  });
}

async function reverse(address, servers) {
  const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
  if (servers?.length) resolver.setServers(servers);
  try {
    const names = await resolver.reverse(address);
    return names[0] || '';
  } catch {
    return '';
  }
}

// Name → IPs (folgt CNAMEs); [] = Name unbekannt, null = Server nicht erreichbar
async function forward(name, v6, servers) {
  const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
  if (servers?.length) resolver.setServers(servers);
  try {
    return await (v6 ? resolver.resolve6(name) : resolver.resolve4(name));
  } catch (err) {
    // kein Eintrag = [] · sonst konnte nicht geprüft werden (Zeitüberschreitung, abgelehnt …) → { error }
    return ['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'NOTFOUND'].includes(err.code) ? [] : { error: err.code || 'ERROR' };
  }
}

async function pool(items, worker) {
  const out = new Array(items.length);
  let i = 0;
  const run = async () => { while (i < items.length) { const idx = i++; out[idx] = await worker(items[idx]); } };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, run));
  return out;
}

// resolvers(): DNS-Server für die Rückwärtsauflösung (leer = die des Leitstand-Containers)
export function createChecks(db, store, journal, resolvers = () => [], fqdnOf = () => () => null) {
  const { fail, requireNet, famOf, bigOf } = store.internal;
  // Ergebnisse gehen als Beobachtungen in den Abgleich (Ping-Integration des Bereichs) – dort entstehen die Befunde
  let probeSink = () => ({ added: 0 });
  const setProbeSink = fn => { probeSink = fn; };

  async function probe(addresses, v6, what) {
    const servers = what.dns ? resolvers() : [];
    return pool(addresses, async address => {
      const [p, name] = await Promise.all([what.ping ? ping(address, v6) : null, what.dns ? reverse(address, servers) : null]);
      return { address, ping: p, dns: name };
    });
  }

  function saveResult(id, r, at) {
    if (r.ping) db.prepare('UPDATE addresses SET ping_ok = ?, ping_ms = ?, ping_at = ? WHERE id = ?').run(r.ping.ok ? 1 : 0, r.ping.ms, at, id);
    if (r.dns !== null) db.prepare('UPDATE addresses SET dns_name = ?, dns_at = ? WHERE id = ?').run(r.dns, at, id);
  }

  // Dauer-Ping aus dem Netzplan-Dialog: ein Paket je Aufruf. Ergebnis landet in der Spalte Ping;
  // „zuletzt gesehen“ (Abgleich, Quelle Ping) höchstens einmal je Minute, damit nicht jede Sekunde etwas geschrieben wird.
  const probeAt = new Map();
  async function pingOnce(id) {
    const a = db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(id));
    if (!a) fail(T('Adresse nicht gefunden'));
    const r = await ping(a.address, a.family === 6, 2);
    const at = new Date().toISOString();
    const changed = (a.ping_ok === 1) !== r.ok || a.ping_ok === null;
    saveResult(a.id, { ping: r, dns: null }, at);
    if (r.ok && Date.now() - (probeAt.get(a.id) || 0) > 60000) {
      probeAt.set(a.id, Date.now());
      try { probeSink(a.space_id, [{ address: a.address, ping: r, dns: '' }]); } catch { /* Abgleich optional */ }
    }
    return { ok: r.ok, ms: r.ms, at, changed };
  }

  // Eingetragene Adressen prüfen: ids oder alle Adressen eines Netzes
  async function check(body) {
    const what = { ping: body.ping !== false, dns: body.dns !== false };
    let rows;
    if (Array.isArray(body.ids) && body.ids.length) {
      rows = body.ids.slice(0, MAX_SCAN).map(id => db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(id))).filter(Boolean);
    } else if (body.net_id) {
      const net = requireNet(body.net_id);
      rows = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? ORDER BY skey').all(net.space_id, net.family, net.skey, net.ekey);
    } else fail(T('Keine Adressen angegeben'));
    if (!rows.length) fail(T('Keine eingetragenen Adressen zum Prüfen'));
    if (rows.length > MAX_SCAN) fail(T('Höchstens {0} Adressen auf einmal', MAX_SCAN));
    const at = new Date().toISOString();
    const results = [];
    for (const fam of [4, 6]) {
      const subset = rows.filter(r => r.family === fam);
      if (!subset.length) continue;
      const res = await probe(subset.map(r => r.address), fam === 6, what);
      subset.forEach((r, i) => { saveResult(r.id, res[i], at); results.push({ ...res[i], space_id: r.space_id }); });
    }
    if (what.ping) for (const sp of new Set(results.map(r => r.space_id))) probeSink(sp, results.filter(r => r.space_id === sp));
    // Vorwärts: löst der Name der Adresse (Hostname + Domain) auf genau diese IP auf?
    if (what.dns) await forwardRows(rows);
    return summary(results, 0);
  }
  async function forwardRows(rows) {
    const nameOf = fqdnOf();
    const servers = resolvers();
    const named = rows.map(r => ({ r, name: nameOf(r) })).filter(x => x.name);
    const fwd = await pool(named, async ({ r, name }) => ({ r, name, ips: await forward(name, r.family === 6, servers) }));
    const upd = db.prepare('UPDATE addresses SET dns_fwd = ?, dns_fqdn = ?, dns_fwd_at = ? WHERE id = ?');
    const at = new Date().toISOString();
    // auch ein Fehlschlag wird gespeichert – sonst bliebe das alte (falsche) Ergebnis stehen
    for (const { r, name, ips } of fwd) upd.run(JSON.stringify(ips), name, at, r.id);
    return fwd.length;
  }
  // Nur die Vorwärtsprüfung neu (nach dem Übertragen oder wenn sich die Namensauflösung ändert).
  // ids = bestimmte Adressen; null = alle, die schon ein Ergebnis haben (das alte stimmt dann nicht mehr)
  async function recheckForward(ids = null) {
    const rows = ids ? ids.map(id => db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(id))).filter(Boolean)
      : db.prepare("SELECT * FROM addresses WHERE dns_fwd IS NOT NULL AND hostname != ''").all();
    if (!ids) db.prepare('UPDATE addresses SET dns_fwd = NULL, dns_fqdn = NULL WHERE dns_fwd IS NOT NULL').run();
    for (let i = 0; i < rows.length; i += 256) await forwardRows(rows.slice(i, i + 256));
    // auch die Rückwärtsauflösung (Spalte „Reverse-DNS“) neu – sonst steht dort noch der alte Stand
    const servers = resolvers();
    const revRows = ids ? rows : db.prepare("SELECT * FROM addresses WHERE dns_at IS NOT NULL").all();
    const upd = db.prepare('UPDATE addresses SET dns_name = ?, dns_at = ? WHERE id = ?');
    const at = new Date().toISOString();
    const res = await pool(revRows, async r => ({ r, name: await reverse(r.address, servers) }));
    for (const { r, name } of res) upd.run(name, at, r.id);
    return rows.length;
  }

  // Ganzes Netz anpingen (auch nicht eingetragene Adressen). Gefundene werden zu Befunden im Abgleich;
  // add = gleich in den Plan übernehmen
  async function scan(netId, body) {
    const net = requireNet(netId);
    const fam = famOf(net);
    const base = bigOf(net);
    const size = 1n << BigInt(fam.bits - net.prefix);
    const skipEdges = fam.v === 4 && net.prefix < 31 && !net.edges_usable;
    const first = skipEdges ? base + 1n : base;
    const last = skipEdges ? base + size - 2n : base + size - 1n;
    if (last - first + 1n > BigInt(MAX_SCAN)) fail(T('Netz zu groß zum Abtasten (höchstens {0} Adressen, z. B. /20)', MAX_SCAN));
    const list = [];
    for (let v = first; v <= last; v++) list.push(fmt(fam, v));
    const results = await probe(list, fam.v === 6, { ping: true, dns: body.dns !== false });
    const at = new Date().toISOString();
    const existing = new Map(db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ?')
      .all(net.space_id, net.family, net.skey, net.ekey).map(r => [r.address, r]));
    const found = results.filter(r => r.ping?.ok || r.dns);
    const { added = 0 } = probeSink(net.space_id, results, { add: !!body.add }) || {};
    // Ergebnisse bei allen (jetzt) eingetragenen Adressen speichern
    for (const r of results) {
      const row = db.prepare('SELECT id FROM addresses WHERE space_id = ? AND family = ? AND skey = ?').get(net.space_id, fam.v, keyOf(parseAddr(r.address).value));
      if (row) saveResult(row.id, r, at);
    }
    return { ...summary(results, added), found: found.map(r => ({ address: r.address, ms: r.ping?.ms ?? null, reachable: !!r.ping?.ok, dns: r.dns || '', known: existing.has(r.address) })) };
  }

  function summary(results, added) {
    return {
      checked: results.length,
      reachable: results.filter(r => r.ping?.ok).length,
      resolved: results.filter(r => r.dns).length,
      added
    };
  }

  return { check, scan, pingOnce, recheckForward, setProbeSink };
}
