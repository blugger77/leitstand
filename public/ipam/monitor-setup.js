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

// ---------- Messwerte eines Geräte-Tests (letztes Ergebnis je Probe) ----------
const nfmt = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '–' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
const bps = v => (v === null || v === undefined ? '–' : v >= 1e9 ? `${nfmt(v / 1e9, 2)} Gbit/s` : v >= 1e6 ? `${nfmt(v / 1e6, 1)} Mbit/s` : v >= 1e3 ? `${nfmt(v / 1e3, 0)} kbit/s` : `${nfmt(v, 0)} bit/s`);
const LV = { ok: 'ok', warn: 'warn', bad: 'crit', none: 'none' };
function testResults(ctx, x) {
  const { h, ago, icon } = ctx;
  if (!x.last?.length) return null;
  return h('div', { class: 'mon-res' }, x.last.map(l => h('div', { class: 'mon-res-p' },
    x.last.length > 1 || !l.online ? h('div', { class: 'small muted mon-res-h' }, icon('mdi-radar', '', 'xs'), h('span', {}, `${t('Probe {0}', l.probe)}${l.online ? '' : ` (${t('offline')})`} · ${ago(l.at)}`)) : null,
    l.error ? h('div', { class: 'small kv-error' }, l.error) : null,
    // Ping: Antwortzeit, Verlust, Jitter
    l.ping && !l.error ? h('div', { class: 'mon-vals' },
      [[t('Antwortzeit'), `${nfmt(l.ping.avg, 2)} ms`, l.ok ? 'ok' : 'crit'], [t('Verlust'), `${nfmt(l.ping.loss, 0)} %`, l.ping.loss > 0 ? 'warn' : 'ok'], [t('Jitter'), `${nfmt(l.ping.jitter, 2)} ms`, 'none'],
        [t('min / max'), `${nfmt(l.ping.min, 2)} / ${nfmt(l.ping.max, 2)} ms`, 'none'], [t('Pakete'), l.ping.sent !== null ? `${l.ping.recv}/${l.ping.sent}` : '–', 'none']]
        .map(([k, v, lv]) => h('div', { class: `mon-val lv-${lv}` }, h('div', { class: 'mon-val-k' }, k), h('div', { class: 'mon-val-v' }, v)))) : null,
    // SNMP/API: alle Werte mit Stufe und Dimension
    l.values.length ? h('div', { class: 'mon-vals' }, l.sysname ? h('div', { class: 'mon-val lv-none' }, h('div', { class: 'mon-val-k' }, t('Systemname')), h('div', { class: 'mon-val-v' }, l.sysname)) : null,
      l.values.map(v => h('div', { class: `mon-val lv-${LV[v.level] || 'none'}`, title: `${DIM_LABEL()[v.dim] || ''}${v.warn !== null || v.crit !== null ? ` · ${t('Grenzen')}: ${v.dir === 'below' ? '≤' : '≥'} ${v.warn ?? '–'} / ${v.crit ?? '–'}` : ''}` },
        h('div', { class: 'mon-val-k' }, t(v.label)), h('div', { class: 'mon-val-v' }, v.error ? t(v.error) : v.text !== null && v.text !== undefined ? String(v.text) : `${nfmt(v.value, 2)}${v.unit ? ` ${v.unit}` : ''}`)))) : null,
    // Interfaces (SNMP)
    l.interfaces.length ? h('details', { class: 'mon-ifs' }, h('summary', { class: 'small' }, t('Interfaces ({0}, {1} verbunden)', l.interfaces.length, l.interfaces.filter(i => i.oper === 'up').length),
      l.interfaces.some(i => i.oper !== 'up') ? h('span', { class: 'muted' }, ` · ${t('{0} ohne Link', l.interfaces.filter(i => i.oper !== 'up').length)}`) : null),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table mon-if-table' },
        h('thead', {}, h('tr', {}, ...[t('Interface'), t('Alias'), t('Link'), t('Geschwindigkeit')].map(c => h('th', {}, c)), ...[t('Eingehend'), t('Ausgehend'), t('Auslastung'), t('Fehler')].map(c => h('th', { class: 'num' }, c)))),
        h('tbody', {}, l.interfaces.map(i => h('tr', { class: i.oper !== 'up' ? 'muted-row' : '' },
          h('td', { class: 'mono small' }, i.name), h('td', { class: 'small' }, i.alias || ''),
          h('td', { class: 'small' }, h('span', { class: `ping-dot ${i.oper === 'up' ? 'ok' : 'unk'}` }), ` ${i.oper === 'up' ? t('verbunden') : t('kein Link')}`),
          h('td', { class: 'small' }, i.speed ? (i.speed >= 1000 ? `${nfmt(i.speed / 1000, 1)} Gbit/s` : `${i.speed} Mbit/s`) : '–'),
          h('td', { class: 'num small' }, bps(i.in_bps)), h('td', { class: 'num small' }, bps(i.out_bps)),
          h('td', { class: `num small${i.util >= 80 ? ' warn-text' : ''}` }, i.util === null ? '–' : `${nfmt(i.util, 1)} %`),
          h('td', { class: `num small${i.err ? ' warn-text' : ''}` }, i.err || i.disc ? `${i.err}${i.disc ? ` / ${i.disc}` : ''}` : '–'))))))) : null)));
}

