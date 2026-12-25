// Benutzerverwaltung (IAM) für ganz Leitstand – eigenständiges Modul mit eigener Datenbank (DATA_DIR/iam.db).
//
// Identitäten: lokale Benutzer (Passwort, optional TOTP) und Microsoft Entra ID (OpenID Connect).
// Berechtigungen bekommen Benutzer oder Gruppen, je Bereich:
//   app    – Leitstand: viewer (sehen) < editor (Kacheln/Design ändern) < admin (Integrationen, Einstellungen, Benutzer)
//   ipam   – Netzplan, globale Einträge: rw (lesen haben alle Netzplan-Benutzer)
//   tenant – Netzplan je Mandant: ro < rw < admin (Integrationen, Rechte im Mandanten)
//   space  – Netzplan je Bereich: überschreibt, was vom Mandanten (bzw. „Netzplan global“) geerbt würde:
//            none (kein Zugriff) · ro · rw · admin. Direkte Rechte eines Benutzers gehen vor seinen Gruppen.
// Vererbung: Netzplan global → Mandant → Bereich. Superuser dürfen alles.
// „Ansicht als“: Superuser können zum Testen die Rechte eines Benutzers oder einer frei gewählten Rolle annehmen
// (nur für die eigene Sitzung, im Audit protokolliert, jederzeit beendbar). Der eingebaute Benutzer „admin“ ist Superuser und meldet sich mit ADMIN_PASSWORD an
// (Notfallzugang, auch wenn Entra ID nicht erreichbar ist).
import express from 'express';
import QRCode from 'qrcode';
import { openIamDb } from './store.js';
import { hashPassword, verifyPassword, safeEqual, sha256, randomToken, newTotpSecret, verifyTotp } from './crypto.js';
import { createEntra } from './entra.js';

export const APP_ROLES = ['viewer', 'editor', 'admin'];
export const TENANT_ROLES = ['ro', 'rw', 'admin'];
export const IPAM_ROLES = ['rw'];
export const SPACE_ROLES = ['none', 'ro', 'rw', 'admin'];
const rank = (list, role) => list.indexOf(role);
const max = (list, a, b) => (rank(list, a) >= rank(list, b) ? a : b);
const min = (list, a, b) => (rank(list, a) <= rank(list, b) ? a : b);

const SESSION_DAYS = 30;
const COOKIE = 'leitstand_session';

class IamError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new IamError(status, message); };

