import { t } from './i18n.js';

// Gemeinsame Bausteine für den Gesundheitszustand (Health) eines CMDB-Geräts und für „Überwachung einrichten“.
// Genutzt von Monitoring › Geräte, CMDB (Gerät bearbeiten) und Rack-Doku.
// Zusammenhang: CMDB-Gerät ← Geräte-Tests (Probe am Standort) und/oder Quelle (UniFi, Proxmox) → Health je Dimension → Gesamtzustand.

export const HEALTH_LABEL = () => ({ ok: t('OK'), warn: t('Warnung'), crit: t('Kritisch'), unknown: t('Unbekannt'), unmonitored: t('nicht überwacht'), maint: t('Wartung / Lager') });
export const DIM_LABEL = () => ({ reach: t('Erreichbarkeit'), res: t('Ressourcen'), ports: t('Schnittstellen'), func: t('Funktion'), care: t('Pflege') });
const DIM_ICON = { reach: 'mdi-lan-connect', res: 'mdi-memory', ports: 'mdi-ethernet', func: 'mdi-cog-outline', care: 'mdi-update' };
const KIND_LABEL = () => ({ ping: t('Ping'), smoke: t('Smoke-Ping'), trace: t('Traceroute'), p2p: t('Probe zu Probe'), snmp: 'SNMP', api: t('API'), http: 'HTTP', tcp: t('Port-Check'), ssh: 'SSH', dns: 'DNS', dhcp: 'DHCP', ntp: 'NTP', ldap: 'LDAP', radius: 'RADIUS', smtp: 'SMTP', speed: t('Speedtest') });
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;

// Begründung kommt vom Server als { k: Textschlüssel, a: Werte } – hier übersetzt; Zeitstempel als „vor …“
export function reasonText(r, ago) {
  if (!r) return '';
  if (typeof r === 'string') return t(r);
  return t(r.k, ...(r.a || []).map(v => (typeof v === 'string' && ISO.test(v) && ago ? ago(v) : typeof v === 'string' ? t(v) : v)));
}
export function healthDot(h, hl, ago) {
  const st = hl?.state || 'unmonitored';
  return h('span', { class: `hl-dot hl-${st}`, title: `${HEALTH_LABEL()[st]}${hl?.reason ? ` – ${reasonText(hl.reason, ago)}` : ''}` });
}
export function healthChip(h, hl, ago, { reason = false } = {}) {
  const st = hl?.state || 'unmonitored';
  return h('span', { class: 'hl-wrap' }, h('span', { class: `hl-chip hl-${st}`, title: reasonText(hl?.reason, ago) }, HEALTH_LABEL()[st]),
    reason && hl?.reason ? h('span', { class: 'hl-reason small' }, reasonText(hl.reason, ago)) : null);
}
// Kacheln je Dimension (Erreichbarkeit, Ressourcen, Schnittstellen, Funktion, Pflege)
export function healthTiles(h, icon, hl, ago) {
  const dims = hl?.dims || {};
  const keys = ['reach', 'res', 'ports', 'func', 'care'];
  return h('div', { class: 'hl-tiles' }, keys.map(k => {
    const x = k === 'care' ? (hl?.care ? { state: 'warn', reason: hl.care } : dims.care) : dims[k];
    const st = x?.state || 'none';
    return h('div', { class: `hl-tile hl-${st}` }, h('div', { class: 'hl-tile-h' }, icon(DIM_ICON[k], '', 'xs'), h('span', {}, DIM_LABEL()[k]),
      h('span', { class: 'tb-space' }), x ? h('span', { class: `hl-chip hl-${k === 'care' && st === 'warn' ? 'care' : st}` }, k === 'care' && st === 'warn' ? t('Hinweis') : HEALTH_LABEL()[st]) : null),
    h('div', { class: 'small muted hl-tile-r' }, x ? (x.reasons || [x.reason]).filter(Boolean).map(r => h('div', {}, reasonText(r, ago))) : t('keine Messung')));
  }));
}

