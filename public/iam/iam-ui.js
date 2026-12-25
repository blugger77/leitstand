// Konto und Benutzerverwaltung (IAM) – wird erst bei Bedarf geladen.
// Bekommt von app.js nur die gemeinsamen UI-Bausteine, damit Fenster und Bestätigungen überall gleich sind.
//
// Rollen:
//   Leitstand   viewer (Betrachter) < editor (Redakteur) < admin (Admin)
//   Netzplan    global: rw · je Mandant: ro / rw / admin
//   Superuser   darf alles (eingebauter admin = Notfallzugang über ADMIN_PASSWORD)

const APP_ROLES = [['', '–'], ['viewer', 'Betrachter'], ['editor', 'Redakteur'], ['admin', 'Admin']];
const GLOBAL_ROLES = [['', '–'], ['rw', 'Lesen + Schreiben']];
const TENANT_ROLES = [['', '–'], ['ro', 'Lesen'], ['rw', 'Lesen + Schreiben'], ['admin', 'Admin']];
const roleLabel = (list, v) => list.find(([k]) => k === (v || ''))?.[1] || v || '–';

const fmtTime = v => {
  if (!v) return '–';
  const d = new Date(typeof v === 'number' ? v : v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' });
};

function uiKit(ctx) {
  const { h } = ctx;
  const field = (label, control, help) => h('div', { class: 'field' }, h('label', {}, label), control, help ? h('div', { class: 'help' }, help) : null);
  const input = (value, attrs = {}) => h('input', { type: 'text', value: value ?? '', ...attrs });
  const select = (options, value) => {
    const s = h('select', {}, options.map(([v, l]) => h('option', { value: v }, l)));
    s.value = value ?? '';
    return s;
  };
  const check = (label, checked) => {
    const i = h('input', { type: 'checkbox', checked: !!checked });
    return { el: h('label', { class: 'check' }, i, h('span', {}, label)), input: i };
  };
  const table = (head, rows, empty = 'Keine Einträge') => (rows.length
    ? h('div', { class: 'iam-table-wrap' }, h('table', { class: 'iam-table' },
      h('thead', {}, h('tr', {}, head.map(c => h('th', {}, c)))),
      h('tbody', {}, rows)))
    : h('div', { class: 'help' }, empty));
  const tag = (text, kind = '') => h('span', { class: `iam-tag ${kind}` }, text);
  const run = async (fn, okText) => {
    try { const r = await fn(); if (okText) ctx.toast(okText, 'success'); return r; } catch (err) { ctx.toast(err.message, 'error'); return undefined; }
  };
  return { field, input, select, check, table, tag, run };
}

// ---------- Konto-Menü ----------

export function openAccountMenu(ctx) {
  const { h, svgIcon, openModal } = ctx;
  const me = ctx.me;
  const local = me.source === 'local';
  const roles = [];
  if (me.superuser) roles.push('Superuser');
  else {
    if (me.app) roles.push(`Leitstand: ${roleLabel(APP_ROLES, me.app)}`);
    if (me.ipamGlobal) roles.push('Netzplan global: Schreiben');
    const n = Object.keys(me.tenants || {}).length;
    if (n) roles.push(`Netzplan: ${n} Mandant${n === 1 ? '' : 'en'}`);
  }
  // Kacheln in Gruppen: Sicherheit · Zugänge · Verwaltung – mit kurzer Erklärung
  const item = (icon, label, onclick, hint, desc = '') => h('button', { class: 'account-item', onclick: () => { modal.close(); onclick(); } },
    svgIcon(icon), h('span', { class: 'account-item-t' }, h('span', {}, label), desc ? h('span', { class: 'account-desc' }, desc) : null), hint ? h('span', { class: 'account-hint' }, hint) : null);
  const sec = label => h('div', { class: 'account-sec' }, label);
  const modal = openModal({
    title: 'Konto',
    wide: true,
    body: h('div', { class: 'account-menu' },
      h('div', { class: 'account-head' },
        h('div', { class: 'account-avatar' }, (me.displayName || me.username).slice(0, 1).toUpperCase()),
        h('div', {},
          h('div', { class: 'account-name' }, me.displayName || me.username),
          h('div', { class: 'account-sub' }, [me.username, me.source === 'entra' ? 'Microsoft Entra ID' : me.builtin ? 'eingebaut (Notfallzugang)' : 'lokal'].join(' · ')),
          h('div', { class: 'account-sub' }, roles.join(' · ') || 'keine Rechte'))),
      local ? sec('Sicherheit') : null,
      local && !me.builtin ? item('lock', 'Passwort ändern', () => changePassword(ctx), '', 'andere Geräte werden danach abgemeldet') : null,
      local ? item('shield', 'Zwei-Faktor-Anmeldung', () => twoFactor(ctx), me.totp ? 'an' : 'aus', 'Code aus einer Authenticator-App zusätzlich zum Passwort') : null,
      sec('Zugänge'),
      item('key', 'API-Schlüssel', () => myKeys(ctx), '', 'für Skripte und Anbindungen – nie mehr Rechte als du selbst'),
      item('grid', 'Angemeldete Geräte', () => mySessions(ctx), '', 'wo du gerade angemeldet bist – einzeln abmelden'),
      me.canManage ? sec('Verwaltung') : null,
      me.canManage ? item('users', 'Benutzer & Rechte', () => openIamAdmin(ctx), '', ctx.scope === 'ipam' ? 'Benutzer, Gruppen und Rechte im Netzplan' : 'Benutzer, Gruppen, Rechte im Leitstand, Entra ID, Protokoll') : null,
      h('div', { class: 'account-sep' }),
      item('logout', 'Abmelden', () => ctx.logout()))
  });
}

function changePassword(ctx) {
  const { h, api, openModal } = ctx;
  const k = uiKit(ctx);
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const pw1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const save = () => k.run(async () => {
    if (pw1.value !== pw2.value) throw new Error('Die neuen Passwörter stimmen nicht überein');
    await api('POST', '/api/auth/password', { current: cur.value, password: pw1.value });
    modal.close();
  }, 'Passwort geändert – andere Geräte wurden abgemeldet');
  const modal = openModal({
    title: 'Passwort ändern',
    body: [k.field('Aktuelles Passwort', cur), k.field('Neues Passwort', pw1, 'mindestens 10 Zeichen'), k.field('Neues Passwort wiederholen', pw2)],
    footer: [h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'), h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
  setTimeout(() => cur.focus(), 50);
}

async function twoFactor(ctx) {
  const { h, api, openModal, confirmDialog } = ctx;
  const k = uiKit(ctx);
  const me = await api('GET', '/api/auth/me').then(r => r.me).catch(() => ctx.me);
  if (me.totp) {
    const code = k.input('', { placeholder: '123456', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code' });
    const pw = h('input', { type: 'password', placeholder: 'oder Passwort', autocomplete: 'current-password' });
    const off = () => k.run(async () => {
      await api('POST', '/api/auth/totp/disable', { code: code.value, password: pw.value });
      modal.close();
    }, 'Zwei-Faktor ausgeschaltet');
    const modal = openModal({
      title: 'Zwei-Faktor-Anmeldung',
      body: [h('p', {}, 'Zwei-Faktor ist eingeschaltet: bei der Anmeldung wird zusätzlich ein Code aus der Authenticator-App abgefragt.'),
        k.field('Zum Ausschalten: aktueller Code', code), k.field('… oder Passwort', pw)],
      footer: [h('button', { class: 'btn', onclick: () => modal.close() }, 'Schließen'),
        h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog({ message: 'Zwei-Faktor wirklich ausschalten?', confirmText: 'Ausschalten' })) off(); } }, 'Ausschalten')]
    });
    return;
  }
  const setup = await k.run(() => api('POST', '/api/auth/totp/setup'));
  if (!setup) return;
  const qr = h('div', { class: 'totp-qr' });
  qr.innerHTML = setup.qr; // SVG vom eigenen Server (qrcode), keine Fremddaten
  const code = k.input('', { placeholder: '123456', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code' });
  const enable = () => k.run(async () => {
    await api('POST', '/api/auth/totp/enable', { code: code.value });
    modal.close();
  }, 'Zwei-Faktor eingeschaltet');
  code.addEventListener('keydown', e => { if (e.key === 'Enter') enable(); });
  const modal = openModal({
    title: 'Zwei-Faktor einrichten',
    body: h('div', { class: 'totp-setup' },
      qr,
      h('div', {},
        h('p', {}, 'QR-Code mit einer Authenticator-App scannen (Microsoft Authenticator, Google Authenticator, Aegis, 1Password …), dann den angezeigten Code eingeben.'),
        k.field('Schlüssel zum Abtippen', h('div', { class: 'input-row' }, h('code', { class: 'totp-secret' }, setup.secret.replace(/(.{4})/g, '$1 ').trim()),
          h('button', { class: 'btn', onclick: () => ctx.copyText(setup.secret) }, 'Kopieren'))),
        k.field('Code aus der App', code))),
    footer: [h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'), h('button', { class: 'btn primary', onclick: enable }, 'Einschalten')]
  });
  setTimeout(() => code.focus(), 50);
}

async function mySessions(ctx) {
  const { h, api, openModal, confirmDialog } = ctx;
  const k = uiKit(ctx);
  const list = await k.run(() => api('GET', '/api/auth/sessions'));
  if (!list) return;
  const modal = openModal({
    title: 'Angemeldete Geräte',
    wide: true,
    body: k.table(['Gerät', 'Adresse', 'Anmeldung', 'Zuletzt aktiv', ''], list.map(s => h('tr', {},
      h('td', {}, agentName(s.agent), s.current ? k.tag('dieses Gerät', 'on') : null),
      h('td', {}, s.ip || '–'), h('td', {}, `${fmtTime(s.createdAt)} · ${methodName(s.method)}`), h('td', {}, fmtTime(s.lastSeen)), h('td', {})))),
    footer: [h('button', { class: 'btn danger left', onclick: async () => {
      if (!await confirmDialog({ message: 'Auf allen Geräten abmelden (auch hier)?', confirmText: 'Abmelden' })) return;
      await k.run(() => api('DELETE', '/api/auth/sessions'));
      modal.close();
      ctx.logout();
    } }, 'Überall abmelden'), h('button', { class: 'btn', onclick: () => modal.close() }, 'Schließen')]
  });
}

const methodName = m => ({ password: 'Passwort', 'password+totp': 'Passwort + Code', entra: 'Microsoft' }[m] || m || '');
function agentName(a) {
  const s = String(a || '');
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Mac OS/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
  const br = /Edg\//.test(s) ? 'Edge' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /curl/.test(s) ? 'curl' : '';
  return [br, os].filter(Boolean).join(' · ') || s.slice(0, 40) || 'unbekannt';
}

async function myKeys(ctx) {
  const { h, api, openModal, confirmDialog } = ctx;
  const k = uiKit(ctx);
  const me = ctx.me;
  const [keys, tenants] = await Promise.all([api('GET', '/api/auth/keys'), api('GET', '/api/ipam').then(d => d.tenants || []).catch(() => [])]);
  const body = h('div', {});
  const paint = list => body.replaceChildren(
    h('p', { class: 'help' }, 'Für Skripte und Automationen: Header „Authorization: Bearer <Schlüssel>“. Ein Schlüssel darf nie mehr als du selbst, gilt nur für einen Bereich und läuft ab.'),
    k.table(['Name', 'Bereich', 'Rolle', 'Läuft ab', 'Zuletzt benutzt', ''], list.map(x => h('tr', { class: x.revoked ? 'off' : '' },
      h('td', {}, x.name), h('td', {}, scopeName(x, tenants)), h('td', {}, keyRole(x)),
      h('td', {}, fmtTime(x.expiresAt)), h('td', {}, x.revoked ? k.tag('widerrufen') : fmtTime(x.lastUsed)),
      h('td', {}, x.revoked ? null : h('button', { class: 'btn', onclick: async () => {
        if (!await confirmDialog({ message: `Schlüssel „${x.name}“ widerrufen?`, confirmText: 'Widerrufen' })) return;
        await k.run(() => api('DELETE', `/api/auth/keys/${x.id}`));
        paint(await api('GET', '/api/auth/keys'));
      } }, 'Widerrufen')))), 'Noch keine API-Schlüssel'));
  paint(keys);

  const create = () => {
    const name = k.input('', { placeholder: 'z. B. Backup-Skript' });
    const scopeOpts = [];
    if (me.superuser || me.app) scopeOpts.push(['app', 'Leitstand']);
    if (me.superuser || me.ipamGlobal) scopeOpts.push(['ipam', 'Netzplan global']);
    for (const t of tenants) if (me.superuser || me.tenants?.[t.id]) scopeOpts.push([`t:${t.id}`, `Netzplan · ${t.name}`]);
    const scope = k.select(scopeOpts, scopeOpts[0]?.[0]);
    const role = h('select');
    const days = k.select([['30', '30 Tage'], ['90', '90 Tage'], ['365', '1 Jahr'], ['730', '2 Jahre']], '365');
    const fill = () => {
      const v = scope.value;
      const opts = v === 'app' ? APP_ROLES.slice(1) : v === 'ipam' ? GLOBAL_ROLES.slice(1) : TENANT_ROLES.slice(1, 3);
      role.replaceChildren(...opts.map(([a, b]) => h('option', { value: a }, b)));
    };
    scope.addEventListener('change', fill);
    fill();
    const save = () => k.run(async () => {
      const [sc, id] = scope.value.split(':');
      const r = await api('POST', '/api/auth/keys', { name: name.value, scope: sc === 't' ? 'tenant' : sc, scopeId: id ? Number(id) : null, role: role.value, days: Number(days.value) });
      dlg.close();
      paint(await api('GET', '/api/auth/keys'));
      showToken(r.token);
    });
    const dlg = openModal({
      title: 'Neuer API-Schlüssel',
      body: [k.field('Name', name), k.field('Bereich', scope), k.field('Rolle', role), k.field('Gültig', days)],
      footer: [h('button', { class: 'btn', onclick: () => dlg.close() }, 'Abbrechen'), h('button', { class: 'btn primary', onclick: save }, 'Anlegen')]
    });
  };
  const showToken = token => {
    const dlg = openModal({
      title: 'API-Schlüssel angelegt',
      body: [h('p', {}, 'Der Schlüssel wird nur jetzt angezeigt – bitte gleich sicher ablegen (z. B. im Passwort-Manager).'),
        h('div', { class: 'input-row' }, h('code', { class: 'totp-secret' }, token), h('button', { class: 'btn', onclick: () => ctx.copyText(token) }, 'Kopieren'))],
      footer: [h('button', { class: 'btn primary', onclick: () => dlg.close() }, 'Fertig')]
    });
  };
  const modal = openModal({
    title: 'API-Schlüssel', wide: true, body,
    footer: [me.viaKey ? null : h('button', { class: 'btn left', onclick: create }, ctx.svgIcon('plus'), 'Neuer Schlüssel'),
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Schließen')]
  });
}

const scopeName = (x, tenants) => (x.scope === 'app' ? 'Leitstand' : x.scope === 'ipam' ? 'Netzplan global'
  : `Netzplan · ${tenants.find(t => t.id === x.scopeId)?.name || `Mandant ${x.scopeId}`}`);
const keyRole = x => roleLabel(x.scope === 'app' ? APP_ROLES : x.scope === 'ipam' ? GLOBAL_ROLES : TENANT_ROLES, x.role);

// ---------- Benutzer & Rechte ----------

export async function openIamAdmin(ctx, start = 'rights') {
  const { h, api, openModal } = ctx;
  const k = uiKit(ctx);
  let data = await k.run(() => api('GET', '/api/iam'));
  if (!data) return;
  const reload = async () => { data = await api('GET', '/api/iam'); show(current); };

  const pages = [
    ['rights', 'Rechte', true],
    ['users', 'Benutzer', true],
    ['groups', 'Gruppen', true],
    ['check', 'Was darf …?', true],
    ['entra', 'Microsoft Entra ID', data.superuser],
    ['sessions', 'Angemeldete Geräte', data.full],
    ['keys', 'API-Schlüssel', data.full],
    ['audit', 'Protokoll', data.full],
    ['accounting', 'Accounting-Log', data.full || (data.tenants || []).length > 0]
  ].filter(p => p[2]);
  const nav = h('div', { class: 'settings-nav' });
  const pane = h('div', { class: 'settings-pane iam-pane' });
  let current = start;
  const show = async id => {
    current = id;
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.id === id));
    const render = { rights: rightsPage, users: usersPage, groups: groupsPage, check: checkPage, entra: entraPage, sessions: sessionsPage, keys: keysPage, audit: auditPage, accounting: accountingPage }[id];
    pane.replaceChildren(h('div', { class: 'help' }, 'Laden …'));
    try { pane.replaceChildren(...[await render()].flat().filter(Boolean)); } catch (err) { pane.replaceChildren(h('div', { class: 'error-text' }, err.message)); }
  };
  pages.forEach(([id, label]) => nav.append(h('button', { 'data-id': id, onclick: () => show(id) }, label)));

  const userName = id => data.users.find(u => u.id === id)?.username || `#${id}`;
  const groupName = id => data.groups.find(g => g.id === id)?.name || `#${id}`;
  const grantOf = (kind, id, scope, scopeId = null) => data.grants.find(g => g.principal_kind === kind && g.principal_id === id && g.scope === scope && (g.scope_id ?? null) === scopeId)?.role || '';
  const setGrant = (kind, id, scope, scopeId, role) => k.run(async () => {
    await api('PUT', '/api/iam/grants', { principalKind: kind, principalId: id, scope, scopeId, role: role || null });
    data = await api('GET', '/api/iam');
  }, 'Gespeichert');

  // Matrix: Gruppen und Benutzer × Leitstand / Netzplan global / Mandanten
  function rightsPage() {
    const cols = [];
    // Im Leitstand nur die Rechte des Leitstands, im Netzplan nur die des Netzplans (global und Mandanten)
    const inIpam = ctx.scope === 'ipam';
    if (data.full && !inIpam) cols.push({ label: 'Leitstand', scope: 'app', id: null, roles: APP_ROLES });
    if (data.full && inIpam) cols.push({ label: 'Netzplan global', scope: 'ipam', id: null, roles: GLOBAL_ROLES });
    if (inIpam) for (const t of data.tenants) cols.push({ label: t.name, sub: t.autark ? 'autark' : 'Mandant', scope: 'tenant', id: t.id, roles: TENANT_ROLES });
    const row = (kind, p, label, sub) => h('tr', { class: p.disabled ? 'off' : '' },
      h('th', { class: 'iam-who' }, h('span', {}, label), sub ? h('span', { class: 'iam-sub' }, sub) : null),
      cols.map(c => {
        const sel = k.select(c.roles, grantOf(kind, p.id, c.scope, c.id));
        sel.classList.toggle('set', !!sel.value);
        sel.addEventListener('change', async () => { sel.classList.toggle('set', !!sel.value); await setGrant(kind, p.id, c.scope, c.id, sel.value); });
        return h('td', {}, sel);
      }));
    const groups = data.groups.map(g => row('group', g, g.name, [g.ext_id ? 'Entra' : 'lokal', `${g.members.length} Mitglied${g.members.length === 1 ? '' : 'er'}`].join(' · ')));
    const users = data.users.filter(u => !u.superuser).map(u => row('user', u, u.username, u.source === 'entra' ? 'Entra' : 'lokal'));
    return [
      h('p', { class: 'help' }, 'Rechte am besten über Gruppen vergeben; einzelne Benutzer nur für Ausnahmen. Es gilt jeweils das höchste Recht. Wer im Netzplan einen Mandanten sieht, sieht auch globale Einträge (außer bei autarken Mandanten). Superuser dürfen immer alles.'),
      h('div', { class: 'iam-table-wrap' }, h('table', { class: 'iam-table iam-matrix' },
        h('thead', {}, h('tr', {}, h('th', {}), cols.map(c => h('th', {}, h('span', {}, c.label), c.sub ? h('span', { class: 'iam-sub' }, c.sub) : null)))),
        h('tbody', {},
          groups.length ? h('tr', { class: 'iam-section' }, h('td', { colspan: cols.length + 1 }, 'Gruppen')) : null, groups,
          users.length ? h('tr', { class: 'iam-section' }, h('td', { colspan: cols.length + 1 }, 'Benutzer')) : null, users))),
      cols.length ? null : h('div', { class: 'help' }, 'Keine Mandanten, die du verwalten darfst.'),
      // Netzplan-Rechte (global, Mandanten, Bereiche) gehören in den Netzplan
      !inIpam ? h('div', { class: 'iam-actions' }, h('span', { class: 'help' }, 'Rechte im Netzplan (global, je Mandant und je Bereich) vergibst du im Netzplan unter Verwaltung › IAM.'),
        ctx.openNetplan ? h('button', { class: 'btn', onclick: () => { modal.close(); ctx.openNetplan(); } }, 'Netzplan öffnen') : null) : null
    ];
  }

  function usersPage() {
    const rows = data.users.map(u => h('tr', { class: u.disabled ? 'off' : '' },
      h('td', {}, h('strong', {}, u.username), u.displayName && u.displayName !== u.username ? h('span', { class: 'iam-sub' }, u.displayName) : null),
      h('td', {}, u.source === 'entra' ? 'Entra' : 'lokal', u.builtin ? k.tag('eingebaut') : null),
      h('td', {}, u.superuser ? k.tag('Superuser', 'on') : null, u.disabled ? k.tag('gesperrt') : null, u.totp ? k.tag('2FA') : null),
      h('td', {}, u.groups.map(g => groupName(g.id)).join(', ') || '–'),
      h('td', {}, fmtTime(u.lastLogin)),
      h('td', {}, data.full ? h('button', { class: 'btn', onclick: () => userDialog(u) }, 'Bearbeiten') : null)));
    return [
      data.full ? h('div', { class: 'iam-actions' }, h('button', { class: 'btn', onclick: () => userDialog(null) }, ctx.svgIcon('plus'), 'Lokaler Benutzer')) : null,
      k.table(['Benutzer', 'Herkunft', '', 'Gruppen', 'Letzte Anmeldung', ''], rows),
      h('p', { class: 'help' }, 'Entra-Benutzer werden bei der ersten Anmeldung mit Microsoft angelegt (wenn in „Microsoft Entra ID“ erlaubt); ihre Gruppen kommen aus Entra.')
    ];
  }

  function userDialog(u) {
    const name = k.input(u?.username, { placeholder: 'z. B. user-a', disabled: !!u, autocapitalize: 'off' });
    const display = k.input(u?.displayName, { placeholder: 'Anzeigename (optional)' });
    const email = k.input(u?.email, { placeholder: 'E-Mail (optional)', type: 'email' });
    const pw = h('input', { type: 'password', autocomplete: 'new-password', placeholder: u ? 'leer = unverändert' : 'mindestens 10 Zeichen' });
    const localGroups = new Set((u?.groups || []).filter(g => g.via === 'local').map(g => g.id));
    const entraGroups = new Set((u?.groups || []).filter(g => g.via === 'entra').map(g => g.id));
    const groupChecks = h('div', { class: 'check-list' }, data.groups.map(g => {
      const c = k.check(g.name + (entraGroups.has(g.id) ? ' (über Entra)' : ''), localGroups.has(g.id) || entraGroups.has(g.id));
      if (entraGroups.has(g.id)) c.input.disabled = true;
      c.input.addEventListener('change', () => (c.input.checked ? localGroups.add(g.id) : localGroups.delete(g.id)));
      return c.el;
    }));
    const disabled = k.check('Gesperrt', u?.disabled);
    const superuser = k.check('Superuser (darf alles)', u?.superuser);
    const resetTotp = k.check('Zwei-Faktor zurücksetzen', false);
    const isLocal = !u || u.source === 'local';
    const save = () => k.run(async () => {
      const body = { displayName: display.value, email: email.value, groups: [...localGroups], disabled: disabled.input.checked };
      if (data.superuser && !u?.builtin) body.superuser = superuser.input.checked;
      if (pw.value) body.password = pw.value;
      if (resetTotp.input.checked) body.resetTotp = true;
      if (u) await api('PUT', `/api/iam/users/${u.id}`, body);
      else await api('POST', '/api/iam/users', { ...body, username: name.value.trim() }).then(nu => api('PUT', `/api/iam/users/${nu.id}`, { groups: body.groups }));
      dlg.close();
      await reload();
    }, 'Gespeichert');
    const remove = async () => {
      if (!await ctx.confirmDialog({ message: `Benutzer „${u.username}“ löschen? Seine Sitzungen und API-Schlüssel werden ungültig.` })) return;
      await k.run(async () => { await api('DELETE', `/api/iam/users/${u.id}`); dlg.close(); await reload(); }, 'Gelöscht');
    };
    const dlg = ctx.openModal({
      title: u ? `Benutzer „${u.username}“` : 'Neuer lokaler Benutzer',
      body: [
        k.field('Benutzername', name), k.field('Anzeigename', display), k.field('E-Mail', email),
        isLocal && !u?.builtin ? k.field(u ? 'Neues Passwort' : 'Passwort', pw) : null,
        u?.builtin ? h('div', { class: 'help' }, 'Eingebauter Notfallzugang: Passwort = ADMIN_PASSWORD (Umgebungsvariable), immer Superuser.') : null,
        data.groups.length ? k.field('Gruppen', groupChecks) : null,
        u?.builtin ? null : h('div', { class: 'check-list' }, disabled.el, data.superuser ? superuser.el : null, u?.totp ? resetTotp.el : null)],
      footer: [
        u && !u.builtin ? h('button', { class: 'btn danger left', onclick: remove }, ctx.svgIcon('trash'), 'Löschen') : null,
        h('button', { class: 'btn', onclick: () => dlg.close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
    });
  }

  function groupsPage() {
    const rows = data.groups.map(g => h('tr', {},
      h('td', {}, h('strong', {}, g.name), g.description ? h('span', { class: 'iam-sub' }, g.description) : null),
      h('td', {}, g.ext_id ? h('code', {}, g.ext_id) : 'lokal'),
      h('td', {}, g.members.map(m => userName(m.id)).join(', ') || '–'),
      h('td', {}, data.full ? h('button', { class: 'btn', onclick: () => groupDialog(g) }, 'Bearbeiten') : null)));
    return [
      data.full ? h('div', { class: 'iam-actions' }, h('button', { class: 'btn', onclick: () => groupDialog(null) }, ctx.svgIcon('plus'), 'Gruppe')) : null,
      k.table(['Gruppe', 'Entra-Gruppe (Object-ID)', 'Mitglieder', ''], rows, 'Noch keine Gruppen'),
      h('p', { class: 'help' }, 'Eine Gruppe mit Entra-Object-ID übernimmt ihre Mitglieder bei jeder Microsoft-Anmeldung aus Entra; lokale Mitglieder kann sie zusätzlich haben.')
    ];
  }

  function groupDialog(g) {
    const name = k.input(g?.name, { placeholder: 'z. B. gruppe-a' });
    const desc = k.input(g?.description, { placeholder: 'optional' });
    const ext = k.input(g?.ext_id, { placeholder: '00000000-0000-0000-0000-000000000000' });
    const members = new Set((g?.members || []).filter(m => m.via === 'local').map(m => m.id));
    const viaEntra = new Set((g?.members || []).filter(m => m.via === 'entra').map(m => m.id));
    const list = h('div', { class: 'check-list' }, data.users.filter(u => !u.builtin).map(u => {
      const c = k.check(u.username + (viaEntra.has(u.id) ? ' (über Entra)' : ''), members.has(u.id) || viaEntra.has(u.id));
      if (viaEntra.has(u.id)) c.input.disabled = true;
      c.input.addEventListener('change', () => (c.input.checked ? members.add(u.id) : members.delete(u.id)));
      return c.el;
    }));
    const save = () => k.run(async () => {
      const body = { name: name.value.trim(), description: desc.value, extId: ext.value.trim() || null, members: [...members] };
      if (g) await api('PUT', `/api/iam/groups/${g.id}`, body); else await api('POST', '/api/iam/groups', body);
      dlg.close();
      await reload();
    }, 'Gespeichert');
    const remove = async () => {
      if (!await ctx.confirmDialog({ message: `Gruppe „${g.name}“ löschen? Ihre Rechte entfallen.` })) return;
      await k.run(async () => { await api('DELETE', `/api/iam/groups/${g.id}`); dlg.close(); await reload(); }, 'Gelöscht');
    };
    const dlg = ctx.openModal({
      title: g ? `Gruppe „${g.name}“` : 'Neue Gruppe',
      body: [k.field('Name', name), k.field('Beschreibung', desc),
        k.field('Entra-Gruppe (Object-ID)', ext, 'Optional. Im Entra Admin Center unter Gruppen → Übersicht → Objekt-ID.'),
        k.field('Lokale Mitglieder', list)],
      footer: [
        g ? h('button', { class: 'btn danger left', onclick: remove }, ctx.svgIcon('trash'), 'Löschen') : null,
        h('button', { class: 'btn', onclick: () => dlg.close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
    });
    setTimeout(() => name.focus(), 50);
  }

  // Was darf Benutzer X – mit Herkunft jedes Rechts
  function checkPage() {
    const sel = k.select([['', 'Benutzer wählen …'], ...data.users.map(u => [String(u.id), u.username])], '');
    const out = h('div', {});
    sel.addEventListener('change', async () => {
      if (!sel.value) return out.replaceChildren();
      const r = await k.run(() => api('GET', `/api/iam/users/${sel.value}/explain`));
      if (!r) return;
      const a = r.access;
      const tname = id => data.tenants.find(t => t.id === Number(id))?.name || `Mandant ${id}`;
      const lines = a.superuser ? [h('li', {}, h('strong', {}, 'Superuser'), ' – darf alles')] : [
        h('li', {}, 'Leitstand: ', h('strong', {}, roleLabel(APP_ROLES, a.app) === '–' ? 'kein Zugang' : roleLabel(APP_ROLES, a.app))),
        h('li', {}, 'Netzplan global: ', h('strong', {}, a.ipamGlobal ? 'Lesen + Schreiben' : Object.keys(a.tenants).length ? 'Lesen (über Mandanten)' : 'kein Zugang')),
        ...Object.entries(a.tenants).map(([id, role]) => h('li', {}, `Netzplan · ${tname(id)}: `, h('strong', {}, roleLabel(TENANT_ROLES, role))))];
      out.replaceChildren(h('ul', { class: 'iam-explain' }, lines),
        k.table(['Recht', 'Bereich', 'über'], r.sources.map(s => h('tr', {},
          h('td', {}, roleLabel(s.scope === 'app' ? APP_ROLES : s.scope === 'ipam' ? GLOBAL_ROLES : TENANT_ROLES, s.role)),
          h('td', {}, s.scope === 'app' ? 'Leitstand' : s.scope === 'ipam' ? 'Netzplan global' : `Netzplan · ${tname(s.scope_id)}`),
          h('td', {}, s.principal_kind === 'user' ? `Benutzer ${s.via}` : `Gruppe ${s.via}`))), 'Keine eigenen Rechte'));
    });
    return [k.field('Benutzer', sel), out];
  }

  async function entraPage() {
    const c = await api('GET', '/api/iam/entra');
    const enabled = k.check('Anmeldung mit Microsoft einschalten', c.enabled);
    const tenantId = k.input(c.tenantId, { placeholder: 'Verzeichnis-ID (Mandanten-ID) als GUID' });
    const clientId = k.input(c.clientId, { placeholder: 'Anwendungs-ID (Client-ID)' });
    const secret = h('input', { type: 'password', autocomplete: 'off', placeholder: c.hasSecret ? '•••••• gespeichert – leer = unverändert' : 'Geheimer Clientschlüssel (Wert)' });
    const redirect = k.input(c.redirectUri || `${location.origin}/api/auth/entra/callback`);
    const label = k.input(c.label);
    const autoCreate = k.check('Benutzer bei der ersten Anmeldung automatisch anlegen', c.autoCreate);
    const requireGrant = k.check('Nur zulassen, wer über eine Gruppe Rechte hat', c.requireGrant);
    const authority = k.input(c.authority);
    const graph = k.input(c.graphUrl);
    const result = h('div', {});
    const body = () => ({ enabled: enabled.input.checked, tenantId: tenantId.value.trim(), clientId: clientId.value.trim(), redirectUri: redirect.value.trim(),
      label: label.value, autoCreate: autoCreate.input.checked, requireGrant: requireGrant.input.checked, authority: authority.value.trim(), graphUrl: graph.value.trim(),
      ...(secret.value ? { clientSecret: secret.value } : {}) });
    const test = async () => {
      result.replaceChildren(h('span', { class: 'help' }, 'Prüfe …'));
      try {
        const r = await api('POST', '/api/iam/entra/test', body());
        result.replaceChildren(h('span', { class: 'ok-text' }, `Erreichbar – Aussteller ${r.issuer}, ${r.keys} Signaturschlüssel`));
      } catch (err) { result.replaceChildren(h('span', { class: 'error-text' }, err.message)); }
    };
    const save = () => k.run(async () => { await api('PUT', '/api/iam/entra', body()); secret.value = ''; }, 'Gespeichert');
    return [
      h('div', { class: 'note' },
        h('strong', {}, 'Einrichtung in Entra (App-Registrierung)'),
        h('ol', {},
          h('li', {}, 'Entra Admin Center → App-Registrierungen → Neue Registrierung, Kontotyp „Nur Konten in diesem Organisationsverzeichnis“.'),
          h('li', {}, 'Umleitungs-URI (Web): genau die Adresse unten – Leitstand muss dafür per HTTPS erreichbar sein (z. B. über den Nginx Proxy Manager).'),
          h('li', {}, 'Zertifikate & Geheimnisse → neuer geheimer Clientschlüssel; den Wert hier eintragen.'),
          h('li', {}, 'Tokenkonfiguration → Gruppenanspruch hinzufügen (Sicherheitsgruppen). Bei sehr vielen Gruppen braucht die App zusätzlich die Graph-Berechtigung GroupMember.Read.All.'),
          h('li', {}, 'Unter „Gruppen“ die Entra-Object-ID bei der passenden Leitstand-Gruppe eintragen und dort Rechte vergeben.'))),
      enabled.el,
      k.field('Verzeichnis-ID (Tenant)', tenantId), k.field('Anwendungs-ID (Client)', clientId), k.field('Geheimer Clientschlüssel', secret),
      k.field('Umleitungs-URI', redirect, 'muss auf /api/auth/entra/callback enden und in Entra identisch eingetragen sein'),
      k.field('Beschriftung des Anmeldeknopfs', label),
      h('div', { class: 'check-list' }, autoCreate.el, requireGrant.el),
      h('details', {}, h('summary', {}, 'Erweitert'), k.field('Authority', authority, 'Standard: https://login.microsoftonline.com'), k.field('Microsoft Graph', graph)),
      h('div', { class: 'iam-actions' }, h('button', { class: 'btn', onclick: test }, 'Verbindung testen'), h('button', { class: 'btn primary', onclick: save }, 'Speichern'), result),
      h('p', { class: 'help' }, 'Der Superuser bleibt immer lokal (eingebauter admin) – so kommst du auch ohne Microsoft hinein.')
    ];
  }

  async function sessionsPage() {
    const list = await api('GET', '/api/iam/sessions');
    const paint = l => k.table(['Benutzer', 'Gerät', 'Adresse', 'Anmeldung', 'Zuletzt aktiv', ''], l.map(s => h('tr', {},
      h('td', {}, s.username), h('td', {}, agentName(s.agent)), h('td', {}, s.ip || '–'), h('td', {}, `${fmtTime(s.createdAt)} · ${methodName(s.method)}`),
      h('td', {}, fmtTime(s.lastSeen)),
      h('td', {}, h('button', { class: 'btn', onclick: async () => { await k.run(() => api('DELETE', `/api/iam/sessions/${s.id}`), 'Beendet'); show('sessions'); } }, 'Beenden')))));
    return paint(list);
  }

  async function keysPage() {
    const list = await api('GET', '/api/iam/keys');
    return k.table(['Benutzer', 'Name', 'Bereich', 'Rolle', 'Läuft ab', 'Zuletzt benutzt', ''], list.map(x => h('tr', { class: x.revoked ? 'off' : '' },
      h('td', {}, x.username), h('td', {}, x.name), h('td', {}, scopeName(x, data.tenants)), h('td', {}, keyRole(x)), h('td', {}, fmtTime(x.expiresAt)),
      h('td', {}, x.revoked ? k.tag('widerrufen') : fmtTime(x.lastUsed)),
      h('td', {}, x.revoked ? null : h('button', { class: 'btn', onclick: async () => {
        if (!await ctx.confirmDialog({ message: `Schlüssel „${x.name}“ von ${x.username} widerrufen?`, confirmText: 'Widerrufen' })) return;
        await k.run(() => api('DELETE', `/api/auth/keys/${x.id}`), 'Widerrufen');
        show('keys');
      } }, 'Widerrufen')))), 'Keine API-Schlüssel');
  }

  async function auditPage() {
    const list = await api('GET', '/api/iam/audit?limit=500');
    const filter = k.input('', { placeholder: 'Filtern …' });
    const wrap = h('div', {});
    const paint = () => {
      const q = filter.value.toLowerCase();
      wrap.replaceChildren(k.table(['Zeit', 'Wer', 'Aktion', 'Details', 'Adresse'], list
        .filter(a => !q || `${a.actor} ${a.action} ${a.detail} ${a.ip}`.toLowerCase().includes(q))
        .map(a => h('tr', { class: /fehlgeschlagen/.test(a.action) ? 'warn' : '' },
          h('td', {}, fmtTime(a.at)), h('td', {}, a.actor || '–'), h('td', {}, a.action), h('td', {}, a.detail || ''), h('td', {}, a.ip || ''))), 'Keine Einträge'));
    };
    filter.addEventListener('input', paint);
    paint();
    return [h('div', { class: 'iam-actions' }, filter), wrap,
      h('p', { class: 'help' }, 'Anmeldungen und Änderungen an Benutzern, Gruppen und Rechten. Änderungen im Netzplan stehen dort im Verlauf (mit Benutzer).')];
  }

  // Accounting-Log: alle Änderungen im Leitstand – wer, wann, von wo, was, Ergebnis
  async function accountingPage() {
    const F = { q: '', actor: '', result: '', via: '', range: '24h' };
    const RANGES = [['1h', 'letzte Stunde', 3600e3], ['24h', 'letzte 24 h', 86400e3], ['7d', 'letzte 7 Tage', 7 * 86400e3], ['all', 'alles', 0]];
    const RES = { ok: ['ok', 'ok'], denied: ['abgelehnt', 'warn'], error: ['Fehler', 'err'] };
    const VIA = { web: 'Browser', api: 'API-Schlüssel', system: 'System' };
    const search = k.input('', { placeholder: 'Suchen: Aktion, Details, Benutzer, Adresse …' });
    const actorSel = h('select', {});
    const resSel = k.select([['', 'alle Ergebnisse'], ['ok', 'ok'], ['denied', 'abgelehnt'], ['error', 'Fehler']], '');
    const viaSel = k.select([['', 'alle Wege'], ['web', 'Browser'], ['api', 'API-Schlüssel'], ['system', 'System']], '');
    const rangeSel = k.select(RANGES.map(([v, l]) => [v, l]), F.range);
    const info = h('span', { class: 'help' });
    const wrap = h('div', { class: 'acct-wrap' });
    const query = () => {
      const p = new URLSearchParams({ limit: '1000' });
      if (F.q) p.set('q', F.q);
      if (F.actor) p.set('actor', F.actor);
      if (F.result) p.set('result', F.result);
      if (F.via) p.set('via', F.via);
      const r = RANGES.find(x => x[0] === F.range);
      if (r?.[2]) p.set('from', new Date(Date.now() - r[2]).toISOString());
      return p;
    };
    const csvLink = h('a', { class: 'btn', download: '' }, 'CSV-Export');
    const load = async () => {
      const r = await k.run(() => api('GET', `/api/accounting?${query()}`));
      if (!r) return;
      const cur = actorSel.value;
      actorSel.replaceChildren(h('option', { value: '' }, 'alle Benutzer'), ...r.actors.map(a => h('option', { value: a }, a)));
      actorSel.value = r.actors.includes(cur) ? cur : '';
      csvLink.href = `/api/accounting/export.csv?${query()}`;
      info.textContent = `${r.entries.length}${r.entries.length >= 1000 ? '+' : ''} Einträge · aufbewahrt ${r.retentionDays} Tage${r.admin ? '' : ' · nur deine Mandanten'}`;
      wrap.replaceChildren(k.table(['Zeit', 'Wer', 'Ergebnis', 'Aktion', 'Details', 'Von'], r.entries.map(e => h('tr', { class: e.result === 'ok' ? '' : 'warn' },
        h('td', { class: 'nowrap', title: e.at }, fmtTime(e.at)),
        h('td', {}, e.actor || '–', e.via !== 'web' ? h('div', { class: 'help' }, VIA[e.via] || e.via) : null),
        h('td', {}, k.tag(RES[e.result]?.[0] || e.result, RES[e.result]?.[1] || ''), e.status && e.result !== 'ok' ? h('div', { class: 'help' }, String(e.status)) : null),
        h('td', { class: 'acct-action', title: e.method ? `${e.method} ${e.path}${e.ms !== null ? ` · ${e.ms} ms` : ''}` : '' }, e.action),
        h('td', { class: 'acct-detail' }, e.detail || ''),
        h('td', { class: 'nowrap' }, e.ip || '–'))), 'Keine Einträge in diesem Zeitraum'));
    };
    let deb = null;
    search.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => { F.q = search.value.trim(); load(); }, 300); });
    for (const [el, key] of [[actorSel, 'actor'], [resSel, 'result'], [viaSel, 'via'], [rangeSel, 'range']]) el.addEventListener('change', () => { F[key] = el.value; load(); });
    await load();
    const out = [
      h('div', { class: 'iam-actions acct-filters' }, search, actorSel, resSel, viaSel, rangeSel, h('button', { class: 'btn', onclick: load }, 'Aktualisieren'), csvLink),
      info, wrap,
      h('p', { class: 'help' }, 'Jede Änderung im Leitstand – Startseite, Einstellungen, Benutzer, Netzplan, DNS, DHCP – mit Benutzer, Zeit, Adresse und Ergebnis, auch abgelehnte und fehlgeschlagene Versuche. Automatische Aktionen (z. B. DNS sofort übertragen) stehen als „System“. Passwörter, Schlüssel und Token werden nie gespeichert.')
    ];
    if (data.full) out.push(await accountingSettings());
    return out;
  }

  async function accountingSettings() {
    const c = await api('GET', '/api/accounting/config');
    const days = h('input', { type: 'number', min: 1, max: c.maxDays, value: c.retentionDays, class: 'acct-days' });
    const en = k.check('An Syslog-Server weiterleiten', c.syslog.enabled);
    const host = k.input(c.syslog.host, { placeholder: 'z. B. 192.168.5.20 oder syslog.my.home' });
    const port = h('input', { type: 'number', min: 1, max: 65535, value: c.syslog.port });
    const proto = k.select([['udp', 'UDP'], ['tcp', 'TCP']], c.syslog.proto);
    const fmt = k.select([['rfc5424', 'RFC 5424 (Text)'], ['rfc5424-json', 'RFC 5424 mit JSON-Nachricht'], ['json', 'nur JSON (eine Zeile)']], c.syslog.format);
    const fac = k.select(Array.from({ length: 8 }, (_, i) => [String(16 + i), `local${i}`]), String(c.syslog.facility));
    const syslog = () => ({ enabled: en.input.checked, host: host.value.trim(), port: Number(port.value), proto: proto.value, format: fmt.value, facility: Number(fac.value) });
    const save = () => k.run(() => api('PUT', '/api/accounting/config', { retentionDays: Number(days.value), syslog: syslog() }), 'Gespeichert');
    const test = () => k.run(() => api('POST', '/api/accounting/test', { syslog: syslog() }), 'Testnachricht gesendet');
    return h('details', { class: 'acct-settings' }, h('summary', {}, 'Aufbewahrung und Weiterleitung'),
      k.field('Aufbewahren (Tage)', days, `1 bis ${c.maxDays} Tage, Standard 7. Ältere Einträge werden stündlich gelöscht – für länger an einen Syslog-Server weiterleiten.`),
      h('div', { class: 'check-list' }, en.el),
      h('div', { class: 'acct-grid' }, k.field('Syslog-Server', host), k.field('Port', port), k.field('Protokoll', proto), k.field('Format', fmt), k.field('Facility', fac)),
      h('div', { class: 'iam-actions' }, h('button', { class: 'btn', onclick: test }, 'Testnachricht senden'), h('button', { class: 'btn primary', onclick: save }, 'Speichern')),
      h('p', { class: 'help' }, 'Abholen per Schnittstelle (z. B. für ein SIEM): mit einem API-Schlüssel eines Admins'),
      h('pre', { class: 'acct-code' }, `curl -H "Authorization: Bearer lsk_…" "${location.origin}/api/accounting?since=0&limit=1000"`),
      h('p', { class: 'help' }, '„since“ = letzte bereits abgeholte ID: die Antwort enthält nur neuere Einträge, aufsteigend sortiert. CSV: /api/accounting/export.csv'));
  }

  const modal = openModal({
    title: ctx.scope === 'ipam' ? 'Benutzer & Rechte · Netzplan' : 'Benutzer & Rechte · Leitstand',
    wide: true,
    body: h('div', { class: 'settings-layout iam-layout' }, nav, pane),
    footer: [h('button', { class: 'btn', onclick: () => { modal.close(); ctx.reload?.(); } }, 'Schließen')]
  });
  show(pages.some(p => p[0] === start) ? start : 'rights');
}