export function createIam({ dataDir, secrets, adminPassword, request, tenants = () => [], spaces = () => [], secureCookie = false, publicView = false, logger = console, accounting = null }) {
  const db = openIamDb(dataDir);
  const now = () => new Date().toISOString();
  const str = (v, n = 200) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);

  // Eingebauter Superuser „admin“ (Passwort = ADMIN_PASSWORD)
  if (!db.prepare('SELECT 1 FROM users WHERE builtin = 1').get()) {
    const existing = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    if (existing) db.prepare('UPDATE users SET builtin = 1, superuser = 1, source = \'local\' WHERE id = ?').run(existing.id);
    else db.prepare("INSERT INTO users (username, display_name, source, superuser, builtin, created_at) VALUES ('admin', 'Administrator', 'local', 1, 1, ?)").run(now());
  }

  // ---------- Audit ----------

  const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  function audit(req, action, detail = '') {
    const actor = req?.iam?.user?.username || '';
    db.prepare('INSERT INTO audit (at, actor, ip, action, detail) VALUES (?, ?, ?, ?, ?)').run(now(), actor, req ? ipOf(req) : '', action, String(detail).slice(0, 500));
    db.prepare('DELETE FROM audit WHERE id <= (SELECT id FROM audit ORDER BY id DESC LIMIT 1 OFFSET 5000)').run();
    accounting?.note(action, String(detail).slice(0, 500), { actor: actor || null });
  }

  // ---------- Einstellungen ----------

  const getSetting = (k, d) => { const r = db.prepare('SELECT v FROM settings WHERE k = ?').get(k); return r ? JSON.parse(r.v) : d; };
  const setSetting = (k, v) => db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));

  // ---------- Benutzer, Gruppen, Berechtigungen ----------

  const userById = id => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  const requireUser = id => userById(id) || fail(404, 'Benutzer nicht gefunden');
  const requireGroup = id => db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(id)) || fail(404, 'Gruppe nicht gefunden');
  const groupsOf = userId => db.prepare('SELECT DISTINCT group_id FROM members WHERE user_id = ?').all(userId).map(r => r.group_id);

  // Effektive Rechte eines Benutzers (höchste Rolle aus eigenen und Gruppen-Berechtigungen)
  function accessOf(user) {
    if (!user || user.disabled) return null;
    const groups = groupsOf(user.id);
    const rows = db.prepare(`SELECT * FROM grants WHERE (principal_kind = 'user' AND principal_id = ?)
      OR (principal_kind = 'group' AND principal_id IN (${groups.map(() => '?').join(',') || 'NULL'}))`).all(user.id, ...groups);
    const a = { superuser: !!user.superuser, app: null, ipamGlobal: null, tenants: {}, spaces: {}, groups };
    const direct = {};
    for (const g of rows) {
      if (g.scope === 'app' && APP_ROLES.includes(g.role)) a.app = a.app ? max(APP_ROLES, a.app, g.role) : g.role;
      if (g.scope === 'ipam' && g.role === 'rw') a.ipamGlobal = 'rw';
      if (g.scope === 'ipam' && g.role === 'ro') a.ipamRead = true;
      if (g.scope === 'tenant' && TENANT_ROLES.includes(g.role)) a.tenants[g.scope_id] = a.tenants[g.scope_id] ? max(TENANT_ROLES, a.tenants[g.scope_id], g.role) : g.role;
      if (g.scope === 'space' && SPACE_ROLES.includes(g.role)) {
        if (g.principal_kind === 'user') direct[g.scope_id] = g.role;
        else a.spaces[g.scope_id] = a.spaces[g.scope_id] ? max(SPACE_ROLES, a.spaces[g.scope_id], g.role) : g.role;
      }
    }
    Object.assign(a.spaces, direct);
    if (a.superuser) a.app = 'admin';
    // Wer irgendeine Berechtigung hat, sieht zumindest die Startseite
    else if (!a.app && (a.ipamGlobal || Object.keys(a.tenants).length || Object.values(a.spaces).some(r => r !== 'none'))) a.app = 'viewer';
    return a;
  }

  // API-Schlüssel: nur sein Bereich, und nie mehr, als der Besitzer gerade darf
  function accessOfKey(key, owner) {
    const o = accessOf(owner);
    if (!o) return null;
    const a = { superuser: false, app: null, ipamGlobal: null, tenants: {}, spaces: { ...(o.spaces || {}) }, groups: o.groups, viaKey: true };
    if (key.scope === 'app' && (o.app)) a.app = min(APP_ROLES, key.role, o.app);
    if (key.scope === 'ipam' && (o.superuser || o.ipamGlobal)) a.ipamGlobal = 'rw';
    if (key.scope === 'tenant') {
      const have = o.superuser ? 'admin' : o.tenants[key.scope_id];
      if (have) a.tenants[key.scope_id] = min(TENANT_ROLES, key.role === 'admin' ? 'rw' : key.role, have);
    }
    if (!a.app && (a.ipamGlobal || Object.keys(a.tenants).length)) a.app = 'viewer';
    return a;
  }

  // ---------- Sitzungen ----------

  function parseCookies(header = '') {
    const out = {};
    for (const part of header.split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  const cookie = (res, value, maxAge) => res.append('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`);

  function startSession(req, res, user, method) {
    const token = randomToken();
    const expires = Date.now() + SESSION_DAYS * 86400_000;
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at, ip, agent, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sha256(token), user.id, now(), now(), expires, ipOf(req), str(req.headers['user-agent'], 200), method);
    db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(now(), user.id);
    cookie(res, token, SESSION_DAYS * 86400);
  }

  function sessionUser(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
    if (!s || s.expires_at < Date.now()) {
      if (s) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
      return null;
    }
    // Gleitende Laufzeit; höchstens alle 5 Minuten schreiben
    if (Date.now() - Date.parse(s.last_seen) > 300_000) {
      db.prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?').run(now(), Date.now() + SESSION_DAYS * 86400_000, s.token_hash);
    }
    const user = userById(s.user_id);
    return user && !user.disabled ? { user, session: s.token_hash, viewAs: s.view_as ? JSON.parse(s.view_as) : null } : null;
  }

  // „Ansicht als“: Rechte eines Benutzers oder einer frei gewählten Rolle (nur Superuser, nur diese Sitzung)
  function cleanRole(v = {}) {
    const pick = (list, x) => (list.includes(x) ? x : null);
    const map = (obj, list) => Object.fromEntries(Object.entries(obj || {}).map(([k, r]) => [Number(k), pick(list, r)]).filter(([k, r]) => Number.isInteger(k) && r));
    return { superuser: false, app: pick(APP_ROLES, v.app) || 'viewer', ipamGlobal: v.global === 'rw' ? 'rw' : null, ipamRead: v.global === 'ro' || v.global === 'rw', tenants: map(v.tenants, TENANT_ROLES), spaces: map(v.spaces, SPACE_ROLES), groups: [] };
  }
  function viewAccess(va) {
    if (!va) return null;
    if (va.kind === 'user') { const u = userById(va.id); if (!u || u.disabled) return null; return { access: accessOf(u), label: u.display_name || u.username }; }
    if (va.kind === 'role') return { access: cleanRole(va.role), label: str(va.label, 80) || 'Rolle' };
    return null;
  }

  function keyUser(req) {
    const m = /^Bearer\s+lsk_(\d+)_([\w-]+)$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const key = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(Number(m[1]));
    if (!key || key.revoked || !safeEqual(key.secret_hash, sha256(m[2]))) return null;
    if (key.expires_at && Date.parse(key.expires_at) < Date.now()) return null;
    const user = userById(key.user_id);
    if (!user || user.disabled) return null;
    if (!key.last_used || Date.now() - Date.parse(key.last_used) > 300_000) db.prepare('UPDATE api_keys SET last_used = ? WHERE id = ?').run(now(), key.id);
    return { user, key };
  }

  // Middleware: req.iam = { user, access } (oder null, wenn nicht angemeldet)
  function identify(req, res, next) {
    const k = keyUser(req);
    if (k) req.iam = { user: k.user, access: accessOfKey(k.key, k.user), key: k.key };
    else {
      const s = sessionUser(req);
      req.iam = s ? { user: s.user, access: accessOf(s.user), session: s.session } : null;
      // Ansicht als: nur wenn der angemeldete Benutzer wirklich Superuser ist
      if (s?.viewAs && req.iam.access?.superuser) {
        const v = viewAccess(s.viewAs);
        if (v) req.iam = { ...req.iam, access: v.access, viewAs: { ...s.viewAs, label: v.label }, realSuper: true };
      }
    }
    next();
  }

  const deny = (res, status, message) => res.status(status).json({ error: message });
  const has = (req, role) => !!req.iam?.access?.app && rank(APP_ROLES, req.iam.access.app) >= rank(APP_ROLES, role);

  // Startseite sehen: öffentlich (PUBLIC_VIEW) oder angemeldet mit Berechtigung
  const requireView = (req, res, next) => (publicView || has(req, 'viewer') ? next() : deny(res, 401, 'Anmeldung erforderlich'));
  const requireApp = role => (req, res, next) => {
    if (!req.iam) return deny(res, 401, 'Anmeldung erforderlich');
    return has(req, role) ? next() : deny(res, 403, 'Keine Berechtigung');
  };
  const canUseIpam = a => !!a && (a.superuser || a.ipamGlobal || a.ipamRead || Object.keys(a.tenants).length > 0 || Object.values(a.spaces || {}).some(r => r !== 'none'));
  const requireIpam = (req, res, next) => {
    if (!req.iam) return deny(res, 401, 'Anmeldung erforderlich');
    return canUseIpam(req.iam.access) ? next() : deny(res, 403, 'Keine Berechtigung für den Netzplan');
  };

  // Rechte für den Netzplan (Schnittstelle zum IPAM-Modul)
  function ipamAccess(req) {
    const a = req.iam?.access;
    return {
      user: req.iam?.viewAs ? `${req.iam.user.username} (als ${req.iam.viewAs.label})` : req.iam?.user?.username || '',
      superuser: !!a?.superuser,
      global: a?.superuser || a?.ipamGlobal ? 'rw' : a?.ipamRead ? 'ro' : canUseIpam(a) ? 'ro' : null,
      // „ro“ nur über Mandanten (kein eigenes Recht auf Netzplan global) – das IPAM-Modul prüft dann die Autark-Regel
      globalVia: a?.superuser || a?.ipamGlobal || a?.ipamRead ? 'own' : 'tenants',
      tenants: { ...(a?.tenants || {}) },
      spaces: { ...(a?.spaces || {}) },
      viewAs: req.iam?.viewAs ? { label: req.iam.viewAs.label, kind: req.iam.viewAs.kind } : null
    };
  }

  // Für die Oberfläche: wer bin ich, was darf ich
  function me(req) {
    if (!req.iam) return null;
    const { user, access } = req.iam;
    const tenantAdmin = Object.entries(access?.tenants || {}).filter(([, r]) => r === 'admin').map(([id]) => Number(id));
    return {
      id: user.id, username: user.username, displayName: user.display_name || user.username, email: user.email,
      source: user.source, builtin: !!user.builtin, superuser: !!access?.superuser, app: access?.app || null,
      ipam: canUseIpam(access), ipamGlobal: access?.superuser || access?.ipamGlobal ? 'rw' : null, tenants: access?.tenants || {},
      groups: access?.groups || [], totp: !!user.totp_enabled, viaKey: !!req.iam.key, spaces: access?.spaces || {},
      canManage: !!access?.superuser || access?.app === 'admin' || tenantAdmin.length > 0, tenantAdmin,
      viewAs: req.iam.viewAs ? { kind: req.iam.viewAs.kind, id: req.iam.viewAs.id || null, label: req.iam.viewAs.label } : null, canViewAs: !!(req.iam.realSuper || (access?.superuser && !req.iam.key))
    };
  }

  // ---------- Anmeldung ----------

  const attempts = new Map(); // ip|user -> { n, until }
  const delayFor = k => { const a = attempts.get(k); return a ? Math.min(8000, 400 * 2 ** Math.min(a.n, 5)) : 0; };

  function checkPassword(user, password) {
    if (user.builtin) return safeEqual(password, adminPassword);
    return !!user.pw_hash && verifyPassword(password, user.pw_hash);
  }

  async function login(req, res) {
    const b = req.body || {};
    // Ältere Oberfläche schickt nur das Passwort → eingebauter admin
    const username = str(b.username || 'admin', 100);
    const k = `${ipOf(req)}|${username.toLowerCase()}`;
    const wait = delayFor(k);
    if (wait) await new Promise(r => setTimeout(r, wait));
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const ok = user && !user.disabled && user.source === 'local' && checkPassword(user, b.password);
    if (!ok) {
      const a = attempts.get(k) || { n: 0 };
      attempts.set(k, { n: a.n + 1 });
      audit(req, 'Anmeldung fehlgeschlagen', username);
      fail(401, 'Benutzername oder Passwort falsch');
    }
    if (user.totp_enabled) {
      if (!b.totp) return { needTotp: true };
      const step = verifyTotp(secrets.decrypt(user.totp_secret), b.totp, user.totp_step);
      if (step === null) { audit(req, 'Anmeldung fehlgeschlagen (Code)', username); fail(401, 'Bestätigungscode falsch'); }
      db.prepare('UPDATE users SET totp_step = ? WHERE id = ?').run(step, user.id);
    }
    attempts.delete(k);
    startSession(req, res, user, user.totp_enabled ? 'password+totp' : 'password');
    req.iam = { user, access: accessOf(user) };
    audit(req, 'Angemeldet', user.totp_enabled ? 'Passwort + Code' : 'Passwort');
    return { ok: true, me: me(req) };
  }

  // ---------- Verwaltungsrechte ----------

  const isAdmin = req => !!req.iam?.access?.superuser || req.iam?.access?.app === 'admin';
  const isSuper = req => !!req.iam?.access?.superuser;
  const tenantAdminOf = (req, tenantId) => isAdmin(req) || req.iam?.access?.tenants?.[tenantId] === 'admin';
  const needAdmin = req => { if (!isAdmin(req)) fail(403, 'Nur für Administratoren'); };
  const needSuper = req => { if (!isSuper(req)) fail(403, 'Nur für Superuser'); };
  const needManage = req => { if (!me(req)?.canManage) fail(403, 'Keine Berechtigung für die Benutzerverwaltung'); };

  const publicUser = u => ({
    id: u.id, username: u.username, displayName: u.display_name, email: u.email, source: u.source, extId: u.ext_id,
    superuser: !!u.superuser, disabled: !!u.disabled, builtin: !!u.builtin, totp: !!u.totp_enabled, hasPassword: !!u.pw_hash || !!u.builtin,
    createdAt: u.created_at, lastLogin: u.last_login,
    groups: db.prepare('SELECT group_id, via FROM members WHERE user_id = ?').all(u.id).map(m => ({ id: m.group_id, via: m.via }))
  });

  function overview(req) {
    needManage(req);
    const full = isAdmin(req);
    const tenantList = tenants();
    const visibleTenants = full ? tenantList : tenantList.filter(t => tenantAdminOf(req, t.id));
    const spaceTenant = new Map(spaces().map(sp => [sp.id, sp.tenant_id]));
    const grants = db.prepare('SELECT * FROM grants ORDER BY id').all()
      .filter(g => full || (g.scope === 'tenant' && tenantAdminOf(req, g.scope_id)) || (g.scope === 'space' && spaceTenant.get(g.scope_id) && tenantAdminOf(req, spaceTenant.get(g.scope_id))));
    return {
      users: db.prepare('SELECT * FROM users ORDER BY builtin DESC, lower(username)').all().map(publicUser),
      groups: db.prepare('SELECT * FROM groups ORDER BY lower(name)').all().map(g => ({
        ...g, members: db.prepare('SELECT user_id, via FROM members WHERE group_id = ?').all(g.id).map(m => ({ id: m.user_id, via: m.via }))
      })),
      grants, tenants: visibleTenants,
      spaces: spaces().filter(sp => full || (sp.tenant_id && tenantAdminOf(req, sp.tenant_id))),
      full, superuser: isSuper(req),
      entra: full ? entra.publicConfig() : null
    };
  }

  function validPassword(pw) {
    const p = String(pw ?? '');
    if (p.length < 10) fail(400, 'Passwort zu kurz (mindestens 10 Zeichen)');
    if (p.length > 200) fail(400, 'Passwort zu lang');
    return p;
  }

  function createUser(req, b) {
    needAdmin(req);
    const username = str(b.username, 100);
    if (!/^[\w.@-]{2,100}$/.test(username)) fail(400, 'Benutzername: 2–100 Zeichen, Buchstaben, Ziffern, . _ @ -');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail(400, `Benutzer „${username}“ gibt es bereits`);
    if (b.superuser) needSuper(req);
    const id = Number(db.prepare('INSERT INTO users (username, display_name, email, source, pw_hash, superuser, created_at) VALUES (?, ?, ?, \'local\', ?, ?, ?)')
      .run(username, str(b.displayName, 100), str(b.email, 200), hashPassword(validPassword(b.password)), b.superuser ? 1 : 0, now()).lastInsertRowid);
    audit(req, 'Benutzer angelegt', username);
    return publicUser(userById(id));
  }

  function updateUser(req, id, b) {
    needAdmin(req);
    const u = requireUser(id);
    if ((u.superuser || 'superuser' in b) && !isSuper(req)) fail(403, 'Superuser ändern nur Superuser');
    if (u.builtin && (b.disabled || b.superuser === false)) fail(400, 'Der eingebaute admin bleibt aktiver Superuser (Notfallzugang)');
    if (u.id === req.iam.user.id && b.disabled) fail(400, 'Du kannst dich nicht selbst sperren');
    db.prepare('UPDATE users SET display_name = ?, email = ?, disabled = ?, superuser = ? WHERE id = ?').run(
      'displayName' in b ? str(b.displayName, 100) : u.display_name, 'email' in b ? str(b.email, 200) : u.email,
      'disabled' in b ? (b.disabled ? 1 : 0) : u.disabled, 'superuser' in b ? (b.superuser ? 1 : 0) : u.superuser, u.id);
    if (b.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    if ('password' in b && b.password) {
      if (u.builtin) fail(400, 'Das Passwort des eingebauten admin ist ADMIN_PASSWORD');
      if (u.source !== 'local') fail(400, 'Entra-Benutzer melden sich über Microsoft an');
      db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(hashPassword(validPassword(b.password)), u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    }
    if (b.resetTotp) db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_step = 0 WHERE id = ?').run(u.id);
    if (Array.isArray(b.groups)) {
      const ids = [...new Set(b.groups.map(Number))].filter(g => requireGroup(g));
      db.prepare("DELETE FROM members WHERE user_id = ? AND via = 'local'").run(u.id);
      for (const g of ids) db.prepare("INSERT OR IGNORE INTO members (group_id, user_id, via) VALUES (?, ?, 'local')").run(g, u.id);
    }
    audit(req, 'Benutzer geändert', `${u.username}${b.disabled !== undefined ? (b.disabled ? ' (gesperrt)' : ' (entsperrt)') : ''}${b.password ? ' (Passwort)' : ''}${b.resetTotp ? ' (Zwei-Faktor zurückgesetzt)' : ''}`);
    return publicUser(userById(u.id));
  }

  function deleteUser(req, id) {
    needAdmin(req);
    const u = requireUser(id);
    if (u.builtin) fail(400, 'Der eingebaute admin lässt sich nicht löschen');
    if (u.superuser && !isSuper(req)) fail(403, 'Superuser löschen nur Superuser');
    if (u.id === req.iam.user.id) fail(400, 'Du kannst dich nicht selbst löschen');
    db.prepare("DELETE FROM grants WHERE principal_kind = 'user' AND principal_id = ?").run(u.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    audit(req, 'Benutzer gelöscht', u.username);
  }

  function saveGroup(req, id, b) {
    needAdmin(req);
    const name = str(b.name, 100);
    if (!name) fail(400, 'Name fehlt');
    const ext = str(b.extId, 80) || null;
    if (ext && !/^[0-9a-f-]{36}$/i.test(ext)) fail(400, 'Entra-Gruppen-ID ist eine Object-ID (GUID)');
    const dup = db.prepare('SELECT id FROM groups WHERE name = ? AND id != ?').get(name, id ?? -1);
    if (dup) fail(400, `Gruppe „${name}“ gibt es bereits`);
    let gid = id;
    if (id) {
      requireGroup(id);
      db.prepare('UPDATE groups SET name = ?, description = ?, ext_id = ? WHERE id = ?').run(name, str(b.description, 300), ext, id);
      if (!ext) db.prepare("DELETE FROM members WHERE group_id = ? AND via = 'entra'").run(id);
    } else {
      gid = Number(db.prepare('INSERT INTO groups (name, description, ext_id) VALUES (?, ?, ?)').run(name, str(b.description, 300), ext).lastInsertRowid);
    }
    if (Array.isArray(b.members)) {
      db.prepare("DELETE FROM members WHERE group_id = ? AND via = 'local'").run(gid);
      for (const uid of [...new Set(b.members.map(Number))]) { requireUser(uid); db.prepare("INSERT OR IGNORE INTO members (group_id, user_id, via) VALUES (?, ?, 'local')").run(gid, uid); }
    }
    audit(req, id ? 'Gruppe geändert' : 'Gruppe angelegt', name);
    return requireGroup(gid);
  }

  function deleteGroup(req, id) {
    needAdmin(req);
    const g = requireGroup(id);
    db.prepare("DELETE FROM grants WHERE principal_kind = 'group' AND principal_id = ?").run(g.id);
    db.prepare('DELETE FROM groups WHERE id = ?').run(g.id);
    audit(req, 'Gruppe gelöscht', g.name);
  }

  // Berechtigung setzen (role = null entfernt sie)
  function setGrant(req, b) {
    const kind = b.principalKind === 'user' ? 'user' : b.principalKind === 'group' ? 'group' : fail(400, 'Benutzer oder Gruppe angeben');
    const pid = Number(b.principalId);
    const p = kind === 'user' ? requireUser(pid) : requireGroup(pid);
    const scope = ['app', 'ipam', 'tenant', 'space'].includes(b.scope) ? b.scope : fail(400, 'Unbekannter Bereich');
    const scopeId = scope === 'tenant' || scope === 'space' ? Number(b.scopeId) : null;
    let sp = null;
    if (scope === 'tenant') {
      if (!tenants().some(t => t.id === scopeId)) fail(400, 'Mandant nicht gefunden');
      if (!tenantAdminOf(req, scopeId)) fail(403, 'Rechte in diesem Mandanten vergeben nur dessen Admins');
    } else if (scope === 'space') {
      sp = spaces().find(x => x.id === scopeId) || fail(400, 'Bereich nicht gefunden');
      if (sp.tenant_id ? !tenantAdminOf(req, sp.tenant_id) : !isAdmin(req)) fail(403, 'Rechte in diesem Bereich vergeben nur die Admins des Mandanten');
    } else needAdmin(req);
    const roles = scope === 'app' ? APP_ROLES : scope === 'ipam' ? IPAM_ROLES : scope === 'space' ? SPACE_ROLES : TENANT_ROLES;
    const role = b.role === null || b.role === '' ? null : roles.includes(b.role) ? b.role : fail(400, 'Unbekannte Rolle');
    // Mandanten-Admins dürfen niemanden über die eigene Rolle hinaus berechtigen (sie sind ohnehin Admin)
    db.prepare('DELETE FROM grants WHERE principal_kind = ? AND principal_id = ? AND scope = ? AND scope_id IS ?').run(kind, pid, scope, scopeId);
    if (role) db.prepare('INSERT INTO grants (principal_kind, principal_id, scope, scope_id, role) VALUES (?, ?, ?, ?, ?)').run(kind, pid, scope, scopeId, role);
    const tname = scope === 'tenant' ? tenants().find(t => t.id === scopeId)?.name : scope === 'space' ? `Bereich ${sp.name}` : scope === 'app' ? 'Leitstand' : 'Netzplan global';
    audit(req, 'Berechtigung', `${kind === 'user' ? p.username : p.name} · ${tname}: ${role || 'entfernt'}`);
    return { ok: true };
  }

  // Was darf Benutzer X? (Erklärung für die Prüfansicht)
  function explain(req, id) {
    needManage(req);
    const u = requireUser(id);
    const groups = groupsOf(u.id);
    const rows = db.prepare(`SELECT * FROM grants WHERE (principal_kind = 'user' AND principal_id = ?)
      OR (principal_kind = 'group' AND principal_id IN (${groups.map(() => '?').join(',') || 'NULL'}))`).all(u.id, ...groups);
    return {
      access: accessOf(u),
      sources: rows.map(g => ({ ...g, via: g.principal_kind === 'user' ? u.username : db.prepare('SELECT name FROM groups WHERE id = ?').get(g.principal_id)?.name }))
    };
  }

  // ---------- Eigenes Konto ----------

  function changePassword(req, b) {
    const u = userById(req.iam.user.id);
    if (u.builtin) fail(400, 'Das Passwort des eingebauten admin ist ADMIN_PASSWORD (Umgebungsvariable)');
    if (u.source !== 'local') fail(400, 'Entra-Benutzer ändern ihr Passwort bei Microsoft');
    if (!checkPassword(u, b.current)) fail(400, 'Aktuelles Passwort falsch');
    db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(hashPassword(validPassword(b.password)), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, req.iam.session || '');
    audit(req, 'Passwort geändert');
    return { ok: true };
  }

  async function totpSetup(req) {
    const u = userById(req.iam.user.id);
    if (u.source !== 'local') fail(400, 'Für Entra-Benutzer gilt die Mehrfaktor-Anmeldung von Microsoft');
    const secret = newTotpSecret();
    db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?').run(secrets.encrypt(secret), u.id);
    const uri = `otpauth://totp/${encodeURIComponent(`Leitstand:${u.username}`)}?secret=${secret}&issuer=Leitstand&algorithm=SHA1&digits=6&period=30`;
    const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, color: { dark: '#111111', light: '#ffffff' } });
    return { secret, uri, qr };
  }

  function totpEnable(req, b) {
    const u = userById(req.iam.user.id);
    if (!u.totp_secret) fail(400, 'Zuerst einrichten');
    const step = verifyTotp(secrets.decrypt(u.totp_secret), b.code, 0);
    if (step === null) fail(400, 'Code stimmt nicht – Uhrzeit am Handy prüfen');
    db.prepare('UPDATE users SET totp_enabled = 1, totp_step = ? WHERE id = ?').run(step, u.id);
    audit(req, 'Zwei-Faktor eingeschaltet');
    return { ok: true };
  }

  function totpDisable(req, b) {
    const u = userById(req.iam.user.id);
    if (!u.totp_enabled) return { ok: true };
    const okCode = verifyTotp(secrets.decrypt(u.totp_secret), b.code, 0) !== null;
    if (!okCode && !checkPassword(u, b.password)) fail(400, 'Code oder Passwort angeben');
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_step = 0 WHERE id = ?').run(u.id);
    audit(req, 'Zwei-Faktor ausgeschaltet');
    return { ok: true };
  }

  function sessionsOf(userId, current) {
    return db.prepare('SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC').all(userId, Date.now())
      .map(s => ({ id: s.token_hash.slice(0, 16), createdAt: s.created_at, lastSeen: s.last_seen, ip: s.ip, agent: s.agent, method: s.method, current: s.token_hash === current }));
  }

  // ---------- API-Schlüssel ----------

  function createKey(req, b) {
    if (req.iam.key) fail(403, 'API-Schlüssel können keine API-Schlüssel anlegen');
    const a = req.iam.access;
    const scope = ['app', 'ipam', 'tenant'].includes(b.scope) ? b.scope : fail(400, 'Bereich angeben');
    const roles = scope === 'app' ? APP_ROLES : scope === 'ipam' ? IPAM_ROLES : ['ro', 'rw'];
    const role = roles.includes(b.role) ? b.role : fail(400, 'Rolle angeben');
    const scopeId = scope === 'tenant' ? Number(b.scopeId) : null;
    // Nicht mehr, als man selbst darf
    if (!a.superuser) {
      if (scope === 'app' && rank(APP_ROLES, a.app) < rank(APP_ROLES, role)) fail(403, 'So viel darfst du selbst nicht');
      if (scope === 'ipam' && a.ipamGlobal !== 'rw') fail(403, 'So viel darfst du selbst nicht');
      if (scope === 'tenant' && (!a.tenants[scopeId] || rank(TENANT_ROLES, a.tenants[scopeId]) < rank(TENANT_ROLES, role))) fail(403, 'So viel darfst du selbst nicht');
    }
    const days = Math.min(730, Math.max(1, Number(b.days) || 365));
    const secret = randomToken(24);
    const id = Number(db.prepare('INSERT INTO api_keys (user_id, name, secret_hash, scope, scope_id, role, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(req.iam.user.id, str(b.name, 100) || 'API-Schlüssel', sha256(secret), scope, scopeId, role, new Date(Date.now() + days * 86400_000).toISOString(), now()).lastInsertRowid);
    audit(req, 'API-Schlüssel angelegt', `${str(b.name, 100)} · ${scope}${scopeId ? ` ${scopeId}` : ''} ${role}`);
    return { id, token: `lsk_${id}_${secret}` };
  }

  const publicKey = k => ({ id: k.id, userId: k.user_id, name: k.name, scope: k.scope, scopeId: k.scope_id, role: k.role, expiresAt: k.expires_at, createdAt: k.created_at, lastUsed: k.last_used, revoked: !!k.revoked });

  function revokeKey(req, id) {
    const k = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(Number(id)) || fail(404, 'Schlüssel nicht gefunden');
    if (k.user_id !== req.iam.user.id) needAdmin(req);
    db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?').run(k.id);
    audit(req, 'API-Schlüssel widerrufen', k.name);
    return { ok: true };
  }

  // ---------- Entra ID ----------

  const entra = createEntra({
    request, secrets, getSetting, setSetting, logger,
    // Benutzer nach der Anmeldung bei Microsoft: anlegen/aktualisieren, Gruppen abgleichen
    onLogin(claims, groupIds, req) {
      const cfg = entra.config();
      let user = db.prepare("SELECT * FROM users WHERE source = 'entra' AND ext_id = ?").get(claims.oid);
      const username = str(claims.preferred_username || claims.email || claims.oid, 100);
      if (!user) {
        if (!cfg.autoCreate) fail(403, 'Dieser Microsoft-Benutzer ist in Leitstand nicht angelegt');
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail(403, `Benutzername „${username}“ ist schon lokal vergeben`);
        const id = Number(db.prepare("INSERT INTO users (username, display_name, email, source, ext_id, created_at) VALUES (?, ?, ?, 'entra', ?, ?)")
          .run(username, str(claims.name, 100), str(claims.email || claims.preferred_username, 200), claims.oid, now()).lastInsertRowid);
        user = userById(id);
      } else {
        db.prepare('UPDATE users SET display_name = ?, email = ? WHERE id = ?').run(str(claims.name, 100) || user.display_name, str(claims.email || claims.preferred_username, 200) || user.email, user.id);
      }
      if (user.disabled) fail(403, 'Benutzer gesperrt');
      // Gruppen mit verknüpfter Entra-Gruppe: Mitgliedschaft wie in Entra
      const linked = db.prepare('SELECT id, ext_id FROM groups WHERE ext_id IS NOT NULL').all();
      const want = new Set(groupIds.map(g => String(g).toLowerCase()));
      db.prepare("DELETE FROM members WHERE user_id = ? AND via = 'entra'").run(user.id);
      for (const g of linked) if (want.has(g.ext_id.toLowerCase())) db.prepare("INSERT OR IGNORE INTO members (group_id, user_id, via) VALUES (?, ?, 'entra')").run(g.id, user.id);
      const access = accessOf(userById(user.id));
      if (cfg.requireGrant && !access.superuser && !access.app) fail(403, 'Keine Berechtigung in Leitstand – Administrator fragen (Gruppenzuordnung)');
      return userById(user.id);
    },
    startSession, audit, ipOf
  });

  // ---------- Routen ----------

  const router = express.Router();
  const wrap = fn => async (req, res) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (err) {
      if (err instanceof IamError) return res.status(err.status).json({ error: err.message });
      logger.error?.('IAM:', err);
      res.status(500).json({ error: err.message });
    }
  };
  const authed = fn => wrap((req, res) => (req.iam ? fn(req, res) : fail(401, 'Anmeldung erforderlich')));

  router.get('/auth/methods', wrap(() => ({ entra: entra.loginOption(), publicView })));
  router.post('/auth/login', wrap(login));
  router.post('/auth/logout', wrap((req, res) => {
    if (req.iam?.session) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.iam.session);
    cookie(res, '', 0);
    return { ok: true };
  }));
  router.get('/auth/me', wrap(req => ({ me: me(req) })));
  // Ansicht als (Superuser): Rechte eines Benutzers oder einer Rolle für diese Sitzung annehmen – zum Testen
  router.post('/auth/view-as', authed(req => {
    if (req.iam.key || !req.iam.session) fail(400, 'Nur in einer angemeldeten Sitzung');
    const real = userById(req.iam.user.id);
    if (!accessOf(real)?.superuser) fail(403, 'Nur für Superuser');
    const b = req.body || {};
    let va;
    if (b.kind === 'user') {
      const u = requireUser(b.id);
      if (u.id === real.id) fail(400, 'Das bist du selbst');
      va = { kind: 'user', id: u.id };
    } else if (b.kind === 'role') va = { kind: 'role', label: str(b.label, 80) || 'Testrolle', role: { app: b.role?.app, global: b.role?.global, tenants: b.role?.tenants || {}, spaces: b.role?.spaces || {} } };
    else fail(400, 'Benutzer oder Rolle angeben');
    db.prepare('UPDATE sessions SET view_as = ? WHERE token_hash = ?').run(JSON.stringify(va), req.iam.session);
    audit(req, 'Ansicht als gestartet', va.kind === 'user' ? userById(va.id).username : `Rolle ${va.label}`);
    return { ok: true };
  }));
  router.delete('/auth/view-as', authed(req => {
    if (!req.iam.session) return { ok: true };
    db.prepare('UPDATE sessions SET view_as = NULL WHERE token_hash = ?').run(req.iam.session);
    if (req.iam.viewAs) audit(req, 'Ansicht als beendet', req.iam.viewAs.label);
    return { ok: true };
  }));
  router.post('/auth/password', authed(changePassword));
  router.post('/auth/totp/setup', authed(totpSetup));
  router.post('/auth/totp/enable', authed(req => totpEnable(req, req.body || {})));
  router.post('/auth/totp/disable', authed(req => totpDisable(req, req.body || {})));
  router.get('/auth/sessions', authed(req => sessionsOf(req.iam.user.id, req.iam.session)));
  router.delete('/auth/sessions', authed((req, res) => {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.iam.user.id);
    cookie(res, '', 0);
    audit(req, 'Überall abgemeldet');
    return { ok: true };
  }));
  router.get('/auth/keys', authed(req => db.prepare('SELECT * FROM api_keys WHERE user_id = ? ORDER BY id DESC').all(req.iam.user.id).map(publicKey)));
  router.post('/auth/keys', authed(req => createKey(req, req.body || {})));
  router.delete('/auth/keys/:id', authed(req => revokeKey(req, req.params.id)));
  router.get('/auth/entra/start', wrap((req, res) => entra.start(req, res)));
  router.get('/auth/entra/callback', wrap((req, res) => entra.callback(req, res)));

  router.get('/iam', authed(overview));
  router.post('/iam/users', authed(req => createUser(req, req.body || {})));
  router.put('/iam/users/:id', authed(req => updateUser(req, req.params.id, req.body || {})));
  router.delete('/iam/users/:id', authed(req => { deleteUser(req, req.params.id); return { ok: true }; }));
  router.get('/iam/users/:id/explain', authed(req => explain(req, req.params.id)));
  router.post('/iam/groups', authed(req => saveGroup(req, null, req.body || {})));
  router.put('/iam/groups/:id', authed(req => saveGroup(req, Number(req.params.id), req.body || {})));
  router.delete('/iam/groups/:id', authed(req => { deleteGroup(req, req.params.id); return { ok: true }; }));
  router.put('/iam/grants', authed(req => setGrant(req, req.body || {})));
  router.get('/iam/entra', authed(req => { needSuper(req); return entra.publicConfig(); }));
  router.put('/iam/entra', authed(req => { needSuper(req); const r = entra.saveConfig(req.body || {}); audit(req, 'Entra ID eingestellt', r.enabled ? 'aktiv' : 'aus'); return r; }));
  router.post('/iam/entra/test', authed(async req => { needSuper(req); return entra.test(req.body || {}); }));
  router.get('/iam/sessions', authed(req => {
    needAdmin(req);
    return db.prepare('SELECT s.*, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > ? ORDER BY s.last_seen DESC').all(Date.now())
      .map(s => ({ id: s.token_hash.slice(0, 16), username: s.username, createdAt: s.created_at, lastSeen: s.last_seen, ip: s.ip, agent: s.agent, method: s.method }));
  }));
  router.delete('/iam/sessions/:id', authed(req => {
    needAdmin(req);
    const n = db.prepare('DELETE FROM sessions WHERE substr(token_hash, 1, 16) = ?').run(String(req.params.id)).changes;
    audit(req, 'Sitzung beendet', String(n));
    return { ok: true };
  }));
  router.get('/iam/keys', authed(req => { needAdmin(req); return db.prepare('SELECT k.*, u.username FROM api_keys k JOIN users u ON u.id = k.user_id ORDER BY k.id DESC').all().map(k => ({ ...publicKey(k), username: k.username })); }));
  router.get('/iam/audit', authed(req => { needAdmin(req); return db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(Math.min(2000, Number(req.query.limit) || 500)); }));

  // Abgelaufene Sitzungen aufräumen
  setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 3600_000).unref();

  return { identify, requireView, requireApp, requireIpam, ipamAccess, me, router, groupsOf: req => req.iam?.access?.groups || [], listGroups: () => db.prepare('SELECT id, name FROM groups ORDER BY lower(name)').all() };
}