// ---------- Überwachung eines CMDB-Geräts ----------
// Liefert einen Abschnitt mit den verknüpften Tests und den Knöpfen „Überwachung einrichten …“ / „Vorhandenen Test verknüpfen …“.
export function monitorSection(ctx, deviceId, onChange) {
  const { h, api, API, icon, toast, confirmDialog, ago } = ctx;
  const box = h('div', { class: 'mon-sec' }, h('div', { class: 'muted small' }, t('Lade …')));
  const load = async () => {
    let info;
    try { info = await api('GET', `${API}/probe-device-tests/${deviceId}`); } catch (err) { put(box, h('div', { class: 'kv-error' }, err.message)); return; }
    const probeAt = info.probes.filter(p => info.device.location_id && p.location_id === info.device.location_id);
    const rows = info.linked.map(x => {
      const worst = x.health.reduce((a, b) => (RANK[b.state] > RANK[a?.state] ? b : a), x.health[0] || null);
      const elsewhere = info.device.location_id && x.health.some(hh => hh.probe_location_id && hh.probe_location_id !== info.device.location_id);
      return h('div', { class: 'mon-test' }, healthDot(h, worst || { state: x.enabled ? 'unknown' : 'maint', reason: { k: x.enabled ? 'noch kein Ergebnis' : 'pausiert', a: [] } }, ago),
        h('span', {}, h('strong', {}, x.name), h('span', { class: 'muted small' }, ` · ${KIND_LABEL()[x.kind] || x.kind}${x.host ? ` · ${x.host}` : ''}${x.enabled ? '' : ` · ${t('pausiert')}`}`),
          worst ? h('div', { class: 'muted small' }, reasonText(worst.reason, ago), worst.probe && !reasonText(worst.reason).includes(worst.probe) ? ` · ${t('Probe {0}', worst.probe)}` : '') : null,
          elsewhere ? h('div', { class: 'small warn-text' }, t('Gerät steht an einem anderen Standort als die messende Probe – Messung umziehen? (Probes › Test bearbeiten › Ziel)')) : null),
        h('span', { class: 'tb-space' }),
        info.can_write ? h('button', { class: 'link-btn small', title: t('Der Test läuft danach als eigenständiger Dienst-Test weiter'), onclick: async () => {
          if (!await confirmDialog({ title: t('Verknüpfung lösen'), message: t('„{0}“ vom Gerät lösen? Der Test läuft als eigenständiger Dienst-Test weiter. (Rückgängig möglich)', x.name), confirmText: t('Lösen') })) return;
          try { await api('PUT', `${API}/probe-tests/${x.id}`, { device_id: null }); toast(t('Verknüpfung gelöst')); load(); onChange?.(); } catch (err) { toast(err.message, 'error'); }
        } }, t('Lösen')) : null);
    });
    put(box,
      rows.length ? h('div', { class: 'mon-tests' }, rows) : h('div', { class: 'muted small' }, t('Noch keine Geräte-Tests. Ohne Test und ohne Quelle (UniFi, Proxmox) ist das Gerät „nicht überwacht“.')),
      info.can_write ? h('div', { class: 'mon-btns' },
        h('button', { class: 'btn small-btn primary', onclick: () => setupDialog(ctx, info, () => { load(); onChange?.(); }) }, icon('mdi-plus', '', 'sm'), ` ${t('Überwachung einrichten …')}`),
        info.candidates.length ? h('button', { class: 'btn small-btn', onclick: () => linkTestDialog(ctx, info, () => { load(); onChange?.(); }) }, icon('mdi-link-variant', '', 'sm'), ` ${t('Vorhandenen Test verknüpfen …')}`) : null,
        h('span', { class: 'muted small mon-btns-note' }, info.device.location_id ? (probeAt.length ? t('Probe am Standort: {0}', probeAt.map(p => p.name).join(', ')) : t('am Standort gibt es keine Probe')) : t('Gerät ohne Standort – Probe wird beim Einrichten gewählt'))) : null);
  };
  load();
  return box;
}
const RANK = { maint: 0, ok: 1, unknown: 2, warn: 3, crit: 4 };

