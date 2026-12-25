import { t } from './i18n.js';

// Verwaltung › IAM: Benutzer, Gruppen und Rechte als Baum – Leitstand · Netzplan global → Mandant → Bereich.
// Vererbung: Ein Bereich erbt vom Mandanten (globale Bereiche von „Netzplan global“). Ein eigener Eintrag beim Bereich
// überschreibt das Geerbte – nach oben (mehr Rechte) wie nach unten (weniger, bis „kein Zugriff“).
// Direkte Rechte eines Benutzers gehen vor seinen Gruppen; bei mehreren Gruppen gilt die höchste Rolle.
// Superuser dürfen alles und können zum Testen „Ansicht als“ einen Benutzer oder eine Rolle annehmen.

const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const APP = () => [['viewer', t('Betrachter')], ['editor', t('Redakteur')], ['admin', t('Admin')]];
const IPAM = () => [['rw', t('Lesen + Schreiben')]];
const TENANT = () => [['ro', t('Lesen')], ['rw', t('Lesen + Schreiben')], ['admin', t('Admin')]];
const SPACE = () => [['none', t('kein Zugriff')], ['ro', t('Lesen')], ['rw', t('Lesen + Schreiben')], ['admin', t('Admin')]];
const RANK = { none: 0, ro: 1, rw: 2, admin: 3, viewer: 1, editor: 2 };
const rolesOf = scope => (scope === 'app' ? APP() : scope === 'ipam' ? IPAM() : scope === 'space' ? SPACE() : TENANT());
const roleText = (scope, r) => rolesOf(scope === 'ipam' && r !== 'rw' ? 'space' : scope).find(([k]) => k === r)?.[1] || r;
const TAB_KEY = 'leitstand.ipam.iam.tab';