// Geräte-Tests als Tabelle – Format wie Probes › Tests; ein Klick klappt den Verlauf auf (eingebettet aus der Probes-Oberfläche)
const openMon = new Set();
// Verläufe der Geräte-Tests sind beim Aufklappen eines Geräts zu – geöffnet werden sie per Klick (und bleiben es beim Aktualisieren)
const monOf = new Map(); // Gerät → Tests
const infoCache = new Map();
export function closeMonitors(deviceId) { for (const id of monOf.get(deviceId) || []) openMon.delete(id); }
const mainValueOf = l => {
  if (!l || l.error) return l?.error ? t('Fehler') : '–';
  if (l.ping) return `${nfmt(l.ping.avg, 2)} ms`;
  const vs = l.values.filter(v => !v.error);
  const v = vs.find(q => q.level === 'bad') || vs.find(q => q.level === 'warn') || vs[0];
  if (!v) return l.interfaces.length ? t('{0}/{1} Interfaces', l.interfaces.filter(i => i.oper === 'up').length, l.interfaces.length) : '–';
  return `${t(v.label)} ${v.text !== null && v.text !== undefined ? v.text : `${nfmt(v.value, 2)}${v.unit ? ` ${v.unit}` : ''}`}`;
};
function testTable(ctx, info, unlink) {
  const { h, ago, icon } = ctx;
  if (!info.linked.length) return null;
  const wrap = h('div', { class: 'ipam-table-wrap mon-ttable' });
  const draw = () => {
    const rows = info.linked.flatMap(x => {
      const worst = x.health.reduce((a, b) => (RANK[b.state] > RANK[a?.state] ? b : a), x.health[0] || null);
      const hl = worst || { state: x.enabled ? 'unknown' : 'maint', reason: { k: x.enabled ? 'noch kein Ergebnis' : 'pausiert', a: [] } };
      const l = (x.last || [])[0] || null;
      const open = openMon.has(x.id);
      const elsewhere = info.device.location_id && x.health.some(hh => hh.probe_location_id && hh.probe_location_id !== info.device.location_id);
      const tr = h('tr', { class: `row${open ? ' picked' : ''}`, title: open ? t('Verlauf schließen') : t('Verlauf öffnen'), onclick: () => { if (open) openMon.delete(x.id); else openMon.add(x.id); draw(); } },
        h('td', { class: 'pick' }, healthDot(h, hl, ago)),
        h('td', {}, h('div', { class: 'probe-tname' }, h('span', { class: `probe-caret${open ? ' open' : ''}` }, open ? '▾' : '▸'), h('span', { class: 'probe-tname-t' }, x.name))),
        h('td', { class: 'nowrap small' }, KIND_LABEL()[x.kind] || x.kind),
        h('td', { class: 'mono small' }, x.host || '–'),
        h('td', { class: 'num mono small' }, mainValueOf(l)),
        h('td', { class: 'small' }, h('div', {}, reasonText(hl.reason, ago)), elsewhere ? h('div', { class: 'warn-text' }, t('Probe steht an einem anderen Standort')) : null),
        h('td', { class: 'small nowrap' }, (x.last || []).map(q => q.probe).join(', ') || '–'),
        h('td', { class: 'num muted small nowrap' }, l ? ago(l.at) : '–'),
        h('td', { class: 'nowrap', onclick: e => e.stopPropagation() }, info.can_write ? h('button', { class: 'link-btn small', title: t('Der Test läuft danach als eigenständiger Dienst-Test weiter'), onclick: unlink(x) }, t('Lösen')) : null));
      if (!open) return [tr];
      // je Probe, die den Test misst, dieselbe Ansicht wie unter Probes
      const probesOf = (x.last || []).length ? x.last : [];
      const body = h('td', { colspan: 9 }, probesOf.length ? probesOf.map(q => {
        const box = h('div', { class: 'mon-embed' });
        ctx.probesUI().then(ui => ui.embedTest(box, q.probe_id, x.id)).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
        return h('div', {}, probesOf.length > 1 ? h('div', { class: 'small muted mon-res-h' }, icon('mdi-radar', '', 'xs'), h('span', {}, t('Probe {0}', q.probe))) : null, box);
      }) : h('div', { class: 'muted small' }, t('Noch kein Ergebnis – die Probe misst beim nächsten Durchlauf.')),
      h('div', { class: 'probe-detail-foot' }, h('button', { class: 'link-btn small', onclick: e => { e.stopPropagation(); openMon.delete(x.id); draw(); } }, t('▴ {0} schließen', x.name))));
      return [tr, h('tr', { class: 'probe-detail-row' }, body)];
    });
    put(wrap, h('table', { class: 'ipam-table probe-tests' },
      h('thead', {}, h('tr', {}, h('th', { class: 'pick' }), ...[t('Test'), t('Art'), t('Ziel')].map(c => h('th', {}, c)), h('th', { class: 'num' }, t('Wert')), h('th', {}, t('Zustand')), h('th', {}, t('Probe')), h('th', { class: 'num' }, t('Stand')), h('th', {}))),
      h('tbody', {}, rows)));
  };
  draw();
  return wrap;
}