// Zugangsdaten für SNMP und API – ein Baustein für Einzel- und Mehrfach-Einrichtung.
// Werden verschlüsselt gespeichert und nur an die Probe gegeben – nie zurück an den Browser.
function credForm(ctx) {
  const { h, field, input, selectEl } = ctx;
  const ver = selectEl([['2c', 'v2c'], ['3', 'v3']], '3');
  const comm = input('', { type: 'password', autocomplete: 'new-password', placeholder: t('Community') });
  const user = input('', { autocomplete: 'off' });
  const apass = input('', { type: 'password', autocomplete: 'new-password' });
  const ppass = input('', { type: 'password', autocomplete: 'new-password' });
  const v3 = h('div', { class: 'mon-v3' }, field(t('Benutzer'), user), field(t('Anmelde-Kennwort'), apass), field(t('Verschlüsselungs-Kennwort'), ppass));
  const v2 = field(t('Community'), comm);
  const snmpBox = h('div', { class: 'mon-cred' }, h('div', { class: 'small strong' }, 'SNMP'), field(t('Version'), ver, t('v3 empfohlen – verschlüsselt, mit Benutzer')), v2, v3);
  const aUser = input('', { autocomplete: 'off' });
  const aSecret = input('', { type: 'password', autocomplete: 'new-password' });
  const apiHint = h('div', { class: 'muted small' });
  const apiBox = h('div', { class: 'mon-cred' }, h('div', { class: 'small strong' }, t('API')), apiHint, h('div', { class: 'ipam-two' }, field(t('Benutzer / Schlüssel'), aUser), field(t('Kennwort / Token'), aSecret)));
  const API_HINT = () => ({ 'opnsense-api': t('OPNsense: API-Schlüssel als Benutzer, API-Secret als Kennwort (System › Zugang › Benutzer › API-Schlüssel)'), proxmox: t('Proxmox: Token als „benutzer@pve!name=geheim“ ins Feld Kennwort/Token (nur Leserechte, Rolle PVEAuditor)'), portainer: t('Portainer: Zugangs-Token ins Feld Kennwort/Token (Benutzer leer lassen)') });
  const show = (el, on) => { el.style.display = on ? '' : 'none'; };
  const sync = p => {
    show(snmpBox, !!p?.needs.snmp);
    show(apiBox, !!p?.needs.api);
    apiHint.textContent = p?.needs.api ? API_HINT()[p.needs.api] || '' : '';
    show(v2, ver.value !== '3'); show(v3, ver.value === '3');
  };
  ver.addEventListener('change', () => { show(v2, ver.value !== '3'); show(v3, ver.value === '3'); });
  const values = () => ({ snmp: { version: ver.value, community: comm.value, user: user.value, auth_pass: apass.value, priv_pass: ppass.value }, api: { user: aUser.value, secret: aSecret.value } });
  return { snmpBox, apiBox, sync, values };
}
const planOf = p => p.tests.map(x => ({ ping: t('Ping – Erreichbarkeit'), snmp: t('SNMP – Ressourcen (CPU, RAM), Schnittstellen, Routing-Tabelle'), api: t('API – Funktion und Ressourcen') }[x.split(':')[0]]));

