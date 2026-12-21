// Accounting-Log: wer hat wann von wo was im Leitstand getan – mit Ergebnis.
// Erfasst jede schreibende API-Anfrage (auch abgelehnte und fehlgeschlagene) und automatische Aktionen („System“).
// Module hängen Details an die laufende Anfrage an (note), ohne sie zu kennen – über AsyncLocalStorage.
// Aufbewahrung einstellbar (1–90 Tage, Standard 7); Weiterleitung an Syslog und Abholen per API.
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';

export const ACCOUNTING_DEFAULTS = {
  retentionDays: 7,
  syslog: { enabled: false, host: '', port: 514, proto: 'udp', format: 'rfc5424', facility: 16 }
};
const MAX_DAYS = 90;
const SECRET_KEY = /pass|secret|token|key|cert|fingerprint|private|cookie|otp|totp|code|credential|auth/i;
const SAFE_KEYS = ['name', 'title', 'label', 'hostname', 'address', 'network', 'prefix', 'username', 'display_name', 'url', 'type', 'zone', 'status', 'role', 'mode', 'auto', 'id', 'ids', 'keys', 'kind', 'domain', 'dns_domain', 'vlan', 'description'];

// Ressourcennamen in Pfaden → lesbare Wörter (Rest bleibt wie im Pfad)
const NOUNS = {
  tiles: 'Kachel', tabs: 'Tab', groups: 'Gruppe', settings: 'Einstellungen', backgrounds: 'Hintergrund', icons: 'Symbol',
  auth: 'Konto', users: 'Benutzer', keys: 'API-Schlüssel', iam: 'Benutzerverwaltung', login: 'Anmeldung', logout: 'Abmeldung', password: 'Passwort',
  ipam: 'Netzplan', nets: 'Netz', addresses: 'Adresse', spaces: 'Bereich', tenants: 'Mandant', vlans: 'VLAN', asns: 'ASN',
  sites: 'AD-Site', vrfs: 'VRF', zones: 'Zone', locations: 'Standort', fields: 'Attribut', templates: 'Vorlage', dhcp: 'DHCP',
  dns: 'DNS', servers: 'Server', records: 'Eintrag', push: 'übertragen', 'push-addresses': 'Adressen übertragen', ignore: 'so lassen',
  pull: 'in den Plan übernehmen', import: 'Import', export: 'Export', backups: 'Sicherung', restore: 'Wiederherstellen', undo: 'Rückgängig',
  redo: 'Wiederholen', check: 'Prüfen', scan: 'Abtasten', resolver: 'Namensauflösung', integrations: 'Integration', sync: 'Abgleich',
  calendar: 'Kalender', weather: 'Wetter', ha: 'Home Assistant', accounting: 'Accounting-Log', config: 'Einstellungen', test: 'Test', scopes: 'DHCP-Scope', reservations: 'Reservierung'
};
const VERB = { PUT: 'ändern', PATCH: 'ändern', DELETE: 'löschen' };
const COLLECTIONS = new Set(['tiles', 'tabs', 'groups', 'users', 'keys', 'nets', 'addresses', 'spaces', 'tenants', 'vlans', 'asns', 'sites', 'vrfs', 'zones', 'locations', 'fields', 'templates', 'servers', 'records', 'backups', 'integrations', 'scopes', 'reservations', 'icons', 'backgrounds']);