// ---------- Überwachung eines CMDB-Geräts ----------
// Liefert einen Abschnitt mit den verknüpften Tests und den Knöpfen „Überwachung einrichten …“ / „Vorhandenen Test verknüpfen …“.
export function monitorSection(ctx, deviceId, onChange) {
  const { h, api, API, icon, toast, confirmDialog, ago } = ctx;
  // beim regelmäßigen Aktualisieren sofort mit dem letzten Stand zeichnen – kein „Lade …“-Blinken
  const cached = infoCache.get(deviceId);
  const box = h('div', { class: 'mon-sec' }, cached ? null : h('div', { class: 'muted small' }, t('Lade …')));
  const load = async () => {
    const c = infoCache.get(deviceId);
    let drawnFrom = null;
    if (c && !box.childElementCount) { render(c.info); drawnFrom = c.s; }
    let info;
    try { info = await api('GET', `${API}/probe-device-tests/${deviceId}`); } catch (err) { put(box, h('div', { class: 'kv-error' }, err.message)); return; }
    const sj = JSON.stringify(info);
    infoCache.set(deviceId, { info, s: sj });
    monOf.set(deviceId, (info.linked || []).map(x => x.id));
    if (drawnFrom !== sj) render(info);
  };
  const render = info => {
    const probeAt = info.probes.filter(p => info.device.location_id && p.location_id === info.device.location_id);
    const unlink = x => async e => {
      e?.stopPropagation();
      if (!await confirmDialog({ title: t('Verknüpfung lösen'), message: t('„{0}“ vom Gerät lösen? Der Test läuft als eigenständiger Dienst-Test weiter. (Rückgängig möglich)', x.name), confirmText: t('Lösen') })) return;
      try { await api('PUT', `${API}/probe-tests/${x.id}`, { device_id: null }); toast(t('Verknüpfung gelöst')); load(); onChange?.(); } catch (err) { toast(err.message, 'error'); }
    };
    // Mit Probes-Oberfläche (Monitoring › Geräte): Tabelle wie unter Probes, aufklappbar mit Verlauf/Kennzahlen/Werten wie dort
    const table = ctx.probesUI ? testTable(ctx, info, unlink) : null;
    const rows = table ? [] : info.linked.map(x => {
      const worst = x.health.reduce((a, b) => (RANK[b.state] > RANK[a?.state] ? b : a), x.health[0] || null);
      const elsewhere = info.device.location_id && x.health.some(hh => hh.probe_location_id && hh.probe_location_id !== info.device.location_id);
      return h('div', { class: 'mon-test' }, healthDot(h, worst || { state: x.enabled ? 'unknown' : 'maint', reason: { k: x.enabled ? 'noch kein Ergebnis' : 'pausiert', a: [] } }, ago),
        h('span', {}, h('strong', {}, x.name), h('span', { class: 'muted small' }, ` · ${KIND_LABEL()[x.kind] || x.kind}${x.host ? ` · ${x.host}` : ''}${x.enabled ? '' : ` · ${t('pausiert')}`}`),
          worst ? h('div', { class: 'muted small' }, reasonText(worst.reason, ago), worst.probe && !reasonText(worst.reason).includes(worst.probe) ? ` · ${t('Probe {0}', worst.probe)}` : '') : null,
          elsewhere ? h('div', { class: 'small warn-text' }, t('Gerät steht an einem anderen Standort als die messende Probe – Messung umziehen? (Probes › Test bearbeiten › Ziel)')) : null,
          testResults(ctx, x)),
        h('span', { class: 'tb-space' }),
        info.can_write ? h('button', { class: 'link-btn small', title: t('Der Test läuft danach als eigenständiger Dienst-Test weiter'), onclick: async () => {
          if (!await confirmDialog({ title: t('Verknüpfung lösen'), message: t('„{0}“ vom Gerät lösen? Der Test läuft als eigenständiger Dienst-Test weiter. (Rückgängig möglich)', x.name), confirmText: t('Lösen') })) return;
          try { await api('PUT', `${API}/probe-tests/${x.id}`, { device_id: null }); toast(t('Verknüpfung gelöst')); load(); onChange?.(); } catch (err) { toast(err.message, 'error'); }
        } }, t('Lösen')) : null);
    });
    // Gerät ohne Adresse in der CMDB, Tests messen aber eine: anbieten, sie zuzuordnen
    const testHost = !info.device.ips.length ? info.linked.map(x => x.host).find(Boolean) : '';
    const attachBox = testHost && info.can_write ? h('div', { class: 'mon-attach small' }, ctx.icon('mdi-information-outline', '', 'xs'),
      h('span', {}, t('Die Tests messen {0}, in der CMDB hat das Gerät aber keine Adresse.', testHost)),
      h('button', { class: 'link-btn small', onclick: async () => {
        try {
          let r = await api('POST', `${API}/devices/${info.device.id}/attach-address`, { address: testHost });
          // Adresse heißt im IPAM anders (oder fremde MAC): nur nach Bestätigung
          if (r.conflict && await confirmDialog({ title: t('IP dem Gerät zuordnen'), danger: true, confirmText: t('Trotzdem zuordnen'),
            message: t('{0} steht im IPAM als „{1}“{2}. Trotzdem „{3}“ zuordnen? Die Adresse heißt danach „{3}“, ihre MAC kommt ans Gerät. (Rückgängig möglich)', testHost, r.hostname || '–', r.mac ? ` (MAC ${r.mac})` : '', info.device.name) })) {
            r = await api('POST', `${API}/devices/${info.device.id}/attach-address`, { address: testHost, force: true });
          } else if (r.conflict) return;
          toast(r.ok ? t('{0} dem Gerät zugeordnet', testHost) : t('Nicht zugeordnet: {0}', t(r.reason || 'Fehler')), r.ok ? undefined : 'error');
          load(); onChange?.();
        } catch (err) { toast(err.message, 'error'); }
      } }, t('IP dem Gerät zuordnen'))) : null;
    put(box,
      attachBox,
      table || (rows.length ? h('div', { class: 'mon-tests' }, rows) : null) || h('div', { class: 'muted small' }, t('Noch keine Geräte-Tests. Ohne Test und ohne Quelle (UniFi, Proxmox) ist das Gerät „nicht überwacht“.')),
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
// Geräteprofil vorschlagen: zuerst nach Name/Hersteller/Modell (z. B. Synology → NAS Synology), dann nach Geräteart
const HINTS = [[/synology|\bds\d{3,4}|\brs\d{3,4}|\bnas/i, 'nas-synology'], [/opnsense/i, 'fw-opnsense'], [/palo ?alto|\bpa-\d/i, 'fw-paloalto'], [/cisco|catalyst|nexus/i, 'cisco'],
  [/proxmox|\bpve\b/i, 'proxmox-host', d => d.kind === 'server' && !/\b(lxc|vm|qemu)\b/i.test(d.model || '')], [/docker|portainer/i, 'docker'], [/shelly/i, 'reach']];
export function guessProfile(profiles, dev) {
  const txt = [dev.name, dev.vendor, dev.model].filter(Boolean).join(' ');
  const hit = HINTS.find(([re, key, ok]) => re.test(txt) && (!ok || ok(dev)) && profiles.some(p => p.key === key));
  if (hit) return hit[1];
  return profiles.find(p => p.kinds.includes(dev.kind))?.key || 'reach';
}
const FROM_LABEL = () => ({ cmdb: t('aus der CMDB'), ipam: t('aus dem IPAM – Hostname passt zum Gerät'), source: t('von der Quelle gemeldet'), dialog: t('eingetragen') });
// Option: gemessene Adresse dem Gerät in der CMDB zuordnen (nur wenn sie im IPAM steht; MAC der Adresse kommt mit)
function attachToggle(ctx, on) {
  const { h } = ctx;
  const cb = h('input', { type: 'checkbox', checked: on });
  return { on: () => cb.checked, el: h('label', { class: 'check-row' }, cb, h('span', {}, t('Adresse dem Gerät in der CMDB zuordnen'),
    h('div', { class: 'muted small' }, t('dann zeigen CMDB und Monitoring IP und MAC. Fehlt die Adresse im IPAM, wird sie im passenden Netz angelegt. Heißt sie im IPAM anders (z. B. ein Handy), wird sie nicht angefasst – das bestätigt man dann im Abschnitt „Überwachung“.'))) ) };
}
const attachText = a => (!a ? '' : a.ok ? (a.already ? '' : t('{0} dem Gerät zugeordnet', a.address)) : a.conflict ? t('{0} nicht zugeordnet – heißt im IPAM „{1}“ (im Abschnitt „Überwachung“ bestätigen)', a.address, a.hostname || '–') : t('IP nicht zugeordnet: {0}', t(a.reason)));
const planOf = p => p.tests.map(x => ({ ping: t('Ping – Erreichbarkeit'), snmp: t('SNMP – Ressourcen (CPU, RAM), Schnittstellen, Routing-Tabelle'), api: t('API – Funktion und Ressourcen') }[x.split(':')[0]]));

// „Überwachung einrichten“: Geräteprofil wählen → Tests auf der Probe am Standort anlegen, schon mit dem Gerät verknüpft
export async function setupDialog(ctx, info, onDone) {
  const { h, api, API, openModal, toast, field, input, selectEl } = ctx;
  let profiles;
  try { profiles = await api('GET', `${API}/probe-device-profiles`); } catch (err) { toast(err.message, 'error'); return; }
  const dev = info.device;
  const fits = profiles.filter(p => !p.kinds.length || p.kinds.includes(dev.kind));
  const prof = selectEl([...fits, ...profiles.filter(p => !fits.includes(p))].map(p => [p.key, t(p.name)]), guessProfile(profiles, dev));
  const host = input(dev.host || dev.ips[0] || '', { class: 'mono', placeholder: t('IP oder Name des Geräts') });
  const hostHint = dev.host ? FROM_LABEL()[dev.host_from] || '' : t('keine Adresse bekannt – bitte eintragen');
  const atLoc = info.probes.filter(p => dev.location_id && p.location_id === dev.location_id);
  const probe = selectEl([...(atLoc.length ? [['', t('Probes am Standort ({0})', atLoc.map(p => p.name).join(', '))]] : []), ...info.probes.map(p => [String(p.id), `${p.name}${p.online ? '' : ` (${t('offline')})`}`])], atLoc.length ? '' : String(info.probes[0]?.id ?? ''));
  const cred = credForm(ctx);
  const attach = attachToggle(ctx, !dev.ips.length);
  const list = h('ul', { class: 'small mon-plan' });
  const sync = () => { const p = profiles.find(x => x.key === prof.value); cred.sync(p); put(list, planOf(p).map(x => h('li', {}, x))); };
  prof.addEventListener('change', sync);
  sync();
  const err = h('div', { class: 'kv-error' });
  const m = openModal({ title: t('Überwachung einrichten: {0}', dev.name), wide: true, body: h('div', { class: 'dns-form' },
    h('div', { class: 'dns-help' }, ctx.icon('mdi-information-outline', '', 'sm'), h('div', {},
      h('p', {}, t('Ein Geräteprofil bündelt die Tests, die zu einer Geräteart gehören. Die Tests laufen auf der Probe am Standort des Geräts – also dort, wo das Gerät erreichbar ist – und sind gleich mit dem Gerät verknüpft. Sie erscheinen unter Probes › Tests › Geräte und lassen sich dort wie jeder Test anpassen.')))),
    h('div', { class: 'ipam-two' }, field(t('Geräteprofil'), prof), field(t('Adresse'), host, hostHint)),
    attach.el,
    field(t('Messpunkt (Probe)'), probe, atLoc.length ? t('Standard: alle Probes am Standort des Geräts') : t('am Standort des Geräts gibt es keine Probe – bitte eine wählen')),
    h('div', { class: 'small strong' }, t('Wird angelegt:')), list, cred.snmpBox, cred.apiBox, err),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: async () => {
      const body = { device_id: dev.id, profile: prof.value, host: host.value.trim(), probes: probe.value ? [Number(probe.value)] : [], attach: attach.on(), ...cred.values() };
      try {
        const r = await api('POST', `${API}/probe-device-setup`, body);
        m.close();
        toast([r.skipped ? t('{0} Tests angelegt, {1} gab es schon', r.tests.length, r.skipped) : t('{0} Tests angelegt', r.tests.length), attachText(r.attached)].filter(Boolean).join(' · '));
        onDone?.();
      } catch (e) { put(err, e.message); }
    } }, t('Einrichten'))]
  });
}