// „Überwachung einrichten“: Geräteprofil wählen → Tests auf der Probe am Standort anlegen, schon mit dem Gerät verknüpft
export async function setupDialog(ctx, info, onDone) {
  const { h, api, API, openModal, toast, field, input, selectEl } = ctx;
  let profiles;
  try { profiles = await api('GET', `${API}/probe-device-profiles`); } catch (err) { toast(err.message, 'error'); return; }
  const dev = info.device;
  const fits = profiles.filter(p => !p.kinds.length || p.kinds.includes(dev.kind));
  const prof = selectEl([...fits, ...profiles.filter(p => !fits.includes(p))].map(p => [p.key, t(p.name)]), fits.find(p => p.kinds.includes(dev.kind))?.key || 'reach');
  const host = input(dev.ips[0] || '', { class: 'mono', placeholder: t('IP oder Name des Geräts') });
  const atLoc = info.probes.filter(p => dev.location_id && p.location_id === dev.location_id);
  const probe = selectEl([...(atLoc.length ? [['', t('Probes am Standort ({0})', atLoc.map(p => p.name).join(', '))]] : []), ...info.probes.map(p => [String(p.id), `${p.name}${p.online ? '' : ` (${t('offline')})`}`])], atLoc.length ? '' : String(info.probes[0]?.id ?? ''));
  const cred = credForm(ctx);
  const list = h('ul', { class: 'small mon-plan' });
  const sync = () => { const p = profiles.find(x => x.key === prof.value); cred.sync(p); put(list, planOf(p).map(x => h('li', {}, x))); };
  prof.addEventListener('change', sync);
  sync();
  const err = h('div', { class: 'kv-error' });
  const m = openModal({ title: t('Überwachung einrichten: {0}', dev.name), wide: true, body: h('div', { class: 'dns-form' },
    h('div', { class: 'dns-help' }, ctx.icon('mdi-information-outline', '', 'sm'), h('div', {},
      h('p', {}, t('Ein Geräteprofil bündelt die Tests, die zu einer Geräteart gehören. Die Tests laufen auf der Probe am Standort des Geräts – also dort, wo das Gerät erreichbar ist – und sind gleich mit dem Gerät verknüpft. Sie erscheinen unter Probes › Tests › Geräte und lassen sich dort wie jeder Test anpassen.')))),
    h('div', { class: 'ipam-two' }, field(t('Geräteprofil'), prof), field(t('Adresse'), host)),
    field(t('Messpunkt (Probe)'), probe, atLoc.length ? t('Standard: alle Probes am Standort des Geräts') : t('am Standort des Geräts gibt es keine Probe – bitte eine wählen')),
    h('div', { class: 'small strong' }, t('Wird angelegt:')), list, cred.snmpBox, cred.apiBox, err),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: async () => {
      const body = { device_id: dev.id, profile: prof.value, host: host.value.trim(), probes: probe.value ? [Number(probe.value)] : [], ...cred.values() };
      try {
        const r = await api('POST', `${API}/probe-device-setup`, body);
        m.close();
        toast(r.skipped ? t('{0} Tests angelegt, {1} gab es schon', r.tests.length, r.skipped) : t('{0} Tests angelegt', r.tests.length));
        onDone?.();
      } catch (e) { put(err, e.message); }
    } }, t('Einrichten'))]
  });
}