export function createAccounting({ dataDir, logger = console }) {
  const db = new DatabaseSync(path.join(dataDir, 'accounting.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS accounting (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      at      TEXT NOT NULL,
      actor   TEXT NOT NULL DEFAULT '',
      ip      TEXT NOT NULL DEFAULT '',
      via     TEXT NOT NULL DEFAULT '',   -- web | api (Schlüssel) | system
      method  TEXT NOT NULL DEFAULT '',
      path    TEXT NOT NULL DEFAULT '',
      action  TEXT NOT NULL DEFAULT '',
      detail  TEXT NOT NULL DEFAULT '',
      result  TEXT NOT NULL DEFAULT 'ok', -- ok | denied | error
      status  INTEGER,
      ms      INTEGER,
      scopes  TEXT NOT NULL DEFAULT '[]'  -- 'g' Leitstand/global, 't:<id>' Mandant
    );
    CREATE INDEX IF NOT EXISTS accounting_at ON accounting (at);
    CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  const getSetting = (k, d) => { const r = db.prepare('SELECT v FROM settings WHERE k = ?').get(k); return r ? JSON.parse(r.v) : d; };
  const setSetting = (k, v) => db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
  const store = new AsyncLocalStorage();
  const ins = db.prepare('INSERT INTO accounting (at, actor, ip, via, method, path, action, detail, result, status, ms, scopes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');

  const config = () => {
    const c = { ...ACCOUNTING_DEFAULTS, ...(getSetting('accounting', {}) || {}) };
    c.syslog = { ...ACCOUNTING_DEFAULTS.syslog, ...(c.syslog || {}) };
    return c;
  };

  // ---------- Schreiben ----------

  function write(e) {
    const row = {
      at: e.at || new Date().toISOString(), actor: String(e.actor || '').slice(0, 120), ip: String(e.ip || '').slice(0, 60), via: e.via || 'web',
      method: e.method || '', path: String(e.path || '').slice(0, 300), action: String(e.action || '').slice(0, 300), detail: String(e.detail || '').slice(0, 2000),
      result: e.result || 'ok', status: e.status ?? null, ms: e.ms ?? null, scopes: JSON.stringify([...new Set(e.scopes || [])])
    };
    try {
      const id = Number(ins.run(row.at, row.actor, row.ip, row.via, row.method, row.path, row.action, row.detail, row.result, row.status, row.ms, row.scopes).lastInsertRowid);
      forward({ id, ...row, scopes: JSON.parse(row.scopes) });
    } catch (err) { logger.warn?.('Accounting:', err.message); }
  }

  // Details aus den Modulen: in der laufenden Anfrage sammeln, sonst als eigene System-Aktion festhalten
  function note(action, detail = '', { scopes = null, actor = null } = {}) {
    const c = store.getStore();
    // nach dem Antworten (z. B. verzögertes automatisches Übertragen) gehört es nicht mehr zur Anfrage: eigene System-Aktion
    if (c?.done) return write({ actor: c.user ? `System (nach Änderung von ${c.user})` : 'System', via: 'system', action, detail, scopes: scopes || (c.scopes.size ? [...c.scopes] : ['g']) });
    if (c) {
      c.notes.push(detail ? `${action}: ${detail}` : action);
      if (scopes) for (const s of scopes) c.scopes.add(s);
      if (actor) c.actor = actor;
      return;
    }
    write({ actor: actor || 'System', via: 'system', action, detail, scopes: scopes || ['g'] });
  }
  const addScopes = scopes => { const c = store.getStore(); if (c) for (const s of scopes || []) c.scopes.add(s); };
  // System-Aktion ausdrücklich (z. B. Taktgeber) – auch wenn gerade eine Anfrage läuft
  const system = (action, detail = '', scopes = ['g']) => write({ actor: 'System', via: 'system', action, detail, scopes });

  // Was im Text steht: sichere Felder aus dem Inhalt der Anfrage (nie Passwörter, Schlüssel, Token …)
  function bodySummary(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return '';
    const parts = [];
    for (const k of SAFE_KEYS) {
      if (!(k in body) || SECRET_KEY.test(k)) continue;
      let v = body[k];
      if (Array.isArray(v)) v = v.length > 5 ? `${v.slice(0, 5).join(', ')} … (${v.length})` : v.join(', ');
      else if (v && typeof v === 'object') continue;
      v = String(v ?? '');
      if (v) parts.push(`${k}=${v.slice(0, 80)}`);
    }
    // weitere geänderte Felder nur mit Namen; geheime (Passwort, Token …) gar nicht
    const changed = Object.keys(body).filter(k => !SAFE_KEYS.includes(k) && !SECRET_KEY.test(k));
    if (changed.length) parts.push(`Felder: ${changed.length > 8 ? `${changed.slice(0, 8).join(', ')} …` : changed.join(', ')}`);
    return parts.join(' · ');
  }
  function actionOf(method, p) {
    const segs = p.replace(/^\/api\/?/, '').split('/').filter(Boolean);
    const words = [];
    for (const s of segs) {
      if (/^\d+$/.test(s)) { if (words.length) words[words.length - 1] += ` #${s}`; continue; }
      words.push(NOUNS[s] || decodeURIComponent(s));
    }
    const last = segs.filter(x => !/^\d+$/.test(x)).pop();
    const lastIsId = /^\d+$/.test(segs[segs.length - 1] || '');
    const verb = method === 'POST' ? (COLLECTIONS.has(last) && !lastIsId ? 'anlegen' : 'ausführen') : VERB[method] || method;
    return `${words.join(' › ') || p} – ${verb}`;
  }

  const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().replace(/^::ffff:/, '');

  // Express: jede schreibende Anfrage festhalten (nach dem Antworten, mit Ergebnis)
  function middleware(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const ctx = { notes: [], scopes: new Set(), actor: null, start: Date.now() };
    let err = '';
    const json = res.json.bind(res);
    res.json = b => { if (res.statusCode >= 400 && b && typeof b === 'object' && b.error) err = String(b.error); return json(b); };
    res.on('finish', () => {
      const status = res.statusCode;
      const user = req.iam?.user?.username || ctx.actor || (req.path.endsWith('/login') ? String(req.body?.username || '') : '');
      ctx.done = true;
      ctx.user = user;
      const via = req.iam?.key ? 'api' : 'web';
      const result = status === 401 || status === 403 ? 'denied' : status >= 400 ? 'error' : 'ok';
      const detail = [ctx.notes.join(' | '), bodySummary(req.body), err ? `Fehler: ${err}` : ''].filter(Boolean).join(' · ');
      // lange Kennungen im Pfad (Einmal-Links, Codes) nicht im Klartext festhalten
      const p = (req.originalUrl || req.url).split('?')[0].split('/').map(x => (/^[\w-]{16,}$/.test(x) && /\d/.test(x) ? '…' : x)).join('/');
      write({
        actor: user || '(nicht angemeldet)', ip: ipOf(req), via, method: req.method, path: p,
        action: actionOf(req.method, p), detail, result, status, ms: Date.now() - ctx.start,
        scopes: ctx.scopes.size ? [...ctx.scopes] : ['g']
      });
    });
    store.run(ctx, next);
  }

  // ---------- Lesen ----------

  function list(q = {}, canSee = () => true) {
    const where = [];
    const args = [];
    if (q.since) { where.push('id > ?'); args.push(Number(q.since)); }
    if (q.from) { where.push('at >= ?'); args.push(String(q.from)); }
    if (q.to) { where.push('at <= ?'); args.push(String(q.to)); }
    if (q.actor) { where.push('actor = ?'); args.push(String(q.actor)); }
    if (q.result) { where.push('result = ?'); args.push(String(q.result)); }
    if (q.via) { where.push('via = ?'); args.push(String(q.via)); }
    if (q.q) { where.push('(action LIKE ? OR detail LIKE ? OR path LIKE ? OR actor LIKE ? OR ip LIKE ?)'); const s = `%${String(q.q)}%`; args.push(s, s, s, s, s); }
    const limit = Math.min(5000, Math.max(1, Number(q.limit) || 500));
    const order = q.since ? 'ASC' : 'DESC';
    const out = [];
    // gefiltert nach Sichtbarkeit (Mandanten-Admins); in Blöcken, bis genug da sind
    let offset = 0;
    for (;;) {
      const rows = db.prepare(`SELECT * FROM accounting ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id ${order} LIMIT ? OFFSET ?`).all(...args, limit * 2, offset);
      for (const r of rows) { const e = { ...r, scopes: JSON.parse(r.scopes || '[]') }; if (canSee(e)) out.push(e); if (out.length >= limit) break; }
      if (out.length >= limit || rows.length < limit * 2) break;
      offset += rows.length;
    }
    return out;
  }
  const actors = () => db.prepare('SELECT DISTINCT actor FROM accounting ORDER BY actor').all().map(r => r.actor);
  const csvCell = v => { const s = String(v ?? ''); return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  function csv(rows) {
    const head = ['id', 'at', 'actor', 'ip', 'via', 'result', 'status', 'action', 'detail', 'method', 'path', 'ms', 'scopes'];
    return [head.join(';'), ...rows.map(r => head.map(k => csvCell(k === 'scopes' ? r.scopes.join(' ') : r[k])).join(';'))].join('\n');
  }

  // ---------- Aufbewahrung ----------

  function trim() {
    const days = Math.min(MAX_DAYS, Math.max(1, Number(config().retentionDays) || 7));
    const cut = new Date(Date.now() - days * 86400000).toISOString();
    try { db.prepare('DELETE FROM accounting WHERE at < ?').run(cut); } catch (err) { logger.warn?.('Accounting:', err.message); }
  }
  setInterval(trim, 3600000).unref?.();
  setTimeout(trim, 10000).unref?.();

  // ---------- Weiterleitung (Syslog) ----------

  const HOST = os.hostname();
  let tcp = null;
  let tcpKey = '';
  const queue = [];
  function syslogLine(e, cfg) {
    const sev = e.result === 'ok' ? 6 : e.result === 'denied' ? 4 : 3; // info / warning / error
    const pri = (Number(cfg.facility) || 16) * 8 + sev;
    const json = JSON.stringify({ id: e.id, at: e.at, actor: e.actor, ip: e.ip, via: e.via, result: e.result, status: e.status, action: e.action, detail: e.detail, method: e.method, path: e.path, scopes: e.scopes });
    if (cfg.format === 'json') return json;
    const msg = cfg.format === 'rfc5424-json' ? json : `${e.actor} ${e.result} ${e.action}${e.detail ? ` – ${e.detail}` : ''}${e.ip ? ` (von ${e.ip})` : ''}`;
    const sd = `[leitstand@32473 id="${e.id}" actor="${esc(e.actor)}" ip="${esc(e.ip)}" result="${e.result}" via="${e.via}"]`;
    return `<${pri}>1 ${e.at} ${HOST} leitstand - accounting ${sd} ${msg}`;
  }
  const esc = s => String(s || '').replace(/["\\\]]/g, m => `\\${m}`);
  function forward(e, override = null) {
    const cfg = override || config().syslog;
    if (!cfg.enabled || !cfg.host) return;
    const line = syslogLine(e, cfg);
    const port = Number(cfg.port) || 514;
    if (cfg.proto === 'tcp') {
      const k = `${cfg.host}:${port}`;
      if (!tcp || tcp.destroyed || tcpKey !== k) {
        tcp?.destroy();
        tcpKey = k;
        tcp = net.createConnection({ host: cfg.host, port });
        tcp.setKeepAlive(true);
        tcp.on('error', er => { logger.warn?.('Accounting-Syslog:', er.message); tcp?.destroy(); tcp = null; });
        tcp.on('connect', () => { while (queue.length) tcp.write(queue.shift()); });
      }
      const framed = `${Buffer.byteLength(line)} ${line}`; // RFC 6587 (Länge vorab)
      if (tcp.connecting) { if (queue.length < 5000) queue.push(framed); } else tcp.write(framed);
    } else {
      const sock = dgram.createSocket(net.isIPv6(cfg.host) ? 'udp6' : 'udp4');
      sock.send(Buffer.from(line), port, cfg.host, () => sock.close());
    }
  }
  // Testnachricht an den Syslog-Server
  function test(cfgIn) {
    const cur = config();
    const cfg = { ...cur.syslog, ...(cfgIn || {}), enabled: true };
    const e = { id: 0, at: new Date().toISOString(), actor: 'System', ip: '', via: 'system', result: 'ok', status: null, action: 'Accounting-Log – Testnachricht', detail: 'Wenn du das liest, kommt die Weiterleitung an.', method: '', path: '', scopes: ['g'] };
    if (!cfg.host) throw Object.assign(new Error('Syslog-Server angeben'), { status: 400 });
    forward(e, cfg);
  }

  function getConfig() { return config(); }
  function putConfig(b) {
    const cur = config();
    const days = Math.round(Number(b.retentionDays ?? cur.retentionDays));
    if (!(days >= 1 && days <= MAX_DAYS)) throw Object.assign(new Error(`Aufbewahrung 1 bis ${MAX_DAYS} Tage`), { status: 400 });
    const s = { ...cur.syslog, ...(b.syslog || {}) };
    s.enabled = !!s.enabled;
    s.host = String(s.host || '').trim().slice(0, 200);
    s.port = Number(s.port) || 514;
    if (!(s.port > 0 && s.port < 65536)) throw Object.assign(new Error('Port 1 bis 65535'), { status: 400 });
    s.proto = s.proto === 'tcp' ? 'tcp' : 'udp';
    s.format = ['rfc5424', 'rfc5424-json', 'json'].includes(s.format) ? s.format : 'rfc5424';
    s.facility = Math.min(23, Math.max(0, Number(s.facility ?? 16)));
    if (s.enabled && !s.host) throw Object.assign(new Error('Syslog-Server angeben'), { status: 400 });
    const next = { retentionDays: days, syslog: s };
    setSetting('accounting', next);
    trim();
    return next;
  }

  return { middleware, note, addScopes, system, list, actors, csv, getConfig, putConfig, test, MAX_DAYS };
}