// Mehrere CMDB-Geräte auf einmal: gleiches Geräteprofil, Adresse je Gerät aus der CMDB, Probe je Standort
// opts.submit: eigener Aufruf (Monitoring › Geräte: erst in die CMDB übernehmen, gemeldete IP als Rückfall); opts.note: Zusatzhinweis
export async function bulkSetupDialog(ctx, devs, onDone, opts = {}) {
  const { h, api, API, openModal, toast, field, input, selectEl } = ctx;
  let profiles, probeList, known;
  try {
    [profiles, probeList, known] = await Promise.all([api('GET', `${API}/probe-device-profiles`), api('GET', `${API}/probe-choices`),
      devs.some(d => d.id) ? api('POST', `${API}/probe-device-hosts`, { device_ids: devs.filter(d => d.id).map(d => d.id) }) : []]);
  } catch (err) { toast(err.message, 'error'); return; }
  const info = { probes: probeList };
  // Adresse je Gerät: vorbelegt aus CMDB, IPAM (Hostname passt) oder der Quelle – hier änderbar bzw. einzutragen
  const rows = devs.map(d => {
    const k = d.id ? known.find(x => x.id === d.id) : null;
    const from = k?.host ? k.from : d.ip ? 'source' : '';
    const val = k?.host || d.ip || '';
    const inp = input(val, { class: 'mono', placeholder: t('IP oder Name – fehlt') });
    const hint = h('span', { class: 'muted small' }, from ? FROM_LABEL()[from] : t('keine Adresse bekannt'));
    inp.addEventListener('input', () => { hint.textContent = inp.value.trim() === val ? (from ? FROM_LABEL()[from] : t('keine Adresse bekannt')) : FROM_LABEL().dialog; inp.classList.toggle('mon-miss', !inp.value.trim()); });
    inp.classList.toggle('mon-miss', !val);
    return { d, inp, hint, from: () => (inp.value.trim() === val ? from : 'dialog') };
  });
  const hostTable = h('div', { class: 'ipam-table-wrap mon-hosts' }, h('table', { class: 'ipam-table' },
    h('thead', {}, h('tr', {}, h('th', {}, t('Gerät')), h('th', {}, t('Adresse für die Tests')), h('th', {}))),
    h('tbody', {}, rows.map(r => h('tr', {}, h('td', {}, r.d.name), h('td', {}, r.inp), h('td', {}, r.hint))))));
  const kinds = new Set(devs.map(d => d.kind));
  const fits = profiles.filter(p => !p.kinds.length || [...kinds].every(k => p.kinds.includes(k)));
  const guesses = [...new Set(devs.map(d => guessProfile(profiles, d)))];
  const prof = selectEl([...fits, ...profiles.filter(p => !fits.includes(p))].map(p => [p.key, t(p.name)]), guesses.length === 1 ? guesses[0] : 'reach');
  const probe = selectEl([['', t('je Gerät: Probes an seinem Standort')], ...info.probes.map(p => [String(p.id), `${p.name}${p.online ? '' : ` (${t('offline')})`}`])], '');
  const cred = credForm(ctx);
  const attach = attachToggle(ctx, true);
  const list = h('ul', { class: 'small mon-plan' });
  const sync = () => { const p = profiles.find(x => x.key === prof.value); cred.sync(p); put(list, planOf(p).map(x => h('li', {}, x))); };
  prof.addEventListener('change', sync);
  sync();
  const result = h('div', {});
  const err = h('div', { class: 'kv-error' });
  const m = openModal({ title: t('Überwachung einrichten: {0} Geräte', devs.length), wide: true, body: h('div', { class: 'dns-form' },
    h('p', { class: 'muted small' }, t('Jedes Gerät bekommt die Tests des Geräteprofils – auf der Probe an seinem Standort, mit der Adresse aus der Liste. Die Adresse ist vorbelegt (CMDB, IPAM oder Quelle) und lässt sich ändern; fehlt sie, bitte eintragen. Geräte ohne Adresse oder ohne Probe werden übersprungen und genannt, schon vorhandene gleichartige Tests nicht doppelt angelegt.')),
    opts.note ? h('p', { class: 'muted small' }, opts.note) : null,
    h('div', { class: 'ipam-two' }, field(t('Geräteprofil'), prof), field(t('Messpunkt (Probe)'), probe)),
    hostTable,
    attach.el,
    h('div', { class: 'small strong' }, t('Je Gerät wird angelegt:')), list, cred.snmpBox, cred.apiBox, result, err),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const hosts = {};
        const hostFrom = {};
        const byItem = {};
        for (const r of rows) {
          const v = r.inp.value.trim();
          if (!v) continue;
          if (r.d.id) { hosts[r.d.id] = v; hostFrom[r.d.id] = r.from(); }
          if (r.d.key) byItem[r.d.key] = { host: v, from: r.from() };
        }
        const body = { profile: prof.value, probes: probe.value ? [Number(probe.value)] : [], hosts, host_from: hostFrom, hosts_by_item: byItem, attach: attach.on(), ...cred.values() };
        const r = opts.submit ? await opts.submit(body) : await api('POST', `${API}/probe-device-setup-bulk`, { device_ids: devs.map(d => d.id), ...body });
        const made = r.results.reduce((a, x) => a + (x.tests || 0), 0);
        const bad = r.results.filter(x => x.error);
        const adopted = r.results.filter(x => x.adopted).length;
        const fromSrc = r.results.filter(x => x.tests && x.host_from === 'source').length;
        const already = r.results.filter(x => x.already).length;
        const att = r.results.filter(x => x.attached?.ok && !x.attached.already).length;
        const notAtt = r.results.filter(x => x.attached && !x.attached.ok);
        toast([t('{0} Tests für {1} Geräte angelegt', made, r.results.filter(x => x.tests).length), adopted ? t('{0} in die CMDB übernommen', adopted) : '', fromSrc ? t('{0}× IP aus der Quelle', fromSrc) : '', already ? t('{0} hatten die Tests schon', already) : '', att ? t('{0} IPs den Geräten zugeordnet', att) : '', notAtt.length ? t('{0} IPs nicht zugeordnet ({1})', notAtt.length, [...new Set(notAtt.map(x => t(x.attached.reason)))].join(', ')) : ''].filter(Boolean).join(' · '));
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