// Mehrere CMDB-Geräte auf einmal: gleiches Geräteprofil, Adresse je Gerät aus der CMDB, Probe je Standort
// opts.submit: eigener Aufruf (Monitoring › Geräte: erst in die CMDB übernehmen, gemeldete IP als Rückfall); opts.note: Zusatzhinweis
export async function bulkSetupDialog(ctx, devs, onDone, opts = {}) {
  const { h, api, API, openModal, toast, field, selectEl } = ctx;
  let profiles, probeList;
  try { [profiles, probeList] = await Promise.all([api('GET', `${API}/probe-device-profiles`), api('GET', `${API}/probe-choices`)]); } catch (err) { toast(err.message, 'error'); return; }
  const info = { probes: probeList };
  const kinds = new Set(devs.map(d => d.kind));
  const fits = profiles.filter(p => !p.kinds.length || [...kinds].every(k => p.kinds.includes(k)));
  const prof = selectEl([...fits, ...profiles.filter(p => !fits.includes(p))].map(p => [p.key, t(p.name)]), 'reach');
  const probe = selectEl([['', t('je Gerät: Probes an seinem Standort')], ...info.probes.map(p => [String(p.id), `${p.name}${p.online ? '' : ` (${t('offline')})`}`])], '');
  const cred = credForm(ctx);
  const list = h('ul', { class: 'small mon-plan' });
  const sync = () => { const p = profiles.find(x => x.key === prof.value); cred.sync(p); put(list, planOf(p).map(x => h('li', {}, x))); };
  prof.addEventListener('change', sync);
  sync();
  const result = h('div', {});
  const err = h('div', { class: 'kv-error' });
  const m = openModal({ title: t('Überwachung einrichten: {0} Geräte', devs.length), wide: true, body: h('div', { class: 'dns-form' },
    h('p', { class: 'muted small' }, t('Jedes Gerät bekommt die Tests des Geräteprofils – mit seiner ersten Adresse aus der CMDB und auf der Probe an seinem Standort. Geräte ohne Adresse oder ohne Probe werden übersprungen und unten genannt; schon vorhandene gleichartige Tests werden nicht doppelt angelegt.')),
    opts.note ? h('p', { class: 'muted small' }, opts.note) : null,
    h('div', { class: 'small' }, devs.map(d => d.name).join(', ')),
    h('div', { class: 'ipam-two' }, field(t('Geräteprofil'), prof), field(t('Messpunkt (Probe)'), probe)),
    h('div', { class: 'small strong' }, t('Je Gerät wird angelegt:')), list, cred.snmpBox, cred.apiBox, result, err),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const body = { profile: prof.value, probes: probe.value ? [Number(probe.value)] : [], ...cred.values() };
        const r = opts.submit ? await opts.submit(body) : await api('POST', `${API}/probe-device-setup-bulk`, { device_ids: devs.map(d => d.id), ...body });
        const made = r.results.reduce((a, x) => a + (x.tests || 0), 0);
        const bad = r.results.filter(x => x.error);
        const adopted = r.results.filter(x => x.adopted).length;
        const fromSrc = r.results.filter(x => x.host_from === 'source').length;
        toast([t('{0} Tests für {1} Geräte angelegt', made, r.results.filter(x => x.tests).length), adopted ? t('{0} in die CMDB übernommen', adopted) : '', fromSrc ? t('{0}× IP aus der Quelle', fromSrc) : ''].filter(Boolean).join(' · '));
        onDone?.();
        if (!bad.length) { m.close(); return; }
        put(result, h('div', { class: 'mon-cred' }, h('div', { class: 'small strong' }, t('Nicht eingerichtet ({0})', bad.length)), h('ul', { class: 'small' }, bad.map(x => h('li', {}, `${x.name}: ${x.error}`)))));
        btn.textContent = t('Erneut versuchen');
      } catch (ex) { put(err, ex.message); }
      btn.disabled = false;
    } }, t('Einrichten'))]
  });
}

// Vorhandenen (Dienst-)Test mit dem Gerät verknüpfen – Tests auf eine Adresse des Geräts stehen oben
export function linkTestDialog(ctx, info, onDone) {
  const { h, api, API, openModal, toast, field, selectEl } = ctx;
  const sel = selectEl(info.candidates.map(c => [String(c.id), `${c.match ? '★ ' : ''}${c.name} · ${KIND_LABEL()[c.kind] || c.kind}${c.host ? ` · ${c.host}` : ''}`]), String(info.candidates[0]?.id ?? ''));
  const err = h('div', { class: 'kv-error' });
  const m = openModal({ title: t('Test verknüpfen: {0}', info.device.name), body: h('div', { class: 'dns-form' },
    h('p', {}, t('Der Test bleibt, wie er ist (Ziel, Probes, Grenzwerte), und zählt ab jetzt zum Gesundheitszustand des Geräts. ★ = misst eine Adresse des Geräts.')),
    field(t('Test'), sel), err),
  footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: async () => {
    try { await api('PUT', `${API}/probe-tests/${sel.value}`, { device_id: info.device.id }); m.close(); toast(t('Test verknüpft')); onDone?.(); } catch (e) { put(err, e.message); }
  } }, t('Verknüpfen'))] });
}