export function createAccessUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, field, input, selectEl, footer } = ctx;
  let data = null;
  let me = null;
  let tab = (() => { try { return localStorage.getItem(TAB_KEY) || 'tree'; } catch { return 'tree'; } })();
  let who = ''; // Effektive Rechte für: 'u:<id>' | 'g:<id>' | ''
  let kindOf = '', idOf = 0;
  const open = new Set();
  let box = null;
  const run = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); await load(); return r; } catch (err) { toast(err.message, 'error'); return null; } };

  async function load() {
    try { [data, me] = await Promise.all([api('GET', '/api/iam'), api('GET', '/api/auth/me').then(r => r.me)]); } catch (err) { if (box) put(box, h('div', { class: 'kv-error' }, err.message)); return; }
    paint();
  }
  const userName = id => { const u = data.users.find(x => x.id === id); return u ? u.displayName || u.username : `#${id}`; };
  const groupName = id => data.groups.find(x => x.id === id)?.name || `#${id}`;
  const pName = g => (g.principal_kind === 'user' ? userName(g.principal_id) : groupName(g.principal_id));
  const grantsAt = (scope, id = null) => data.grants.filter(g => g.scope === scope && (g.scope_id ?? null) === (id ?? null));
  const groupsOfUser = uid => data.groups.filter(g => g.members.some(m => m.id === uid)).map(g => g.id);

  // ---------- Effektive Rechte (wie auf dem Server) ----------
  function effective(kind, id) {
    const u = kind === 'u' ? data.users.find(x => x.id === id) : null;
    const gids = kind === 'u' ? groupsOfUser(id) : [id];
    const mine = g => (kind === 'u' && g.principal_kind === 'user' && g.principal_id === id) || (g.principal_kind === 'group' && gids.includes(g.principal_id));
    const best = (scope, sid) => {
      const list = data.grants.filter(g => g.scope === scope && (g.scope_id ?? null) === (sid ?? null) && mine(g));
      if (!list.length) return null;
      const direct = list.find(g => g.principal_kind === 'user');
      const g = direct || [...list].sort((a, b) => RANK[b.role] - RANK[a.role])[0];
      return { role: g.role, via: g.principal_kind === 'user' ? t('direkt') : t('Gruppe {0}', groupName(g.principal_id)) };
    };
    kindOf = kind; idOf = id;
    return { superuser: !!u?.superuser, disabled: !!u?.disabled, best, gids };
  }
  // Rolle eines Knotens: Bereich = eigener Eintrag, sonst geerbt
  function nodeRole(ef, node) {
    if (ef.superuser) return { role: 'admin', via: t('Superuser'), cls: 'su' };
    if (node.scope === 'app') {
      const b = ef.best('app');
      if (b) return { ...b, cls: '' };
      // wer im Netzplan ein Recht hat, sieht die Startseite automatisch als Betrachter
      const any = data.grants.some(g => g.scope !== 'app' && g.role !== 'none' && ((kindOf === 'u' && g.principal_kind === 'user' && g.principal_id === idOf) || (g.principal_kind === 'group' && ef.gids.includes(g.principal_id))));
      return any ? { role: 'viewer', via: t('automatisch, weil Rechte im Netzplan'), cls: 'inh' } : null;
    }
    if (node.scope === 'ipam') { const b = ef.best('ipam'); return b ? { ...b, cls: '' } : viaTenants(ef) ? { role: 'ro', via: t('über einen nicht autarken Mandanten'), cls: 'inh' } : null; }
    if (node.scope === 'tenant') { const b = ef.best('tenant', node.id); return b ? { ...b, cls: '' } : null; }
    const own = ef.best('space', node.id);
    if (own) return { ...own, cls: 'ovr', via: `${own.via} · ${t('überschreibt')}` };
    const par = node.tenant_id ? ef.best('tenant', node.tenant_id) : ef.best('ipam');
    if (par) return { role: node.tenant_id ? par.role : 'rw', via: t('geerbt von {0}', node.tenant_id ? tenantName(node.tenant_id) : t('Netzplan global')), cls: 'inh' };
    if (!node.tenant_id) return viaTenants(ef) ? { role: 'ro', via: t('geerbt: über einen nicht autarken Mandanten'), cls: 'inh' } : null;
    return null;
  }
  // Globale Einträge lesen ohne eigenes Recht: nur, wer in mindestens einem nicht autarken Mandanten (oder einem globalen Bereich) ein Recht hat –
  // wer nur in autarken Mandanten Rechte hat, sieht nichts Globales (wie auf dem Server)
  function viaTenants(ef) {
    const mine = g => (kindOf === 'u' && g.principal_kind === 'user' && g.principal_id === idOf) || (g.principal_kind === 'group' && ef.gids.includes(g.principal_id));
    return data.grants.some(g => mine(g) && g.role !== 'none' && ((g.scope === 'tenant' && !data.tenants.find(x => x.id === g.scope_id)?.autark)
      || (g.scope === 'space' && !data.tenants.find(x => x.id === spaceTenantOf(g.scope_id))?.autark)));
  }
  const spaceTenantOf = sid => (data.spaces || []).find(x => x.id === sid)?.tenant_id ?? null;
  const tenantName = id => data.tenants.find(x => x.id === id)?.name || `#${id}`;

  // ---------- Recht setzen ----------
  function grantDialog(node, g = null) {
    const opts = [...data.users.filter(u => !u.builtin).map(u => [`user:${u.id}`, `${u.displayName || u.username} (${u.username})`]), ...data.groups.map(x => [`group:${x.id}`, `${t('Gruppe')}: ${x.name}`])];
    const who0 = g ? `${g.principal_kind}:${g.principal_id}` : opts[0]?.[0] || '';
    const pSel = selectEl(opts, who0);
    if (g) pSel.disabled = true;
    const rSel = selectEl(rolesOf(node.scope), g?.role || (node.scope === 'space' ? 'ro' : rolesOf(node.scope)[0][0]));
    const hint = node.scope === 'space' ? t('Gilt nur für diesen Bereich und überschreibt, was vom Mandanten geerbt würde – auch „kein Zugriff“.') : node.scope === 'tenant' ? t('Gilt für alle Bereiche des Mandanten, die keinen eigenen Eintrag haben.') : node.scope === 'ipam' ? t('Schreiben bei globalen Einträgen und in globalen Bereichen. Lesen dürfen alle Netzplan-Benutzer.') : t('Rechte auf der Leitstand-Startseite (Kacheln, Design, Einstellungen).');
    const m = openModal({ title: g ? t('Recht ändern: {0}', node.label) : t('Recht vergeben: {0}', node.label), body: h('div', { class: 'dns-form' },
      opts.length ? field(t('Benutzer oder Gruppe'), pSel) : h('p', { class: 'muted' }, t('Noch keine Benutzer oder Gruppen – zuerst anlegen.')), field(t('Rolle'), rSel, hint)) });
    const save = async role => {
      const [kind, id] = pSel.value.split(':');
      await run(() => api('PUT', '/api/iam/grants', { principalKind: kind, principalId: Number(id), scope: node.scope, scopeId: node.scope === 'tenant' || node.scope === 'space' ? node.id : null, role }), role ? t('Recht gespeichert') : t('Recht entfernt'));
      m.close();
    };
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      g ? h('button', { class: 'btn danger left', onclick: async () => { if (await confirmDialog({ title: t('Recht entfernen'), message: t('Recht von „{0}“ bei „{1}“ entfernen?', pName(g), node.label) })) save(null); } }, t('Entfernen')) : null,
      ...footer(m, t('Speichern'), () => (opts.length ? save(rSel.value) : m.close()))));
  }

  // ---------- Baum ----------
  function treeNodes() {
    const nodes = [{ key: 'app', scope: 'app', label: t('Leitstand (Startseite)'), icon: 'mdi-view-dashboard-outline', depth: 0 },
      { key: 'ipam', scope: 'ipam', label: t('Netzplan global'), icon: 'mdi-earth', depth: 0 }];
    const gl = data.spaces.filter(sp => !sp.tenant_id);
    if (open.has('ipam')) for (const sp of gl) nodes.push({ key: `s${sp.id}`, scope: 'space', id: sp.id, tenant_id: null, label: sp.name, icon: 'mdi-folder-outline', depth: 1 });
    for (const tn of data.tenants) {
      const kids = data.spaces.filter(sp => sp.tenant_id === tn.id);
      nodes.push({ key: `t${tn.id}`, scope: 'tenant', id: tn.id, label: tn.name, icon: 'mdi-domain', depth: 0, kids: kids.length });
      if (open.has(`t${tn.id}`)) for (const sp of kids) nodes.push({ key: `s${sp.id}`, scope: 'space', id: sp.id, tenant_id: tn.id, label: sp.name, icon: 'mdi-folder-outline', depth: 1 });
    }
    nodes.find(n => n.key === 'ipam').kids = gl.length;
    return nodes;
  }
  function treeView() {
    const [wk, wid] = who.split(':');
    const ef = who ? effective(wk, Number(wid)) : null;
    const whoSel = selectEl([['', t('– alle Einträge zeigen –')], ...data.users.map(u => [`u:${u.id}`, `${t('Benutzer')}: ${u.displayName || u.username}`]), ...data.groups.map(g => [`g:${g.id}`, `${t('Gruppe')}: ${g.name}`])], who);
    whoSel.addEventListener('change', () => { who = whoSel.value; paint(); });
    const can = node => (node.scope === 'tenant' ? data.full || (me?.tenantAdmin || []).includes(node.id) : node.scope === 'space' ? (node.tenant_id ? data.full || (me?.tenantAdmin || []).includes(node.tenant_id) : data.full) : data.full);
    const chip = (node, g, inh = false) => h('button', { class: `iam-chip${inh ? ' inh' : ''}${g.role === 'none' ? ' none' : ''}`, disabled: inh || !can(node), title: inh ? t('geerbt – am übergeordneten Eintrag ändern') : t('Ändern oder entfernen'), onclick: () => grantDialog(node, g) },
      icon(g.principal_kind === 'group' ? 'mdi-account-group-outline' : 'mdi-account-outline', '', 'xs'), h('span', {}, pName(g)), h('span', { class: 'iam-chip-r' }, roleText(g.scope, g.role)));
    const rows = treeNodes().map(node => {
      const own = node.scope === 'app' ? grantsAt('app') : node.scope === 'ipam' ? grantsAt('ipam') : grantsAt(node.scope, node.id);
      // geerbte Einträge (nur Bereiche): vom Mandanten bzw. von global – ohne die, die hier überschrieben sind
      const inh = node.scope === 'space' ? (node.tenant_id ? grantsAt('tenant', node.tenant_id) : grantsAt('ipam')).filter(g => !own.some(o => o.principal_kind === g.principal_kind && o.principal_id === g.principal_id)) : [];
      const toggle = node.kids ? h('button', { class: 'iam-tog', onclick: () => { if (open.has(node.key)) open.delete(node.key); else open.add(node.key); paint(); } }, open.has(node.key) ? '▾' : '▸') : h('span', { class: 'iam-tog' });
      const er = ef ? nodeRole(ef, node) : null;
      return h('tr', { class: `iam-node d${node.depth}` },
        h('td', {}, h('div', { class: 'iam-nl', style: { paddingLeft: `${node.depth * 22}px` } }, toggle, icon(node.icon, '', 'sm'), h('span', { class: node.depth ? '' : 'strong' }, node.label),
          node.kids ? h('span', { class: 'muted small' }, ` · ${node.kids === 1 ? t('1 Bereich') : t('{0} Bereiche', node.kids)}`) : null)),
        ef ? h('td', { colspan: 2 }, er ? h('span', { class: `iam-eff ${er.cls}${er.role === 'none' ? ' none' : ''}` }, h('strong', {}, roleText(node.scope, er.role)), h('span', { class: 'muted small' }, ` · ${er.via}`)) : h('span', { class: 'muted small' }, t('kein Zugriff')))
          : h('td', {}, h('div', { class: 'iam-chips' }, ...own.map(g => chip(node, g)), ...inh.map(g => chip(node, g, true)),
            node.scope === 'ipam' && !own.length ? h('span', { class: 'muted small' }, t('Lesen: alle Netzplan-Benutzer')) : null,
            node.scope === 'space' && !own.length && !inh.length ? h('span', { class: 'muted small' }, t('erbt von {0}', node.tenant_id ? tenantName(node.tenant_id) : t('Netzplan global'))) : null)),
        ef ? null : h('td', { class: 'num' }, can(node) ? h('button', { class: 'btn small-btn', onclick: () => grantDialog(node) }, icon('mdi-plus', '', 'xs'), ` ${t('Recht')}`) : null));
    });
    const supers = data.users.filter(u => u.superuser);
    return h('div', {},
      h('div', { class: 'iam-legend' }, h('label', { class: 'iam-who' }, h('span', { class: 'muted small' }, t('Effektive Rechte für')), whoSel),
        h('span', { class: 'iam-chip' }, t('eigener Eintrag')), h('span', { class: 'iam-chip inh' }, t('geerbt')), h('span', { class: 'iam-chip none' }, t('kein Zugriff')),
        h('span', { class: 'muted small' }, t('Superuser (dürfen alles): {0}', supers.map(u => u.displayName || u.username).join(', ') || '–'))),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table iam-tree' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Bereich')), h('th', {}, who ? t('Effektives Recht') : t('Rechte (Benutzer und Gruppen)')), h('th', {}))),
        h('tbody', {}, rows))));
  }

  // ---------- Benutzer ----------
  function userDialog(u = null) {
    const username = input(u?.username || '', { placeholder: t('z. B. anna') });
    if (u) username.disabled = true;
    const display = input(u?.displayName || '');
    const email = input(u?.email || '', { type: 'email' });
    const pw = input('', { type: 'password', placeholder: u ? t('leer = unverändert') : t('mindestens 10 Zeichen'), autocomplete: 'new-password' });
    const su = h('input', { type: 'checkbox', checked: !!u?.superuser, disabled: !data.superuser || u?.builtin });
    const dis = h('input', { type: 'checkbox', checked: !!u?.disabled, disabled: u?.builtin });
    const groups = data.groups.map(g => ({ g, c: h('input', { type: 'checkbox', checked: !!u?.groups?.some(x => x.id === g.id && x.via === 'local') }) }));
    const local = !u || u.source === 'local';
    const m = openModal({ title: u ? t('Benutzer bearbeiten: {0}', u.username) : t('Lokalen Benutzer anlegen'), body: h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Benutzername'), username), field(t('Anzeigename'), display)),
      field(t('E-Mail'), email),
      local && !u?.builtin ? field(u ? t('Neues Passwort') : t('Passwort'), pw, t('Bitte ein eigenes Passwort vergeben – nicht hier im Chat oder in Notizen ablegen.')) : null,
      groups.length ? field(t('Gruppen'), h('div', { class: 'iam-checks' }, groups.map(({ g, c }) => h('label', { class: 'check-line' }, c, ` ${g.name}`)))) : null,
      h('label', { class: 'check-line' }, su, ` ${t('Superuser – darf alles')}`),
      u ? h('label', { class: 'check-line' }, dis, ` ${t('Gesperrt')}`) : null,
      h('p', { class: 'muted small' }, t('Rechte vergibst du im Reiter „Rechte“ am Baum – für den Benutzer direkt oder über seine Gruppen.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      u && !u.builtin ? h('button', { class: 'btn danger left', onclick: async () => { if (await confirmDialog({ title: t('Benutzer löschen'), danger: true, confirmText: t('Löschen'), message: t('Benutzer „{0}“ löschen? Seine Rechte werden mit entfernt.', u.username) })) { await run(() => api('DELETE', `/api/iam/users/${u.id}`), t('Benutzer gelöscht')); m.close(); } } }, t('Löschen')) : null,
      ...footer(m, t('Speichern'), async () => {
        const body = { displayName: display.value.trim(), email: email.value.trim(), groups: groups.filter(x => x.c.checked).map(x => x.g.id) };
        if (data.superuser && !u?.builtin) body.superuser = su.checked;
        if (pw.value) body.password = pw.value;
        if (u) { if (!u.builtin) body.disabled = dis.checked; await run(() => api('PUT', `/api/iam/users/${u.id}`, body), t('Benutzer gespeichert')); }
        else {
          const r = await run(() => api('POST', '/api/iam/users', { username: username.value.trim(), displayName: body.displayName, email: body.email, password: pw.value, superuser: data.superuser ? su.checked : false }), t('Benutzer angelegt'));
          if (r?.id && body.groups.length) await run(() => api('PUT', `/api/iam/users/${r.id}`, { groups: body.groups }));
          if (!r) return;
        }
        m.close();
      })));
    setTimeout(() => (u ? display : username).focus(), 50);
  }
  function usersView() {
    return h('div', {},
      h('div', { class: 'iam-bar' }, data.full ? h('button', { class: 'btn small-btn primary', onclick: () => userDialog() }, icon('mdi-account-plus-outline', '', 'sm'), ` ${t('Lokalen Benutzer anlegen …')}`) : null),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, [t('Benutzer'), t('Quelle'), t('Gruppen'), t('Status'), t('Zuletzt angemeldet'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, data.users.map(u => h('tr', { class: 'row', onclick: () => data.full && userDialog(u) },
          h('td', {}, h('div', {}, h('strong', {}, u.displayName || u.username), u.superuser ? h('span', { class: 'chip tiny warn' }, t('Superuser')) : null, u.builtin ? h('span', { class: 'chip tiny' }, t('Notfallzugang')) : null), h('div', { class: 'muted small mono' }, u.username)),
          h('td', { class: 'small' }, u.source === 'entra' ? 'Entra ID' : t('lokal')),
          h('td', { class: 'small' }, u.groups.map(g => groupName(g.id)).join(', ') || '–'),
          h('td', { class: 'small' }, u.disabled ? h('span', { class: 'chip tiny bad' }, t('gesperrt')) : t('aktiv'), u.totp ? h('span', { class: 'chip tiny' }, '2FA') : null),
          h('td', { class: 'small' }, u.lastLogin ? ctx.ago(u.lastLogin) : '–'),
          h('td', { class: 'num', onclick: e => e.stopPropagation() }, me?.canViewAs && !u.builtin && u.id !== me.id ? h('button', { class: 'btn small-btn', title: t('Netzplan und Leitstand mit den Rechten dieses Benutzers ansehen – zum Testen'), onclick: () => ctx.viewAs({ kind: 'user', id: u.id }, u.displayName || u.username) }, icon('mdi-account-eye-outline', '', 'sm'), ` ${t('Ansicht als')}`) : null)))))));
  }
  // ---------- Gruppen ----------
  function groupDialog(g = null) {
    const name = input(g?.name || '');
    const desc = input(g?.description || '');
    const ext = input(g?.ext_id || '', { placeholder: t('optional: Object-ID der Entra-Gruppe') });
    const mem = data.users.filter(u => !u.builtin).map(u => ({ u, c: h('input', { type: 'checkbox', checked: !!g?.members?.some(x => x.id === u.id && x.via === 'local') }) }));
    const m = openModal({ title: g ? t('Gruppe bearbeiten: {0}', g.name) : t('Gruppe anlegen'), body: h('div', { class: 'dns-form' },
      field(t('Name'), name), field(t('Beschreibung'), desc), field(t('Entra-Gruppe'), ext, t('Mitglieder der Entra-Gruppe gehören bei der Anmeldung automatisch dazu.')),
      mem.length ? field(t('Mitglieder (lokal)'), h('div', { class: 'iam-checks' }, mem.map(({ u, c }) => h('label', { class: 'check-line' }, c, ` ${u.displayName || u.username}`)))) : null) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      g ? h('button', { class: 'btn danger left', onclick: async () => { if (await confirmDialog({ title: t('Gruppe löschen'), danger: true, confirmText: t('Löschen'), message: t('Gruppe „{0}“ löschen? Ihre Rechte werden mit entfernt.', g.name) })) { await run(() => api('DELETE', `/api/iam/groups/${g.id}`), t('Gruppe gelöscht')); m.close(); } } }, t('Löschen')) : null,
      ...footer(m, t('Speichern'), async () => {
        const body = { name: name.value.trim(), description: desc.value.trim(), extId: ext.value.trim(), members: mem.filter(x => x.c.checked).map(x => x.u.id) };
        const r = await run(() => (g ? api('PUT', `/api/iam/groups/${g.id}`, body) : api('POST', '/api/iam/groups', body)), t('Gruppe gespeichert'));
        if (r) m.close();
      })));
  }
  function groupsView() {
    return h('div', {},
      h('div', { class: 'iam-bar' }, data.full ? h('button', { class: 'btn small-btn primary', onclick: () => groupDialog() }, icon('mdi-account-multiple-plus-outline', '', 'sm'), ` ${t('Gruppe anlegen …')}`) : null),
      data.groups.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, [t('Gruppe'), t('Mitglieder'), t('Entra-Gruppe'), t('Rechte')].map(x => h('th', {}, x)))),
        h('tbody', {}, data.groups.map(g => h('tr', { class: 'row', onclick: () => data.full && groupDialog(g) },
          h('td', {}, h('strong', {}, g.name), g.description ? h('div', { class: 'muted small' }, g.description) : null),
          h('td', { class: 'small' }, g.members.map(m => userName(m.id)).join(', ') || '–'),
          h('td', { class: 'small mono' }, g.ext_id || '–'),
          h('td', { class: 'small' }, data.grants.filter(x => x.principal_kind === 'group' && x.principal_id === g.id).length || '–')))))) : h('div', { class: 'ipam-empty muted' }, t('Noch keine Gruppen. Gruppen machen Rechte einfach: Rechte an die Gruppe, Benutzer in die Gruppe.')));
  }

  // ---------- Rolle testen ----------
  function roleDialog() {
    const app = selectEl(APP(), 'viewer');
    const gl = selectEl([['', t('nur lesen')], ['rw', t('Lesen + Schreiben')]], '');
    const tsel = data.tenants.map(tn => ({ tn, s: selectEl([['', t('kein Zugriff')], ...TENANT()], '') }));
    const label = input('', { placeholder: t('z. B. Techniker Firma A') });
    const m = openModal({ title: t('Rolle testen'), body: h('div', { class: 'dns-form' },
      h('p', {}, t('Du siehst Netzplan und Leitstand mit genau diesen Rechten – ohne einen Benutzer anzulegen. Gilt nur für deine Sitzung, bis du die Ansicht beendest.')),
      field(t('Name der Testrolle'), label), h('div', { class: 'ipam-two' }, field(t('Leitstand'), app), field(t('Netzplan global'), gl)),
      tsel.length ? field(t('Mandanten'), h('div', { class: 'iam-checks' }, tsel.map(({ tn, s }) => h('label', { class: 'iam-trole' }, h('span', {}, tn.name), s)))) : null) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ...footer(m, t('Ansicht starten'), () => {
      const role = { app: app.value, global: gl.value || 'ro', tenants: Object.fromEntries(tsel.filter(x => x.s.value).map(x => [x.tn.id, x.s.value])) };
      m.close();
      ctx.viewAs({ kind: 'role', label: label.value.trim() || t('Testrolle'), role }, label.value.trim() || t('Testrolle'));
    })));
  }

  function paint() {
    if (!box || !data) return;
    const tabs = [['tree', t('Rechte'), 'mdi-file-tree-outline'], ['users', t('Benutzer ({0})', data.users.length), 'mdi-account-outline'], ['groups', t('Gruppen ({0})', data.groups.length), 'mdi-account-group-outline']];
    put(box,
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Benutzer und Rechte')), h('span', { class: 'tb-space' }),
        me?.canViewAs ? h('button', { class: 'btn small-btn', onclick: roleDialog }, icon('mdi-account-eye-outline', '', 'sm'), ` ${t('Rolle testen …')}`) : null,
        data.full ? h('button', { class: 'btn small-btn', title: t('Microsoft Entra ID, angemeldete Geräte, API-Schlüssel, Protokolle'), onclick: () => ctx.openAdvanced() }, icon('mdi-cog-outline', '', 'sm'), ` ${t('Erweitert …')}`) : null),
      h('p', { class: 'muted small' }, t('Rechte vererben sich von oben nach unten: Netzplan global → Mandant → Bereich. Ein Eintrag bei einem Bereich überschreibt das Geerbte – mehr oder weniger, bis „kein Zugriff“. Direkte Rechte eines Benutzers gehen vor seinen Gruppen; bei mehreren Gruppen gilt die höchste Rolle. Superuser dürfen alles.')),
      h('div', { class: 'seg iam-tabs' }, tabs.map(([id, l, ic]) => h('button', { class: tab === id ? 'on' : '', onclick: () => { tab = id; try { localStorage.setItem(TAB_KEY, id); } catch { /* egal */ } paint(); } }, icon(ic, '', 'xs'), ` ${l}`))),
      tab === 'users' ? usersView() : tab === 'groups' ? groupsView() : treeView());
  }

  return { render: el => { box = el; if (data) paint(); else put(box, h('div', { class: 'muted small' }, t('Lade …'))); load(); } };
}
