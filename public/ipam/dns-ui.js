import { t, locale, lang } from './i18n.js';
import { createTimeRange } from './timerange.js';
import { createSideSplit } from './sidesplit.js';
import { ensureBarFade } from './barfade.js';
import { RECORD_TYPES, ttlText, parseTtl, checkData } from './dnsname.js';
import { blocks as mdBlocks, chapters as mdChapters } from './help.js';
import { tipNodes } from './chart-tip.js';
import { zf, zAbbr, zOff, zp, toLocal, fromLocal } from './tz.js';

// DNS im Netzplan: Einrichtung (Schritt für Schritt), Übersicht, Prüfung, Abgleich, Zonen mit Einträgen,
// Server (Status, Einstellungen, Statistik, Sicherung, Verbindung) und Übernahme bestehender Zonendateien.
// Der Netzplan ist führend; übertragen wird auf den Primary (ns1), der Secondary (ns2) folgt automatisch.

const SECTION_KEY = 'leitstand.ipam.dns';
const SRV_TAB_KEY = 'leitstand.ipam.dns.srvtab';
const INSTALL_KEY = 'leitstand.ipam.dns.install';
const INSTALL_DEF = {
  ns1: { ctid: '', hostname: 'ns1', ip: '192.168.5.53/24' }, ns2: { ctid: '', hostname: 'ns2', ip: '192.168.5.54/24' },
  gw: '192.168.5.1', bridge: 'vmbr0', vlan: '5', storage: 'local-lvm', debian: '13', forwarders: '192.168.11.91', allowed: '', port: '9053',
  cores: '1', memory: '1024', disk: '4', sameHost: true, register: true
};
const shq = v => `'${String(v).replace(/'/g, "'\\''")}'`;
const S = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, v);
  kids.flat().forEach(k => { if (k !== null && k !== undefined) n.append(k); });
  return n;
};
// Inhalt ersetzen, leere Teile (null/false) auslassen
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
// anhängen ohne leere Teile (natives append schreibt sonst „null“ als Text)
const add = (el, ...kids) => el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const numText = n => Number(n || 0).toLocaleString(locale());
const sizeText = b => (b > 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const hostOf = url => { try { return new URL(url).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };
const issueText = i => t(i.msg, ...(i.args || []));
const LEVELS = () => ({ error: t('Fehler'), warn: t('Warnung'), info: t('Hinweis') });
const TYPE_HELP = () => ({
  A: t('IPv4-Adresse, z. B. 192.168.1.10'),
  AAAA: t('IPv6-Adresse, z. B. 2001:db8::10'),
  CNAME: t('anderer Name (Alias), z. B. docker1.my.home. – ein CNAME muss allein stehen'),
  MX: t('Priorität und Mailserver, z. B. 10 mail.my.home.'),
  TXT: t('Text, z. B. v=spf1 mx -all (Anführungszeichen setzt der Netzplan)'),
  SRV: t('Priorität Gewicht Port Ziel, z. B. 10 5 5060 sip.my.home.'),
  CAA: t('wer Zertifikate ausstellen darf, z. B. 0 issue "letsencrypt.org"'),
  NS: t('Nameserver einer Unterzone (Delegation), z. B. ns1.anderer.de.'),
  PTR: t('Name zu einer IP (Reverse) – entsteht normalerweise automatisch aus der Adresse'),
  NAPTR: t('Regel für SIP/ENUM'), SSHFP: t('SSH-Fingerabdruck'), TLSA: t('DANE-Zertifikat'), DS: t('DNSSEC-Delegation'), HTTPS: t('HTTPS-Dienstangabe'), SVCB: t('Dienstangabe')
});

export function createDnsUI(ctx) {
  ensureBarFade();
  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, API, footer, field, input, selectEl, when, ago } = ctx;
  const model = () => ctx.model();
  let data = { servers: [], zones: [], records: [], agentLatest: null, open: 0 };
  let section = (() => { try { return localStorage.getItem(SECTION_KEY) || ''; } catch { return ''; } })();
  let srvTab = (() => { try { return localStorage.getItem(SRV_TAB_KEY) || 'status'; } catch { return 'status'; } })();
  let prim = null;          // gewählter Primary
  let container = null;
  let planCache = null;     // { id, p }
  let diffCache = null;     // { id, zone, d }
  let busyWith = '';        // „Import“ u. ä.: nicht automatisch neu zeichnen
  let zoneFilter = { q: '', type: '', state: '' };
  let checkFilter = 'all';
  let importState = null;

  // Rechte: Server/Einrichtung/Filter = Infrastruktur (global); Zonen und ihre Einträge gehören einem Mandanten oder sind global
  const acc = () => model()?.access;
  // vom Server: global – oder der Mandant besitzt alle DNS-Server (z. B. Heimnetz als autarker Mandant)
  const canWrite = () => { if (data?.perm) return data.perm.write; const a = acc(); return !a || a.superuser || a.global === 'rw'; };
  const infra = () => { if (data?.perm) return data.perm.infra; const a = acc(); return !a || a.superuser || !!a.global; };
  const canZone = z => {
    const a = acc();
    if (!a || a.superuser) return true;
    if (!z) return false;
    return z.tenant_id ? ['rw', 'admin'].includes(a.tenants?.[z.tenant_id]) : a.global === 'rw';
  };
  const zoneByName = n => data.zones.find(x => x.name === n && x.server_id === current()?.id) || data.zones.find(x => x.name === n);
  const canZoneName = n => canZone(zoneByName(n));
  const tenantList = () => model()?.tenants || [];
  // offene Abweichungen eines Primaries in den Zonen, die zur Mandantenauswahl oben passen
  const openShown = p => Object.entries(p?.openZones || {}).filter(([z]) => { const zz = zoneByName(z); return zz && (!ctx.visibleTenant || ctx.visibleTenant(zz.tenant_id ?? null)); }).reduce((n, [, c]) => n + c, 0);
  const tenantName = id => (id ? tenantList().find(x => x.id === id)?.name || `#${id}` : t('global'));
  const setSection = s => { section = s; diffCache = null; try { localStorage.setItem(SECTION_KEY, s); } catch { /* egal */ } paint(); };
  const primaries = () => data.servers.filter(s => s.role === 'primary');
  const current = () => primaries().find(s => s.id === prim) || primaries()[0] || null;
  // Serverpaar: ein Primary mit seinen Secondaries
  const pairLabel = p => [p.name, ...secondariesOf(p).map(s => s.name)].join(' · ');
  const secondariesOf = p => data.servers.filter(s => s.role === 'secondary' && s.primary_id === p?.id);
  // folgt der Mandantenauswahl oben im Netzplan
  const zonesOf = p => data.zones.filter(z => z.server_id === p?.id && (!ctx.visibleTenant || ctx.visibleTenant(z.tenant_id ?? null)));
  const modal = (title, body, okLabel, onOk, opts = {}) => {
    const m = openModal({ title, body, wide: opts.wide });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, okLabel, () => onOk(m), opts.extra || [])));
    return m;
  };
  const run = async (fn, okMsg, after) => {
    try {
      const r = await fn();
      if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      if (after) await after(r);
      return r;
    } catch (err) { toast(err.message, 'error'); return null; }
  };
  // Knopf, der während der Anfrage gesperrt ist und „…“ zeigt
  const busyBtn = (label, fn, cls = 'btn small-btn') => {
    const b = h('button', { class: cls }, label);
    b.addEventListener('click', async e => {
      e.stopPropagation();
      if (b.disabled) return;
      b.disabled = true;
      const old = b.textContent;
      b.textContent = `${old} …`;
      try { await fn(); } finally { if (b.isConnected) { b.disabled = false; b.textContent = old; } }
    });
    return b;
  };
  const helpBox = (...kids) => h('div', { class: 'dns-help' }, icon('mdi-information-outline', '', 'sm'), h('div', {}, ...kids));
  const code = text => {
    const pre = h('pre', { class: 'dns-code' }, text);
    const copy = h('button', { class: 'icon-btn dns-copy', title: t('Kopieren'), onclick: async () => { try { await navigator.clipboard.writeText(text); toast(t('Kopiert')); } catch { toast(t('Kopieren nicht möglich'), 'error'); } } }, svgIcon('copy'));
    return h('div', { class: 'dns-code-wrap' }, pre, copy);
  };
  const textList = v => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map(s => String(s).trim()).filter(Boolean);

  async function load() {
    data = await api('GET', `${API}/dns`);
    if (!primaries().some(s => s.id === prim)) prim = primaries()[0]?.id ?? null;
  }
  async function plan(force = false) {
    const p = current();
    if (!p) return null;
    if (!force && planCache?.id === p.id) return planCache.p;
    const r = await api('GET', `${API}/dns/servers/${p.id}/plan`);
    planCache = { id: p.id, p: r };
    return r;
  }
  const invalidate = () => { planCache = null; diffCache = null; };
  // Gewählter Mandant: Prüfungsergebnisse nur zu dessen Adressen/Zonen zeigen (Zugriffsrechte filtert der Server)
  const tenantFiltered = () => !!ctx.spaceVisible && (model()?.spaces || []).some(sp => !sp.is_template && !ctx.spaceVisible(sp.id));
  function visibleIssues(list) {
    if (!tenantFiltered()) return list;
    const zoneT = name => (ctx.visibleTenant ? ctx.visibleTenant(zoneByName(name)?.tenant_id ?? null) : true);
    return list.flatMap(i => {
      const refs = i.refs || [];
      if (refs.length) {
        const keep = refs.filter(r => r.space_id && ctx.spaceVisible(r.space_id));
        return keep.length ? [{ ...i, refs: keep }] : [];
      }
      if (i.fix?.zone) return zoneT(i.fix.zone) ? [i] : [];
      return !ctx.visibleTenant || ctx.visibleTenant(null) ? [i] : [];
    });
  }
  // Zähler für Seitenleiste/Übersicht: bei gewähltem Mandanten aus dem gefilterten Soll-Stand
  let countLoading = false;
  function issueTotals(p) {
    if (!tenantFiltered()) return p?.issues || {};
    if (planCache?.id === p?.id) {
      const l = visibleIssues(planCache.p.issues);
      return { error: l.filter(i => i.level === 'error').length, warn: l.filter(i => i.level === 'warn').length, info: l.filter(i => i.level === 'info').length };
    }
    if (p && !countLoading) { countLoading = true; plan().then(() => paint()).catch(() => {}).finally(() => { countLoading = false; }); }
    return {};
  }
  async function refresh() {
    try {
      await load();
      invalidate();
      paint();
    } catch (err) { toast(err.message, 'error'); }
  }
  const after = async () => { invalidate(); await load(); ctx.reload(); paint(); };

  // ---------- Bausteine ----------

  const dot = s => {
    const st = !s.status ? 'unknown' : s.error ? 'err' : s.status.running ? 'ok' : 'err';
    return h('span', { class: `dns-dot ${st}`, title: s.error ? t(s.error) : st === 'ok' ? t('BIND läuft') : st === 'err' ? t('BIND läuft nicht') : t('noch nicht abgefragt') });
  };
  const roleText = r => (r === 'primary' ? t('Primary') : r === 'secondary' ? t('Secondary') : r);
  const levelChip = l => h('span', { class: `dns-lvl ${l}` }, LEVELS()[l] || l);
  // Sprungziel eines Hinweises: Adresse im Netzplan, Zone, freier Eintrag
  function refLink(r) {
    if (!r) return null;
    if (r.kind === 'addr') return h('button', { class: 'link-btn mono', title: t('Adresse im Netzplan öffnen'), onclick: () => ctx.openAddress(r.id) }, r.label || r.address);
    if (r.kind === 'rec') return h('button', { class: 'link-btn mono', title: t('Eintrag öffnen'), onclick: () => { const z = data.zones.find(x => x.id === r.zone_id); if (z) setSection(`z:${z.id}`); } }, r.label);
    if (r.kind === 'deleg') return h('span', { class: 'mono small' }, r.label);
    return h('span', { class: 'mono small' }, r.label || '');
  }

  // ---------- Einrichtung (Schritt für Schritt) ----------

  function setupSteps() {
    const p = current();
    const secs = secondariesOf(p);
    const st = p?.settings || {};
    const hasDomain = model().spaces.some(sp => !sp.is_template && sp.dns_domain && sp.dns_domain !== '-');
    const zones = zonesOf(p).filter(z => z.present);
    return [
      { id: 'install', done: data.servers.length > 0, title: t('DNS-Server installieren (Proxmox)') },
      { id: 'primary', done: !!p, title: t('ns1 verbinden (Primary)') },
      { id: 'secondary', done: secs.length > 0, optional: true, title: t('ns2 verbinden (Secondary)') },
      { id: 'agent', done: data.servers.length > 0 && !data.servers.some(s => s.agentOld), title: t('Agent auf dem neuesten Stand') },
      { id: 'ns', done: !!(st.nameservers || []).length, title: t('Nameserver der Zonen festlegen') },
      { id: 'forward', done: !!(st.forwarders || []).length, optional: true, title: t('Weiterleitung ins Internet (Forwarder)') },
      { id: 'domains', done: hasDomain, title: t('Domains festlegen (Bereich, Netz, Adresse)') },
      { id: 'zones', done: zones.length > 0, title: t('Zonen anlegen') },
      { id: 'import', done: false, optional: true, title: t('Bestehende Zonendateien übernehmen') },
      { id: 'push', done: !!p && p.checkedAt && p.open === 0, title: t('Prüfen und übertragen') }
    ];
  }

  // Gleiche Namen bei mehreren Servern oder Agent meldet anderen Hostnamen
  function nameIssues() {
    const out = [];
    for (const sv of data.servers) {
      const dup = data.servers.some(o => o.id !== sv.id && o.name.toLowerCase() === sv.name.toLowerCase());
      const other = sv.hostname && sv.hostname.toLowerCase() !== sv.name.toLowerCase();
      if (dup || (other && data.servers.some(o => o.id !== sv.id && o.hostname?.toLowerCase() === sv.hostname.toLowerCase()))) out.push({ sv, dup, other });
    }
    return out;
  }
  function nameWarn(only) {
    const list = nameIssues().filter(x => !only || x.sv.id === only.id);
    if (!list.length) return null;
    const dupHost = data.servers.filter(o => o.hostname).map(o => o.hostname.toLowerCase());
    return h('div', { class: 'dhcp-msg warn' },
      h('div', {}, list.some(x => x.dup) ? t('Zwei Server tragen denselben Namen.') : t('Die Namen der Server passen nicht zu ihren Hostnamen.')),
      ...list.map(x => h('div', { class: 'small' }, t('{0} ({1}, {2}) meldet sich als „{3}“.', x.sv.name, roleText(x.sv.role), hostOf(x.sv.url), x.sv.hostname || '–'), ' ',
        canWrite() ? h('button', { class: 'link-btn', onclick: () => { srvTab = 'conn'; setSection(`srv:${x.sv.id}`); } }, t('Umbenennen')) : null)),
      dupHost.length !== new Set(dupHost).size ? h('div', { class: 'small muted' }, t('Beide Agents melden denselben Hostnamen – bei der Installation wurde vermutlich zweimal derselbe Name angegeben. Für die Funktion ist das egal (Zonen und Nameserver sind eigens eingestellt). Den Agent-Hostnamen korrigierst du im Container: python3 /opt/leitstand-dns/ns-agent.py cert --hostname ns1 – danach im Leitstand unter Verbindung den neuen Fingerabdruck übernehmen.')) : null);
  }

  function setupView() {
    const steps = setupSteps();
    const need = steps.filter(s => !s.optional);
    const done = need.filter(s => s.done).length;
    const firstOpen = steps.find(s => !s.done && !s.optional)?.id;
    const open = new Set([firstOpen]);
    const wrap = h('div', { class: 'ipam-detail dns-setup' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-format-list-checks', '', 'sm'), h('span', { class: 'dt-net' }, t('DNS einrichten')),
          h('span', { class: 'dt-name' }, t('{0} von {1} Schritten erledigt', done, need.length)))),
      helpBox(
        h('p', {}, t('Zwei eigene DNS-Server (BIND9 in je einem LXC-Container auf Proxmox), die der Netzplan vollständig verwaltet: ns1 ist der Primary – dorthin schreibt der Netzplan. ns2 ist der Secondary und übernimmt alles automatisch von ns1 (Zonen und Einträge).')),
        h('p', {}, t('Aus jeder Adresse mit Hostname entstehen automatisch A/AAAA- und PTR-Einträge, aus „weiteren Namen“ CNAMEs. MX, TXT, SRV, Wildcards u. ä. pflegst du je Zone als freie Einträge.'))),
      nameWarn(),
      h('div', { class: 'dns-steps' }, steps.map((s, i) => stepCard(s, i + 1, open.has(s.id)))));
    return wrap;
  }

  function stepCard(s, n, open) {
    const body = h('div', { class: 'dns-step-body' });
    const card = h('details', { class: `dns-step${s.done ? ' done' : ''}${s.optional ? ' optional' : ''}`, open },
      h('summary', {},
        h('span', { class: 'dns-step-num' }, s.done ? '✓' : String(n)),
        h('span', { class: 'dns-step-title' }, s.title),
        h('span', { class: `chip tiny${s.done ? ' ok' : ''}` }, s.done ? t('erledigt') : s.optional ? t('optional') : t('offen'))),
      body);
    const fill = () => { if (!body.childElementCount) body.append(...stepBody(s.id).filter(Boolean)); };
    if (open) fill();
    card.addEventListener('toggle', () => { if (card.open) fill(); });
    return card;
  }

  function stepBody(id) {
    const p = current();
    const dl = f => h('a', { class: 'btn small-btn', href: `${API}/dns/deploy/${f}`, download: f }, f);
    switch (id) {
      case 'install': return [
        h('p', {}, t('Das Installationsskript legt auf Proxmox je einen Debian-Container an, installiert BIND9 und den Leitstand DNS-Agenten und erzeugt Schlüssel, Token und Zertifikat. Zwei Wege:')),
        h('div', { class: 'section-title' }, t('Weg A: direkt aus dem Leitstand (empfohlen)')),
        installForm(),
        h('details', { class: 'dns-wayb' }, h('summary', {}, t('Weg B: manuell – Dateien herunterladen und auf den Proxmox-Host kopieren')),
          h('p', {}, t('Die Dateien in einen Ordner auf den Proxmox-Host kopieren (z. B. mit WinSCP oder scp) und dort das Installationsskript starten. Es fragt alle Werte ab; Enter übernimmt den Vorschlag.')),
          h('div', { class: 'dns-dl' }, dl('ns-install.sh'), dl('ns-setup.sh'), dl('ns-agent.py'), dl('ns-update.sh')),
          code('ssh root@proxmox mkdir -p /root/leitstand-dns\nscp ns-install.sh ns-setup.sh ns-agent.py ns-update.sh root@proxmox:/root/leitstand-dns/'),
          h('div', { class: 'small' }, t('ns1 (Primary)')), code('cd /root/leitstand-dns\nbash ns-install.sh --role primary'),
          h('div', { class: 'small' }, t('ns2 (Secondary) – liegt ns1 auf demselben Host, holt das Skript den Schlüssel „ns-xfer“ selbst')), code('bash ns-install.sh --role secondary'),
          h('p', { class: 'muted small' }, t('Am Ende zeigt das Skript Agent-URL, Token und Fingerabdruck – damit in den nächsten Schritten ns1 und ns2 verbinden.'))),
        h('p', { class: 'muted small' }, t('Alles Schritt für Schritt, auch Token verloren, neues Zertifikat, Neuinstallation und Fehlersuche:'), ' ',
          h('button', { class: 'link-btn', onclick: () => setSection('guide') }, t('Anleitung öffnen')))
      ];
      case 'primary': return p ? [h('p', {}, t('{0} ist verbunden ({1}).', p.name, p.url)), h('button', { class: 'btn small-btn', onclick: () => setSection(`srv:${p.id}`) }, t('Server öffnen'))] : [connectForm('primary')];
      case 'secondary': {
        const secs = secondariesOf(p);
        if (secs.length) return [h('p', {}, t('Verbunden: {0}. ns2 übernimmt Zonen und Einträge automatisch von {1}.', secs.map(s => s.name).join(', '), p?.name || 'ns1'))];
        return [h('p', {}, t('Ohne zweiten Server funktioniert DNS auch – mit ns2 bleibt die Namensauflösung erhalten, wenn ns1 neu startet oder ausfällt. Verbinden, damit der Leitstand den Gleichstand der Zonen anzeigt.')), connectForm('secondary')];
      }
      case 'agent': {
        const old = data.servers.filter(s => s.agentOld);
        if (!data.servers.length) return [h('p', { class: 'muted' }, t('Zuerst einen Server verbinden.'))];
        const autoBox = h('input', { type: 'checkbox', checked: data.agentAuto !== false, disabled: !canWrite() });
        autoBox.addEventListener('change', () => run(() => api('PUT', `${API}/dns/agent-auto`, { auto: autoBox.checked }), autoBox.checked ? t('Agents werden automatisch aktualisiert') : t('Automatisches Update aus'), after));
        const auto = h('label', { class: 'check-row' }, autoBox, h('span', {}, t('Agents automatisch aktualisieren'),
          h('div', { class: 'muted small' }, t('Nach einem Leitstand-Update spielt der Leitstand den neuen Agenten selbst ein (erst ns2, dann ns1; BIND läuft weiter). Läuft die neue Version nicht an, kehrt der Agent von selbst zur vorherigen zurück (ab Agent 1.6).'))));
        const autoErr = data.servers.filter(s => s.autoUpdate && !s.autoUpdate.ok).map(s => h('div', { class: 'dhcp-msg warn' }, t('{0}: automatisches Update auf {1} fehlgeschlagen – {2}', s.name, s.autoUpdate.to, s.autoUpdate.error)));
        const running = data.servers.filter(s => s.updating).map(s => h('div', { class: 'dhcp-msg' }, h('span', { class: 'probe-spin' }), ' ', t('{0}: Agent wird aktualisiert …', s.name)));
        if (!old.length) return [h('p', {}, t('Alle Agenten haben Version {0}.', data.agentLatest || '?')), auto, ...autoErr];
        const oldest = old.some(s => s.agent.startsWith('1.0'));
        const upd = h('div', {});
        return [
          h('p', {}, t('Der Leitstand bringt Agent {0} mit. Ab Version 1.1 aktualisiert sich der Agent auf Knopfdruck; bei 1.0 einmalig auf dem Proxmox-Host:', data.agentLatest)),
          oldest ? h('div', { class: 'dns-row' }, busyBtn(t('Befehl für die Proxmox-Shell erzeugen'), async () => {
            try {
              const r = await api('POST', `${API}/dns/install-link`);
              put(upd, h('p', { class: 'small' }, t('In der Proxmox-Weboberfläche › Knoten › Shell einfügen. Findet alle Container mit Leitstand DNS-Agent, lädt den neuen Agenten vom Leitstand (SHA-256 geprüft) und startet ihn neu – BIND läuft weiter. Link gilt eine Stunde.')),
                code(`bash <(curl -fsSLk ${shq(`${location.origin}/dns-install/${r.code}/get.sh`)}) --update`));
            } catch (err) { toast(err.message, 'error'); }
          }, 'btn small-btn primary')) : null,
          upd,
          ...running, ...autoErr,
          h('div', { class: 'dns-row' }, old.filter(s => !s.agent.startsWith('1.0') && !s.updating).map(s => updBtn(s, t('{0} aktualisieren ({1} → {2})', s.name, s.agent, data.agentLatest), r => t('{0}: Agent {1} → {2}', s.name, r.from, r.to)))),
          auto
        ];
      }
      case 'ns': return p ? [nameserverForm(p)] : [h('p', { class: 'muted' }, t('Zuerst ns1 verbinden.'))];
      case 'forward': return p ? [forwarderQuick(p)] : [h('p', { class: 'muted' }, t('Zuerst ns1 verbinden.'))];
      case 'domains': return [domainsForm()];
      case 'zones': return p ? [zoneSuggest(p)] : [h('p', { class: 'muted' }, t('Zuerst ns1 verbinden.'))];
      case 'import': return [
        h('p', {}, t('Hast du schon einen DNS-Server (z. B. BIND im Docker-Container)? Dessen Zonendateien hier hochladen: Hostnamen landen an den Adressen, CNAMEs als weitere Namen, der Rest als freie Einträge. Vorher siehst du jeden Eintrag mit Hinweisen (doppelte Domain, veraltete IP, doppelte PTR …) und entscheidest.')),
        h('button', { class: 'btn small-btn primary', onclick: () => setSection('import') }, t('Zonendateien übernehmen …'))
      ];
      case 'push': return p ? [
        h('p', {}, t('Die Prüfung zeigt Widersprüche (z. B. CNAME neben anderen Einträgen, fehlende Zonen, doppelte Namen). Fehler werden nicht übertragen. Im Abgleich siehst du jede Änderung vorab und überträgst sie auf ns1 – ns2 folgt in Sekunden.')),
        h('div', { class: 'dns-row' },
          h('button', { class: 'btn small-btn', onclick: () => setSection('check') }, t('Prüfung öffnen')),
          h('button', { class: 'btn small-btn primary', onclick: () => setSection('sync') }, t('Abgleich öffnen'))),
        h('p', { class: 'muted small' }, t('Tipp: Wenn alles passt, unter Server › Verbindung „Änderungen sofort übertragen“ einschalten – dann gehen neue Hostnamen ohne Umweg ins DNS.'))
      ] : [h('p', { class: 'muted' }, t('Zuerst ns1 verbinden.'))];
      default: return [];
    }
  }

  // Weg A: Werte eintragen → Leitstand erzeugt einen Link (1 h) und je Server einen Befehl für die Proxmox-Shell
  let installCmds = null;
  function installForm() {
    const v = (() => { try { return { ...INSTALL_DEF, ...JSON.parse(localStorage.getItem(INSTALL_KEY) || '{}') }; } catch { return { ...INSTALL_DEF }; } })();
    v.ns1 = { ...INSTALL_DEF.ns1, ...v.ns1 };
    v.ns2 = { ...INSTALL_DEF.ns2, ...v.ns2 };
    const inp = (val, ph = '', cls = 'mono') => input(val ?? '', { class: cls, placeholder: ph });
    const srv = k => ({ ctid: inp(v[k].ctid, t('automatisch')), hostname: inp(v[k].hostname), ip: inp(v[k].ip, '192.168.5.53/24') });
    const f = { ns1: srv('ns1'), ns2: srv('ns2') };
    const g = Object.fromEntries(['gw', 'bridge', 'vlan', 'storage', 'forwarders', 'allowed', 'port', 'cores', 'memory', 'disk'].map(k => [k, inp(v[k])]));
    g.allowed.placeholder = t('leer = alle mit Token');
    g.vlan.placeholder = t('leer = ohne');
    const debian = selectEl([['13', 'Debian 13'], ['12', 'Debian 12']], v.debian);
    const same = h('input', { type: 'checkbox', checked: v.sameHost });
    const reg = h('input', { type: 'checkbox', checked: v.register });
    const out = h('div', { class: 'dns-install-out' });
    const values = () => ({
      ns1: Object.fromEntries(Object.entries(f.ns1).map(([k, el]) => [k, el.value.trim()])), ns2: Object.fromEntries(Object.entries(f.ns2).map(([k, el]) => [k, el.value.trim()])),
      ...Object.fromEntries(Object.entries(g).map(([k, el]) => [k, el.value.trim()])), debian: debian.value, sameHost: same.checked, register: reg.checked
    });
    const cmdFor = (role, x, base) => {
      const s1 = x.ns1;
      const me = role === 'primary' ? x.ns1 : x.ns2;
      const a = [`--role ${role}`, '--yes'];
      if (me.ctid) a.push(`--ctid ${me.ctid}`);
      a.push(`--hostname ${shq(me.hostname)}`, `--ip ${me.ip}`);
      if (x.gw) a.push(`--gw ${x.gw}`);
      a.push(`--bridge ${shq(x.bridge || 'vmbr0')}`);
      a.push(`--vlan ${x.vlan || '-'}`);
      a.push(`--storage ${shq(x.storage || 'local-lvm')}`, `--debian ${x.debian}`, `--cores ${x.cores || 1}`, `--memory ${x.memory || 512}`, `--disk ${x.disk || 4}`);
      a.push(`--forwarders ${x.forwarders ? shq(x.forwarders.replace(/\s+/g, '')) : '-'}`);
      a.push(`--allowed-clients ${x.allowed ? shq(x.allowed.replace(/\s+/g, '')) : '-'}`);
      if (x.port && x.port !== '9053') a.push(`--agent-port ${x.port}`);
      if (role === 'primary') a.push(`--secondaries ${x.ns2.ip.split('/')[0]}`);
      else {
        a.push(`--primary-ip ${s1.ip.split('/')[0]}`);
        if (x.sameHost && s1.ctid) a.push(`--xfer-from ${s1.ctid}`);
      }
      if (x.register) a.push(`--register ${shq(`${base}/register`)}`);
      return `bash <(curl -fsSLk ${shq(`${base}/get.sh`)}) ${a.join(' ')}`;
    };
    const showCmds = () => {
      if (!installCmds) return put(out);
      const left = Math.max(0, Math.round((new Date(installCmds.expires).getTime() - Date.now()) / 60000));
      put(out,
        h('div', { class: `dhcp-msg ${left ? 'ok' : 'err'}` }, left ? t('Link gilt noch {0} Minuten.', left) : t('Link abgelaufen – neu erzeugen.')),
        h('ol', { class: 'dns-install-steps' },
          h('li', {}, t('Proxmox-Weboberfläche öffnen › Knoten (z. B. proxmox) › Shell.')),
          h('li', {}, t('Befehl für ns1 einfügen und mit Enter starten – dauert 2–5 Minuten:'), code(installCmds.ns1)),
          h('li', {}, t('Danach den Befehl für ns2 einfügen (läuft ns2 auf einem anderen Host: dort ausführen, der Schlüssel „ns-xfer“ wird dann abgefragt):'), code(installCmds.ns2)),
          h('li', {}, installCmds.register ? t('Beide Server tragen sich danach selbst im Leitstand ein – diese Seite zeigt es automatisch an.') : t('Am Ende zeigt das Skript Agent-URL, Token und Fingerabdruck – damit in den nächsten Schritten ns1 und ns2 verbinden.'))));
    };
    const make = async () => {
      const x = values();
      for (const k of ['ns1', 'ns2']) if (!/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(x[k].ip)) return toast(t('{0}: IP bitte mit Präfix, z. B. 192.168.5.53/24', k), 'error');
      for (const k of ['ns1', 'ns2']) if (x[k].ctid && !/^\d{3,9}$/.test(x[k].ctid)) return toast(t('{0}: Container-ID ist eine Zahl ab 100', k), 'error');
      if (x.ns1.ctid && x.ns1.ctid === x.ns2.ctid) return toast(t('ns1 und ns2 brauchen verschiedene Container-IDs'), 'error');
      try { localStorage.setItem(INSTALL_KEY, JSON.stringify(x)); } catch { /* egal */ }
      try {
        const r = await api('POST', `${API}/dns/install-link`);
        const base = `${location.origin}/dns-install/${r.code}`;
        installCmds = { ns1: cmdFor('primary', x, base), ns2: cmdFor('secondary', x, base), expires: r.expires, register: x.register };
        showCmds();
        watchRegister();
      } catch (err) { toast(err.message, 'error'); }
    };
    const row3 = k => h('div', { class: 'dns-inst-row' }, h('strong', { class: 'dns-inst-label' }, k === 'ns1' ? t('ns1 (Primary)') : t('ns2 (Secondary)')),
      field(t('Container-ID'), f[k].ctid), field(t('Hostname'), f[k].hostname), field(t('IP mit Präfix'), f[k].ip));
    showCmds();
    return h('div', { class: 'dns-form dns-install' },
      row3('ns1'), row3('ns2'),
      h('div', { class: 'dns-inst-grid' },
        field(t('Gateway'), g.gw), field(t('Bridge'), g.bridge), field(t('VLAN-Tag'), g.vlan), field(t('Storage'), g.storage), field(t('Debian'), debian),
        field(t('Forwarder'), g.forwarders, t('wohin Internet-Namen gehen, z. B. Pi-hole')), field(t('Agent nur für'), g.allowed, t('z. B. die IP des Leitstands')), field(t('Agent-Port'), g.port)),
      h('details', { class: 'more-fields' }, h('summary', {}, t('Größe der Container')),
        h('div', { class: 'dns-inst-grid' }, field(t('CPU-Kerne'), g.cores), field(t('Arbeitsspeicher (MB)'), g.memory), field(t('Platte (GB)'), g.disk))),
      h('label', { class: 'check-row' }, same, h('span', {}, t('ns1 und ns2 laufen auf demselben Proxmox-Host'), h('span', { class: 'muted small' }, ' – ', t('dann holt sich ns2 den Schlüssel „ns-xfer“ selbst aus ns1')))),
      h('label', { class: 'check-row' }, reg, h('span', {}, t('Nach der Installation automatisch im Leitstand eintragen'), h('span', { class: 'muted small' }, ' – ', t('der Proxmox-Host muss den Leitstand unter {0} erreichen', location.origin)))),
      h('div', { class: 'dns-row' }, busyBtn(t('Befehle erzeugen'), make, 'btn small-btn primary')),
      out);
  }
  // Während die Befehle laufen: neue Server sofort anzeigen
  let watchTimer = null;
  function watchRegister() {
    clearInterval(watchTimer);
    const before = data.servers.length;
    const until = Date.now() + 60 * 60000;
    watchTimer = setInterval(async () => {
      if (!container?.isConnected || Date.now() > until || section !== 'setup') return clearInterval(watchTimer);
      try {
        const d = await api('GET', `${API}/dns`);
        if (d.servers.length !== data.servers.length) {
          const added = d.servers.filter(s => !data.servers.some(x => x.id === s.id));
          data = d;
          added.forEach(s => toast(t('{0} ({1}) ist jetzt verbunden', s.name, roleText(s.role))));
          if (!primaries().some(s => s.id === prim)) prim = primaries()[0]?.id ?? null;
          invalidate();
          ctx.reload();
          paint();
          if (data.servers.length >= before + 2) clearInterval(watchTimer);
        }
      } catch { /* später nochmals */ }
    }, 5000);
  }

  // ---------- Anleitung (Installation, Betrieb, Wiederherstellung) ----------

  let guideCache = null;
  let guideChapter = '';
  function guideView() {
    const nav = h('nav', { class: 'help-nav' });
    const content = h('div', { class: 'help-content dns-guide' }, h('div', { class: 'muted dns-loading' }, t('Lade Anleitung …')));
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-book-open-variant', '', 'sm'), h('span', { class: 'dt-net' }, t('Anleitung')), h('span', { class: 'dt-name' }, t('Installation, Betrieb, Wiederherstellung'))),
        h('div', { class: 'net-chips' }, h('a', { class: 'btn small-btn', href: `${API}/dns/deploy/${lang() === 'en' ? 'GUIDE.en.md' : 'ANLEITUNG.md'}`, download: '' }, t('Als Datei')))),
      h('div', { class: 'help-layout dns-guide-layout' }, nav, content));
    const l = lang();
    const show = doc => {
      const ch = doc.chapters.find(c => c.title === guideChapter) || doc.chapters[0];
      guideChapter = ch.title;
      put(nav, doc.chapters.map(c => h('button', { class: `help-link${c === ch ? ' on' : ''}`, onclick: () => { guideChapter = c.title; show(doc); } }, c.title)));
      put(content, ch === doc.chapters[0] ? h('div', { class: 'help-intro' }, mdBlocks(h, doc.intro)) : null, h('h3', {}, ch.title), ...mdBlocks(h, ch.lines));
      // Kopieren an jedem Codeblock
      content.querySelectorAll('pre.help-code').forEach(pre => {
        const txt = pre.textContent;
        pre.replaceWith(code(txt));
      });
      content.scrollTop = 0;
    };
    (guideCache?.lang === l ? Promise.resolve(guideCache.doc) : fetch(`${API}/dns/guide?lang=${l}`, { credentials: 'same-origin' }).then(r => { if (!r.ok) throw new Error(t('Anleitung konnte nicht geladen werden')); return r.text(); })
      .then(text => { const doc = mdChapters(text); guideCache = { lang: l, doc }; return doc; }))
      .then(show).catch(err => put(content, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // Server verbinden: URL → Fingerabdruck anzeigen → Token → prüfen → eintragen
  function connectForm(role, sv = null) {
    const ipDef = role === 'secondary' ? '192.168.5.54' : '192.168.5.53';
    const url = input(sv?.url || '', { class: 'mono', placeholder: `https://${ipDef}:9053` });
    const token = input('', { type: 'password', autocomplete: 'off', placeholder: sv ? t('leer lassen = bisheriges Token') : t('Agent-Token aus der Ausgabe des Installationsskripts') });
    const fp = input(sv?.fingerprint || '', { class: 'mono small', placeholder: 'AA:BB:CC:…' });
    const name = input(sv?.name || '', { placeholder: role === 'secondary' ? 'ns2' : 'ns1' });
    // Mandant des Servers: global = gemeinsame Infrastruktur, sonst nur dieser Mandant sieht und verwaltet ihn
    const tenant = selectEl(ctx.tenantOptions(), String(sv ? sv.tenant_id ?? '' : ctx.viewTenant() || ''));
    const out = h('div', { class: 'dns-test' });
    const test = async () => {
      put(out, h('span', { class: 'muted small' }, t('Verbinde …')));
      try {
        const r = await api('POST', `${API}/dns/test`, { url: url.value, token: token.value || undefined, fingerprint: fp.value, ...(sv ? { id: sv.id } : {}) });
        const rows = [];
        if (!fp.value) {
          fp.value = r.fingerprint;
          rows.push(h('div', { class: 'dhcp-msg warn' }, t('Fingerabdruck vom Server übernommen – bitte mit der Ausgabe des Installationsskripts vergleichen. Nur wenn er übereinstimmt, sprichst du wirklich mit deinem Server.')));
        } else rows.push(h('div', { class: 'dhcp-msg ok' }, '✓ ', t('Zertifikat passt zum Fingerabdruck.')));
        rows.push(h('div', { class: 'small' }, t('Agent {0} · {1} · {2}', r.health.agent, roleText(r.health.role), r.health.hostname)));
        if (r.health.role !== role && !sv) rows.push(h('div', { class: 'dhcp-msg err' }, t('Das ist ein {0} – hier wird ein {1} erwartet.', roleText(r.health.role), roleText(role))));
        if (r.needToken) rows.push(h('div', { class: 'dhcp-msg warn' }, t('Jetzt noch das Token eintragen und nochmals prüfen.')));
        if (r.status) {
          rows.push(h('div', { class: 'dhcp-msg ok' }, '✓ ', t('Token stimmt. BIND {0} – {1} Zonen.', r.status.running ? t('läuft') : t('läuft nicht'), (r.status.zones || []).length)));
          if (!name.value) name.value = r.status.hostname;
        }
        put(out, ...rows);
        return r;
      } catch (err) { put(out, h('div', { class: 'kv-error' }, err.message)); return null; }
    };
    const save = async () => {
      const r = await test();
      if (!r?.status) return;
      if (r.health.role !== role && !sv) return;
      await run(() => (sv ? api('PUT', `${API}/dns/servers/${sv.id}`, { name: name.value, url: url.value, token: token.value || undefined, fingerprint: fp.value, tenant_id: tenant.value || null })
        : api('POST', `${API}/dns/servers`, { name: name.value, url: url.value, token: token.value, fingerprint: fp.value, tenant_id: tenant.value || null })), sv ? t('Verbindung gespeichert') : t('{0} verbunden', name.value || r.status.hostname), after);
    };
    return h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Agent-URL'), url, t('https://, IP des Containers, Port 9053')), field(t('Name'), name, t('nur zur Anzeige'))),
      ctx.model()?.tenants?.length ? field(t('Mandant'), tenant, t('Global = gemeinsame Infrastruktur. Mit Mandant sehen und verwalten nur dessen Benutzer den Server; gehören alle DNS-Server einem Mandanten, verwaltet er auch Filter, Abfrage-Log und Proxy.')) : null,
      field(t('Agent-Token'), token, t('Geheim – wird verschlüsselt gespeichert und nie angezeigt. Neues Token im Container: python3 /opt/leitstand-dns/ns-agent.py token')),
      field(t('Zertifikat-Fingerabdruck (SHA-256)'), fp, t('Aus der Ausgabe des Installationsskripts. Leer lassen und „Prüfen“: der Leitstand zeigt den Fingerabdruck des Servers zum Vergleichen.')),
      out,
      h('div', { class: 'dns-row' }, busyBtn(t('Prüfen'), test), busyBtn(sv ? t('Speichern') : t('Verbinden'), save, 'btn small-btn primary')));
  }

  function nameserverForm(p) {
    const box = h('div', { class: 'dns-form' }, h('div', { class: 'muted small dns-loading' }, t('Lade …')));
    api('GET', `${API}/dns/servers/${p.id}/suggest`).then(sg => {
      const rows = [];
      const list = h('div', { class: 'dns-ns-list' });
      const addRow = (n = { name: '', ip: '' }) => {
        const nm = input(n.name, { class: 'mono', placeholder: 'ns1.my.home' });
        const ip = input(n.ip || '', { class: 'mono', placeholder: '192.168.5.53' });
        const r = { nm, ip };
        const el = h('div', { class: 'dns-ns-row' }, nm, ip, h('button', { class: 'icon-btn', title: t('Entfernen'), onclick: () => { rows.splice(rows.indexOf(r), 1); el.remove(); } }, svgIcon('close')));
        rows.push(r);
        list.append(el);
      };
      (sg.nameservers.length ? sg.nameservers : [{ name: '', ip: '' }]).forEach(addRow);
      const saved = (p.settings?.nameservers || []).length > 0;
      put(box, 
        h('p', {}, t('Jede Zone braucht NS-Einträge: Wer ist für sie zuständig? Hier die Namen und IPs von ns1 und ns2 eintragen. Die Namen liegen am besten in deiner Hauptdomain (z. B. ns1.my.home) – dann legt der Netzplan die passenden A-Einträge gleich mit an.')),
        saved ? h('div', { class: 'dhcp-msg ok' }, '✓ ', t('Gespeichert. Änderungen übernimmt der Agent sofort in alle Zonen.')) : null,
        h('div', { class: 'dns-ns-head muted small' }, h('span', {}, t('Name')), h('span', {}, t('IP-Adresse'))),
        list,
        h('div', { class: 'dns-row' },
          h('button', { class: 'btn small-btn', onclick: () => addRow() }, t('+ Nameserver')),
          busyBtn(t('Speichern'), () => run(() => api('PUT', `${API}/dns/servers/${p.id}/settings`, { nameservers: rows.map(r => ({ name: r.nm.value, ip: r.ip.value })) }),
            r => (r?.ns_sync?.errors?.length ? t('Gespeichert, aber: {0}', r.ns_sync.errors.join('; ')) : t('Nameserver gespeichert')), after), 'btn small-btn primary')));
    }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }

  function forwarderQuick(p) {
    const st = p.settings || {};
    const fw = input((st.forwarders || []).join(', '), { class: 'mono', placeholder: '192.168.11.91' });
    return h('div', { class: 'dns-form' },
      h('p', {}, t('Namen, für die ns1 nicht selbst zuständig ist (z. B. google.com), fragt er hier nach – z. B. bei deinem Pi-hole oder Router. Leer = ns1 fragt selbst die Root-Server im Internet.')),
      field(t('Forwarder'), fw, t('Eine oder mehrere IPs, Komma-getrennt')),
      h('p', { class: 'muted small' }, t('Bedingte Weiterleitungen (eine Domain an einen bestimmten Server, z. B. firma.local → 10.0.0.1) unter Server › Einstellungen.')),
      h('div', { class: 'dns-row' }, busyBtn(t('Speichern'), () => saveSettings(p, { forwarders: fw.value }), 'btn small-btn primary')));
  }
  const saveSettings = (s, body, msg = t('Einstellungen gespeichert')) => run(() => api('PUT', `${API}/dns/servers/${s.id}/settings`, body), msg, after);

  function domainsForm() {
    const p = current();
    const spaces = model().spaces.filter(sp => !sp.is_template && ctx.spaceVisible(sp.id));
    const picked = new Set(p?.spaces || []);
    const rows = spaces.map(sp => {
      const box = h('input', { type: 'checkbox', checked: !picked.size || picked.has(sp.id), disabled: !p });
      const dom = input(sp.dns_domain || '', { class: 'mono', placeholder: t('z. B. my.home') });
      return { sp, box, dom };
    });
    return h('div', { class: 'dns-form' },
      h('p', {}, t('Die Domain wird vererbt: Bereich → Netz (gilt auch für alle Unternetze) → Adresse. Die genaueste Angabe gewinnt. So trägst du z. B. my.home einmal am Bereich ein; ein Netz 192.168.13.0/24 kann k8s.my.home haben, eine einzelne Adresse eine ganz andere Domain. „-“ heißt: hier keine DNS-Einträge.')),
      h('p', { class: 'muted small' }, t('Netz und Adresse: im Netzplan unter „Bearbeiten“ (Feld DNS-Domain) oder in der Spalte „DNS-Domain“ der Netz-Tabelle.')),
      h('table', { class: 'ipam-table dns-dom-table' },
        h('thead', {}, h('tr', {}, h('th', { title: t('Adressen dieses Bereichs kommen in den DNS von {0}', p?.name || 'ns1') }, t('Für DNS')), h('th', {}, t('Bereich')), h('th', {}, t('Domain')))),
        h('tbody', {}, rows.map(r => h('tr', {}, h('td', { class: 'pick' }, r.box), h('td', {}, r.sp.tenant ? `${r.sp.tenant.name} / ${r.sp.name}` : r.sp.name), h('td', {}, r.dom))))),
      h('p', { class: 'muted small' }, t('Nur angehakte Bereiche kommen in den DNS (alle angehakt = alle Bereiche, auch neue). Überschneiden sich Bereiche (gleiche IPs), nur einen anhaken.')),
      h('div', { class: 'dns-row' }, busyBtn(t('Speichern'), async () => {
        try {
          for (const r of rows) if ((r.sp.dns_domain || '') !== r.dom.value.trim()) await api('PUT', `${API}/spaces/${r.sp.id}`, { dns_domain: r.dom.value.trim() });
          if (p) {
            const sel = rows.filter(r => r.box.checked).map(r => r.sp.id);
            await api('PUT', `${API}/dns/servers/${p.id}`, { spaces: sel.length === rows.length ? [] : sel });
          }
          toast(t('Domains gespeichert'));
          await after();
        } catch (err) { toast(err.message, 'error'); }
      }, 'btn small-btn primary')));
  }

  function zoneSuggest(p) {
    const box = h('div', { class: 'dns-form' }, h('div', { class: 'muted small dns-loading' }, t('Lade Vorschläge …')));
    api('GET', `${API}/dns/servers/${p.id}/suggest`).then(sg => {
      const picks = new Map();
      const item = (z, kind) => {
        const b = h('input', { type: 'checkbox', checked: kind === 'fwd' || z.count > 0 });
        picks.set(z.name, b);
        return h('label', { class: 'check-row' }, b, h('span', { class: 'mono' }, z.name),
          h('span', { class: 'muted small' }, z.count ? t(' – {0} Adressen', z.count) : t(' – Domain aus dem Plan')));
      };
      const own = input('', { class: 'mono', placeholder: t('weitere Zone, z. B. protospi.ydns.eu') });
      const noNs = !(p.settings?.nameservers || []).length;
      put(box, 
        h('p', {}, t('Eine Zone ist ein Bereich von Namen, für den ns1 zuständig ist – z. B. my.home (Vorwärts: Name → IP) oder 1.168.192.in-addr.arpa (Rückwärts: IP → Name für 192.168.1.x). Vorgeschlagen werden die Domains deines Plans und die Reverse-Zonen der Netze mit Adressen. Unterzonen (k8s.my.home in my.home) werden automatisch delegiert.')),
        noNs ? h('div', { class: 'dhcp-msg warn' }, t('Zuerst die Nameserver festlegen (Schritt oben) – sie kommen in jede neue Zone.')) : null,
        sg.forward.length ? h('div', { class: 'section-title' }, t('Vorwärts-Zonen')) : null,
        ...sg.forward.map(z => item(z, 'fwd')),
        sg.reverse.length ? h('div', { class: 'section-title' }, t('Reverse-Zonen (PTR)')) : null,
        ...sg.reverse.map(z => item(z, 'rev')),
        !sg.forward.length && !sg.reverse.length ? h('div', { class: 'muted small' }, t('Keine Vorschläge – entweder ist schon alles angelegt oder es gibt noch keine Domains/Hostnamen.')) : null,
        field(t('Weitere Zone'), own, t('Mehrere mit Komma trennen')),
        h('div', { class: 'dns-row' }, busyBtn(t('Ausgewählte anlegen'), async () => {
          const names = [...[...picks].filter(([, b]) => b.checked).map(([n]) => n), ...textList(own.value)];
          if (!names.length) return toast(t('Nichts ausgewählt'), 'error');
          await run(() => api('POST', `${API}/dns/servers/${p.id}/zones`, { names }),
            r => (r.errors.length ? t('{0} angelegt, Fehler: {1}', r.created.length, r.errors.join('; ')) : t('{0} Zonen angelegt', r.created.length)), after);
        }, `btn small-btn primary${noNs ? ' disabled' : ''}`)));
    }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }

  // ---------- Übersicht ----------

  // ---------- Dashboard ----------
  // Startseite: Zustand der Serverpaare (mit CPU, Speicher, Netz, Platte), Abfrage-Leistung, Sicherheit
  // Zeiträume wie bei den Probes (zurück, vor, eigener Zeitraum) – Statistik gibt es 8 Tage
  const dashRange = createTimeRange({ h, icon, key: 'dns-dash', maxHours: 192, def: 24, onChange: () => paint() });
  const statsRange = createTimeRange({ h, icon, key: 'dns-stats', maxHours: 192, def: 24, onChange: () => paint() });
  const spanWord = hh => (hh < 47 ? `${Math.round(hh * 10) / 10} h` : t('{0} Tagen', Math.round(hh / 24 * 10) / 10));
  const bpsText = v => (v >= 1e6 ? `${(v / 1e6).toLocaleString(locale(), { maximumFractionDigits: 1 })} Mbit/s` : `${Math.round((v || 0) / 1e3).toLocaleString(locale())} kbit/s`);
  const bytesText = b => (b >= 1 << 30 ? `${(b / (1 << 30)).toLocaleString(locale(), { maximumFractionDigits: 1 })} GB` : sizeText(b || 0));
  const pct = (a, b) => (b ? (a / b) * 100 : null);
  const pctFmt = v => (v === null || v === undefined ? '–' : `${v.toLocaleString(locale(), { maximumFractionDigits: v < 10 ? 1 : 0 })} %`);
  const msFmt = v => (v === null || v === undefined ? '–' : `${v.toLocaleString(locale(), { maximumFractionDigits: v < 10 ? 1 : 0 })} ms`);
  // kleine Verlaufskurve (ohne Achsen): Werte über die Zeit, max = obere Grenze (z. B. 100 %)
  function spark(series, key, { max = null, cls = '' } = {}) {
    const pts = series.map(x => x[key]).filter(v => v !== null && v !== undefined);
    if (pts.length < 2) return h('span', { class: 'dash-spark none', title: t('Verlauf ab dem nächsten Wert (alle 5 Minuten)') });
    const top = max ?? Math.max(...pts, 1e-9) * 1.15;
    const W = 120;
    const H = 26;
    const step = W / (series.length - 1 || 1);
    let d = '';
    series.forEach((x, i) => { const v = x[key]; if (v === null || v === undefined) return; d += `${d ? 'L' : 'M'}${(i * step).toFixed(1)},${(H - (Math.min(top, v) / top) * (H - 2) - 1).toFixed(1)}`; });
    return S('svg', { class: `dash-spark ${cls}`, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' }, S('path', { d, class: 'ln' }), S('path', { d: `${d}L${W},${H}L0,${H}Z`, class: 'ar' }));
  }
  const lastOf = (series, key) => { for (let i = series.length - 1; i >= 0; i--) if (series[i][key] !== null && series[i][key] !== undefined) return series[i][key]; return null; };
  const meanOf = (series, key, n = 4) => { const l = series.map(x => x[key]).filter(v => v !== null && v !== undefined).slice(-n); return l.length ? l.reduce((a, b) => a + b, 0) / l.length : null; };

  // Kachel je Server: Zustand und Systemwerte mit Verlauf
  function serverTile(s, d, sync) {
    const ser = d?.series || [];
    const sys = d?.sys;
    const cpu = meanOf(ser, 'cpu');
    const mem = sys?.memTotal ? pct(sys.memTotal - sys.memAvail, sys.memTotal) : null;
    const disk = sys?.diskTotal ? pct(sys.diskTotal - sys.diskFree, sys.diskTotal) : null;
    const warn = [];
    if (s.error || d?.running === false) warn.push(s.error ? t(s.error) : t('BIND läuft nicht'));
    if (cpu !== null && cpu > 80) warn.push(t('CPU dauerhaft hoch'));
    if (mem !== null && mem > 90) warn.push(t('Arbeitsspeicher fast voll'));
    if (disk !== null && disk > 90) warn.push(t('Platte fast voll'));
    if (d?.querylog === false) warn.push(t('Abfragen werden nicht mitgeschrieben'));
    if (sync?.behind) warn.push(t('{0} Zonen hinterher', sync.behind));
    const row = (label, value, sub, sp) => h('div', { class: 'dash-m' }, h('span', { class: 'info-key' }, label), h('span', { class: 'dash-mv' }, value, sub ? h('span', { class: 'muted small' }, ` ${sub}`) : null), sp);
    const sizes = sys?.sizes || {};
    const up = d?.boot ? Date.now() - Date.parse(d.boot) : null;
    return h('div', { class: `dash-srv${warn.length ? ' bad' : ''}`, onclick: () => setSection(`srv:${s.id}`) },
      h('div', { class: 'dash-srv-head' }, dot(s), h('strong', {}, s.name), h('span', { class: 'chip tiny' }, roleText(s.role)), h('span', { class: 'tb-space' }),
        s.agentOld ? h('span', { class: 'chip tiny warn', title: t('Agent {0} – neu: {1}', s.agent, s.agentLatest) }, t('Update')) : null,
        h('span', { class: `dash-state ${warn.length ? 'bad' : 'ok'}` }, warn.length ? t('Achtung') : t('läuft'))),
      h('div', { class: 'muted small dash-srv-meta' }, [hostOf(s.url), s.status?.bind ? s.status.bind.replace(/\(.*$/, '').trim() : '', s.agent ? t('Agent {0}', s.agent) : '',
        up !== null ? t('läuft seit {0}', durText(up)) : '', t('{0} Zonen', (s.status?.zones || []).length)].filter(Boolean).join(' · ')),
      s.role === 'secondary' && sync ? h('div', { class: 'small dash-sync' }, sync.behind || sync.missing ? h('span', { class: 'warn-text' }, t('{0} von {1} Zonen aktuell', sync.ok, sync.total)) : t('alle {0} Zonen aktuell', sync.total)) : null,
      warn.length ? h('div', { class: 'dhcp-msg err small' }, warn.join(' · ')) : null,
      sys ? h('div', { class: 'dash-ms' },
        row(t('CPU'), pctFmt(cpu), meanOf(ser, 'named') !== null ? t('BIND {0}', pctFmt(meanOf(ser, 'named'))) : '', spark(ser, 'cpu', { max: 100 })),
        row(t('Speicher'), pctFmt(mem), sys.namedRss ? t('BIND {0}', bytesText(sys.namedRss)) : '', spark(ser, 'mem', { max: 100 })),
        row(t('Netz'), meanOf(ser, 'rx') === null ? '–' : `↓ ${bpsText(meanOf(ser, 'rx'))}`, meanOf(ser, 'tx') === null ? '' : `↑ ${bpsText(meanOf(ser, 'tx'))}`, spark(ser, 'rx')),
        row(t('Platte'), pctFmt(disk), t('{0} frei', bytesText(sys.diskFree)), spark(ser, 'disk', { max: 100 })),
        h('div', { class: 'muted small dash-sizes', title: t('Platzbedarf: Abfrage-Logs, Zonen und BIND-Daten, Sicherungen auf dem Server') },
          [sizes.logs !== undefined ? t('Logs {0}', bytesText(sizes.logs)) : '', sizes.data !== undefined ? t('Daten {0}', bytesText(sizes.data)) : '', sizes.backups !== undefined ? t('Sicherungen {0}', bytesText(sizes.backups)) : '',
            ].filter(Boolean).join(' · '), sys.diskDays ? h('span', { class: 'warn-text', title: t('Hochgerechnet aus dem Verlauf der belegten Platte (mindestens ein Tag)') }, ` · ${t('Platte voll in ca. {0} Tagen', Math.max(1, Math.round(sys.diskDays)))}`) : null))
        : h('div', { class: 'muted small' }, s.agentOld ? t('Systemwerte ab Agent 1.4 – bitte aktualisieren.') : t('Noch keine Werte – sie kommen mit der nächsten Statistik (alle 5 Minuten).')));
  }
  const durText = ms => { const m = Math.floor(ms / 60000); const dd = Math.floor(m / 1440); const hh = Math.floor((m % 1440) / 60); return dd ? t('{0} T {1} h', dd, hh) : hh ? t('{0} h {1} min', hh, m % 60) : t('{0} min', m % 60); };

  function dashboardView() {
    const p = current();
    const ranges = dashRange.el();
    const wrap = h('div', { class: 'ipam-detail dns-dash' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-view-dashboard-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('DNS-Dashboard'))),
        h('div', { class: 'net-chips' }, ranges, busyBtn(t('Alle Server abfragen'), async () => { for (const sv of data.servers) await api('POST', `${API}/dns/servers/${sv.id}/refresh`).catch(() => null); await after(); }))));
    if (!data.servers.length) {
      add(wrap, h('div', { class: 'ipam-empty' }, h('p', {}, t('Noch kein DNS-Server verbunden.')), h('button', { class: 'btn primary', onclick: () => setSection('setup') }, t('Einrichtung starten'))));
      return wrap;
    }
    const iss = issueTotals(p);
    const zones = zonesOf(p).filter(z => z.present);
    const kpi = (label, value, sub, onclick, cls = '') => h('button', { class: `dhcp-kpi${cls}`, onclick, disabled: !onclick }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
    const body = h('div', {}, h('div', { class: 'muted dns-loading' }, t('Lade …')));
    add(wrap, 
      h('div', { class: 'dash-sec' }, t('Plan und Abgleich')),
      h('div', { class: 'dhcp-kpis' },
        kpi(t('Zonen'), String(zones.length), t('{0} vorwärts, {1} reverse', zones.filter(z => !z.reverse).length, zones.filter(z => z.reverse).length), () => setSection('zones')),
        kpi(t('Offen'), p?.open === null || p?.open === undefined ? '–' : String(p.open), p?.checkedAt ? t('verglichen {0}', ago(p.checkedAt)) : t('noch nicht verglichen'), () => setSection('sync'), p?.open ? ' pend' : ''),
        kpi(t('Fehler'), String(iss.error ?? '–'), t('werden nicht übertragen'), () => { checkFilter = 'error'; setSection('check'); }, iss.error ? ' warn' : ''),
        kpi(t('Warnungen'), String(iss.warn ?? '–'), t('{0} Hinweise', iss.info ?? 0), () => { checkFilter = 'warn'; setSection('check'); })),
      body);
    const hideQs = qView.hide.length ? `&xclients=${encodeURIComponent(qView.hide.map(x => x.ip).join(','))}` : '';
    Promise.all([api('GET', `${API}/dns/dashboard?${dashRange.query()}${hideQs}`),
      ...primaries().map(pp => api('GET', `${API}/dns/servers/${pp.id}/overview`).catch(() => null))]).then(([dsh, ...ovs]) => {
      if (!wrap.isConnected) return;
      const byId = new Map(dsh.servers.map(x => [x.id, x]));
      // Gleichstand der Zonen je Secondary (aus dem Vergleich der Seriennummern)
      const syncOf = new Map();
      for (const o of ovs.filter(Boolean)) {
        for (const z of o.zones) for (const sec of z.secondaries) {
          const e = syncOf.get(sec.id) || syncOf.set(sec.id, { total: 0, ok: 0, behind: 0, missing: 0 }).get(sec.id);
          e.total++; if (sec.state === 'ok') e.ok++; else if (sec.state === 'behind') e.behind++; else if (sec.state === 'missing') e.missing++;
        }
      }
      // --- Server, nach Paaren ---
      const pairs = primaries().map(pp => h('div', { class: 'dash-pair' },
        primaries().length > 1 ? h('div', { class: 'muted small dash-pair-title' }, t('Paar {0}', pairLabel(pp))) : null,
        h('div', { class: 'dash-srvs' }, [pp, ...secondariesOf(pp)].map(sv => serverTile(sv, byId.get(sv.id), syncOf.get(sv.id))))));
      const lone = data.servers.filter(sv => sv.role === 'secondary' && !primaries().some(pp => pp.id === sv.primary_id));
      if (lone.length) pairs.push(h('div', { class: 'dash-pair' }, h('div', { class: 'muted small dash-pair-title' }, t('ohne Primary')), h('div', { class: 'dash-srvs' }, lone.map(sv => serverTile(sv, byId.get(sv.id), syncOf.get(sv.id))))));
      // --- Leistung (alle Server zusammen) ---
      const all = dsh.servers;
      const sumK = k => all.reduce((a, x) => a + (x.totals?.[k] || 0), 0);
      const req = sumK('requests');
      const rttAll = {};
      for (const x of all) for (const [k, v] of Object.entries(x.rtt || {})) rttAll[k] = (rttAll[k] || 0) + v;
      const rttSum = Object.values(rttAll).reduce((a, b) => a + b, 0);
      const fast = rttSum ? pct((rttAll['10'] || 0) + (rttAll['100'] || 0), rttSum) : null;
      const probeAvg = k => { const l = all.map(x => x.probe?.[k]?.avg).filter(v => v !== null && v !== undefined); return l.length ? l.reduce((a, b) => a + b, 0) / l.length : null; };
      const probeFail = k => all.reduce((a, x) => a + (x.probe?.[k]?.fail || 0), 0);
      const qpsSeries = (() => {
        const m = new Map();
        for (const x of all) for (const pt of x.series) { if (pt.qps === null || pt.qps === undefined) continue; const e = m.get(pt.t) || m.set(pt.t, { t: pt.t, total: 0, v: {} }).get(pt.t); e.v[String(x.id)] = pt.qps * 60; e.total += pt.qps * 60; }
        return [...m.values()].sort((a, b) => a.t.localeCompare(b.t)).map(e => ({ ...e, total: Math.round(e.total), v: Object.fromEntries(Object.entries(e.v).map(([k, v]) => [k, Math.round(v)])) }));
      })();
      const COLORS = ['#8fa7a0', '#86a1c0', '#c9b07e', '#a69cc4', '#9cb48a', '#c4a08a'];
      const RTT_LABEL = { '10': t('unter 10 ms'), '100': t('10–100 ms'), '500': t('100–500 ms'), '800': t('500–800 ms'), '1600': t('0,8–1,6 s'), '1600+': t('über 1,6 s') };
      const RTT_COL = { '10': '#8fa7a0', '100': '#9cb48a', '500': '#c9b07e', '800': '#c4a08a', '1600': '#c48f86', '1600+': '#a86f68' };
      const tile = (label, value, sub, onclick, cls = '') => h(onclick ? 'button' : 'div', { class: `dhcp-kpi${cls}`, onclick }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
      const perf = [
        h('div', { class: 'dash-sec' }, t('Abfrage-Leistung')),
        h('div', { class: 'dhcp-kpis dash-kpis6' },
          tile(t('Anfragen'), `${Math.round(req / Math.max(1, dsh.hours * 60)).toLocaleString(locale())} / min`, t('{0} in {1}', numText(req), spanWord(dsh.hours))),
          tile(t('Aus dem Cache'), pctFmt(pct(sumK('hits'), sumK('hits') + sumK('misses'))), t('ohne Weiterleitung beantwortet')),
          tile(t('Weiterleitung schnell'), pctFmt(fast), t('Antwort unter 100 ms (BIND-Messung)')),
          tile(t('Antwort eigene Zone'), msFmt(probeAvg('auth')), probeFail('auth') ? t('{0} Testabfragen ohne Antwort', probeFail('auth')) : t('Testabfrage vom Leitstand'), null, probeFail('auth') ? ' warn' : ''),
          tile(t('Antwort Internet'), msFmt(probeAvg('ext')), probeFail('ext') ? t('{0} Testabfragen ohne Antwort', probeFail('ext')) : t('Testabfrage vom Leitstand'), null, probeFail('ext') ? ' warn' : ''),
          tile(t('Serverfehler'), pctFmt(pct(sumK('servfail'), req)), t('SERVFAIL – Antwort nicht möglich'), null, pct(sumK('servfail'), req) > 1 ? ' warn' : '')),
        qpsSeries.length ? stackChart({ hours: dsh.hours, to: dsh.to, bucketMs: dsh.bucketMs, title: 'Anfragen pro Minute je {0}', kinds: all.map((x, i) => [String(x.id), x.name, COLORS[i % COLORS.length]]), series: qpsSeries }) : null,
        rttSum ? h('div', { class: 'dns-types' },
          h('span', { class: 'dns-types-title section-title' }, t('Antwortzeit der Weiterleitung')),
          h('div', { class: 'dns-types-bar' }, Object.keys(RTT_LABEL).filter(k => rttAll[k]).map(k => h('span', { style: { width: `${(rttAll[k] / rttSum) * 100}%`, background: RTT_COL[k] }, title: `${RTT_LABEL[k]}: ${numText(rttAll[k])} (${pctFmt(pct(rttAll[k], rttSum))})` }))),
          h('div', { class: 'dns-types-leg small' }, Object.keys(RTT_LABEL).filter(k => rttAll[k]).map(k => h('span', { class: 'dns-leg' }, h('span', { class: 'sw', style: { background: RTT_COL[k] } }), `${RTT_LABEL[k]} `, h('span', { class: 'muted' }, pctFmt(pct(rttAll[k], rttSum)))))),
          h('span', { class: 'muted small dns-types-help' }, t('Wie schnell die Server im Internet antworten, an die BIND weiterleitet (ohne Antworten aus dem Cache).'))) : null
      ];
      // --- Sicherheit (Abfrage-Auswertung kommt getrennt nach, damit der Rest sofort steht) ---
      const secBox = h('div', {});
      const security = (q, loading = false) => {
      const valFail = sumK('valFail');
      const nx = pct(sumK('nxdomain'), req);
      const susp = q?.suspicious || [];
      const WHY = { many: x => t('sehr viele Anfragen ({0}, üblich {1})', numText(x.n), numText(x.median)), names: x => t('sehr viele verschiedene Namen ({0}, üblich {1})', numText(x.n), numText(x.median)), blocked: x => t('viele geblockt ({0}, {1})', numText(x.n), pctFmt(x.share * 100)) };
      const sec = [
        h('div', { class: 'dash-sec' }, t('Sicherheit')),
        h('div', { class: 'dhcp-kpis' },
          q ? tile(t('Geblockt'), pctFmt(pct(q.totals.blocked, q.totals.queries)), q.config.blocking ? t('{0} Anfragen vom Filter gesperrt', numText(q.totals.blocked)) : t('Filter ist aus'), () => { setQTab('blocked'); setSection('queries'); }, q.totals.blocked ? '' : '') : tile(t('Geblockt'), '–', loading ? t('wird geladen …') : t('nur für Administratoren')),
          tile(t('Name unbekannt'), pctFmt(nx), t('NXDOMAIN – Tippfehler, Werbeblocker oder Schadsoftware'), null, nx > 30 ? ' warn' : ''),
          tile(t('DNSSEC-Fehler'), numText(valFail), valFail ? t('Antworten mit ungültiger Signatur verworfen') : t('keine ungültigen Signaturen'), null, valFail ? ' warn' : ''),
          q ? tile(t('Auffällige Clients'), String(susp.length), susp.length ? t('siehe Liste unten') : t('nichts Auffälliges'), null, susp.length ? ' warn' : '') : tile(t('Auffällige Clients'), '–', loading ? t('wird geladen …') : t('nur für Administratoren'))),
        q && !q.config.query_log ? h('div', { class: 'dhcp-msg warn' }, t('Das Abfrage-Protokoll ist aus – Geblockt und auffällige Clients brauchen es.'), ' ', h('button', { class: 'link-btn', onclick: () => setSection('filter') }, t('Filter öffnen'))) : null,
        susp.length ? h('div', { class: 'dns-rank dash-susp' },
          h('div', { class: 'dns-rank-head' }, icon('mdi-alert-outline', '', 'sm'), h('span', { class: 'dns-rank-title' }, t('Auffällige Clients')), h('span', { class: 'muted small' }, t('einfache Regeln – Klick zeigt seine Abfragen'))),
          h('div', { class: 'dns-rank-list' }, susp.map(x => h('div', { class: 'dash-susp-row', onclick: () => { qFocus = { client: x.client, label: x.host || x.client }; setQTab('top'); setSection('queries'); } },
            h('span', { class: 'dns-rank-k' }, h('span', { class: 'dns-rank-name' }, x.host || x.client), x.host ? h('span', { class: 'dns-rank-ip mono' }, x.client) : null),
            h('span', { class: 'small warn-text' }, x.why.map(w => WHY[w.code](w)).join(' · ')),
            h('span', { class: 'muted small mono' }, t('{0} Anfragen', numText(x.queries))),
            h('span', { class: 'dns-rank-act', onclick: e => e.stopPropagation() }, hideBtn(x.client, x.host || x.client)))))) : null
      ];
      put(secBox, ...sec);
      };
      put(body, h('div', { class: 'dash-sec' }, t('Server')), ...pairs, ...perf, secBox);
      const admin = canWrite() && infra();
      security(null, admin);
      if (admin) {
        secBox.classList.add('pending');
        api('GET', `${API}/dns/dashboard/queries?${dashRange.query()}${hideQs}`)
          .then(q => { if (wrap.isConnected) security(q); }).catch(() => { if (wrap.isConnected) security(null); })
          .finally(() => secBox.classList.remove('pending'));
      }
    }).catch(err => put(body, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // Zonen-Gleichstand (Seriennummern Primary ↔ Secondaries) – unter „Alle Zonen“
  function zoneSyncBox(p) {
    const box = h('div', {}, h('div', { class: 'muted small dns-loading' }, t('Vergleiche Seriennummern …')));
    api('GET', `${API}/dns/servers/${p.id}/overview`).then(o => {
      if (!o.zones.length) return put(box, h('div', { class: 'muted small' }, t('Noch keine Zonen.')));
      const secs = o.servers.filter(sv => sv.role === 'secondary');
      put(box, h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Zone')), h('th', { class: 'num' }, `${p.name} (${t('Seriennummer')})`), ...secs.map(sv => h('th', {}, sv.name)))),
        h('tbody', {}, o.zones.map(z => h('tr', { class: 'row', onclick: () => { const zz = data.zones.find(x => x.server_id === p.id && x.name === z.name); if (zz) setSection(`z:${zz.id}`); } },
          h('td', { class: 'mono' }, z.name), h('td', { class: 'mono num' }, z.serial ?? '–'),
          ...z.secondaries.map(sc => h('td', {}, h('span', { class: `dns-sync ${sc.state}`, title: sc.state === 'behind' ? t('ns2 hat noch einen älteren Stand – Übertragung läuft meist in Sekunden') : '' },
            { ok: t('aktuell'), behind: t('hinterher ({0})', sc.serial ?? '–'), missing: t('fehlt noch'), unknown: t('nicht erreichbar') }[sc.state])))))))));
    }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }

  // Verwaltung › Namensauflösung: gegen welche Server der Leitstand beim „Prüfen“ auflöst
  function resolverView() {
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-magnify-scan', '', 'sm'), h('span', { class: 'dt-net' }, t('Namensauflösung')),
        h('span', { class: 'dt-name' }, t('gegen welche DNS-Server der Netzplan beim „Prüfen“ auflöst')))),
      resolverBox());
  }

  // Gegen welchen Server „Prüfen“ im Netzplan auflöst (Spalte „DNS-Name“)
  function resolverBox() {
    const r = model().resolver || { mode: 'system', servers: [] };
    const mode = selectEl([['system', t('DNS-Server des Leitstand-Containers')], ['leitstand', t('Eigene DNS-Server (ns1/ns2 aus Netzplan › DNS)')], ['custom', t('Diese DNS-Server …')]], r.mode);
    const ips = input((r.servers || []).join(', '), { class: 'mono', placeholder: '192.168.11.11' });
    const show = () => { ips.hidden = mode.value !== 'custom'; };
    mode.addEventListener('change', show);
    show();
    return h('div', { class: 'dns-resolver' },
      h('div', { class: 'section-title' }, t('Namensauflösung im Netzplan')),
      h('p', { class: 'muted small' }, t('Die Spalte „DNS-Name“ zeigt, was ein DNS-Server zu jeder IP wirklich liefert (A und PTR) – beim Prüfen und Scannen eines Netzes. Zum Vergleich mit dem alten Server dessen IP eintragen, nach dem Umstieg ns1/ns2.')),
      h('div', { class: 'dns-row' }, mode, ips,
        canWrite() ? busyBtn(t('Speichern'), () => run(() => api('PUT', `${API}/resolver`, { mode: mode.value, servers: ips.value }), t('Namensauflösung gespeichert – wirkt beim nächsten Prüfen'), () => ctx.reload())) : null,
        r.effective?.length ? h('span', { class: 'muted small' }, t('gefragt: {0}', r.effective.join(', '))) : null));
  }

  // ---------- Prüfung ----------

  function checkView() {
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-clipboard-check-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Prüfung')),
          h('span', { class: 'dt-name' }, t('Abhängigkeiten und Widersprüche im Soll-Stand'))),
        h('div', { class: 'net-chips' }, busyBtn(t('Neu prüfen'), async () => { await plan(true); paint(); }))),
      h('div', { class: 'muted dns-loading' }, t('Prüfe …')));
    plan().then(p => {
      if (!wrap.isConnected) return;
      const list = visibleIssues(p.issues);
      const n = l => list.filter(i => i.level === l).length;
      const chip = (id, label, count) => h('button', { class: `chip${checkFilter === id ? ' on' : ''}`, onclick: () => { checkFilter = id; paint(); } }, `${label} (${count})`);
      const shown = list.filter(i => checkFilter === 'all' || i.level === checkFilter).sort((a, b) => ['error', 'warn', 'info'].indexOf(a.level) - ['error', 'warn', 'info'].indexOf(b.level));
      const rows = shown.map(i => {
        const refs = i.refs || [];
        const fix = i.fix?.zone && !data.zones.some(z => z.name === i.fix.zone && z.present) && canWrite()
          ? busyBtn(t('Zone {0} anlegen', i.fix.zone), () => run(() => api('POST', `${API}/dns/servers/${current().id}/zones`, { name: i.fix.zone }), t('Zone {0} angelegt', i.fix.zone), after)) : null;
        const more = refs.length > 6 ? h('details', { class: 'dns-refs-more' }, h('summary', { class: 'muted small' }, t('{0} weitere', refs.length - 6)), h('div', { class: 'dns-refs' }, refs.slice(6).map(refLink))) : null;
        return h('div', { class: `dns-issue ${i.level}` }, levelChip(i.level),
          h('div', { class: 'dns-issue-body' }, h('div', {}, issueText(i)), refs.length ? h('div', { class: 'dns-refs' }, refs.slice(0, 6).map(refLink)) : null, more, fix ? h('div', { class: 'dns-row' }, fix) : null));
      });
      put(wrap, wrap.firstChild,
        helpBox(t('Fehler sperren die betroffenen Einträge – sie werden erst übertragen, wenn der Widerspruch behoben ist. Warnungen und Hinweise blockieren nichts. Klick auf eine Adresse öffnet sie im Netzplan.')),
        h('div', { class: 'ipam-tabbar' }, h('div', { class: 'filter-chips' }, chip('all', t('Alle'), list.length), chip('error', t('Fehler'), n('error')), chip('warn', t('Warnungen'), n('warn')), chip('info', t('Hinweise'), n('info')))),
        rows.length ? h('div', { class: 'dns-issues' }, rows) : h('div', { class: 'ipam-empty muted' }, list.length ? t('Nichts in dieser Auswahl.') : t('Keine Auffälligkeiten – alles passt zusammen.')));
    }).catch(err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // ---------- Abgleich ----------

  const OPS = () => ({ create: t('neu'), delete: t('löschen'), ttl: t('TTL ändern'), remote: t('nur auf dem Server') });
  const REASON = () => ({ replaced: t('ersetzt durch den Plan'), gone: t('nicht mehr im Plan'), conflict: t('Konflikt mit CNAME') });
  const srcText = s => (!s ? '' : s.kind === 'addr' ? (s.alias ? t('weiterer Name von {0}', s.label) : s.ptr ? t('PTR von {0}', s.label) : s.label) : s.kind === 'rec' ? t('freier Eintrag') : s.kind === 'deleg' ? t('Delegation') : '');

  // Übertragen: bei Bedarf (mit Vorschau) oder automatisch (wenige Sekunden nach dem Speichern)
  function modeSwitch(p) {
    const set = auto => run(() => api('PUT', `${API}/dns/servers/${p.id}`, { auto }),
      auto ? t('Automatisch: Änderungen gehen ab jetzt sofort zu {0}', p.name) : t('Bei Bedarf: übertragen wird nur noch über den Abgleich'), after);
    return h('div', { class: 'seg dns-mode', title: t('Bei Bedarf: du überträgst selbst – alles oder einzelne Änderungen. Automatisch: neue und geänderte Einträge gehen wenige Sekunden nach dem Speichern zu {0}; gelöscht wird dabei nur, was der Leitstand selbst angelegt hat. Gilt für alle Zonen, die nichts Eigenes eingestellt haben (Zone öffnen › Übertragen).', p.name) },
      h('span', { class: 'muted small dns-mode-lbl' }, t('Übertragen')),
      h('button', { class: p.auto ? '' : 'on', disabled: !canWrite(), onclick: () => { if (p.auto) set(false); } }, t('bei Bedarf')),
      h('button', { class: p.auto ? 'on' : '', disabled: !canWrite(), onclick: () => { if (!p.auto) set(true); } }, t('automatisch')));
  }
  // Je Zone: wie der Server (Standard) oder abweichend bei Bedarf / automatisch
  function zoneModeSwitch(p, z) {
    const cur = z.auto === null || z.auto === undefined ? 'server' : z.auto ? 'auto' : 'manual';
    const srvText = p.auto ? t('automatisch') : t('bei Bedarf');
    const set = v => run(() => api('PUT', `${API}/dns/zones/${z.id}`, { auto: v === 'server' ? null : v === 'auto' }),
      v === 'server' ? t('{0}: wie der Server ({1})', z.name, srvText) : v === 'auto' ? t('{0}: Änderungen gehen ab jetzt sofort zu {1}', z.name, p.name) : t('{0}: übertragen nur noch bei Bedarf', z.name), after);
    const btn = (v, label) => h('button', { class: cur === v ? 'on' : '', disabled: !canZone(z), onclick: () => { if (cur !== v) set(v); } }, label);
    return h('div', { class: 'seg dns-mode', title: t('Gilt nur für diese Zone. „Wie Server“ folgt dem Schalter im Abgleich (jetzt: {0}). Automatisch: neue und geänderte Einträge gehen wenige Sekunden nach dem Speichern zu {1}; gelöscht wird dabei nur, was der Leitstand selbst angelegt hat.', srvText, p.name) },
      h('span', { class: 'muted small dns-mode-lbl' }, t('Übertragen')),
      btn('server', t('wie Server ({0})', srvText)), btn('manual', t('bei Bedarf')), btn('auto', t('automatisch')));
  }
  // Eine einzelne Änderung übertragen (Löschen mit Rückfrage)
  // Hinweise an den Knöpfen: Titel, dann Zeilen „Schlüssel\tText“ (zweispaltig im Tooltip)
  const tipLines = (title, rows) => [title, ...rows.filter(r => r[1]).map(([k, v]) => `${k}\t${v}`)].join('\n');
  const recText = o => `${o.name} ${o.type} ${o.data}`;
  const secNote = p => (secondariesOf(p).length ? t('Der Secondary holt die Änderung danach selbst (NOTIFY/Zonenübertragung).') : '');
  function opHelp(p, o) {
    const src = srcText(o.src);
    if (o.op === 'create') return tipLines(t('Übertragen'), [
      [t('Was passiert'), t('Legt auf {0} in der Zone {1} den Eintrag „{2}“ an (TTL {3}).', p.name, o.zone, recText(o), ttlText(o.ttl))],
      [t('Warum'), src ? t('Der Plan führt ihn: {0}.', src) : t('Der Plan führt ihn, auf dem Server fehlt er.')],
      [t('Danach'), [t('Die Zeile verschwindet aus dem Abgleich.'), secNote(p)].filter(Boolean).join(' ')],
      [t('Rückgängig'), t('Im Netzplan ändern bzw. entfernen und wieder übertragen – dann löscht der Abgleich ihn.')]]);
    if (o.op === 'ttl') return tipLines(t('Übertragen'), [
      [t('Was passiert'), t('Ändert auf {0} bei „{1}“ nur die TTL: {2} → {3}. Der Inhalt bleibt.', p.name, recText(o), ttlText(o.oldTtl), ttlText(o.ttl))],
      [t('Danach'), [t('Die Zeile verschwindet aus dem Abgleich.'), secNote(p)].filter(Boolean).join(' ')],
      [t('Rückgängig'), t('TTL im Netzplan zurückstellen und wieder übertragen.')]]);
    const why = { replaced: t('Der Plan führt für {0} {1} einen anderen Inhalt – der neue Eintrag steht als „neu“ in der Liste.', o.name, o.type),
      gone: t('Der Leitstand hat ihn angelegt, im Plan gibt es ihn nicht mehr (Adresse frei, Hostname geändert oder entfernt).'),
      conflict: t('Neben einem CNAME darf derselbe Name keine anderen Einträge haben.') }[o.reason] || '';
    return tipLines(t('Löschen'), [
      [t('Was passiert'), t('Löscht auf {0} in der Zone {1} den Eintrag „{2}“. Vorher wird nachgefragt.', p.name, o.zone, recText(o))],
      [t('Warum'), [why, src ? t('Bezug: {0}.', src) : ''].filter(Boolean).join(' ')],
      [t('Danach'), [t('Der Name löst danach nicht mehr auf diesen Inhalt auf.'), secNote(p)].filter(Boolean).join(' ')],
      [t('Rückgängig'), t('Kommt der Eintrag wieder in den Plan, legt ihn das nächste Übertragen neu an. Sonst nur über eine Sicherung (Server › Sicherung).')],
      [t('Achtung'), o.reason === 'gone' ? t('Wurde die Adresse versehentlich frei (z. B. durch eine Bereinigung), erst im Netzplan wiederherstellen und dann neu vergleichen.') : '']]);
  }
  function pushOneBtn(p, o) {
    const del = o.op === 'delete' || o.op === 'remote';
    const b = busyBtn(del ? t('Löschen …') : t('Übertragen'), async () => {
      if (del && !await confirmDialog({ message: t('{0} {1} {2} auf {3} löschen?', o.name, o.type, o.data, p.name), danger: true, confirmText: t('Löschen') })) return;
      await run(() => api('POST', `${API}/dns/servers/${p.id}/push`, { keys: [o.key] }),
        r => (r.errors?.length ? t('Fehler: {0}', r.errors.join('; ')) : del ? t('{0} {1} gelöscht', o.name, o.type) : t('{0} {1} übertragen', o.name, o.type)), after);
    }, `btn small-btn${del ? ' danger' : ''}`);
    b.title = opHelp(p, o);
    return b;
  }

  function syncView() {
    const p = current();
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-sync', '', 'sm'), h('span', { class: 'dt-net' }, t('Abgleich')), h('span', { class: 'dt-name' }, p ? t('Netzplan → {0}', p.name) : '')),
        h('div', { class: 'net-chips' }, p ? modeSwitch(p) : null, h('button', { class: 'btn small-btn', title: tipLines(t('Neu vergleichen'), [[t('Was passiert'), t('Liest die Zonen von {0} neu ein und vergleicht sie mit dem aktuellen Plan. Am Server ändert sich nichts.', p?.name || 'ns1')]]), onclick: () => { diffCache = null; paint(); } }, t('Neu vergleichen')))),
      h('div', { class: 'muted dns-loading' }, t('Vergleiche Plan und Server …')));
    if (!p) { wrap.lastChild.textContent = t('Zuerst ns1 verbinden.'); return wrap; }
    const show = d => { if (wrap.isConnected) put(wrap, wrap.firstChild, ...syncBody(p, d, null)); };
    if (diffCache?.id === p.id && !diffCache.zone) show(diffCache.d);
    else api('GET', `${API}/dns/servers/${p.id}/diff`).then(d => { diffCache = { id: p.id, zone: null, d }; show(d); })
      .catch(err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // Filter und Seiten im Abgleich (bleiben beim Neuzeichnen erhalten)
  const syncF = { q: '', op: '', zone: '', type: '', rstate: 'open', page: 0, rpage: 0 };
  const SYNC_PAGE = 100;
  function pager(total, page, onPage) {
    if (total <= SYNC_PAGE) return null;
    const pages = Math.ceil(total / SYNC_PAGE);
    const pg = Math.min(page, pages - 1);
    return h('div', { class: 'dns-pager' },
      h('button', { class: 'btn small-btn', disabled: pg === 0, onclick: () => onPage(pg - 1) }, '‹'),
      h('span', { class: 'muted small' }, t('{0}–{1} von {2}', pg * SYNC_PAGE + 1, Math.min(total, (pg + 1) * SYNC_PAGE), total)),
      h('button', { class: 'btn small-btn', disabled: pg >= pages - 1, onclick: () => onPage(pg + 1) }, '›'));
  }

  function syncBody(p, dAll, zone) {
    // folgt der Mandantenauswahl oben: nur Änderungen in Zonen des gewählten Mandanten (und globalen)
    const selZ = o => !ctx.visibleTenant || ctx.visibleTenant(zoneByName(o.zone)?.tenant_id ?? null);
    dAll._picked ||= new Set(dAll.ops.filter(selZ).map(o => o.key));
    dAll._choice ||= new Map(dAll.remote.map(o => [o.key, o.ignored ? 'keep' : 'open']));
    const d = { ...dAll, ops: dAll.ops.filter(selZ), remote: dAll.remote.filter(selZ), _picked: dAll._picked, _choice: dAll._choice };
    const ops = d.ops;
    const picked = d._picked;
    const choice = d._choice;
    const opChip = o => h('span', { class: `dns-op ${o.op}` }, OPS()[o.op]);
    const textOf = o => `${o.zone} ${o.name} ${o.type} ${o.data} ${o.src ? srcText(o.src) : ''}`.toLowerCase();
    const match = o => {
      const q = syncF.q.trim().toLowerCase();
      return (!q || textOf(o).includes(q)) && (zone || !syncF.zone || o.zone === syncF.zone) && (!syncF.type || o.type === syncF.type);
    };
    const shownOps = () => ops.filter(o => match(o) && (!syncF.op || o.op === syncF.op));
    const shownRemote = () => d.remote.filter(o => match(o) && (!syncF.rstate || (syncF.rstate === 'open' ? !o.ignored : o.ignored)))
      .sort((a, b) => (a.ignored ? 1 : 0) - (b.ignored ? 1 : 0));
    const doPush = async keys => {
      if (!keys.length) return toast(t('Nichts ausgewählt'), 'error');
      const list = [...d.ops, ...d.remote].filter(o => keys.includes(o.key));
      const dels = list.filter(o => o.op === 'delete' || o.op === 'remote').length;
      if (!await confirmDialog({
        title: t('Zu {0} übertragen', p.name), danger: dels > 0, confirmText: t('Übertragen'),
        message: t('{0} Änderungen ({1} löschen) auf {2} ausführen. Der Secondary übernimmt sie automatisch.\n{3}', list.length, dels, p.name,
          list.slice(0, 12).map(o => `• ${OPS()[o.op === 'remote' ? 'delete' : o.op]}: ${o.name} ${o.type} ${o.data}`).join('\n') + (list.length > 12 ? '\n…' : ''))
      })) return;
      await run(() => api('POST', `${API}/dns/servers/${p.id}/push`, { keys }),
        r => (r.errors?.length ? t('{0} übertragen, Fehler: {1}', r.applied, r.errors.join('; ')) : t('{0} übertragen', r.applied)), after);
    };
    const runChoices = async () => {
      const was = new Map(d.remote.map(o => [o.key, o.ignored ? 'keep' : 'open']));
      const sel = v => [...choice].filter(([, x]) => x === v).map(([k]) => k);
      const keep = sel('keep').filter(k => was.get(k) !== 'keep');
      const reopen = sel('open').filter(k => was.get(k) === 'keep');
      const pull = sel('pull');
      const del = sel('delete');
      if (!keep.length && !reopen.length && !pull.length && !del.length) return toast(t('Nichts ausgewählt'), 'error');
      try {
        if (keep.length) await api('POST', `${API}/dns/servers/${p.id}/ignore`, { keys: keep, ignore: true });
        if (reopen.length) await api('POST', `${API}/dns/servers/${p.id}/ignore`, { keys: reopen, ignore: false });
        if (pull.length) {
          const r = await api('POST', `${API}/dns/servers/${p.id}/pull`, { keys: pull });
          toast(t('Übernommen: {0} Adressen neu, {1} Hostnamen, {2} weitere Namen, {3} freie Einträge', r.created, r.addresses, r.aliases, r.records));
        }
      } catch (err) { toast(err.message, 'error'); }
      if (del.length) await doPush(del);
      else await after();
    };

    // Filterleiste (gilt für beide Tabellen)
    const all = [...ops, ...d.remote];
    const zones = [...new Set(all.map(o => o.zone))].sort();
    const types = [...new Set(all.map(o => o.type))].sort();
    const search = input(syncF.q, { type: 'search', class: 'dns-search', placeholder: t('Name, Inhalt, Adresse …') });
    let deb = null;
    search.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => { syncF.q = search.value; syncF.page = 0; syncF.rpage = 0; draw(); }, 200); });
    const fSel = (opts, key) => {
      const el = selectEl(opts, syncF[key]);
      el.addEventListener('change', () => { syncF[key] = el.value; syncF.page = 0; syncF.rpage = 0; draw(); });
      return el;
    };
    const filterbar = all.length ? h('div', { class: 'ipam-tabbar dns-filterbar' }, search,
      fSel([['', t('alle Änderungen')], ['create', t('neu')], ['ttl', t('TTL ändern')], ['delete', t('löschen')]], 'op'),
      zone ? null : fSel([['', t('alle Zonen')], ...zones.map(z => [z, z])], 'zone'),
      fSel([['', t('alle Typen')], ...types.map(x => [x, x])], 'type'),
      h('span', { class: 'tb-space' }),
      h('button', { class: 'link-btn small', onclick: () => { Object.assign(syncF, { q: '', op: '', zone: '', type: '', page: 0, rpage: 0 }); search.value = ''; paint(); } }, t('Filter zurücksetzen'))) : null;

    const opsHead = h('div', { class: 'ipam-tabbar' });
    const opsBox = h('div', {});
    const remHead = h('div', { class: 'ipam-tabbar' });
    const remBox = h('div', {});
    const cols = [t('Änderung'), ...(zone ? [] : [t('Zone')]), t('Name'), t('Typ'), t('Inhalt'), 'TTL', t('Herkunft'), ''];

    function drawOps() {
      const list = shownOps();
      const pages = Math.max(1, Math.ceil(list.length / SYNC_PAGE));
      syncF.page = Math.min(syncF.page, pages - 1);
      const pageList = list.slice(syncF.page * SYNC_PAGE, (syncF.page + 1) * SYNC_PAGE);
      const nSel = ops.filter(o => picked.has(o.key)).length;
      const bulkHelp = () => {
        const sel = ops.filter(o => picked.has(o.key) && canZoneName(o.zone));
        const n = op => sel.filter(o => o.op === op).length;
        return tipLines(t('Ausgewählte übertragen'), [
          [t('Was passiert'), t('Führt die {0} angehakten Änderungen auf {1} aus: {2} neu, {3} TTL, {4} löschen. Vorher zeigt ein Dialog die Liste zur Bestätigung.', sel.length, p.name, n('create'), n('ttl'), n('delete'))],
          [t('Danach'), [t('Die übertragenen Zeilen verschwinden aus dem Abgleich.'), secNote(p)].filter(Boolean).join(' ')],
          [t('Rückgängig'), t('Neue Einträge: im Plan entfernen und wieder übertragen. Gelöschte: nur, wenn sie wieder in den Plan kommen, oder über eine Sicherung (Server › Sicherung).')],
          [t('Achtung'), n('delete') ? t('Löschungen sind mit angehakt – bei Zweifel nur „neu“ filtern (Aktion) und diese übertragen.') : '']]);
      };
      const allShownPicked = list.length > 0 && list.every(o => picked.has(o.key));
      put(opsHead, h('span', { class: 'section-title' }, t('Plan → Server ({0})', ops.length)),
        list.length !== ops.length ? h('span', { class: 'muted small' }, t('{0} gefiltert', list.length)) : null,
        h('span', { class: 'tb-space' }),
        ops.length ? h('span', { class: 'muted small' }, t('{0} ausgewählt', nSel)) : null,
        ops.some(o => canZoneName(o.zone)) ? h('button', { class: 'btn small-btn primary', disabled: !nSel, title: bulkHelp(), onclick: () => doPush(ops.filter(o => picked.has(o.key) && canZoneName(o.zone)).map(o => o.key)) }, t('Ausgewählte übertragen …')) : null);
      if (!ops.length) return put(opsBox, h('div', { class: 'ipam-empty muted' }, t('Alles übertragen – Plan und Server stimmen überein.')));
      if (!list.length) return put(opsBox, h('div', { class: 'ipam-empty muted' }, t('Nichts in dieser Auswahl.')));
      const head = h('input', { type: 'checkbox', checked: allShownPicked, title: t('Alle gefilterten aus- oder abwählen (auf allen Seiten)'),
        onchange: e => { list.forEach(o => (e.target.checked ? picked.add(o.key) : picked.delete(o.key))); drawOps(); } });
      put(opsBox, h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, head), ...cols.map(x => h('th', {}, x)))),
        h('tbody', {}, pageList.map(o => h('tr', { class: 'row' },
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: picked.has(o.key), onchange: e => { if (e.target.checked) picked.add(o.key); else picked.delete(o.key); drawOps(); } })),
          h('td', {}, opChip(o)), zone ? null : h('td', { class: 'mono small' }, o.zone),
          h('td', { class: 'mono' }, o.name), h('td', { class: 'mono' }, o.type), h('td', { class: 'mono dns-data', title: o.data }, o.data),
          h('td', { class: 'mono small num' }, o.op === 'ttl' ? `${ttlText(o.oldTtl)} → ${ttlText(o.ttl)}` : ttlText(o.ttl)),
          h('td', { class: 'small muted' }, o.op === 'delete' ? REASON()[o.reason] : srcText(o.src)),
          h('td', { class: 'nowrap' }, canZoneName(o.zone) ? pushOneBtn(p, o) : null)))))),
        pager(list.length, syncF.page, pg => { syncF.page = pg; drawOps(); }));
    }

    const remoteHelp = o => tipLines(t('Nur auf dem Server: {0}', recText(o)), [
      [t('offen'), t('Nichts passiert – der Eintrag bleibt hier zur Entscheidung stehen.')],
      [t('so lassen'), t('Bleibt auf {0} unverändert und wird künftig nicht mehr als offen gezählt. Wieder zeigen: Auswahl auf „offen“.', p.name)],
      [t('in den Plan'), t('Übernimmt ihn in den Netzplan – A/AAAA als Adresse mit Hostname, sonst als weiterer Name oder freier Eintrag. Am Server ändert sich nichts. Rückgängig: ↶ bzw. Zeitmaschine.')],
      [t('löschen'), t('Löscht ihn auf {0} (mit Nachfrage). Rückgängig nur über eine Sicherung (Server › Sicherung).', p.name)],
      [t('Ausführen'), t('Die Wahl gilt erst nach „Auswahl ausführen“.')]]);
    function drawRemote() {
      const list = shownRemote();
      const pages = Math.max(1, Math.ceil(list.length / SYNC_PAGE));
      syncF.rpage = Math.min(syncF.rpage, pages - 1);
      const pageList = list.slice(syncF.rpage * SYNC_PAGE, (syncF.rpage + 1) * SYNC_PAGE);
      const open = d.remote.filter(o => !o.ignored).length;
      const bulk = selectEl([['', t('für alle gefilterten …')], ['open', t('offen – noch entscheiden')], ['keep', t('so lassen (merken)')], ['pull', t('in den Plan übernehmen')], ['delete', t('auf dem Server löschen')]], '');
      bulk.addEventListener('change', () => { if (!bulk.value) return; list.forEach(o => choice.set(o.key, bulk.value)); drawRemote(); });
      const rs = selectEl([['open', t('offene')], ['kept', t('so gelassene')], ['', t('alle')]], syncF.rstate);
      rs.addEventListener('change', () => { syncF.rstate = rs.value; syncF.rpage = 0; drawRemote(); });
      const changed = [...choice].filter(([k, v]) => v !== (d.remote.find(o => o.key === k)?.ignored ? 'keep' : 'open')).length;
      put(remHead, h('span', { class: 'section-title' }, t('Nur auf dem Server ({0})', d.remote.length)),
        open ? h('span', { class: 'muted small' }, t('{0} offen – je Zeile entscheiden, dann ausführen', open)) : null,
        h('span', { class: 'tb-space' }),
        d.remote.length ? rs : null,
        d.remote.length && canWrite() ? bulk : null,
        d.remote.length && canWrite() ? h('button', { class: 'btn small-btn', disabled: !changed, title: tipLines(t('Auswahl ausführen'), [[t('Was passiert'), t('Führt die geänderten Entscheidungen aus: „so lassen“ und „offen“ werden gemerkt, „in den Plan“ wird übernommen, „löschen“ geht nach einer Bestätigung an {0}.', p.name)]]), onclick: runChoices }, changed ? t('Auswahl ausführen ({0}) …', changed) : t('Auswahl ausführen …')) : null);
      if (!d.remote.length) return put(remBox, h('div', { class: 'ipam-empty muted' }, t('Nichts, was nur auf dem Server steht.')));
      if (!list.length) return put(remBox, h('div', { class: 'ipam-empty muted' }, t('Nichts in dieser Auswahl.')));
      put(remBox, h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, ...[t('Aktion'), ...(zone ? [] : [t('Zone')]), t('Name'), t('Typ'), t('Inhalt'), 'TTL', ''].map(x => h('th', {}, x)))),
        h('tbody', {}, pageList.map(o => {
          const sel = selectEl([['open', t('offen – noch entscheiden')], ['keep', t('so lassen (merken)')], ['pull', t('in den Plan übernehmen')], ['delete', t('auf dem Server löschen')]], choice.get(o.key));
          sel.title = remoteHelp(o);
          sel.addEventListener('change', () => { choice.set(o.key, sel.value); drawRemote(); });
          return h('tr', { class: `row${o.ignored ? ' muted' : ' dhcp-open-row'}` }, h('td', { class: 'nowrap' }, sel),
            zone ? null : h('td', { class: 'mono small' }, o.zone), h('td', { class: 'mono' }, o.name), h('td', { class: 'mono' }, o.type), h('td', { class: 'mono dns-data', title: o.data }, o.data),
            h('td', { class: 'mono small num' }, ttlText(o.ttl)), h('td', {}, o.ignored ? h('span', { class: 'chip tiny' }, t('so gelassen')) : null));
        })))),
        pager(list.length, syncF.rpage, pg => { syncF.rpage = pg; drawRemote(); }));
    }
    const draw = () => { drawOps(); drawRemote(); };
    draw();

    const out = [
      d.errors?.length ? h('div', { class: 'dhcp-msg err' }, t('Nicht lesbar: {0}', d.errors.join('; '))) : null,
      p.auto ? h('div', { class: `dhcp-msg ${p.autoState && !p.autoState.ok ? 'err' : 'ok'}` }, t('Sofort übertragen ist eingeschaltet – Änderungen gehen wenige Sekunden nach dem Speichern zu {0}.', p.name),
        p.autoState ? ` ${p.autoState.ok ? t('Zuletzt {0}: {1} übertragen.', ago(p.autoState.at), p.autoState.applied) : t('Zuletzt {0} fehlgeschlagen: {1}', ago(p.autoState.at), t(p.autoState.error))}` : '') : null,
      d.blocked?.length ? h('div', { class: 'dhcp-msg warn' }, t('{0} Einträge mit Fehlern werden nicht übertragen – siehe Prüfung.', d.blocked.length), ' ',
        h('button', { class: 'link-btn', onclick: () => { checkFilter = 'error'; setSection('check'); } }, t('Prüfung öffnen'))) : null,
      filterbar, opsHead, opsBox, remHead, remBox,
      h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Wie der Abgleich arbeitet')),
        h('ul', {},
          h('li', {}, t('Plan → Server: was der Netzplan erzeugt (Adressen, weitere Namen, freie Einträge, Delegationen), aber auf dem Server fehlt oder anders ist.')),
          h('li', {}, t('Gelöscht wird nur, was der Leitstand selbst angelegt hat oder was ein Name/Typ ersetzt, den der Plan führt.')),
          h('li', {}, t('Nur auf dem Server: alles andere – so lassen (wird gemerkt), in den Plan übernehmen (A-Einträge werden zu Adressen mit Hostname) oder löschen.')),
          h('li', {}, t('SOA, NS der Zonen und die Adressen der Nameserver verwaltet der Agent selbst – sie tauchen hier nicht auf.'))))
    ];
    return out.filter(Boolean);
  }

  // ---------- Zonen ----------

  function zonesView() {
    const p = current();
    const zones = zonesOf(p);
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-folder-network-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Zonen')), h('span', { class: 'dt-name' }, p ? p.name : '')),
        h('div', { class: 'net-chips' }, p && canWrite() ? h('button', { class: 'btn small-btn primary', onclick: () => zoneDialog(p) }, t('Zone anlegen …')) : null)));
    if (!p) { add(wrap, h('div', { class: 'ipam-empty muted' }, t('Zuerst ns1 verbinden.'))); return wrap; }
    const counts = new Map();
    const tbody = h('tbody', {}, zones.map(z => h('tr', { class: `row${z.present ? '' : ' muted'}`, onclick: () => setSection(`z:${z.id}`) },
      h('td', { class: 'mono net-link' }, z.name), h('td', {}, z.reverse ? t('Reverse') : t('Vorwärts')),
      tenantList().length ? h('td', { class: 'small' }, z.tenant_id ? h('span', { class: 'chip tiny' }, tenantName(z.tenant_id)) : h('span', { class: 'muted' }, t('global'))) : null,
      h('td', { class: 'num mono', dataset: { zone: z.name } }, '…'),
      h('td', { class: 'num mono' }, String(data.records.filter(r => r.zone_id === z.id).length)),
      h('td', { class: 'mono small' }, z.ttl ? ttlText(z.ttl) : t('Standard')),
      h('td', {}, !z.present ? h('span', { class: 'chip tiny warn' }, t('fehlt auf dem Server')) : z.managed ? h('span', { class: 'chip tiny ok' }, t('verwaltet')) : h('span', { class: 'chip tiny' }, t('nur angezeigt'))),
      h('td', { class: 'small' }, !z.managed ? '–' : z.auto === null || z.auto === undefined ? h('span', { class: 'muted' }, t('wie Server')) : z.auto ? h('span', { class: 'chip tiny ok' }, t('automatisch')) : h('span', { class: 'chip tiny' }, t('bei Bedarf'))),
      h('td', { class: 'mono num small' }, z.serial ?? '–'))));
    add(wrap, 
      helpBox(t('Vorwärts-Zonen (my.home) beantworten „Name → IP“, Reverse-Zonen (1.168.192.in-addr.arpa) „IP → Name“. Ist eine Zone „nur angezeigt“, lässt der Netzplan ihre Einträge in Ruhe.')),
      zones.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, ...[t('Zone'), t('Art'), ...(tenantList().length ? [t('Mandant')] : []), t('Einträge aus dem Plan'), t('Freie Einträge'), 'TTL', t('Status'), t('Übertragen'), t('Seriennummer')].map(x => h('th', {}, x)))), tbody))
        : h('div', { class: 'ipam-empty muted' }, t('Noch keine Zonen.')),
      infra() && secondariesOf(p).length ? h('div', { class: 'section-title dns-gap' }, t('Gleichstand der Zonen')) : null, infra() && secondariesOf(p).length ? zoneSyncBox(p) : null,
      canWrite() ? h('div', { class: 'section-title dns-gap' }, t('Vorschläge')) : null, canWrite() ? zoneSuggest(p) : null);
    plan().then(pl => {
      for (const r of pl.records) counts.set(r.zone, (counts.get(r.zone) || 0) + (r.src.kind === 'rec' ? 0 : 1));
      tbody.querySelectorAll('td[data-zone]').forEach(td => { td.textContent = String(counts.get(td.dataset.zone) || 0); });
    }).catch(() => {});
    return wrap;
  }

  function zoneDialog(p, z = null) {
    const name = input(z?.name || '', { class: 'mono', placeholder: 'my.home', disabled: !!z });
    const ttl = input(z?.ttl ? ttlText(z.ttl) : '', { class: 'mono', placeholder: t('Standard ({0})', ttlText(p.settings?.default_ttl || 3600)) });
    const managed = h('input', { type: 'checkbox', checked: z ? z.managed : true });
    const note = input(z?.note || '', { placeholder: t('optional') });
    // mehrere Serverpaare: beim Anlegen wählen, auf welchem Primary die Zone liegt
    const pairSel = !z && primaries().length > 1 ? selectEl(primaries().map(sv => [String(sv.id), pairLabel(sv)]), String(p.id)) : null;
    managed.disabled = !canWrite();
    // Mandant der Zone: nur die Infrastruktur legt ihn fest; neue Reverse-Zonen bekommen einen Vorschlag aus den Netzen
    const tenant = selectEl([['', t('global (alle mit globalen Rechten)')], ...tenantList().map(x => [String(x.id), x.name])], z?.tenant_id ? String(z.tenant_id) : '');
    tenant.disabled = !canWrite();
    let tenantTouched = !!z;
    tenant.addEventListener('change', () => { tenantTouched = true; });
    let gDeb = null;
    const guess = () => {
      clearTimeout(gDeb);
      gDeb = setTimeout(async () => {
        if (tenantTouched || !name.value.trim()) return;
        try { const g = await api('GET', `${API}/dns/zones/guess-tenant?name=${encodeURIComponent(name.value.trim())}`); if (!tenantTouched) tenant.value = g.tenant_id ? String(g.tenant_id) : ''; } catch { /* egal */ }
      }, 300);
    };
    if (!z) name.addEventListener('input', guess);
    const revHint = h('div', { class: 'help' });
    name.addEventListener('input', () => {
      const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(\.0)?(\/24)?$/.exec(name.value.trim());
      revHint.textContent = m ? t('Für das Netz {0}.{1}.{2}.0/24 heißt die Reverse-Zone {3}', m[1], m[2], m[3], `${m[3]}.${m[2]}.${m[1]}.in-addr.arpa`) : '';
      if (m) revHint.append(' ', h('button', { class: 'link-btn', onclick: () => { name.value = `${m[3]}.${m[2]}.${m[1]}.in-addr.arpa`; revHint.textContent = ''; guess(); } }, t('übernehmen')));
    });
    modal(z ? t('Zone {0}', z.name) : t('Zone anlegen'), h('div', {},
      field(t('Name'), name, z ? null : t('z. B. my.home oder für 192.168.1.x: 1.168.192.in-addr.arpa')), revHint,
      pairSel ? field(t('Serverpaar'), pairSel, t('Auf welchem Primary die Zone liegt – seine Secondaries übernehmen sie automatisch.')) : null,
      field(t('TTL der Einträge'), ttl, t('Wie lange Clients einen Eintrag zwischenspeichern: 5m, 1h, 1d … Leer = Standard des Servers. Kurz = Änderungen wirken schnell, lang = weniger Anfragen.')),
      h('label', { class: 'check-row' }, managed, h('span', {}, t('Vom Netzplan verwalten'), h('span', { class: 'muted small' }, ' – ', t('aus: Einträge der Zone werden nur angezeigt, nicht abgeglichen')))),
      tenantList().length ? field(t('Mandant'), tenant, t('Wer die Zone sehen und ihre Einträge pflegen und übertragen darf. Global: alle mit globalen Rechten.')) : null,
      field(t('Notiz'), note)), t('Speichern'), m => run(
      () => {
        const infraPart = canWrite() ? { managed: managed.checked, ...(tenantList().length ? { tenant_id: tenant.value || null } : {}) } : {};
        return z ? api('PUT', `${API}/dns/zones/${z.id}`, { ttl: ttl.value, note: note.value, ...infraPart })
          : api('POST', `${API}/dns/servers/${pairSel ? pairSel.value : p.id}/zones`, { name: name.value, ttl: ttl.value, note: note.value, ...(tenantTouched && tenantList().length ? { tenant_id: tenant.value || null } : {}) });
      },
      z ? t('Zone gespeichert') : t('Zone {0} angelegt', name.value), async r => { m.close(); await after(); if (!z && r?.id) setSection(`z:${r.id}`); }));
  }

  async function removeZoneDialog(z) {
    let u = { generated: 0, extra: 0 };
    try { u = await api('GET', `${API}/dns/zones/${z.id}/usage`); } catch { /* egal */ }
    const purge = h('input', { type: 'checkbox' });
    const ok = await confirmDialog({
      title: t('Zone {0} löschen', z.name), danger: true, confirmText: t('Zone löschen'),
      message: h('div', {},
        h('p', {}, t('Die Zone verschwindet von ns1 und kurz darauf von ns2. Clients bekommen für diese Namen dann keine Antwort mehr.')),
        u.generated ? h('p', {}, t('{0} Einträge aus dem Netzplan (Adressen, weitere Namen) landen dann in keiner Zone – die Adressen selbst bleiben unverändert.', u.generated)) : null,
        u.extra ? h('p', {}, t('{0} freie Einträge dieser Zone werden mit gelöscht.', u.extra)) : null,
        h('label', { class: 'check-row' }, purge, h('span', {}, t('Zonendatei sofort löschen'), h('span', { class: 'muted small' }, ' – ', t('sonst bleibt sie im Papierkorb des Agenten'))))),
    });
    if (!ok) return;
    await run(() => api('DELETE', `${API}/dns/zones/${z.id}${purge.checked ? '?purge=1' : ''}`), t('Zone {0} gelöscht', z.name), async () => { setSection('zones'); await after(); });
  }

  // Zone im Detail: alle Einträge (aus dem Plan, frei, nur auf dem Server) mit Zustand
  function zoneView(z) {
    const p = data.servers.find(s => s.id === z.server_id);
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon(z.reverse ? 'mdi-swap-horizontal' : 'mdi-web', '', 'sm'), h('span', { class: 'dt-net mono' }, z.name),
          h('span', { class: 'dt-name' }, [z.reverse ? t('Reverse-Zone') : t('Vorwärts-Zone'), z.serial ? t('Seriennummer {0}', z.serial) : '', z.ttl ? `TTL ${ttlText(z.ttl)}` : ''].filter(Boolean).join(' · '))),
        h('div', { class: 'net-chips' },
          p && z.managed ? zoneModeSwitch(p, z) : null,
          canZone(z) && z.present ? h('button', { class: 'btn small-btn primary', onclick: () => recordDialog(z) }, t('Eintrag hinzufügen …')) : null,
          canZone(z) ? h('button', { class: 'btn small-btn', onclick: () => zoneDialog(p, z) }, t('Einstellungen …')) : null,
          canWrite() ? h('button', { class: 'btn small-btn danger', onclick: () => removeZoneDialog(z) }, t('Löschen …')) : null)),
      !z.present ? h('div', { class: 'dhcp-msg warn' }, t('Die Zone gibt es auf {0} nicht (mehr).', p?.name || 'ns1'), ' ',
        canWrite() ? busyBtn(t('Wieder anlegen'), () => run(() => api('POST', `${API}/dns/servers/${p.id}/zones`, { name: z.name }), t('Zone {0} angelegt', z.name), after)) : null) : null,
      !z.managed ? h('div', { class: 'dhcp-msg warn' }, t('Diese Zone wird nur angezeigt – der Netzplan überträgt nichts. Unter „Einstellungen“ einschalten.')) : null,
      h('div', { class: 'muted dns-loading' }, t('Lade Einträge …')));
    if (!z.present) { wrap.lastChild.remove(); return wrap; }
    const load = async () => {
      const [pl, d] = await Promise.all([plan(), diffCache?.id === p.id && diffCache.zone === z.name ? diffCache.d : api('GET', `${API}/dns/servers/${p.id}/diff?zone=${encodeURIComponent(z.name)}`)]);
      diffCache = { id: p.id, zone: z.name, d };
      return { pl, d };
    };
    load().then(({ pl, d }) => { if (wrap.isConnected) put(wrap, ...[...wrap.children].slice(0, -1), ...zoneBody(z, p, pl, d)); })
      .catch(err => wrap.lastChild.replaceWith(h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  function zoneBody(z, p, pl, d) {
    const opBy = new Map(d.ops.map(o => [`${o.name}\t${o.type}\t${o.data}`, o]));
    const rows = [];
    for (const r of pl.records.filter(x => x.zone === z.name)) {
      const o = opBy.get(`${r.name}\t${r.type}\t${r.data}`);
      rows.push({ ...r, state: r.blocked && !['dup', 'ptr_multi'].includes(r.blocked) ? 'err' : r.blocked ? 'skip' : o?.op === 'create' ? 'new' : o?.op === 'ttl' ? 'ttl' : 'ok', op: o });
    }
    for (const o of d.ops.filter(x => x.op === 'delete')) rows.push({ ...o, state: 'del', src: { kind: 'server' } });
    for (const o of d.remote) rows.push({ ...o, state: o.ignored ? 'kept' : 'remote', src: { kind: 'server' } });
    const recs = new Map(data.records.filter(r => r.zone_id === z.id).map(r => [r.id, r]));
    const STATE = { ok: t('übertragen'), new: t('neu'), ttl: t('TTL anders'), del: t('wird gelöscht'), remote: t('nur auf dem Server'), kept: t('so gelassen'), err: t('Fehler'), skip: t('doppelt') };
    const types = [...new Set(rows.map(r => r.type))].sort();
    const q = zoneFilter.q.trim().toLowerCase();
    const shown = rows.filter(r => (!zoneFilter.type || r.type === zoneFilter.type) && (!zoneFilter.state || r.state === zoneFilter.state || (zoneFilter.state === 'open' && !['ok', 'kept', 'skip'].includes(r.state)))
      && (!q || `${r.name} ${r.data} ${r.src?.label || ''}`.toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.type.localeCompare(b.type));
    const rel = n => (n === z.name ? '@' : n.endsWith(`.${z.name}`) ? n.slice(0, -z.name.length - 1) : n);
    const search = input(zoneFilter.q, { type: 'search', class: 'dns-search', placeholder: t('Name, Inhalt, Adresse …') });
    search.addEventListener('keydown', e => { if (e.key === 'Enter') { zoneFilter.q = search.value; paint(); } });
    search.addEventListener('search', () => { zoneFilter.q = search.value; paint(); });
    const typeSel = selectEl([['', t('alle Typen')], ...types.map(x => [x, x])], zoneFilter.type);
    typeSel.addEventListener('change', () => { zoneFilter.type = typeSel.value; paint(); });
    const stateSel = selectEl([['', t('alle Zustände')], ['open', t('offen (noch zu übertragen)')], ...Object.entries(STATE)], zoneFilter.state);
    stateSel.addEventListener('change', () => { zoneFilter.state = stateSel.value; paint(); });
    const open = d.ops.length;
    const srcCell = r => {
      const s = r.src || {};
      if (s.kind === 'addr') return h('td', {}, h('button', { class: 'link-btn small', title: t('Adresse im Netzplan öffnen'), onclick: e => { e.stopPropagation(); ctx.openAddress(s.id); } }, s.alias ? t('weiterer Name von {0}', s.label) : s.ptr ? t('PTR von {0}', s.label) : s.label),
        s.domainFrom ? h('span', { class: 'muted small', title: t('Domain kommt von: {0}', { addr: t('Adresse'), net: t('Netz {0}', s.domainNet), space: t('Bereich') }[s.domainFrom]) }, ` · ${{ addr: t('Adresse'), net: t('Netz'), space: t('Bereich') }[s.domainFrom]}`) : null);
      if (s.kind === 'rec') return h('td', { class: 'small' }, t('freier Eintrag'), s.comment ? h('span', { class: 'muted' }, ` · ${s.comment}`) : null);
      if (s.kind === 'deleg') return h('td', { class: 'small muted' }, t('Delegation der Unterzone'));
      return h('td', { class: 'small muted' }, r.state === 'del' ? REASON()[r.reason] : t('Server'));
    };
    const tbody = h('tbody', {}, shown.slice(0, 2000).map(r => {
      const rec = r.src?.kind === 'rec' ? recs.get(r.src.id) : null;
      return h('tr', { class: `row dns-st-${r.state}`, onclick: () => { if (rec && canZone(z)) recordDialog(z, rec); } },
        h('td', { class: 'mono' }, rel(r.name)), h('td', { class: 'mono' }, r.type), h('td', { class: 'mono dns-data', title: r.data }, r.data),
        h('td', { class: 'mono small num' }, r.state === 'ttl' ? `${ttlText(r.op.oldTtl)} → ${ttlText(r.ttl)}` : ttlText(r.ttl)),
        srcCell(r),
        h('td', {}, h('span', { class: `dns-state ${r.state}`, title: r.blocked && r.state === 'err' ? t('Siehe Prüfung') : '' }, STATE[r.state])),
        h('td', { class: 'nowrap' }, canZone(z) && ['new', 'ttl', 'del'].includes(r.state) ? pushOneBtn(p, r.state === 'del' ? r : r.op) : null,
          rec && canZone(z) ? h('button', { class: 'icon-btn', title: t('Löschen'), onclick: async e => {
          e.stopPropagation();
          if (!await confirmDialog({ message: t('Freien Eintrag {0} {1} {2} löschen?', rel(r.name), r.type, r.data), danger: true })) return;
          run(() => api('POST', `${API}/dns/records/delete`, { ids: [rec.id] }), t('Eintrag gelöscht'), after);
        } }, svgIcon('trash')) : null));
    }));
    const issues = visibleIssues(pl.issues).filter(i => (i.refs || []).some(r => r.fqdn?.endsWith(z.name)) || i.args.some(a => String(a).endsWith(z.name)));
    return [
      h('div', { class: 'ipam-tabbar dns-filterbar' }, search, typeSel, stateSel, h('span', { class: 'tb-space' }),
        h('span', { class: 'muted small' }, t('{0} von {1}', shown.length, rows.length)),
        open && canZone(z) ? busyBtn(t('{0} Änderungen übertragen', open), async () => {
          if (!await confirmDialog({ title: t('Zone {0} übertragen', z.name), message: t('{0} Änderungen dieser Zone auf {1} ausführen?', open, p.name), confirmText: t('Übertragen'), danger: d.ops.some(o => o.op === 'delete') })) return;
          await run(() => api('POST', `${API}/dns/servers/${p.id}/push`, { keys: d.ops.map(o => o.key) }), r => t('{0} übertragen', r.applied), after);
        }, 'btn small-btn primary') : null),
      issues.length ? h('details', { class: 'dns-zone-issues' }, h('summary', {}, t('{0} Hinweise zu dieser Zone', issues.length)), h('div', { class: 'dns-issues' }, issues.map(i => h('div', { class: `dns-issue ${i.level}` }, levelChip(i.level), h('div', { class: 'dns-issue-body' }, issueText(i)))))) : null,
      rows.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dns-rec-table' },
        h('thead', {}, h('tr', {}, ...[t('Name'), t('Typ'), t('Inhalt'), 'TTL', t('Herkunft'), t('Zustand'), ''].map(x => h('th', {}, x)))), tbody))
        : h('div', { class: 'ipam-empty muted' }, t('Noch keine Einträge. Adressen mit Hostname in einem Bereich/Netz mit dieser Domain erscheinen hier automatisch; MX, TXT … über „Eintrag hinzufügen“.')),
      shown.length > 2000 ? h('div', { class: 'muted small' }, t('{0} weitere – Suche verwenden', shown.length - 2000)) : null,
      d.remote.length ? h('div', { class: 'muted small dns-gap' }, t('Einträge „nur auf dem Server“ entscheidest du im Abgleich.'), ' ', h('button', { class: 'link-btn', onclick: () => setSection('sync') }, t('Abgleich öffnen'))) : null
    ].filter(Boolean);
  }

  function recordDialog(z, rec = null) {
    const name = input(rec?.name || '', { class: 'mono', placeholder: t('@, www, *, _sip._tcp …') });
    const type = selectEl(RECORD_TYPES.map(x => [x, x]), rec?.type || (z.reverse ? 'PTR' : 'A'));
    const value = h('textarea', { rows: 2, class: 'mono' }, rec ? (rec.type === 'TXT' ? rec.data : rec.data) : '');
    const ttl = input(rec?.ttl !== null && rec?.ttl !== undefined ? ttlText(rec.ttl) : '', { class: 'mono', placeholder: t('Standard der Zone') });
    const comment = input(rec?.comment || '', { placeholder: t('optional, z. B. wofür') });
    const enabled = h('input', { type: 'checkbox', checked: rec ? !!rec.enabled : true });
    const help = h('div', { class: 'help' });
    const preview = h('div', { class: 'dns-preview mono small' });
    const paintHelp = () => {
      help.textContent = TYPE_HELP()[type.value] || '';
      const err = value.value.trim() ? checkData(type.value, value.value) : '';
      const ttlv = parseTtl(ttl.value);
      const fq = !name.value.trim() || name.value.trim() === '@' ? z.name : name.value.trim().endsWith('.') ? name.value.trim().slice(0, -1) : `${name.value.trim()}.${z.name}`;
      put(preview, err ? h('span', { class: 'bad' }, t(err)) : Number.isNaN(ttlv) ? h('span', { class: 'bad' }, t('TTL: Sekunden oder 5m, 1h, 1d')) : `${fq}.  ${ttlv ?? ''}  IN  ${type.value}  ${value.value.trim()}`);
    };
    [name, value, ttl].forEach(el => el.addEventListener('input', paintHelp));
    type.addEventListener('change', paintHelp);
    paintHelp();
    const extra = rec ? [h('button', { class: 'btn danger', onclick: async () => {
      if (!await confirmDialog({ message: t('Freien Eintrag {0} {1} löschen?', rec.name, rec.type), danger: true })) return;
      m.close();
      run(() => api('POST', `${API}/dns/records/delete`, { ids: [rec.id] }), t('Eintrag gelöscht'), after);
    } }, t('Löschen'))] : [];
    const m = modal(rec ? t('Eintrag bearbeiten') : t('Eintrag in {0}', z.name), h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), name, t('relativ zur Zone („@“ = {0}); mit Punkt am Ende vollständig', z.name)), field(t('Typ'), type)),
      field(t('Inhalt'), value), help,
      h('div', { class: 'ipam-two' }, field('TTL', ttl, t('leer = Standard der Zone')), field(t('Notiz'), comment)),
      h('label', { class: 'check-row' }, enabled, h('span', {}, t('aktiv'), h('span', { class: 'muted small' }, ' – ', t('aus: bleibt gespeichert, wird aber nicht übertragen')))),
      preview,
      h('p', { class: 'muted small' }, t('A/AAAA und PTR für Geräte besser direkt an der Adresse im Netzplan pflegen (Hostname, weitere Namen) – dann bleiben IP und Name immer zusammen.'))),
    t('Speichern'), mm => run(
      () => (rec ? api('PUT', `${API}/dns/records/${rec.id}`, { name: name.value || '@', type: type.value, data: value.value, ttl: ttl.value, comment: comment.value, enabled: enabled.checked })
        : api('POST', `${API}/dns/zones/${z.id}/records`, { name: name.value || '@', type: type.value, data: value.value, ttl: ttl.value, comment: comment.value, enabled: enabled.checked })),
      rec ? t('Eintrag gespeichert') : t('Eintrag angelegt'), async () => { mm.close(); await after(); }), { extra, wide: true });
    setTimeout(() => name.focus(), 50);
  }

  // ---------- Server ----------

  const TABS = () => [['status', t('Status')], ['settings', t('Einstellungen')], ['stats', t('Statistik')], ['backup', t('Sicherung')], ['conn', t('Verbindung')]];
  function serverView(s) {
    const tabs = h('div', { class: 'seg dns-tabs' }, TABS().map(([id, label]) => h('button', { class: srvTab === id ? 'on' : '', onclick: () => { srvTab = id; try { localStorage.setItem(SRV_TAB_KEY, id); } catch { /* egal */ } paint(); } }, label)));
    const body = h('div', { class: 'dns-srv-body' });
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, dot(s), h('span', { class: 'dt-net' }, s.name), h('span', { class: 'dt-name' }, `${roleText(s.role)} · ${hostOf(s.url)}`)),
        h('div', { class: 'net-chips' }, busyBtn(t('Abfragen'), () => run(() => api('POST', `${API}/dns/servers/${s.id}/refresh`), null, after)))),
      tabs, body);
    const fill = { status: statusTab, settings: settingsTab, stats: statsTab, backup: backupTab, conn: connTab }[srvTab] || statusTab;
    body.append(...[fill(s)].flat().filter(Boolean));
    return wrap;
  }

  // Agent aktualisieren: Knopf zeigt, dass es läuft (Hochladen, Neustart, Warten auf die neue Version)
  function updBtn(s, label, okMsg) {
    const b = h('button', { class: 'btn small-btn' }, label);
    b.addEventListener('click', async e => {
      e.stopPropagation();
      if (b.disabled) return;
      b.disabled = true;
      const t0 = Date.now();
      const tick = () => { if (b.isConnected) put(b, h('span', { class: 'probe-spin' }), ` ${t('{0} wird aktualisiert … {1} s', s.name, Math.round((Date.now() - t0) / 1000))}`); };
      tick();
      const iv = setInterval(tick, 1000);
      try { await run(() => api('POST', `${API}/dns/servers/${s.id}/agent-update`), okMsg, after); } finally { clearInterval(iv); if (b.isConnected) { b.disabled = false; b.textContent = label; } }
    });
    return b;
  }
  function statusTab(s) {
    const st = s.status;
    const out = [];
    if (s.error) out.push(h('div', { class: 'dhcp-msg err' }, t('Nicht erreichbar: {0}', t(s.error))));
    out.push(nameWarn(s));
    if (s.updating) out.push(h('div', { class: 'dhcp-msg' }, h('span', { class: 'probe-spin' }), ' ', t('Agent wird aktualisiert – der Leitstand wartet, bis die neue Version antwortet …')));
    else if (s.agentOld) out.push(h('div', { class: 'dhcp-msg warn' }, t('Agent {0} – im Leitstand ist {1} enthalten.', s.agent, s.agentLatest), ' ',
      canWrite() ? updBtn(s, t('Jetzt aktualisieren'), r => t('Agent {0} → {1}', r.from, r.to)) : null,
      s.autoUpdate && !s.autoUpdate.ok ? h('div', { class: 'small' }, t('Automatisches Update fehlgeschlagen: {0}', s.autoUpdate.error)) : null));
    if (!st) { out.push(h('div', { class: 'muted' }, t('Noch kein Status – „Abfragen“.'))); return out; }
    out.push(h('div', { class: 'info-grid dns-info' },
      ...[[t('BIND'), st.running ? t('läuft') : t('läuft nicht')], [t('Version'), (st.bind || '').replace(/\(.*$/, '').trim()], [t('Agent'), s.agent], [t('Rolle'), roleText(s.role)],
        [t('Zonen'), String((st.zones || []).length)], [t('Forwarder'), (st.forwarders || []).join(', ') || t('keine (Root-Server)')],
        s.role === 'secondary' ? [t('Primary'), st.primary ? `${st.primary.ip}:${st.primary.port || 53}` : '–'] : [t('Secondaries'), (st.secondaries || []).map(x => x.ip || x).join(', ') || '–'],
        [t('Abgefragt'), s.statusAt ? when(s.statusAt) : '–']]
        .map(([k, v]) => h('div', { class: 'info-item' }, h('span', { class: 'info-key' }, k), h('span', { class: 'info-val' }, v)))));
    out.push(h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Zonen auf diesem Server')), h('span', { class: 'tb-space' }),
      busyBtn(t('Konfiguration prüfen'), async () => {
        try { const r = await api('GET', `${API}/dns/servers/${s.id}/check`); toast(r.ok ? t('named-checkconf: alles in Ordnung') : t('Fehler: {0}', r.output), r.ok ? undefined : 'error'); } catch (err) { toast(err.message, 'error'); }
      })));
    out.push((st.zones || []).length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Zone')), h('th', { class: 'num' }, t('Seriennummer')))),
      h('tbody', {}, st.zones.map(z => h('tr', {}, h('td', { class: 'mono' }, z.name), h('td', { class: 'mono num' }, z.serial ?? '–'))))))
      : h('div', { class: 'muted small' }, t('Keine Zonen.')));
    if (Array.isArray(st.rndc)) out.push(h('details', { class: 'dhcp-howto' }, h('summary', {}, t('rndc status')), h('pre', { class: 'dns-code' }, st.rndc.join('\n'))));
    return out;
  }

  // Einstellungen mit Erklärung je Feld; für Primary und Secondary (Nameserver/SOA nur Primary)
  function settingsTab(s) {
    const box = h('div', { class: 'dns-form' }, h('div', { class: 'muted dns-loading' }, t('Lade Einstellungen …')));
    api('GET', `${API}/dns/servers/${s.id}/settings`).then(st => {
      const ro = !canWrite();
      const fw = input((st.forwarders || []).join(', '), { class: 'mono', placeholder: '192.168.11.91', disabled: ro });
      const fwOnly = h('input', { type: 'checkbox', checked: !!st.forward_only, disabled: ro });
      const rec = h('input', { type: 'checkbox', checked: st.recursion !== false, disabled: ro });
      const aq = h('textarea', { rows: 2, class: 'mono', disabled: ro }, (st.allow_query || []).join(', '));
      const ar = h('textarea', { rows: 2, class: 'mono', disabled: ro }, (st.allow_recursion || []).join(', '));
      const dnssec = selectEl([['auto', t('automatisch (empfohlen)')], ['yes', t('ja, mit eigenen Schlüsseln')], ['no', t('aus')]], st.dnssec_validation || 'auto');
      const ttl = input(ttlText(st.default_ttl || 3600), { class: 'mono', disabled: ro });
      const cache = input(String(st.max_cache_mb ?? 256), { type: 'number', min: 32, max: 16384, class: 'dns-num', disabled: ro || st.max_cache_mb === undefined });
      const fzRows = [];
      const fzList = h('div', { class: 'dns-fz-list' });
      const addFz = (z = { name: '', forwarders: [], mode: 'only' }) => {
        const nm = input(z.name, { class: 'mono', placeholder: 'firma.local', disabled: ro });
        const ips = input((z.forwarders || []).join(', '), { class: 'mono', placeholder: '10.0.0.1, 10.0.0.2', disabled: ro });
        const mode = selectEl([['only', t('nur diese Server')], ['first', t('zuerst diese, dann normal')]], z.mode || 'only');
        const r = { nm, ips, mode };
        const el = h('div', { class: 'dns-fz-row' }, nm, ips, mode, ro ? null : h('button', { class: 'icon-btn', title: t('Entfernen'), onclick: () => { fzRows.splice(fzRows.indexOf(r), 1); el.remove(); } }, svgIcon('close')));
        fzRows.push(r);
        fzList.append(el);
      };
      (st.forward_zones || []).forEach(addFz);
      const isPrim = st.role === 'primary';
      const nsRows = [];
      const nsList = h('div', { class: 'dns-ns-list' });
      const addNs = (n = { name: '', ip: '' }) => {
        const nm = input(String(n.name || '').replace(/\.$/, ''), { class: 'mono', placeholder: 'ns1.my.home', disabled: ro });
        const ip = input(n.ip || '', { class: 'mono', placeholder: '192.168.5.53', disabled: ro });
        const r = { nm, ip };
        const el = h('div', { class: 'dns-ns-row' }, nm, ip, ro ? null : h('button', { class: 'icon-btn', title: t('Entfernen'), onclick: () => { nsRows.splice(nsRows.indexOf(r), 1); el.remove(); } }, svgIcon('close')));
        nsRows.push(r);
        nsList.append(el);
      };
      (st.nameservers || []).forEach(addNs);
      const soa = st.soa || {};
      const soaIn = Object.fromEntries(['refresh', 'retry', 'expire', 'minimum'].map(k => [k, input(ttlText(soa[k]), { class: 'mono', disabled: ro })]));
      const rname = input(soa.rname || 'hostmaster', { class: 'mono', disabled: ro });
      const section = (title, ...kids) => h('div', { class: 'dns-set-sec' }, h('div', { class: 'section-title' }, title), ...kids);
      const save = () => saveSettings(s, {
        forwarders: fw.value, forward_only: fwOnly.checked, recursion: rec.checked, allow_query: aq.value, allow_recursion: ar.value, dnssec_validation: dnssec.value,
        ...(st.max_cache_mb !== undefined ? { max_cache_mb: cache.value } : {}),
        forward_zones: fzRows.filter(r => r.nm.value.trim()).map(r => ({ name: r.nm.value, forwarders: r.ips.value, mode: r.mode.value })),
        ...(isPrim ? { default_ttl: ttl.value, nameservers: nsRows.filter(r => r.nm.value.trim()).map(r => ({ name: r.nm.value, ip: r.ip.value })), soa: { ...Object.fromEntries(Object.entries(soaIn).map(([k, el]) => [k, el.value])), rname: rname.value } } : {})
      });
      put(box, 
        s.role === 'secondary' ? helpBox(t('Zonen und Einträge kommen beim Secondary automatisch vom Primary. Weiterleitungen und Zugriffsregeln gelten je Server – am besten bei beiden gleich einstellen.')) : null,
        section(t('Weiterleitung ins Internet'),
          field(t('Forwarder'), fw, t('Namen, für die der Server nicht selbst zuständig ist, fragt er hier nach (z. B. Pi-hole oder Router). Leer = selbst über die Root-Server auflösen.')),
          h('label', { class: 'check-row' }, fwOnly, h('span', {}, t('Nur über die Forwarder auflösen'), h('span', { class: 'muted small' }, ' – ', t('aus: antworten die Forwarder nicht, fragt der Server selbst im Internet (empfohlen)'))))),
        section(t('Bedingte Weiterleitungen (Conditional Forwarding)'),
          h('p', { class: 'muted small' }, t('Anfragen für eine bestimmte Domain an bestimmte DNS-Server – z. B. firma.local über VPN an 10.0.0.1, plex.direct an 8.8.8.8, die Fritzbox-Domain fritz.box an den Router. Gilt auch für alle Namen darunter.')),
          h('div', { class: 'dns-fz-head muted small' }, h('span', {}, t('Domain')), h('span', {}, t('DNS-Server')), h('span', {}, t('Modus'))),
          fzList, ro ? null : h('button', { class: 'btn small-btn', onclick: () => addFz() }, t('+ Weiterleitung'))),
        section(t('Zugriff'),
          h('label', { class: 'check-row' }, rec, h('span', {}, t('Rekursion'), h('span', { class: 'muted small' }, ' – ', t('auch fremde Namen (Internet) für Clients auflösen. Aus = nur eigene Zonen beantworten.')))),
          field(t('Abfragen erlaubt von'), aq, t('Netze, die den Server überhaupt fragen dürfen. Standard: private Netze. Nicht ins Internet öffnen!')),
          field(t('Rekursion erlaubt von'), ar, t('Netze, für die der Server fremde Namen auflöst. Meist gleich wie oben.')),
          field(t('DNSSEC-Prüfung'), dnssec, t('Prüft Signaturen der Antworten aus dem Internet. „automatisch“ ist richtig – nur bei Problemen mit sehr alten Forwardern ausschalten.'))),
        section(t('Speicher'),
          field(t('Cache höchstens (MB)'), cache, st.max_cache_mb === undefined ? t('Ab Agent 1.5 – bitte aktualisieren.')
            : t('Obergrenze für zwischengespeicherte Antworten. Ohne Grenze nimmt BIND bis zu 90 % des Arbeitsspeichers – dann fehlt der Platz beim Neuladen der Filterlisten. 256 MB reichen für ein Heimnetz gut.'))),
        isPrim ? section(t('Nameserver der Zonen'),
          h('p', { class: 'muted small' }, t('Stehen als NS-Einträge in jeder Zone. Änderungen übernimmt der Agent sofort in alle Zonen; liegen die Namen in einer eigenen Zone, setzt er auch die passenden A-Einträge.')),
          h('div', { class: 'dns-ns-head muted small' }, h('span', {}, t('Name')), h('span', {}, t('IP-Adresse'))),
          nsList, ro ? null : h('button', { class: 'btn small-btn', onclick: () => addNs() }, t('+ Nameserver'))) : null,
        isPrim ? section(t('Zeiten'),
          field(t('Standard-TTL'), ttl, t('Wie lange Clients Einträge zwischenspeichern, wenn die Zone nichts anderes sagt. 1h ist ein guter Wert fürs Heimnetz.')),
          h('details', { class: 'more-fields' }, h('summary', {}, t('SOA-Werte (für Fortgeschrittene)')),
            h('p', { class: 'muted small' }, t('Gelten für neue Zonen und steuern, wie oft der Secondary nachfragt. Dank NOTIFY bekommt ns2 Änderungen ohnehin sofort.')),
            h('div', { class: 'ipam-two' }, field(t('Refresh'), soaIn.refresh, t('Secondary fragt so oft nach')), field(t('Retry'), soaIn.retry, t('nach einem Fehler'))),
            h('div', { class: 'ipam-two' }, field(t('Expire'), soaIn.expire, t('so lange antwortet der Secondary ohne Primary')), field(t('Negativ-TTL'), soaIn.minimum, t('so lange gilt „Name gibt es nicht“'))),
            field(t('Verantwortlich (E-Mail-Name)'), rname, t('z. B. hostmaster – ergibt hostmaster.<zone>')))) : null,
        ro ? null : h('div', { class: 'dns-row sticky-save' }, busyBtn(t('Speichern'), save, 'btn primary')));
    }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }

  function statsTab(s) {
    const box = h('div', {}, h('div', { class: 'muted dns-loading' }, t('Lade Statistik …')));
    const ranges = statsRange.el();
    api('GET', `${API}/dns/servers/${s.id}/stats?${statsRange.query()}`).then(st => {
      const tot = st.totals;
      const kpi = (label, value, sub, cls = '') => h('div', { class: `dhcp-kpi${cls}` }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
      const pct = n => (tot.requests ? `${((n / tot.requests) * 100).toLocaleString(locale(), { maximumFractionDigits: 1 })} %` : '–');
      const perMin = tot.requests && st.series.length ? tot.requests / Math.max(1, (st.series.length * st.bucketMs) / 60000) : 0;
      const top = (obj, n = 10) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
      const bars = (list, total) => h('div', { class: 'dns-bars' }, list.map(([k, v]) => h('div', { class: 'dns-bar-row' },
        h('span', { class: 'mono small' }, k), h('div', { class: 'dns-bar' }, h('div', { style: { width: `${total ? Math.max(1, (v / total) * 100) : 0}%` } })), h('span', { class: 'mono small num' }, numText(v)))));
      const qTotal = Object.values(st.qtypes).reduce((a, b) => a + b, 0);
      const zTotal = Object.values(st.zones).reduce((a, b) => a + b, 0);
      put(box, 
        h('div', { class: 'ipam-tabbar' }, ranges, h('span', { class: 'tb-space' }), h('span', { class: 'muted small' }, st.boot ? t('BIND läuft seit {0}', when(st.boot)) : '')),
        st.samples < 2 ? helpBox(t('Der Leitstand liest die Zähler alle 5 Minuten. Nach einer Viertelstunde gibt es den ersten Verlauf.')) : null,
        h('div', { class: 'dhcp-kpis' },
          kpi(t('Anfragen'), numText(tot.requests), t('≈ {0} je Minute', perMin.toLocaleString(locale(), { maximumFractionDigits: 1 }))),
          kpi(t('Beantwortet'), pct(tot.success), t('mit Ergebnis')),
          kpi(t('Name unbekannt'), pct(tot.nxdomain), t('NXDOMAIN – oft Tippfehler oder Werbeblocker'), tot.requests && tot.nxdomain / tot.requests > 0.3 ? ' warn' : ''),
          kpi(t('Fehler / abgelehnt'), numText(tot.servfail + tot.refused), t('{0} SERVFAIL, {1} REFUSED', numText(tot.servfail), numText(tot.refused)), tot.servfail > 0 ? ' warn' : '')),
        chart(st),
        h('div', { class: 'dns-two' },
          h('div', {}, h('div', { class: 'section-title' }, t('Anfragen nach Typ')), qTotal ? bars(top(st.qtypes), qTotal) : h('div', { class: 'muted small' }, t('noch keine Daten'))),
          h('div', {}, h('div', { class: 'section-title' }, t('Anfragen je Zone')), zTotal ? bars(top(st.zones, 12), zTotal) : h('div', { class: 'muted small' }, t('noch keine Daten')))),
        h('p', { class: 'muted small' }, t('Zeitraum: {0}. Zähler beginnen bei jedem Neustart von BIND neu – das ist im Verlauf berücksichtigt.', st.since ? t('ab {0}', when(st.since)) : '–')));
    }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }

  // Verlauf: gestapelte Balken je Zeitabschnitt (beantwortet / unbekannt / Fehler), echte Pixelbreite
  // (keine verzerrte Schrift), runde Achsenwerte, Raster, Achsenbeschriftung, Legende, Tooltip mit Werten
  function chart(st) {
    return stackChart({
      hours: st.hours, to: st.to, bucketMs: st.bucketMs, title: 'Anfragen je {0}',
      kinds: [['ok', t('beantwortet')], ['nx', t('Name unbekannt')], ['fail', t('Fehler / abgelehnt')]],
      series: st.series.map(x => { const fail = x.servfail + x.refused; return { t: x.t, total: x.requests, v: { ok: Math.max(0, x.requests - x.nxdomain - fail), nx: x.nxdomain, fail } }; })
    });
  }
  // Gestapelte Balken: o = { hours, bucketMs, title ('… {0}' = Zeitabschnitt), kinds: [[key, label]], series: [{ t, total, v: {key: n} }] }
  function stackChart(o) {
    const st = o;
    const H = 240;
    const pad = { l: 52, r: 16, t: 12, b: 44 };
    const series = st.series;
    const wrap = h('div', { class: 'dhcp-chart-wrap dns-chart-wrap' });
    const KINDS = o.kinds;
    const mins = Math.round(st.bucketMs / 60000);
    const bucketText = mins >= 60 ? t('{0} h', mins / 60) : t('{0} min', mins);
    add(wrap, h('div', { class: 'dns-chart-head' },
      h('span', { class: 'section-title' }, t(o.title, bucketText)), h('span', { class: 'tb-space' }),
      h('div', { class: `dns-legend small${o.onLegend ? ' clickable' : ''}` }, KINDS.map(([k, l, col]) => h(o.onLegend ? 'button' : 'span', { class: `dns-leg${o.hidden?.has(k) ? ' off' : ''}`, title: o.onLegend ? (o.hidden?.has(k) ? t('einblenden') : t('ausblenden')) : '', onclick: o.onLegend ? () => o.onLegend(k) : null }, h('span', { class: `sw ${col ? '' : k}`, style: col ? { background: col } : {} }), l)),
        o.onLegend && o.hidden?.size ? h('button', { class: 'link-btn small', onclick: () => o.onLegend(null) }, t('alle einblenden')) : null)));
    if (!series.length) { add(wrap, h('div', { class: 'dns-chart-box dns-chart-empty muted small' }, t('Noch kein Verlauf.'))); return wrap; }
    const box = h('div', { class: 'dns-chart-box' });
    const tip = h('div', { class: 'map-tip dns-chart-tip', hidden: true });
    add(wrap, box, tip);
    const end = st.to ? Math.min(Date.now(), Date.parse(st.to)) : Date.now();
    const start = end - st.hours * 3600000;
    const first = Math.floor(start / st.bucketMs);
    const n = Math.floor(end / st.bucketMs) - first + 1;
    const by = new Map(series.map(x => [Math.floor(new Date(x.t).getTime() / st.bucketMs), x]));
    const parts = x => (o.hidden?.size ? Object.fromEntries(Object.entries(x.v).filter(([k]) => !o.hidden.has(k))) : x.v);
    const totalOf = x => (o.hidden?.size ? Object.values(parts(x)).reduce((a, b) => a + b, 0) : x.total);
    // runde Skala: 1/2/2,5/5 × 10^n, 4–5 Teilstriche
    const niceStep = m => { const raw = m / 4; const p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map(f => f * p).find(v => v >= raw); };
    const peak = Math.max(1, ...series.map(totalOf));
    const ystep = Math.max(1, niceStep(peak));
    const ymax = Math.ceil(peak / ystep) * ystep;
    const HOUR = 3600000;
    // Raster auf der Wandzeit der Anzeige: Zeitpunkte, die in der Zone auf volle Schritte fallen
    const gridAt = (a, b, stp) => { const out = []; for (let l = Math.ceil(toLocal(a) / stp) * stp; ; l += stp) { const r = fromLocal(l); if (r > b) break; if (r >= a) out.push(r); } return out; };
    // Zeitachse: so fein beschriften, wie die Breite hergibt (Beschriftungen mindestens ~70 px auseinander)
    const MIN = 60000;
    const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map(m => m * MIN);
    const tickStepFor = iw => STEPS.find(sv => sv >= Math.min(st.bucketMs, HOUR) && (sv / (st.hours * HOUR)) * iw >= 70) || 24 * HOUR;
    const fmt = at => {
      const p = zp(at);
      const hm = zf(at, { hour: '2-digit', minute: '2-digit' });
      if (st.hours <= 24) return [hm, p.h === 0 && p.mi === 0 ? zf(at, { day: '2-digit', month: '2-digit' }) : ''];
      return p.h || p.mi ? [hm, ''] : [zf(at, { weekday: 'short', day: '2-digit', month: '2-digit' }), ''];
    };
    let hoverI = -1;
    let lastW = 0;
    function draw() {
      const W = Math.max(360, Math.floor(lastW || box.clientWidth || 900));
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const bw = iw / n;
      const x = i => pad.l + i * bw;
      const xt = at => pad.l + ((at - first * st.bucketMs) / (n * st.bucketMs)) * iw;
      const y = v => Math.round(pad.t + ih - (v / ymax) * ih) + 0.5;
      const tickStep = tickStepFor(iw);
      // feine Zwischenstriche (ohne Beschriftung) je halbem bzw. Viertel-Abstand
      const minor = [4, 3, 2].map(k => tickStep / k).find(m => STEPS.includes(m) && (m / (st.hours * HOUR)) * iw >= 14) || 0;
      const svg = S('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'dns-chart' });
      // waagrechtes Raster + Werte
      for (let v = 0; v <= ymax + 1e-9; v += ystep) {
        svg.append(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }));
        svg.append(S('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'lbl' }, numText(v)));
      }
      // senkrechtes Raster + Zeitachse
      if (minor) for (const at of gridAt(start, end, minor)) {
        const xx = Math.round(xt(at)) + 0.5;
        if (xx < pad.l || xx > W - pad.r) continue;
        svg.append(S('line', { x1: xx, x2: xx, y1: pad.t + ih, y2: pad.t + ih + 3, class: 'axis faint' }));
      }
      for (const at of gridAt(start, end, tickStep)) {
        const xx = Math.round(xt(at)) + 0.5;
        if (xx < pad.l || xx > W - pad.r) continue;
        svg.append(S('line', { x1: xx, x2: xx, y1: pad.t, y2: pad.t + ih, class: 'grid v' }));
        svg.append(S('line', { x1: xx, x2: xx, y1: pad.t + ih, y2: pad.t + ih + 4, class: 'axis' }));
        const [l1, l2] = fmt(at);
        svg.append(S('text', { x: xx, y: pad.t + ih + 17, 'text-anchor': 'middle', class: 'lbl' }, l1));
        if (l2) svg.append(S('text', { x: xx, y: pad.t + ih + 30, 'text-anchor': 'middle', class: 'lbl faint' }, l2));
      }
      // Achsentitel
      svg.append(S('text', { x: W - pad.r, y: H - 4, 'text-anchor': 'end', class: 'lbl title' }, st.hours <= 24 ? t('Uhrzeit') : t('Datum')));
      // Balken (je Abschnitt eine Gruppe, damit Hervorheben ohne Neuzeichnen geht)
      const gap = bw > 6 ? Math.min(3, bw * 0.18) : bw > 2.5 ? 0.6 : 0;
      const cols = new Map();
      for (let i = 0; i < n; i++) {
        const it = by.get(first + i);
        if (!it) continue;
        const pt = parts(it);
        const colFrom = (first + i) * st.bucketMs;
        const g = S('g', { class: `dns-col${o.picked && o.picked === colFrom ? ' picked' : ''}` });
        let base = 0;
        for (const [k, , col] of KINDS) {
          const v = pt[k] || 0;
          if (v <= 0) continue;
          const y1 = pad.t + ih - ((base + v) / ymax) * ih;
          const y0 = pad.t + ih - (base / ymax) * ih;
          g.append(S('rect', { x: x(i) + gap / 2, width: Math.max(1, bw - gap), y: y1, height: Math.max(1, y0 - y1), class: `bar ${col ? '' : k}`, style: col ? `--c:${col}` : null, rx: bw > 8 ? 1.5 : 0 }));
          base += v;
        }
        cols.set(i, g);
        svg.append(g);
      }
      const hover = S('line', { x1: 0, x2: 0, y1: pad.t, y2: pad.t + ih, class: 'hover', visibility: 'hidden' });
      svg.append(hover);
      const setHover = i => {
        if (i === hoverI) return;
        cols.get(hoverI)?.classList.remove('hot');
        hoverI = i;
        if (i < 0) { hover.setAttribute('visibility', 'hidden'); tip.hidden = true; return; }
        cols.get(i)?.classList.add('hot');
        const xx = Math.round(x(i) + bw / 2) + 0.5;
        hover.setAttribute('x1', xx); hover.setAttribute('x2', xx); hover.setAttribute('visibility', 'visible');
      };
      const hit = S('rect', { x: pad.l, y: pad.t, width: iw, height: ih, class: 'hit' });
      hit.addEventListener('pointermove', e => {
        // Textgröße der Ansicht (CSS-zoom): Bildschirm-Pixel in Layout-Pixel umrechnen
        const r = box.getBoundingClientRect();
        const zoom = (r.width / (box.offsetWidth || r.width)) || 1;
        const i = Math.floor(((e.clientX - r.left) / zoom - pad.l) / bw);
        const it = i >= 0 && i < n ? by.get(first + i) : null;
        if (!it) return setHover(-1);
        setHover(i);
        const pt = parts(it);
        const from = new Date((first + i) * st.bucketMs);
        const to = new Date((first + i + 1) * st.bucketMs);
        const hm = d => zf(d, { hour: '2-digit', minute: '2-digit' });
        tip.hidden = false;
        tip.classList.add('chart-tip');
        // Reihenfolge wie gestapelt: oberster Teil der Säule zuerst
        put(tip, ...tipNodes(h, { title: `${zf(from, { weekday: 'short', day: '2-digit', month: '2-digit' })} ${hm(from)}–${hm(to)} ${zAbbr(from)}`,
          rows: KINDS.filter(([k]) => pt[k]).map(([k, l, col]) => ({ sw: col ? { color: col } : k, label: l, value: numText(pt[k]) })).reverse(),
          total: { label: t('Anfragen'), value: numText(totalOf(it)) },
          foot: o.onPick ? t('Klick: nur diesen Abschnitt unten zeigen') : '' }));
        const wr = wrap.getBoundingClientRect();
        const ww = wrap.offsetWidth;
        const tw = tip.offsetWidth || 200;
        const px = (e.clientX - wr.left) / zoom;
        tip.style.left = `${Math.max(4, px + 14 + tw > ww - 4 ? px - tw - 14 : px + 14)}px`;
        tip.style.top = `${box.offsetTop + 8}px`;
      });
      hit.addEventListener('pointerleave', () => setHover(-1));
      if (o.onPick) hit.addEventListener('click', e => {
        const r = box.getBoundingClientRect();
        const zoom = (r.width / (box.offsetWidth || r.width)) || 1;
        const i = Math.floor(((e.clientX - r.left) / zoom - pad.l) / bw);
        if (i < 0 || i >= n || !by.get(first + i)) return;
        const from = (first + i) * st.bucketMs;
        o.onPick(o.picked === from ? null : { from, to: from + st.bucketMs });
      });
      svg.append(hit);
      box.replaceChildren(svg);
    }
    // Breite der bisherigen Grafik übernehmen und gleich zeichnen – beim Aktualisieren blitzt so kein leerer Kasten auf
    if (o.width) { lastW = Math.floor(o.width); draw(); }
    const ro = new ResizeObserver(() => { const w = Math.floor(box.clientWidth); if (w && w !== lastW) { lastW = w; draw(); } });
    ro.observe(box);
    requestAnimationFrame(() => { if (!lastW) draw(); });
    return wrap;
  }

  function backupTab(s) {
    const box = h('div', {}, h('div', { class: 'muted dns-loading' }, t('Lade Sicherungen …')));
    const fileIn = h('input', { type: 'file', accept: '.gz,.tgz,application/gzip', hidden: true });
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      if (!await confirmDialog({ title: t('Sicherung einspielen'), danger: true, confirmText: t('Einspielen'),
        message: t('{0} auf {1} einspielen? Vorher wird der aktuelle Stand gesichert. Schlägt die Prüfung fehl, geht der Server automatisch auf den alten Stand zurück.', f.name, s.name) })) return;
      toast(t('Spiele ein …'));
      try {
        const res = await fetch(`${API}/dns/servers/${s.id}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f, credentials: 'same-origin' });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
        toast(t('Eingespielt – Stand vom {0}', j.restored?.created || '?'));
        await after();
      } catch (err) { toast(err.message, 'error'); }
    });
    const every = selectEl([['0', t('aus')], ['6', t('alle 6 Stunden')], ['12', t('alle 12 Stunden')], ['24', t('täglich')], ['48', t('alle 2 Tage')], ['168', t('wöchentlich')]], String(s.backup_every));
    const keep = input(String(s.backup_keep), { type: 'number', min: 1, max: 365, class: 'mono dns-num' });
    const restoreFile = async b => {
      if (!await confirmDialog({ title: t('Sicherung einspielen'), danger: true, confirmText: t('Einspielen'),
        message: t('{0} auf {1} einspielen? Vorher wird der aktuelle Stand gesichert. Schlägt die Prüfung fehl, geht der Server automatisch auf den alten Stand zurück.', b.file, s.name) })) return;
      await run(() => api('POST', `${API}/dns/servers/${s.id}/restore?file=${encodeURIComponent(b.file)}`), r => t('Eingespielt – Stand vom {0}', r.restored?.created || '?'), after);
    };
    api('GET', `${API}/dns/servers/${s.id}/backups`).then(list => {
      put(box, 
        helpBox(t('Gesichert werden die komplette BIND-Konfiguration, alle Zonen (inklusive der Änderungen aus dem Netzplan), die Schlüssel und die Einstellungen des Agenten – nicht aber Token und Zertifikat, die bleiben beim Einspielen erhalten. Die Dateien liegen im Leitstand unter dns-backups.')),
        h('div', { class: 'ipam-tabbar dns-filterbar' },
          canWrite() ? busyBtn(t('Jetzt sichern'), () => run(() => api('POST', `${API}/dns/servers/${s.id}/backups`), r => t('Gesichert: {0}', r.file), after), 'btn small-btn primary') : null,
          canWrite() ? h('button', { class: 'btn small-btn', onclick: () => fileIn.click() }, t('Datei einspielen …')) : null, fileIn,
          h('span', { class: 'tb-space' }),
          h('span', { class: 'muted small' }, t('Automatisch')), every, h('span', { class: 'muted small' }, t('behalten')), keep,
          canWrite() ? busyBtn(t('Übernehmen'), () => run(() => api('PUT', `${API}/dns/servers/${s.id}`, { backup_every: Number(every.value), backup_keep: Number(keep.value) }), t('Gespeichert'), after)) : null),
        list.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
          h('thead', {}, h('tr', {}, ...[t('Datei'), t('Art'), t('Zeit'), t('Größe'), ''].map(x => h('th', {}, x)))),
          h('tbody', {}, list.map(b => h('tr', { class: 'row' },
            h('td', { class: 'mono small' }, b.file), h('td', {}, b.auto ? t('automatisch') : b.before ? t('vor dem Einspielen') : t('manuell')),
            h('td', { class: 'small' }, when(b.at)), h('td', { class: 'num small' }, sizeText(b.size)),
            h('td', { class: 'nowrap' },
              h('a', { class: 'btn small-btn', href: `${API}/dns/servers/${s.id}/backups/${encodeURIComponent(b.file)}`, download: b.file }, t('Herunterladen')),
              canWrite() ? h('button', { class: 'btn small-btn', onclick: () => restoreFile(b) }, t('Einspielen …')) : null,
              canWrite() ? h('button', { class: 'icon-btn', title: t('Löschen'), onclick: async () => {
                if (!await confirmDialog({ message: t('Sicherung {0} löschen?', b.file), danger: true })) return;
                run(() => api('DELETE', `${API}/dns/servers/${s.id}/backups/${encodeURIComponent(b.file)}`), t('Gelöscht'), () => paint());
              } }, svgIcon('trash')) : null))))))
          : h('div', { class: 'ipam-empty muted' }, t('Noch keine Sicherungen.')),
        h('p', { class: 'muted small' }, t('Automatische Sicherungen über der eingestellten Anzahl werden gelöscht; manuelle und „vor dem Einspielen“ bleiben, bis du sie löschst.')));
    }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }

  function connTab(s) {
    const out = [h('div', { class: 'section-title' }, t('Verbindung zum Agenten')), connectForm(s.role, s)];
    if (s.role === 'primary') {
      const auto = h('input', { type: 'checkbox', checked: s.auto, disabled: !canWrite() });
      out.push(h('div', { class: 'section-title dns-gap' }, t('Übertragen')),
        h('label', { class: 'check-row' }, auto, h('span', {}, t('Änderungen sofort übertragen'),
          h('span', { class: 'muted small' }, ' – ', t('neue/geänderte Hostnamen, Domains und Einträge gehen wenige Sekunden nach dem Speichern zu {0}. Gelöscht wird dabei nur, was der Leitstand selbst angelegt hat; „nur auf dem Server“ bleibt unangetastet. Aus = nur über den Abgleich mit Vorschau.', s.name)))),
        canWrite() ? h('div', { class: 'dns-row' }, busyBtn(t('Speichern'), () => run(() => api('PUT', `${API}/dns/servers/${s.id}`, { auto: auto.checked }), t('Gespeichert'), after))) : null,
        h('div', { class: 'section-title dns-gap' }, t('Bereiche und Domains')), domainsForm());
    } else {
      const pSel = selectEl([['', t('– automatisch –')], ...primaries().map(p => [String(p.id), p.name])], String(s.primary_id || ''));
      out.push(h('div', { class: 'section-title dns-gap' }, t('Primary')), field(t('Gehört zu'), pSel, t('Wird über die IP des Primary aus der Agent-Konfiguration erkannt.')),
        canWrite() ? busyBtn(t('Speichern'), () => run(() => api('PUT', `${API}/dns/servers/${s.id}`, { primary_id: pSel.value || null }), t('Gespeichert'), after)) : null);
    }
    if (canWrite()) out.push(h('div', { class: 'section-title dns-gap' }, t('Entfernen')),
      h('p', { class: 'muted small' }, t('Entfernt den Server nur aus dem Leitstand – der Container und BIND laufen weiter. Freie Einträge dieses Servers werden gelöscht, Sicherungen bleiben im Datenordner.')),
      h('button', { class: 'btn small-btn danger', onclick: async () => {
        if (!await confirmDialog({ message: t('{0} aus dem Leitstand entfernen?', s.name), danger: true, confirmText: t('Entfernen') })) return;
        run(() => api('DELETE', `${API}/dns/servers/${s.id}`), t('{0} entfernt', s.name), async () => { setSection('dash'); await after(); });
      } }, t('Server entfernen …')));
    return out;
  }

  // ---------- Zonendateien übernehmen ----------

  const ACTIONS = () => ({ address: t('Hostname an der Adresse'), alias: t('weiterer Name (CNAME) an der Adresse'), record: t('freier Eintrag'), skip: t('nicht übernehmen') });
  const WHY = () => ({ same: t('ist schon so im Plan'), server: t('setzt der neue Server selbst'), glue: t('Nameserver – kommt aus den Einstellungen'), auto: t('entsteht automatisch aus der Adresse'), noptr: t('PTR entsteht künftig automatisch') });

  function importView() {
    const p = current();
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-file-import-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Zonendateien übernehmen')))));
    if (!p) { add(wrap, h('div', { class: 'ipam-empty muted' }, t('Zuerst ns1 verbinden.'))); return wrap; }
    importState ||= { files: [], analysis: null, picks: {}, space: '', keepTtl: false, filter: 'todo' };
    const S2 = importState;
    const fileIn = h('input', { type: 'file', multiple: true, hidden: true });
    const addFiles = async files => {
      for (const f of files) {
        if (f.size > 20 << 20) { toast(t('{0} ist zu groß', f.name), 'error'); continue; }
        S2.files = S2.files.filter(x => x.name !== f.name);
        S2.files.push({ name: f.name, text: await f.text(), zone: '' });
      }
      S2.analysis = null;
      await analyze();
    };
    fileIn.addEventListener('change', () => { addFiles([...fileIn.files]); fileIn.value = ''; });
    const drop = h('div', { class: 'dns-drop', onclick: () => fileIn.click() }, icon('mdi-upload', '', 'sm'), t('Zonendateien hierher ziehen oder klicken (db.my.home, db.192.168.1 …)'));
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
    const spaces = model().spaces.filter(sp => !sp.is_template && ctx.spaceVisible(sp.id) && (!(p.spaces || []).length || p.spaces.includes(sp.id)));
    const spaceSel = selectEl(spaces.map(sp => [String(sp.id), sp.tenant ? `${sp.tenant.name} / ${sp.name}` : sp.name]), S2.space || String(spaces[0]?.id || ''));
    spaceSel.addEventListener('change', () => { S2.space = spaceSel.value; S2.analysis = null; analyze(); });
    const keepTtl = h('input', { type: 'checkbox', checked: S2.keepTtl });
    keepTtl.addEventListener('change', () => { S2.keepTtl = keepTtl.checked; });
    const result = h('div', {});
    async function analyze() {
      busyWith = 'import';
      if (!S2.files.length) { put(result, ); return; }
      put(result, h('div', { class: 'muted' }, t('Lese und prüfe …')));
      try {
        S2.analysis = await api('POST', `${API}/dns/import/analyze`, { server_id: p.id, space_id: Number(spaceSel.value) || null, files: S2.files });
        S2.picks = {};
        drawResult();
      } catch (err) { put(result, h('div', { class: 'kv-error' }, err.message)); }
    }
    function drawResult() {
      const a = S2.analysis;
      if (!a) return;
      const fileCards = a.files.map((f, i) => {
        const zoneIn = input(S2.files[i].zone || f.zone || '', { class: 'mono', placeholder: t('Zonenname') });
        zoneIn.addEventListener('change', () => { S2.files[i].zone = zoneIn.value.trim(); analyze(); });
        return h('div', { class: 'dns-file' },
          h('div', { class: 'dns-file-head' }, h('strong', { class: 'mono' }, f.name), zoneIn, h('span', { class: 'muted small' }, t('{0} Einträge', f.records)),
            f.exists === false ? h('span', { class: 'chip tiny warn' }, t('Zone wird angelegt')) : f.exists ? h('span', { class: 'chip tiny ok' }, t('Zone vorhanden')) : null,
            h('span', { class: 'tb-space' }), h('button', { class: 'icon-btn', title: t('Datei entfernen'), onclick: () => { S2.files.splice(i, 1); analyze(); } }, svgIcon('close'))),
          ...f.issues.map(x => h('div', { class: `dns-issue ${x.level}` }, levelChip(x.level), h('div', { class: 'dns-issue-body' }, issueText(x)))),
          f.problems.length ? h('details', {}, h('summary', { class: 'muted small' }, t('{0} Zeilen nicht gelesen', f.problems.length)),
            h('div', { class: 'small mono' }, f.problems.slice(0, 50).map(pr => h('div', {}, t('Zeile {0}: {1}', pr.line, t(pr.msg, ...(pr.args || []))))))) : null);
      });
      const rows = a.rows;
      const act = r => S2.picks[r.i] ?? r.action;
      const todo = r => act(r) !== 'skip' || r.issues.some(x => x.level !== 'info');
      const chip = (id, label, n) => h('button', { class: `chip${S2.filter === id ? ' on' : ''}`, onclick: () => { S2.filter = id; drawResult(); } }, `${label} (${n})`);
      const shown = rows.filter(r => S2.filter === 'all' || (S2.filter === 'todo' ? todo(r) : S2.filter === 'issues' ? r.issues.some(x => x.level !== 'info') : act(r) === S2.filter));
      const counts = Object.fromEntries(['address', 'alias', 'record', 'skip'].map(k => [k, rows.filter(r => act(r) === k).length]));
      const tbody = h('tbody', {}, shown.slice(0, 1500).map(r => {
        const sel = selectEl(r.choices.map(c => [c, ACTIONS()[c]]), act(r));
        sel.disabled = r.choices.length < 2;
        sel.addEventListener('change', () => { S2.picks[r.i] = sel.value; drawSummary(); });
        const target = r.addr ? t('{0} ({1})', r.addr.address, r.addr.hostname || t('ohne Hostname')) : r.newAddr ? t('neue Adresse {0}', r.newAddr.address) : '';
        return h('tr', { class: `row${act(r) === 'skip' ? ' muted' : ''}` },
          h('td', { class: 'mono small' }, r.name), h('td', { class: 'mono small' }, r.type), h('td', { class: 'mono small dns-data' }, r.data),
          h('td', {}, sel, r.why && act(r) === 'skip' ? h('div', { class: 'muted small' }, WHY()[r.why] || '') : null,
            (act(r) === 'address' || act(r) === 'alias') && target ? h('div', { class: 'muted small' }, act(r) === 'address' && r.set ? t('{0} → Hostname „{1}“{2}', target, r.set.hostname, r.set.dns_domain ? t(', Domain {0}', r.set.dns_domain) : '') : target) : null),
          h('td', { class: 'small' }, r.issues.map(x => h('div', { class: `dns-mini ${x.level}` }, issueText(x)))));
      }));
      const summary = h('div', { class: 'muted small' });
      const drawSummary = () => {
        const c = Object.fromEntries(['address', 'alias', 'record'].map(k => [k, rows.filter(r => act(r) === k).length]));
        summary.textContent = t('Übernommen werden: {0} Hostnamen/Adressen, {1} weitere Namen, {2} freie Einträge.', c.address, c.alias, c.record);
      };
      drawSummary();
      put(result, 
        ...fileCards,
        h('div', { class: 'ipam-tabbar' }, h('div', { class: 'filter-chips' },
          chip('todo', t('Zu entscheiden'), rows.filter(todo).length), chip('issues', t('Mit Hinweisen'), rows.filter(r => r.issues.some(x => x.level !== 'info')).length),
          chip('address', t('Adressen'), counts.address), chip('alias', t('Weitere Namen'), counts.alias), chip('record', t('Freie Einträge'), counts.record), chip('skip', t('Nicht übernehmen'), counts.skip), chip('all', t('Alle'), rows.length))),
        shown.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dns-imp-table' },
          h('thead', {}, h('tr', {}, ...[t('Name'), t('Typ'), t('Inhalt'), t('Übernehmen als'), t('Hinweise')].map(x => h('th', {}, x)))), tbody)) : h('div', { class: 'ipam-empty muted' }, t('Nichts in dieser Auswahl.')),
        h('div', { class: 'dns-row sticky-save' }, summary, h('span', { class: 'tb-space' }),
          h('label', { class: 'check-row' }, keepTtl, h('span', { class: 'small' }, t('TTL der freien Einträge aus der Datei übernehmen'))),
          canWrite() ? busyBtn(t('Übernehmen'), async () => {
            if (a.files.some(f => f.issues.some(x => x.level === 'error'))) return toast(t('Erst bei allen Dateien den Zonenname eintragen'), 'error');
            if (!await confirmDialog({ title: t('Zonendateien übernehmen'), confirmText: t('Übernehmen'), message: summary.textContent + '\n' + t('Fehlende Zonen werden auf {0} angelegt. Übertragen wird danach im Abgleich (mit Vorschau). Rückgängig: Strg+Z im Netzplan.', p.name) })) return;
            await run(() => api('POST', `${API}/dns/import/apply`, { server_id: p.id, space_id: Number(spaceSel.value) || null, files: S2.files, picks: S2.picks, keepTtl: S2.keepTtl }),
              r => t('Übernommen: {0} Adressen neu, {1} Hostnamen, {2} weitere Namen, {3} freie Einträge{4}', r.created, r.addresses, r.aliases, r.records, r.zonesCreated.length ? t(', Zonen angelegt: {0}', r.zonesCreated.join(', ')) : ''),
              async () => { importState = null; busyWith = ''; await after(); setSection('sync'); });
          }, 'btn primary') : null));
    }
    add(wrap, 
      helpBox(t('Bestehende Zonendateien (BIND-Format) einlesen. Hostnamen landen an den Adressen im Netzplan, CNAMEs als weitere Namen, MX/TXT/SRV … als freie Einträge. Vorher siehst du jeden Eintrag mit Hinweisen und entscheidest je Zeile. Übertragen wird erst danach im Abgleich.')),
      h('div', { class: 'ipam-two' }, field(t('Neue Adressen in Bereich'), spaceSel, t('Für A-Einträge, deren IP im Plan noch fehlt, aber in einem Netz dieses Bereichs liegt.')), h('div', {})),
      drop, fileIn, result);
    if (S2.analysis) drawResult();
    else if (S2.files.length) analyze();
    return wrap;
  }


  // ---------- Abfragen (wer hat was gefragt – wie Pi-hole) ----------

  // Zeitraum des Abfrage-Logs: dieselbe Auswahl wie Dashboard und Probes, Standard die letzten 7 Tage
  const split = createSideSplit({ h, key: 'leitstand.ipam.dns.sidew', def: 300 });
  const qRange = createTimeRange({ h, icon, key: 'dns-qlog', maxHours: 192, def: 168, onChange: () => paint() });
  const qHoursNow = () => qRange.hours();
  // Filter der Liste bleiben gemerkt (auch nach dem Neuladen)
  const QF_KEY = 'leitstand.ipam.dns.qfilter';
  const QF_EMPTY = { name: '', client: '', blocked: '', qtype: '' };
  let qFilter = (() => { try { return { ...QF_EMPTY, ...(JSON.parse(localStorage.getItem(QF_KEY)) || {}) }; } catch { return { ...QF_EMPTY }; } })();
  const saveQF = () => { try { localStorage.setItem(QF_KEY, JSON.stringify(qFilter)); } catch { /* egal */ } };
  let qTimer = null;
  let qTab = (() => { try { return localStorage.getItem('leitstand.ipam.dns.qtab') || 'top'; } catch { return 'top'; } })();
  const setQTab = id => { qTab = id; try { localStorage.setItem('leitstand.ipam.dns.qtab', id); } catch { /* egal */ } paint(); };

  // Kinder von a durch die von b ersetzen – nur, was sich geändert hat (gleiche Struktur: eine Ebene tiefer weiter)
  function patchKids(a, b, depth) {
    const ka = [...a.children]; const kb = [...b.children];
    if (ka.length !== kb.length || depth <= 0) { a.replaceChildren(...kb); return; }
    ka.forEach((x, i) => {
      const y = kb[i];
      if (x.isEqualNode(y)) return;
      // Grafiken (SVG) und Listen mit Klick-Aktionen ganz tauschen; Container mit gleichem Aufbau weiter hinein
      const txt = n => [...n.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join('\u0001');
      if (x.cloneNode(false).isEqualNode(y.cloneNode(false)) && x.childElementCount && x.childElementCount === y.childElementCount && x.childNodes.length === y.childNodes.length && txt(x) === txt(y) && !x.querySelector(':scope > svg')) patchKids(x, y, depth - 1);
      else x.replaceWith(y);
    });
  }
  function queriesView() {
    const wrap = h('div', { class: `ipam-detail dns-queries q-${qTab}` });
    const ranges = qRange.el();
    const tabs = h('div', { class: 'seg dns-tabs dns-qtabs' }, [['top', t('Top-DNS'), 'mdi-chart-donut'], ['blocked', t('Geblockt'), 'mdi-shield-off-outline'], ['list', t('Letzte Abfragen'), 'mdi-format-list-text']]
      .map(([id, label, ico]) => h('button', { class: qTab === id ? 'on' : '', onclick: () => setQTab(id) }, icon(ico, '', 'xs'), label)));
    const body = h('div', { class: 'dns-q-body' }, h('div', { class: 'muted dns-loading' }, t('Lade Abfragen …')));
    // Tabs ganz oben in der Kopfzeile, Zeitraum rechts
    put(wrap, h('div', { class: 'ipam-dhead dns-qhead' },
      h('div', { class: 'ipam-dtitle' }, icon('mdi-format-list-text', '', 'sm'), h('span', { class: 'dt-net' }, t('Abfrage-Log'))),
      tabs, h('span', { class: 'tb-space' }), h('div', { class: 'net-chips' }, ranges)), body);
    const qs = () => { const p = new URLSearchParams(qRange.query()); for (const [k, v] of Object.entries(qFilter)) if (v) p.set(k, v); return p; };
    let seq = 0;
    let lastSig = '';
    // Neu zeichnen ohne Flackern: alte Höhe halten, bis der neue Inhalt steht – die Seite springt nicht
    const swap = (fn, auto = false) => {
      // automatisch: neu zeichnen ohne einzufügen, dann nur die Teile austauschen, die sich wirklich geändert haben
      if (auto && body.childElementCount) { const tmp = h('div', {}); fn(tmp); patchKids(body, tmp, 3); return; }
      const hgt = body.offsetHeight;
      if (hgt) body.style.minHeight = `${hgt}px`;
      fn(body);
      requestAnimationFrame(() => requestAnimationFrame(() => { body.style.minHeight = ''; }));
    };
    const load = async (auto = false) => {
      const my = ++seq;
      try {
        if (qTab === 'top' || qTab === 'blocked') {
          const [cfg, st] = await Promise.all([api('GET', `${API}/dns/filter`), api('GET', `${API}/dns/queries/stats?${statsQs()}`)]);
          if (my !== seq) return; // inzwischen neu angefragt
          // unveränderte Daten nicht neu zeichnen
          const sig = JSON.stringify([qTab, cfg.config, cfg.servers.map(x => [x.ok, x.status?.paused_until, x.status?.state?.count]), st]);
          if (auto && sig === lastSig) return;
          lastSig = sig;
          swap(el => (qTab === 'top' ? drawTop : drawBlocked)(el, cfg, st, () => load()), auto);
        } else {
          const [cfg, rows] = await Promise.all([api('GET', `${API}/dns/filter`), api('GET', `${API}/dns/queries?${qs()}&limit=500`)]);
          if (my !== seq) return;
          const sig = JSON.stringify([qTab, cfg.config, rows]);
          if (auto && sig === lastSig) return;
          lastSig = sig;
          swap(el => drawList(el, cfg, rows, () => load()), auto);
        }
      } catch (err) { if (!auto) put(body, h('div', { class: 'kv-error' }, err.message)); }
    };
    load();
    clearInterval(qTimer);
    // automatisch alle 15 s – aber nicht, solange die Maus über einer Grafik steht, ein Feld bearbeitet wird oder ein Menü offen ist
    qTimer = setInterval(() => {
      if (!wrap.isConnected) return clearInterval(qTimer);
      if (document.hidden || wrap.querySelector('input:focus, select:focus, .dns-chart-box:hover, .dns-chart-tip:not([hidden])')) return;
      load(true);
    }, 15000);
    return wrap;
  }

  function quickBtn(name, blocked, done) {
    if (!canWrite()) return null;
    const allow = blocked;
    return h('button', { class: `link-btn small${allow ? '' : ' danger-text'}`, title: allow ? t('{0} immer erlauben (auf die Erlaubt-Liste)', name) : t('{0} sperren (auf die eigene Sperrliste)', name),
      onclick: async e => {
        e.stopPropagation();
        if (!await confirmDialog({ message: allow ? t('{0} immer erlauben? Gilt für alle Clients.', name) : t('{0} sperren? Gilt für alle Clients (außer denen ohne Filter).', name), confirmText: allow ? t('Erlauben') : t('Sperren'), danger: !allow })) return;
        await run(() => api('POST', `${API}/dns/filter/quick`, { name, action: allow ? 'allow' : 'deny' }), allow ? t('{0} erlaubt', name) : t('{0} gesperrt', name), done);
      } }, allow ? t('erlauben') : t('sperren'));
  }
  const whyDialog = async name => {
    try { const w = await api('GET', `${API}/dns/filter/why?name=${encodeURIComponent(name)}`); toast(w.by.length ? t('{0}: {1}', name, listText(w)) : t('{0}: in keiner Liste', name)); } catch (err) { toast(err.message, 'error'); }
  };
  const whyBtn = name => h('button', { class: 'link-btn small', onclick: async e => {
    e.stopPropagation();
    try { const w = await api('GET', `${API}/dns/filter/why?name=${encodeURIComponent(name)}`); toast(w.by.length ? t('{0}: {1}', name, listText(w)) : t('{0}: in keiner Liste mehr', name)); } catch (err) { toast(err.message, 'error'); }
  } }, t('warum?'));
  const qNotes = cfg => {
    const c = cfg.config;
    const old = cfg.servers.filter(x => !x.ok && x.old);
    return [
      old.length ? h('div', { class: 'dhcp-msg warn' }, t('Agent zu alt für Abfragen und Filter: {0} – unter Einrichtung aktualisieren.', old.map(x => x.name).join(', '))) : null,
      !c.query_log ? h('div', { class: 'dhcp-msg warn' }, t('Das Abfrage-Protokoll ist aus – es wird nichts aufgezeichnet.'), ' ',
        canWrite() ? busyBtn(t('Einschalten'), () => run(() => api('PUT', `${API}/dns/filter`, { query_log: true }), t('Abfrage-Protokoll ist an'), () => paint())) : null,
        h('div', { class: 'muted small' }, t('Aufgezeichnet wird, welches Gerät (IP) wann welchen Namen gefragt hat – im Leitstand {0} Tage aufbewahrt. Das sind persönliche Daten der Nutzer: nur einschalten, wenn alle Bescheid wissen.', c.retention_days))) : null
    ];
  };
  // zur Liste wechseln, gefiltert
  const showList = patch => { qFilter = { ...qFilter, name: '', client: '', blocked: '', ...patch }; saveQF(); setQTab('list'); };

  // gedämpfte Farben für Anteile (Kreisdiagramme, Verlauf je Name)
  const PALETTE = ['#8fa7a0', '#86a1c0', '#c9b07e', '#a69cc4', '#9cb48a', '#c4a08a', '#7f99a6', '#b5a3b8', '#a3b59a', '#c2a6a0', '#8ca5b8', '#b8ad8a', '#9c97b8', '#8fb0a6', '#b89a9f'];
  const REST = 'rgba(160, 166, 178, 0.35)';
  // Filter kurz pausieren (10/30/60 min) – die Server schalten ihn danach von selbst wieder ein
  function pauseCtl(cfg, done) {
    const until = cfg.servers.map(x => x.status?.paused_until).find(Boolean);
    if (!cfg.config.blocking.enabled) return null;
    const go = m => run(() => api('POST', `${API}/dns/filter/pause`, { minutes: m }), m ? t('Filter für {0} Minuten pausiert', m) : t('Filter ist wieder aktiv'), done);
    if (until) {
      return h('div', { class: 'dhcp-msg warn dns-pause' }, icon('mdi-pause-circle-outline', '', 'sm'),
        h('span', {}, t('Filter pausiert bis {0} – danach automatisch wieder aktiv.', zf(until, { hour: '2-digit', minute: '2-digit' }))),
        canWrite() ? busyBtn(t('Jetzt fortsetzen'), () => go(0)) : null);
    }
    if (!canWrite()) return null;
    return h('div', { class: 'dns-pause-ctl' }, h('span', { class: 'muted small' }, t('Filter pausieren')),
      h('div', { class: 'seg' }, [10, 30, 60].map(m => h('button', { onclick: () => go(m), title: t('Filter für {0} Minuten aus – danach automatisch wieder an', m) }, `${m} min`))));
  }

  // Top-DNS: Kennzahlen, Verlauf, Anteile (Ringe), Ranglisten
  // Welcher Server wie viele Anfragen bekommen hat – die Clients entscheiden selbst, welchen sie fragen
  const serverLine = st => (st.servers?.length ? h('div', { class: 'dns-q-servers muted small',
    title: t('Jeder Client fragt den DNS-Server, den er per DHCP (oder fest eingestellt) bekommt – meist den ersten der Liste. Der zweite wird nur gefragt, wenn der erste nicht antwortet oder der Client abwechselt. Bekommt ein Server keine Anfragen, steht er bei den Clients vermutlich nicht an erster Stelle.') },
    t('Anfragen je Server:'), ' ', ...st.servers.flatMap((x, i) => [i ? ' · ' : '',
      h('span', { class: x.error ? 'danger-text' : '', title: x.diag ? [t('Seit {0}: {1} Zeilen vom Agent, {2} neu gespeichert, {3} eigene (SOA/AXFR) übersprungen', when(x.diag.since), x.diag.got, x.diag.added, x.diag.skipped),
        x.diag.last ? t('Letzter Abruf {0}: {1} Zeilen, {2} neu · Stand {3}', when(x.diag.last.at), x.diag.last.got, x.diag.last.added, x.diag.last.cursor || '–') : ''].filter(Boolean).join('\n') : '' },
        `${x.name} (${x.role === 'secondary' ? 'S' : 'P'}) `, h('strong', {}, numText(x.n)),
        x.diag ? h('span', { class: 'muted' }, ` (+${numText(x.diag.added)} ${t('in 1 h')})`) : null,
        x.error ? ` – ${t('Abholen fehlgeschlagen: {0}', x.error)}` : x.at ? ` – ${t('abgeholt {0}', ago(x.at))}` : ` – ${t('noch nie abgeholt')}`,
        x.logging === false ? h('span', { class: 'danger-text', title: t('BIND schreibt auf diesem Server keine Abfragen mit („query logging is OFF“). Der Agent schaltet es beim nächsten Statusabruf wieder ein; sonst auf dem Server: rndc querylog on') }, ` – ${t('Mitschreiben aus')}`) : null)])) : null);
  // ---------- Ansicht für Top-DNS und Geblockt ----------
  // Je Browser gemerkt: ausgeblendete Clients (z. B. der Leitstand selbst), Rückwärtsabfragen ausblenden,
  // Fokus auf einen Client oder Namen (Klick in einer Rangliste filtert die ganze Seite)
  const QV_KEY = 'leitstand.ipam.dns.qview';
  let qView = (() => { try { return { hide: [], noptr: false, ...(JSON.parse(localStorage.getItem(QV_KEY)) || {}) }; } catch { return { hide: [], noptr: false }; } })();
  let qFocus = null; // { client } oder { name }
  let qSearchKeep = false; // nach dem Suchen den Cursor im Suchfeld lassen
  const saveQV = () => { try { localStorage.setItem(QV_KEY, JSON.stringify(qView)); } catch { /* egal */ } };
  const statsQs = () => {
    const p = new URLSearchParams(qRange.query()); p.set('top', '25');
    if (qView.hide.length) p.set('xclients', qView.hide.map(x => x.ip).join(','));
    if (qView.noptr) p.set('noptr', '1');
    if (qFocus?.client) p.set('client', qFocus.client);
    if (qFocus?.name) p.set('name', qFocus.name);
    return p;
  };
  const hideClient = (ip, label) => { if (!qView.hide.some(x => x.ip === ip)) qView.hide.push({ ip, label }); if (qFocus?.client === ip) qFocus = null; saveQV(); paint(); };
  const unhideClient = ip => { qView.hide = qView.hide.filter(x => x.ip !== ip); saveQV(); paint(); };
  const setFocus = f => { qFocus = f; paint(); };
  // Leiste über den Kennzahlen: Ansicht und Fokus
  function viewBar(extra = null) {
    const chips = [];
    if (qFocus) chips.push(h('span', { class: 'chip on dns-focus' }, qFocus.client ? t('Client: {0}', qFocus.label || qFocus.client) : t('Name: {0}', qFocus.name),
      h('button', { class: 'chip-x', title: t('Fokus aufheben'), onclick: () => setFocus(null) }, '✕')));
    for (const x of qView.hide) chips.push(h('span', { class: 'chip muted-chip', title: t('Wird nicht mitgezählt – ✕ zeigt ihn wieder') }, t('ohne {0}', x.label || x.ip),
      h('button', { class: 'chip-x', title: t('Wieder mitzählen'), onclick: () => unhideClient(x.ip) }, '✕')));
    return h('div', { class: 'dns-viewbar' },
      h('label', { class: 'check-row small', title: t('Rückwärtsabfragen (Name zu einer IP) machen oft den Großteil aus – meist Geräte und Programme, die IPs in Namen übersetzen. Ausblenden zeigt, wonach die Geräte wirklich fragen.') },
        h('input', { type: 'checkbox', checked: qView.noptr, onchange: e => { qView.noptr = e.target.checked; saveQV(); paint(); } }), h('span', {}, t('Rückwärtsabfragen (PTR) ausblenden'))),
      chips.length ? h('div', { class: 'dns-viewchips' }, chips) : h('span', { class: 'muted small' }, t('Klick auf einen Eintrag zeigt nur dessen Abfragen; „ausblenden“ nimmt einen Client aus der Statistik (z. B. den Leitstand selbst).')),
      h('span', { class: 'tb-space' }), extra);
  }
  const pctTxt = (n, of) => (of ? `${((n / of) * 100).toLocaleString(locale(), { maximumFractionDigits: 1 })} %` : '–');
  const kpiTile = (label, value, sub, cls = '') => h('div', { class: `dhcp-kpi${cls}` }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
  // Rangliste mit einheitlichen, einzeiligen Zeilen: Platz · Name (+IP) · Balken · Anzahl · geblockt · Anteil · Aktionen (bei Hover)
  function rankBox({ title, sub, ico, rows, kind, total, more, cls = '' }) {
    const max = Math.max(1, ...rows.map(r => r.n));
    return h('div', { class: `dns-rank k-${kind} ${cls}` },
      h('div', { class: 'dns-rank-head' }, icon(ico, '', 'sm'), h('span', { class: 'dns-rank-title' }, title), h('span', { class: 'muted small' }, sub)),
      rows.length ? h('div', { class: 'dns-rank-list' }, rows.map((r, i) => h('div', { class: 'dns-rank-row', title: r.menu ? `${r.tip || ''} · ${t('Rechtsklick: mehr')}` : r.tip || '', onclick: r.onPick, oncontextmenu: r.menu ? e => popMenu(e, r.menu()) : null },
        h('span', { class: 'dns-rank-no' }, String(i + 1)),
        h('span', { class: `dns-rank-k${r.mono ? ' mono' : ''}` }, r.sw ? h('span', { class: 'sw', style: { background: r.sw } }) : null, h('span', { class: 'dns-rank-name' }, r.label), r.ip ? h('span', { class: 'dns-rank-ip mono' }, r.ip) : null),
        h('span', { class: 'dns-rank-bar' }, h('span', { class: 'ok', style: { width: `${((r.n - (r.b || 0)) / max) * 100}%` } }), h('span', { class: 'bl', style: { width: `${((r.b || 0) / max) * 100}%` } })),
        h('span', { class: 'dns-rank-n mono' }, numText(r.n)),
        h('span', { class: 'dns-rank-b mono' }, r.bText ?? (r.b ? numText(r.b) : '')),
        h('span', { class: 'dns-rank-p muted' }, r.pct ?? pctTxt(r.n, total)),
        h('span', { class: 'dns-rank-act', onclick: e => e.stopPropagation() }, ...(r.acts || []))))) : h('div', { class: 'muted small dns-rank-empty' }, t('noch keine Daten')),
      more ? h('div', { class: 'muted small dns-rank-foot' }, more) : null);
  }
  const listLink = patch => h('button', { class: 'link-btn small', title: t('In „Letzte Abfragen“ zeigen'), onclick: () => showList(patch) }, t('Liste'));
  const hideBtn = (ip, label) => h('button', { class: 'link-btn small', title: t('Diesen Client aus der Statistik nehmen (nur in diesem Browser)'), onclick: () => hideClient(ip, label) }, t('ausblenden'));
  // Typen als schmale, geteilte Leiste mit Legende (Klick filtert die Liste)
  function typeStrip(types, total) {
    const top = types.slice(0, 7);
    const rest = total - top.reduce((a, r) => a + r.n, 0);
    const items = [...top.map((r, i) => ({ k: r.k, n: r.n, c: PALETTE[i % PALETTE.length] })), ...(rest > 0 ? [{ k: '', n: rest, c: REST }] : [])];
    return h('div', { class: 'dns-types' },
      h('span', { class: 'dns-types-title section-title' }, t('Typen')),
      h('div', { class: 'dns-types-bar' }, items.map(x => h('span', { style: { width: `${(x.n / Math.max(1, total)) * 100}%`, background: x.c }, title: `${x.k || t('übrige')}: ${numText(x.n)} (${pctTxt(x.n, total)})` }))),
      h('div', { class: 'dns-types-leg small' }, items.map(x => h('button', { class: 'dns-leg link-btn', disabled: !x.k, onclick: () => { qFilter.qtype = x.k; showList({}); } },
        h('span', { class: 'sw', style: { background: x.c } }), `${x.k || t('übrige')} `, h('span', { class: 'muted' }, pctTxt(x.n, total))))),
      h('span', { class: 'muted small dns-types-help' }, t('A = IPv4, AAAA = IPv6, HTTPS = Dienstangaben, PTR = Rückwärts')));
  }

  function drawTop(body, cfg, st, reload) {
    const c = cfg.config;
    const tot = st.totals;
    const series = st.series.map(x => ({ t: x.t, total: x.n, v: { ok: x.n - x.b, fail: x.b } }));
    const hrs = st.from && st.to ? (Date.parse(st.to) - Date.parse(st.from)) / 3600000 : qHoursNow();
    const perMin = tot.queries / Math.max(1, (hrs * 60));
    const range = hrs >= 47.5 ? t('{0} Tage', Math.round(hrs / 24)) : hrs >= 1 ? `${Math.round(hrs)} h` : `${Math.round(hrs * 60)} min`;
    const clientRows = st.clients.map(r => ({ n: r.n, b: r.b, label: r.host || r.k, ip: r.host ? r.k : '', tip: t('Nur Abfragen dieses Clients zeigen'),
      onPick: () => setFocus({ client: r.k, label: r.host || r.k }), menu: () => clientMenu(r.k, reload), acts: [listLink({ client: r.k }), hideBtn(r.k, r.host || r.k)] }));
    const nameRows = st.domains.map(r => ({ n: r.n, b: r.b, label: r.k, mono: true, tip: t('Nur Abfragen dieses Namens zeigen'),
      onPick: () => setFocus({ name: r.k }), menu: () => nameMenu(r.k, !!r.b, reload), acts: [listLink({ name: r.k }), c.blocking.enabled ? quickBtn(r.k, false, reload) : null].filter(Boolean) }));
    const blockRows = st.blockedDomains.map(r => ({ n: r.n, b: r.n, bText: '', label: r.k, mono: true, pct: pctTxt(r.n, tot.blocked), tip: t('Nur Abfragen dieses Namens zeigen'),
      onPick: () => setFocus({ name: r.k }), menu: () => nameMenu(r.k, !!r.b, reload), acts: [listLink({ name: r.k, blocked: '1' }), c.blocking.enabled ? quickBtn(r.k, true, reload) : null, whyBtn(r.k)].filter(Boolean) }));
    const foot = (rows, sum) => (rows.length && rows.reduce((a, r) => a + r.n, 0) < sum ? t('Top {0} – zusammen {1}', rows.length, pctTxt(rows.reduce((a, r) => a + r.n, 0), sum)) : '');
    put(body,
      ...qNotes(cfg),
      viewBar(),
      h('div', { class: 'dhcp-kpis' },
        kpiTile(t('Anfragen'), numText(tot.queries), t('in {0} · ≈ {1} je Minute', range, perMin.toLocaleString(locale(), { maximumFractionDigits: perMin < 10 ? 1 : 0 }))),
        kpiTile(t('Geblockt'), numText(tot.blocked), c.blocking.enabled ? t('{0} aller Anfragen', pctTxt(tot.blocked, tot.queries)) : t('Filter ist aus'), tot.blocked ? ' warn' : ''),
        kpiTile(t('Clients'), numText(tot.clients), t('verschiedene Geräte')),
        kpiTile(t('Namen'), numText(tot.domains), t('verschiedene Namen'))),
      stackChart({ width: chartWidth(body), hours: st.hours, bucketMs: st.bucketMs, title: 'Anfragen je {0}', kinds: [['ok', t('erlaubt')], ['fail', t('geblockt')]], series }),
      typeStrip(st.types, tot.queries),
      h('div', { class: 'dns-ranks' },
        rankBox({ title: t('Häufigste Clients'), sub: t('Anfragen · geblockt · Anteil'), ico: 'mdi-devices', rows: clientRows, kind: 'client', total: tot.queries, more: foot(clientRows, tot.queries) }),
        rankBox({ title: t('Häufigste Namen'), sub: t('Anfragen · geblockt · Anteil'), ico: 'mdi-web', rows: nameRows, kind: 'domain', total: tot.queries, more: foot(nameRows, tot.queries) }),
        rankBox({ title: t('Häufigste geblockt'), sub: c.blocking.enabled ? t('Sperren · Anteil an allen Sperren') : t('Filter ist aus'), ico: 'mdi-shield-off-outline', rows: blockRows, kind: 'blocked', total: tot.blocked, more: foot(blockRows, tot.blocked) })),
      serverLine(st));
  }

  // Geblockt: Verlauf je gesperrtem Namen, welche Namen und welche Geräte am meisten geblockt werden
  function drawBlocked(body, cfg, st, reload) {
    const c = cfg.config;
    // ausgeblendete Namen im Verlauf (Klick in der Legende) und angeklickte Säule (nur dieser Abschnitt unten)
    for (const k of [...blHidden]) if (k && !st.blockedTop.includes(k)) blHidden.delete(k);
    const pickedOk = blPick && blPick.from >= Date.now() - st.hours * 3600000;
    if (!pickedOk) blPick = null;
    const tot = st.totals;
    const listCount = cfg.servers.find(x => x.ok)?.status?.state?.count;
    const kinds = [...st.blockedTop.map((n, i) => [n, n, PALETTE[i % PALETTE.length]]), ['', t('übrige'), REST]];
    const series = st.blockedSeries.map(x => ({ t: x.t, total: Object.values(x.v).reduce((a, b) => a + b, 0), v: x.v }));
    const topClient = st.blockedClients[0];
    const nameRows = st.blockedDomains.map(r => {
      const i = st.blockedTop.indexOf(r.k);
      return { n: r.n, b: r.n, bText: '', label: r.k, mono: true, sw: i >= 0 ? PALETTE[i % PALETTE.length] : REST, pct: pctTxt(r.n, tot.blocked), tip: t('Nur diesen Namen zeigen – wer hat gefragt'),
        onPick: () => setFocus({ name: r.k }), menu: () => nameMenu(r.k, !!r.b, reload), acts: [listLink({ name: r.k, blocked: '1' }), c.blocking.enabled ? quickBtn(r.k, true, reload) : null, whyBtn(r.k)].filter(Boolean) };
    });
    // Geräte: Balken = Anteil geblockt an ihren eigenen Anfragen
    const ranksHolder = h('div', {});
    const devRows = st.blockedClients.map(r => ({ n: r.b, b: r.b, bText: t('von {0}', numText(r.n)), label: r.host || r.k, ip: r.host ? r.k : '', pct: pctTxt(r.b, r.n), tip: t('Nur diesen Client zeigen'),
      onPick: () => setFocus({ client: r.k, label: r.host || r.k }), menu: () => clientMenu(r.k, reload), acts: [listLink({ client: r.k, blocked: '1' }), hideBtn(r.k, r.host || r.k)] }));
    put(body,
      ...qNotes(cfg),
      !c.blocking.enabled ? h('div', { class: 'dhcp-msg warn' }, t('Der Filter ist aus – es wird nichts geblockt.'), ' ', h('button', { class: 'link-btn', onclick: () => setSection('filter') }, t('Filter öffnen'))) : null,
      viewBar(pauseCtl(cfg, reload)),
      h('div', { class: 'dhcp-kpis' },
        kpiTile(t('Geblockt'), numText(tot.blocked), t('{0} aller Anfragen', pctTxt(tot.blocked, tot.queries)), tot.blocked ? ' warn' : ''),
        kpiTile(t('Gesperrte Namen'), listCount !== undefined ? numText(listCount) : '–', t('in den Listen und der eigenen Sperrliste')),
        kpiTile(t('Verschiedene geblockt'), st.blockedDomains.length >= 25 ? '25+' : numText(st.blockedDomains.length), t('Namen in diesem Zeitraum')),
        kpiTile(t('Am meisten geblockt bei'), topClient ? (topClient.host || topClient.k) : '–', topClient ? t('{0} Sperren · {1} seiner Anfragen', numText(topClient.b), pctTxt(topClient.b, topClient.n)) : '')),
      stackChart({ width: chartWidth(body), hours: st.hours, bucketMs: st.bucketMs, title: 'Geblockt je {0}', kinds, series, hidden: blHidden, picked: blPick?.from ?? null,
        onLegend: k => { if (k === null) blHidden.clear(); else if (blHidden.has(k)) blHidden.delete(k); else blHidden.add(k); drawBlocked(body, cfg, st, reload); },
        onPick: sel => { blPick = sel; drawBlocked(body, cfg, st, reload); } }),
      ranksHolder);
    // Ranglisten: ganzer Zeitraum oder nur die angeklickte Säule
    const ranks = (nr, dr, total) => [
      blPick ? h('div', { class: 'dns-pick-bar' }, h('span', { class: 'chip on' }, t('Nur {0}–{1}', fmtPick(blPick.from), fmtPick(blPick.to, true))), h('button', { class: 'link-btn small', onclick: () => { blPick = null; drawBlocked(body, cfg, st, reload); } }, t('ganzen Zeitraum zeigen')))
        : h('div', { class: 'dns-pick-bar' }, h('span', { class: 'chip' }, t('Ganzer Zeitraum wie im Diagramm: {0} – jetzt', fmtPick(Date.now() - st.hours * 3600000))),
          h('span', { class: 'muted small' }, t('Klick auf eine Säule zeigt nur diesen Abschnitt.'))),
      h('div', { class: 'dns-ranks two' },
        rankBox({ title: t('Geblockte Namen'), sub: t('Sperren · Anteil an allen Sperren'), ico: 'mdi-shield-off-outline', rows: nr, kind: 'blocked', total }),
        rankBox({ title: t('Geräte mit den meisten Sperren'), sub: t('Sperren · von Anfragen · Anteil'), ico: 'mdi-devices', rows: dr, kind: 'devices', total, cls: 'bar-share' }))];
    if (!blPick) { blPickCache = null; put(ranksHolder, ...ranks(nameRows, devRows, tot.blocked)); return; }
    // beim Aktualisieren die bisherigen Ranglisten stehen lassen, bis die neuen da sind (kein Springen der Seite)
    const pickKey = `${blPick.from}|${statsQs()}`;
    if (blPickCache?.key === pickKey) put(ranksHolder, ...blPickCache.els);
    else put(ranksHolder, h('div', { class: 'muted small dns-pick-wait' }, t('Lade …')));
    const p = new URLSearchParams(statsQs());
    p.set('from', new Date(blPick.from).toISOString()); p.set('to', new Date(blPick.to).toISOString());
    api('GET', `${API}/dns/queries/stats?${p}`).then(s2 => {
      if (!ranksHolder.isConnected) return;
      const nr = s2.blockedDomains.map(r => { const i = st.blockedTop.indexOf(r.k); return { ...nameRows.find(x => x.label === r.k) || {}, n: r.n, b: r.n, bText: '', label: r.k, mono: true, sw: i >= 0 ? PALETTE[i % PALETTE.length] : REST, pct: pctTxt(r.n, s2.totals.blocked),
        onPick: () => setFocus({ name: r.k }), menu: () => nameMenu(r.k, !!r.b, reload), acts: [listLink({ name: r.k, blocked: '1' }), c.blocking.enabled ? quickBtn(r.k, true, reload) : null, whyBtn(r.k)].filter(Boolean) }; });
      const dr = s2.blockedClients.map(r => ({ n: r.b, b: r.b, bText: t('von {0}', numText(r.n)), label: r.host || r.k, ip: r.host ? r.k : '', pct: pctTxt(r.b, r.n), tip: t('Nur diesen Client zeigen'),
        onPick: () => setFocus({ client: r.k, label: r.host || r.k }), menu: () => clientMenu(r.k, reload), acts: [listLink({ client: r.k, blocked: '1' }), hideBtn(r.k, r.host || r.k)] }));
      const els = ranks(nr, dr, s2.totals.blocked);
      blPickCache = { key: pickKey, els };
      put(ranksHolder, ...els);
    }).catch(err => put(ranksHolder, h('div', { class: 'kv-error' }, err.message)));
  }
  let blHidden = new Set();
  let blPick = null;
  let blPickCache = null;
  const chartWidth = body => body.querySelector('.dns-chart-box')?.clientWidth || 0;
  const fmtPick = (ms, timeOnly = false) => { const hm = zf(ms, { hour: '2-digit', minute: '2-digit' }); return timeOnly ? hm : `${zf(ms, { weekday: 'short', day: '2-digit', month: '2-digit' })} ${hm} ${zAbbr(ms)}`; };

  // Letzte Abfragen: Tabelle mit Filtern, erlaubt grün / geblockt rot
  // Liste mit Beschreibung (falls eingetragen) als Kennzeichen
  const listChips = v => {
    const ls = (v?.lists || (v?.by || []).map(n => ({ name: n }))).filter(l => !/^erlaubt/.test(l.name));
    return ls.map(l => h('span', { class: 'q-list-wrap' }, h('span', { class: 'chip tiny q-list', title: l.desc ? `${l.name} – ${l.desc}` : l.name }, l.name === 'eigene Sperrliste' ? t('eigene Sperrliste') : l.name), l.desc ? h('span', { class: 'muted small q-list-desc' }, l.desc) : null));
  };
  const listText = v => (v?.lists || (v?.by || []).map(n => ({ name: n }))).map(l => `${l.name === 'eigene Sperrliste' ? t('eigene Sperrliste') : l.name}${l.desc ? ` (${l.desc})` : ''}`).join(', ');
  // Grund der Sperre je Name (welche Liste) – im Browser 10 Minuten gemerkt, der Server fragt den DNS-Agenten gesammelt
  const whyKnown = new Map();
  async function fillWhy(root, names) {
    const now = Date.now();
    const miss = [...new Set(names)].filter(n => { const c = whyKnown.get(n); return !c || now - c.at > 600000; });
    if (miss.length) {
      try {
        const r = await api('POST', `${API}/dns/filter/why-many`, { names: miss });
        for (const n of miss) whyKnown.set(n, { at: now, v: r.names?.[n.toLowerCase()] || null });
      } catch { for (const n of miss) whyKnown.set(n, { at: now - 540000, v: null }); }
    }
    for (const cell of root.querySelectorAll('.q-why[data-n]')) {
      const v = whyKnown.get(cell.dataset.n)?.v;
      const by = (v?.by || []).filter(x => !/^erlaubt/.test(x));
      put(cell, v ? by.length ? listChips(v) : h('span', { class: 'muted small', title: t('Jetzt in keiner Liste mehr – z. B. inzwischen erlaubt oder Liste geändert') }, t('in keiner Liste mehr')) : h('span', { class: 'muted small' }, '–'));
    }
  }
  function drawList(body, cfg, rows, reload) {
    const c = cfg.config;
    const setF = (k, v) => { qFilter[k] = v; saveQF(); paint(); };
    const who = r => (r.host ? h('span', {}, h('span', {}, r.host), ' ', h('span', { class: 'muted mono small' }, r.client)) : h('span', { class: 'mono' }, r.client));
    // Suche erst mit Enter (oder „Suchen“) – beim Tippen wird nichts geladen, die Eingabe stockt nicht
    const search = input(qFilter.name, { type: 'search', class: 'dns-search', placeholder: t('Name enthält … (Enter)') });
    const csearch = input(qFilter.client, { type: 'search', class: 'dns-search dns-csearch mono', placeholder: t('Client-IP … (Enter)') });
    const go = () => {
      const v = search.value.trim(); const cv = csearch.value.trim();
      if (v === (qFilter.name || '') && cv === (qFilter.client || '')) return;
      qSearchKeep = document.activeElement === csearch ? 'client' : 'name';
      qFilter.name = v; qFilter.client = cv; saveQF(); reload();
    };
    for (const el of [search, csearch]) {
      el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      el.addEventListener('search', go); // „×“ im Suchfeld
    }
    const goBtn = h('button', { class: 'btn small-btn', onclick: go }, t('Suchen'));
    if (qSearchKeep) {
      const el = qSearchKeep === 'client' ? csearch : search;
      qSearchKeep = false;
      setTimeout(() => { el.focus(); const n = el.value.length; el.setSelectionRange?.(n, n); }, 0);
    }

    const bsel = selectEl([['', t('alle Antworten')], ['1', t('nur geblockt')], ['0', t('nur erlaubt')]], qFilter.blocked);
    bsel.addEventListener('change', () => setF('blocked', bsel.value));
    // Typen: mehrere wählbar (Knöpfe), gemerkt
    const picked = new Set(String(qFilter.qtype || '').split(',').filter(Boolean));
    const tsel = h('div', { class: 'q-types', title: t('Typen – mehrere wählbar; keiner gewählt = alle') },
      ['A', 'AAAA', 'HTTPS', 'PTR', 'SRV', 'TXT', 'MX', 'CNAME', 'SOA', 'NS'].map(x => h('button', { class: `filter-chip${picked.has(x) ? ' on' : ''}`, onclick: () => {
        if (picked.has(x)) picked.delete(x); else picked.add(x);
        setF('qtype', [...picked].join(','));
      } }, x)));
    const anyF = Object.values(qFilter).some(Boolean);
    const nb = rows.filter(r => r.blocked).length;
    put(body,
      ...qNotes(cfg),
      h('div', { class: 'ipam-tabbar dns-filterbar' }, search, csearch, goBtn, bsel, tsel,
        h('span', { class: 'tb-space' }),
        h('span', { class: 'muted small' }, t('{0} Abfragen, davon {1} geblockt', numText(rows.length), numText(nb))),
        anyF ? h('button', { class: 'link-btn small', onclick: () => { qFilter = { ...QF_EMPTY }; saveQF(); paint(); } }, t('Filter zurücksetzen')) : null),
      rows.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dns-qtable' },
        h('thead', {}, h('tr', {}, ...[`${t('Zeit')} (${zAbbr()})`, t('Client'), t('Name'), t('Typ'), t('Antwort'), t('Grund'), t('Server'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, rows.map(r => h('tr', { class: `row ${r.blocked ? 'q-bl' : 'q-ok'}` },
          h('td', { class: 'nowrap mono small', title: r.at }, zf(r.at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })),
          h('td', { class: 'nowrap q-click', onclick: () => setF('client', r.client), oncontextmenu: e => popMenu(e, clientMenu(r.client, reload)), title: t('Klick: nur diesen Client · Rechtsklick: mehr') }, who(r)),
          h('td', { class: 'mono dns-data q-click', onclick: () => { search.value = r.name; setF('name', r.name); }, oncontextmenu: e => popMenu(e, nameMenu(r.name, !!r.blocked, reload)), title: t('Klick: nur diesen Namen · Rechtsklick: mehr') }, r.name),
          h('td', { class: 'mono small q-click', title: t('Rechtsklick: nach Typ filtern'), oncontextmenu: e => popMenu(e, [
            { icon: 'mdi-filter-outline', label: t('Nur Typ {0}', r.qtype), run: () => setF('qtype', r.qtype) },
            qFilter.qtype ? { icon: 'mdi-filter-remove-outline', label: t('alle Typen'), run: () => setF('qtype', '') } : null]) }, r.qtype),
          h('td', {}, r.blocked ? h('span', { class: 'q-chip bl', title: r.via }, icon('mdi-shield-off-outline', '', 'xs'), t('geblockt')) : h('span', { class: 'q-chip ok' }, icon('mdi-check', '', 'xs'), t('erlaubt'))),
          r.blocked ? h('td', { class: 'q-why small', 'data-n': r.name }, whyCell(r.name)) : h('td', {}),
          h('td', { class: 'small muted' }, r.server),
          h('td', { class: 'nowrap q-act' }, c.blocking.enabled ? quickBtn(r.name, !!r.blocked, reload) : null, r.blocked ? whyBtn(r.name) : null))))))
        : h('div', { class: 'ipam-empty muted' }, c.query_log ? t('Keine Abfragen in diesem Zeitraum.') : t('Noch nichts aufgezeichnet.')),
      h('p', { class: 'muted small' }, t('Die letzten 500 – neueste oben, alle 15 Sekunden aktualisiert. Fragt ein Gerät beide Server, steht die Anfrage zweimal da (ns1 und ns2). „Grund“ zeigt, welche Liste den Namen jetzt sperrt.')));
    const bl = rows.filter(r => r.blocked).map(r => r.name);
    if (bl.length) fillWhy(body, bl);
  }
  // bekannter Grund gleich beim Zeichnen (kein Flackern beim Aktualisieren)
  const whyCell = n => {
    const v = whyKnown.get(n)?.v;
    if (!v) return h('span', { class: 'muted small' }, '…');
    const by = (v.by || []).filter(x => !/^erlaubt/.test(x));
    return by.length ? listChips(v) : h('span', { class: 'muted small' }, t('in keiner Liste mehr'));
  };

  // ---------- Filter (Blocklisten wie Pi-hole) ----------

  // ---------- DNS-Werkzeug: Abfrage wie dig an mehrere Server, Auswertung mit Netzplan und Filter ----------
  const TOOL_KEY = 'leitstand.ipam.dns.tool';
  const toolState = (() => { try { return { name: '', type: 'A', servers: null, via: 'leitstand', dnssec: false, norec: false, cd: false, tcp: false, custom: '', history: [], ...JSON.parse(localStorage.getItem(TOOL_KEY) || '{}') }; } catch { return { name: '', type: 'A', servers: null, via: 'leitstand', history: [] }; } })();
  const saveTool = () => { try { localStorage.setItem(TOOL_KEY, JSON.stringify({ ...toolState, result: undefined })); } catch { /* egal */ } };
  let toolServersCache = null;
  let toolResult = null;
  function toolView() {
    const wrap = h('div', { class: 'ipam-detail dns-tool' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-magnify', '', 'sm'), h('span', { class: 'dt-net' }, t('DNS-Werkzeug')), h('span', { class: 'dt-name' }, t('Abfragen wie dig – mit Auswertung')))),
      h('div', { class: 'muted dns-loading' }, t('Lade …')));
    (toolServersCache ? Promise.resolve(toolServersCache) : api('GET', `${API}/dns/tool/servers`).then(x => (toolServersCache = x)))
      .then(sv => { if (wrap.isConnected || wrap.closest('.dns-offscreen')) put(wrap, wrap.firstChild, ...toolBody(sv)); })
      .catch(err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }
  function toolBody(sv) {
    const all = [...sv.own, ...sv.system, ...sv.public];
    if (!toolState.servers) toolState.servers = [sv.own[0]?.key || sv.system[0]?.key].filter(Boolean);
    const chosen = new Set(toolState.servers);
    const name = input(toolState.name, { class: 'mono dns-tool-name', placeholder: t('Name oder IP, z. B. www.orf.at oder 192.168.5.2'), autocomplete: 'off', spellcheck: false });
    const type = selectEl(['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'PTR', 'SRV', 'CAA', 'DS', 'DNSKEY', 'HTTPS', 'ANY'].map(v => [v, v]), toolState.type);
    const via = selectEl([['leitstand', t('vom Leitstand aus')], ...sv.probes.map(p => [String(p.id), t('von Probe {0}{1}', p.name, p.online ? '' : ` (${t('meldet sich nicht')})`)])], String(toolState.via));
    const custom = input(toolState.custom || '', { class: 'mono', placeholder: t('weitere IP[:Port], mit Komma') });
    const opt = (k, label, help) => { const cb = h('input', { type: 'checkbox', checked: !!toolState[k], onchange: e => { toolState[k] = e.target.checked; saveTool(); } }); return h('label', { class: 'check-row small', title: help || '' }, cb, h('span', {}, label)); };
    const chipFor = x => h('button', { class: `chip${chosen.has(x.key) ? ' on' : ''}`, title: `${x.ip}${x.port !== 53 ? `:${x.port}` : ''}`, onclick: e => { if (chosen.has(x.key)) chosen.delete(x.key); else chosen.add(x.key); toolState.servers = [...chosen]; saveTool(); e.currentTarget.classList.toggle('on'); } }, x.label);
    const out = h('div', { class: 'dns-tool-out' }, toolResult ? toolResultView(toolResult) : null);
    const go = async btn => {
      const n = name.value.trim();
      if (!n) { name.focus(); return; }
      Object.assign(toolState, { name: n, type: type.value, via: via.value, custom: custom.value });
      toolState.history = [{ name: n, type: type.value }, ...(toolState.history || []).filter(x => !(x.name === n && x.type === type.value))].slice(0, 12);
      saveTool();
      const servers = [...chosen, ...custom.value.split(',').map(x => x.trim()).filter(Boolean).map(x => `ip:${x}`)];
      if (btn) btn.disabled = true;
      put(out, h('div', { class: 'muted' }, via.value === 'leitstand' ? t('Frage …') : t('Die Probe stellt die Frage – das kann bis zur nächsten Meldung der Probe dauern …')));
      try {
        toolResult = await api('POST', `${API}/dns/tool`, { name: n, type: type.value, servers, via: via.value, dnssec: toolState.dnssec, rd: !toolState.norec, cd: toolState.cd, tcp: toolState.tcp, filter_check: true });
        put(out, toolResultView(toolResult));
      } catch (err) { put(out, h('div', { class: 'kv-error' }, err.message)); } finally { if (btn) btn.disabled = false; }
    };
    const goBtn = h('button', { class: 'btn primary' }, t('Abfragen'));
    goBtn.addEventListener('click', () => go(goBtn));
    name.addEventListener('keydown', e => { if (e.key === 'Enter') go(goBtn); });
    return [
      h('div', { class: 'dns-tool-form' },
        h('div', { class: 'dns-tool-line' }, name, type, goBtn),
        h('div', { class: 'dns-tool-servers' },
          h('span', { class: 'muted small' }, t('Server:')),
          ...sv.own.map(chipFor), h('span', { class: 'dns-tool-sep' }), ...sv.system.map(chipFor), h('span', { class: 'dns-tool-sep' }), ...sv.public.map(chipFor), custom),
        h('div', { class: 'dns-tool-opts' }, via,
          opt('dnssec', t('DNSSEC anfordern'), t('setzt das DO-Bit – Signaturen und AD-Flag sichtbar')),
          opt('norec', t('ohne Rekursion'), t('nur was der Server selbst weiß (eigene Zonen, Cache)')),
          opt('cd', t('DNSSEC-Prüfung aus'), t('CD-Flag: zeigt, ob ein SERVFAIL an DNSSEC liegt')),
          opt('tcp', t('über TCP'))),
        (toolState.history || []).length ? h('div', { class: 'dns-tool-hist small' }, h('span', { class: 'muted' }, t('Zuletzt:')), ...toolState.history.map(x => h('button', { class: 'link-btn mono', onclick: () => { name.value = x.name; type.value = x.type; go(goBtn); } }, `${x.name} ${x.type}`))) : null),
      out];
  }
  function toolResultView(r) {
    const LV = { ok: ['mdi-check-circle-outline', 'ok'], info: ['mdi-information-outline', 'info'], warn: ['mdi-alert-outline', 'warn'], err: ['mdi-close-circle-outline', 'err'] };
    const order = { err: 0, warn: 1, ok: 2, info: 3 };
    const ana = [...r.analysis].sort((a, b) => order[a.level] - order[b.level]);
    const rc = x => h('span', { class: `chip tiny ${!x.ok ? 'err' : x.rcode === 'NOERROR' ? (x.answer.length ? '' : 'warn') : x.rcode === 'NXDOMAIN' ? 'warn' : 'err'}` }, x.ok ? x.rcode : t('keine Antwort'));
    const flags = f => (f ? Object.entries(f).filter(([, v]) => v).map(([k]) => k).join(' ') : '');
    return [
      h('div', { class: 'section-title' }, t('Auswertung'), h('span', { class: 'muted small' }, ` · ${r.query.name} ${r.query.type} · ${r.query.via}`)),
      h('div', { class: 'dns-tool-ana' }, ana.map(a => h('div', { class: `dns-tool-a ${LV[a.level][1]}` }, icon(LV[a.level][0], '', 'sm'), h('span', {}, a.text)))),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dns-tool-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Server')), h('th', {}, t('Status')), h('th', { class: 'num' }, t('Zeit')), h('th', {}, t('Flags')), h('th', {}, t('Antwort')))),
        h('tbody', {}, r.results.map(x => h('tr', {},
          h('td', {}, x.label, h('div', { class: 'muted small mono' }, `${x.ip}${x.port !== 53 ? `:${x.port}` : ''}`)),
          h('td', {}, rc(x)),
          h('td', { class: 'num mono' }, x.ms === null ? '–' : `${Math.round(x.ms)} ms`),
          h('td', { class: 'mono small' }, flags(x.flags), (x.edns?.ede || []).map(e => h('div', { class: 'warn-text' }, `EDE ${e.code} ${e.name}`))),
          h('td', { class: 'mono small' }, x.ok ? (x.answer.length ? x.answer.map(a => h('div', {}, `${a.type} ${a.data}`, h('span', { class: 'muted' }, ` · TTL ${a.ttl}`))) : x.authority.filter(a => a.type === 'SOA').map(a => h('div', { class: 'muted' }, `SOA ${a.name} (${t('negativ, TTL {0}', a.ttl)})`))) : h('span', { class: 'warn-text' }, x.error))))))),
      r.netplan.length || r.addresses.length ? h('div', { class: 'dns-tool-plan' },
        h('div', { class: 'section-title' }, t('Im Netzplan')),
        r.netplan.length ? h('div', { class: 'small' }, h('span', { class: 'muted' }, t('Erwartete Einträge: ')), r.netplan.map(n => h('div', { class: 'mono' }, `${n.type} ${n.data}`, h('span', { class: 'muted' }, ` · ${n.kind === 'netplan' ? t('aus dem Netzplan: {0}', n.src) : t('freier Eintrag')}`)))) : null,
        r.addresses.length ? h('div', { class: 'small' }, h('span', { class: 'muted' }, t('Adressen: ')), r.addresses.map(a => h('div', { class: 'mono' }, a.ip, ' ', a.missing ? h('span', { class: 'muted' }, t('nicht im Netzplan')) : h('span', {}, `${a.hostname || '–'} · ${a.space}${a.description ? ` · ${a.description}` : ''}`)))) : null) : null,
      h('div', { class: 'section-title' }, t('Ausgabe wie dig')),
      code(r.dig_cmd),
      ...r.results.filter(x => x.dig).map((x, i) => h('details', { class: 'dhcp-howto', open: i === 0 }, h('summary', {}, x.label), code(x.dig)))
    ];
  }

  // ---------- Reverse-Proxy: je Dienst ein Name statt Wildcard ----------
  // Liest (optional) die Proxy-Hosts aus dem Nginx Proxy Manager und zeigt je Name, ob er im DNS steht.
  let proxyFilter = 'all';
  function proxyView() {
    const wrap = h('div', { class: 'ipam-detail dns-proxy' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-arrow-decision-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Proxy-Namen')), h('span', { class: 'dt-name' }, t('Dienste hinter dem Nginx Proxy Manager')))),
      h('div', { class: 'muted dns-loading' }, t('Lade …')));
    const load = force => api('GET', `${API}/dns/proxy${force ? '?refresh=1' : ''}`).then(o => { if (wrap.isConnected || wrap.closest('.dns-offscreen')) put(wrap, wrap.firstChild, ...proxyBody(o, load)); })
      .catch(err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    load(false);
    return wrap;
  }
  function proxyBody(o, reload) {
    const c = o.config;
    const ST = { ok: [t('im DNS'), 'ok'], missing: [t('fehlt im DNS'), 'warn'], conflict: [t('Name schon anders belegt'), 'err'], orphan: [t('nicht im Proxy'), 'muted'], foreign: [t('keine eigene Zone'), 'muted'], wildcard: [t('Wildcard im Proxy'), 'muted'] };
    const targetText = c.type === 'CNAME' ? (c.target_name ? `CNAME → ${c.target_name}` : '–') : (c.target_ip ? `A → ${c.target_ip}` : '–');
    const rows = o.rows.filter(r => proxyFilter === 'all' || r.status === proxyFilter);
    const sel = new Set();
    const create = async (names, replace = []) => {
      const r = await api('POST', `${API}/dns/proxy/create`, { names, replace });
      toast(r.made.length ? t('{0} Einträge angelegt', r.made.length) + (r.skipped.length ? t(' · {0} übersprungen', r.skipped.length) : '') : t('Nichts angelegt'), r.skipped.length && !r.made.length ? 'error' : undefined);
      for (const x of r.skipped) toast(`${x.name}: ${x.error}`, 'error');
      await after(); reload(false);
    };
    const chip = (id, label, n) => h('button', { class: `chip${proxyFilter === id ? ' on' : ''}`, onclick: () => { proxyFilter = id; reload(false); } }, n === null ? label : `${label} (${n})`);
    const missing = o.rows.filter(r => r.status === 'missing');
    // Einstellungen
    const tName = input(c.target_name, { class: 'mono', placeholder: 'npm.my.home' });
    const tIp = input(c.target_ip, { class: 'mono', placeholder: '192.168.5.2' });
    const tType = selectEl([['CNAME', t('CNAME auf den Proxy-Namen (empfohlen – IP nur an einer Stelle)')], ['A', t('A-Eintrag mit der IP des Proxys')]], c.type);
    const npmUrl = input(c.npm_url, { class: 'mono', placeholder: 'http://192.168.5.2:81' });
    const npmUser = input(c.npm_user, { placeholder: t('E-Mail des NPM-Benutzers') });
    const npmPass = input('', { type: 'password', autocomplete: 'new-password', placeholder: c.has_pass ? t('gespeichert – leer lassen = behalten') : '' });
    const insecure = h('input', { type: 'checkbox', checked: c.insecure !== false });
    const auto = h('input', { type: 'checkbox', checked: !!c.auto_create });
    const settings = h('details', { class: 'dhcp-howto', open: !c.target_name && !c.target_ip },
      h('summary', {}, t('Einstellungen: Proxy und Nginx Proxy Manager')),
      h('div', { class: 'dns-form' },
        h('div', { class: 'ipam-three dns-three' }, field(t('Name des Proxys'), tName, t('z. B. npm.my.home – bekommt den A-Eintrag')), field(t('IP des Proxys'), tIp), field(t('Einträge als'), tType)),
        h('div', { class: 'ipam-three dns-three' }, field(t('Nginx Proxy Manager'), npmUrl, t('Adresse der Verwaltung, meist Port 81 (optional)')), field(t('Benutzer'), npmUser), field(t('Kennwort'), npmPass, t('verschlüsselt gespeichert, nie im Browser angezeigt'))),
        h('label', { class: 'check-row' }, insecure, h('span', {}, t('Zertifikat des Nginx Proxy Managers nicht prüfen'))),
        h('label', { class: 'check-row' }, auto, h('span', {}, t('Fehlende Namen automatisch anlegen'), h('div', { class: 'muted small' }, t('alle 5 Minuten: neue Proxy-Hosts bekommen ihren DNS-Eintrag von selbst. Gelöscht wird nie automatisch.')))),
        h('div', { class: 'dns-row' }, busyBtn(t('Speichern'), () => run(() => api('PUT', `${API}/dns/proxy/settings`, { target_name: tName.value, target_ip: tIp.value, type: tType.value, npm_url: npmUrl.value, npm_user: npmUser.value, npm_pass: npmPass.value, insecure: insecure.checked, auto_create: auto.checked }), t('Gespeichert'), () => reload(true)), 'btn small-btn primary'),
          c.npm_url ? busyBtn(t('Verbindung entfernen'), () => run(() => api('PUT', `${API}/dns/proxy/settings`, { npm_clear: true }), t('Entfernt'), () => reload(true))) : null)));
    // Name von Hand anlegen
    const manual = input('', { class: 'mono', placeholder: t('z. B. portainer.my.home – mehrere mit Komma') });
    const manualBtn = busyBtn(t('Anlegen'), () => create(manual.value.split(/[,\s]+/).filter(Boolean)), 'btn small-btn');
    const table = h('table', { class: 'ipam-table dns-proxy-table' },
      h('thead', {}, h('tr', {}, h('th', { class: 'pick' }), h('th', {}, t('Name')), h('th', {}, t('Stand')), h('th', {}, t('DNS')), h('th', {}, t('Nginx Proxy Manager')), h('th', {}))),
      h('tbody', {}, rows.map(r => {
        const [label, cls] = ST[r.status] || [r.status, 'muted'];
        const cb = r.status === 'missing' ? h('input', { type: 'checkbox', onchange: e => (e.target.checked ? sel.add(r.name) : sel.delete(r.name)) }) : null;
        const freeOnly = r.other.length && r.other.every(x => x.rec_id);
        return h('tr', {},
          h('td', { class: 'pick' }, cb),
          h('td', { class: 'mono' }, r.name, r.zone ? h('div', { class: 'muted small' }, t('Zone {0}', r.zone)) : null),
          h('td', {}, h('span', { class: `chip tiny ${cls === 'ok' ? '' : cls}` }, label)),
          h('td', { class: 'small mono' }, r.dns.length ? r.dns.map(x => h('div', {}, `${x.type} → ${x.data}`, x.generated ? h('span', { class: 'muted' }, ` (${x.src})`) : null))
            : r.other.length ? r.other.map(x => h('div', { class: 'warn-text' }, `${x.type} → ${x.data}`, h('span', { class: 'muted' }, ` · ${x.rec_id ? t('freier Eintrag') : t('aus dem Netzplan: {0}', x.src)}`))) : '–'),
          h('td', { class: 'small' }, r.npm.length ? r.npm.map(x => h('div', {}, h('span', { class: 'mono' }, x.target), x.enabled ? '' : h('span', { class: 'chip tiny' }, t('aus')), x.ssl ? h('span', { class: 'muted' }, ' · SSL') : null)) : '–'),
          h('td', { class: 'nowrap' },
            r.status === 'missing' && canWrite() ? busyBtn(t('Anlegen'), () => create([r.name])) : null,
            r.status === 'conflict' && freeOnly && canWrite() ? busyBtn(t('Ersetzen'), async () => { if (await confirmDialog({ title: t('Eintrag ersetzen'), message: t('Die vorhandenen Einträge von {0} löschen und auf den Proxy zeigen lassen?', r.name) })) await create([r.name], [r.name]); }) : null,
            r.status === 'conflict' && !freeOnly ? h('span', { class: 'muted small' }, t('im Netzplan ändern')) : null,
            r.status === 'orphan' && canWrite() ? r.dns.filter(x => x.rec_id).map(x => busyBtn(t('Löschen'), async () => { if (await confirmDialog({ title: t('Eintrag löschen'), message: t('{0} zeigt auf den Proxy, steht aber nicht (mehr) im Nginx Proxy Manager. Löschen?', r.name) })) await run(() => api('POST', `${API}/dns/records/delete`, { ids: [x.rec_id] }), t('Gelöscht'), async () => { await after(); reload(false); }); }, 'btn small-btn danger')) : null));
      })));
    return [
      helpBox(h('p', {}, t('Statt eines Wildcard-Eintrags (*.my.home) bekommt jeder Dienst hinter dem Nginx Proxy Manager einen eigenen Namen – als CNAME auf den Proxy. So landen gesperrte oder falsch geschriebene Namen nicht mehr beim Proxy, und die IP des Proxys steht nur an einer Stelle.')),
        o.npm ? null : h('p', {}, t('Mit Zugang zum Nginx Proxy Manager liest der Leitstand dessen Proxy-Hosts und zeigt, welche Namen im DNS fehlen oder übrig sind.'))),
      settings,
      o.npm?.error ? h('div', { class: 'dhcp-msg err' }, t('Nginx Proxy Manager: {0}', o.npm.error)) : null,
      !o.target_ok ? h('div', { class: 'dhcp-msg warn' }, t('{0} hat noch keinen A-Eintrag – er wird beim ersten Anlegen mit {1} erzeugt.', c.target_name, c.target_ip || '?')) : null,
      ...o.wildcards.map(w => h('div', { class: 'dhcp-msg warn' }, t('Wildcard {0} zeigt noch auf den Proxy ({1}). Sind alle Namen angelegt, den Wildcard-Eintrag löschen – dann landen unbekannte Namen nicht mehr beim Proxy.', w.name, `${w.type} → ${w.data}`),
        w.rec_id && canWrite() ? [' ', busyBtn(t('Wildcard löschen'), async () => { if (await confirmDialog({ title: t('Wildcard löschen'), message: t('{0} löschen? Namen ohne eigenen Eintrag sind danach nicht mehr erreichbar.', w.name) })) await run(() => api('POST', `${API}/dns/records/delete`, { ids: [w.rec_id] }), t('Gelöscht'), async () => { await after(); reload(false); }); }, 'btn small-btn danger')] : null)),
      h('div', { class: 'dhcp-kpis' },
        ...[['ok', t('Im DNS'), t('zeigen auf den Proxy')], ['missing', t('Fehlen'), t('im Proxy, nicht im DNS')], ['conflict', t('Anders belegt'), t('Name zeigt woanders hin')], ['orphan', t('Übrig'), t('im DNS, nicht im Proxy')]].map(([k, l, sub]) =>
          h('button', { class: `dhcp-kpi${k === 'missing' && o.counts.missing ? ' pend' : k === 'conflict' && o.counts.conflict ? ' warn' : ''}`, onclick: () => { proxyFilter = proxyFilter === k ? 'all' : k; reload(false); } }, h('span', { class: 'info-key' }, l), h('strong', {}, String(o.counts[k] || 0)), h('span', { class: 'muted small' }, sub)))),
      h('div', { class: 'dns-row' },
        chip('all', t('alle'), o.rows.length), chip('missing', t('fehlen'), o.counts.missing), chip('conflict', t('anders belegt'), o.counts.conflict), chip('orphan', t('übrig'), o.counts.orphan), chip('ok', t('im DNS'), o.counts.ok),
        h('span', { class: 'tb-space' }),
        h('span', { class: 'muted small' }, t('Einträge als {0}', targetText)),
        o.npm ? busyBtn(t('Neu einlesen'), () => reload(true)) : null,
        missing.length && canWrite() ? busyBtn(t('Alle fehlenden anlegen ({0})', missing.length), () => create(missing.map(r => r.name)), 'btn small-btn primary') : null,
        canWrite() ? busyBtn(t('Markierte anlegen'), () => (sel.size ? create([...sel]) : toast(t('Keine markiert'), 'error'))) : null),
      rows.length ? h('div', { class: 'ipam-table-wrap' }, table) : h('div', { class: 'ipam-empty muted' }, o.rows.length ? t('Keine Namen in dieser Auswahl.') : t('Noch keine Namen – Einstellungen ausfüllen und Namen anlegen.')),
      canWrite() ? h('div', { class: 'dns-proxy-manual' }, h('span', { class: 'small muted' }, t('Name von Hand:')), manual, manualBtn) : null
    ];
  }

  // ---------- Kontextmenü (Rechtsklick) ----------
  function popMenu(e, items) {
    e.preventDefault(); e.stopPropagation();
    document.querySelector('.probe-pop')?.remove();
    const m = h('div', { class: 'probe-pop glass dns-pop', style: { left: `${e.clientX + 4}px`, top: `${e.clientY + 4}px` } },
      items.filter(Boolean).map(it => (it.sep ? h('div', { class: 'menu-sep' }) : it.label ? h('button', { class: `probe-pop-item${it.danger ? ' danger-text' : ''}`, onclick: ev => { ev.stopPropagation(); m.remove(); it.run(); } }, it.icon ? icon(it.icon, '', 'xs') : null, h('span', {}, it.label)) : h('div', { class: 'muted small probe-pop-note' }, it.note))));
    document.body.append(m);
    const r = m.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) m.style.left = `${Math.max(8, window.innerWidth - 8 - r.width)}px`;
    if (r.bottom > window.innerHeight - 8) m.style.top = `${Math.max(8, e.clientY - r.height - 4)}px`;
    const off = ev => { if (ev.type === 'keydown' && ev.key !== 'Escape') return; if (ev.type === 'mousedown' && m.contains(ev.target)) return; m.remove(); document.removeEventListener('mousedown', off, true); document.removeEventListener('keydown', off, true); };
    setTimeout(() => { document.addEventListener('mousedown', off, true); document.addEventListener('keydown', off, true); }, 0);
  }
  // Ausnahmen ändern (ohne die ganze Filter-Einstellung zu speichern)
  const addEx = (kind, values, extra = {}) => api('POST', `${API}/dns/filter/exceptions`, { kind, values, ...extra });
  const removeEx = (kind, values) => api('POST', `${API}/dns/filter/exceptions/remove`, { kind, values });
  const EX_LABEL = () => ({ allow: t('Immer erlaubt'), deny: t('Eigene Sperrliste'), bypass: t('Clients ohne Filter') });
  const bypassDurations = () => [['0', t('dauerhaft')], ['30', t('30 Minuten')], ['60', t('1 Stunde')], ['240', t('4 Stunden')], ['1440', t('24 Stunden')]];
  const ipLabel = info => (info ? [info.hostname || info.fqdn, info.device].filter(Boolean).join(' · ') : '');
  // Client ohne Filter (auf Zeit): z. B. als Lernmodus, um zu sehen, was ein Gerät braucht
  function bypassDialog(ip, after) {
    const dur = selectEl(bypassDurations(), '30');
    const noteIn = input('', { placeholder: t('z. B. Sonos – Alexa testen') });
    modal(t('Client {0} ohne Filter', ip), h('div', { class: 'dns-form' },
      h('p', { class: 'small' }, t('Der Client bekommt alle Namen ungefiltert. Im Client-Profil siehst du dann unter „wäre geblockt“, welche Namen er braucht, die sonst gesperrt würden – die kannst du gezielt erlauben und den Client danach wieder filtern.')),
      h('div', { class: 'ipam-two' }, field(t('Für'), dur), field(t('Kommentar'), noteIn))),
    t('Übernehmen'), m => run(() => addEx('bypass', [ip], { minutes: Number(dur.value), note: noteIn.value }), Number(dur.value) ? t('{0} ist für {1} ungefiltert', ip, bypassDurations().find(([v]) => v === dur.value)[1]) : t('{0} ist ungefiltert', ip), async () => { m.close(); if (after) await after(); }));
  }
  function exceptionsBox(ro) {
    const box = h('div', { class: 'dns-ex' }, h('div', { class: 'muted small' }, t('Lade …')));
    let ex = null;
    let tab = (() => { try { return localStorage.getItem('leitstand.ipam.dns.extab') || 'allow'; } catch { return 'allow'; } })();
    let q = '';
    const pick = new Set();
    const draw = () => {
      if (!ex) return;
      const L = EX_LABEL();
      const rows = (ex[tab] || []).filter(r => !q || `${r.value} ${r.note} ${ipLabel(r.info)} ${r.info?.fqdn || ''}`.toLowerCase().includes(q.toLowerCase()));
      const valIn = input('', { class: 'mono', placeholder: tab === 'bypass' ? t('IP oder Netz, z. B. 192.168.5.20 oder 192.168.30.0/24') : t('Name, z. B. wichtig.example.com'), disabled: ro });
      const noteIn = input('', { placeholder: t('Kommentar (optional)'), disabled: ro });
      const dur = tab === 'bypass' ? selectEl(bypassDurations(), '0') : null;
      const doAdd = () => { const v = valIn.value.trim(); if (!v) { valIn.focus(); return; } run(() => addEx(tab, v.split(/[\s,;]+/), { note: noteIn.value, minutes: dur ? Number(dur.value) : 0 }), t('Hinzugefügt'), r => { ex = r; draw(); }); };
      valIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
      const search = input(q, { type: 'search', class: 'dns-search', placeholder: t('Suchen … (Enter)') });
      search.addEventListener('keydown', e => { if (e.key === 'Enter') { q = search.value.trim(); draw(); } });
      search.addEventListener('search', () => { q = search.value.trim(); draw(); });
      const bulkPaste = () => {
        const ta = h('textarea', { rows: 10, class: 'mono', placeholder: tab === 'bypass' ? '192.168.2.50\n192.168.30.0/24' : 'werbung.example.com\nwichtig.example.com' });
        const n2 = input('', { placeholder: t('Kommentar für alle (optional)') });
        modal(t('Mehrere eintragen – {0}', L[tab]), h('div', { class: 'dns-form' }, field(tab === 'bypass' ? t('IPs oder Netze, je Zeile') : t('Namen, je Zeile'), ta), field(t('Kommentar'), n2)),
          t('Hinzufügen'), m => run(() => addEx(tab, ta.value.split(/[\s,;]+/), { note: n2.value }), t('Hinzugefügt'), r => { m.close(); ex = r; draw(); }));
      };
      const delSel = async vals => {
        if (!(await confirmDialog({ title: t('Ausnahmen entfernen'), message: t('{0} aus „{1}“ entfernen: {2}?', vals.length, L[tab], vals.slice(0, 8).join(', ') + (vals.length > 8 ? ' …' : '')) }))) return;
        run(() => removeEx(tab, vals), t('Entfernt'), r => { ex = r; pick.clear(); draw(); });
      };
      const tabs = h('div', { class: 'seg small-seg' }, ['allow', 'deny', 'bypass'].map(k => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; pick.clear(); try { localStorage.setItem('leitstand.ipam.dns.extab', k); } catch { /* egal */ } draw(); } }, L[k], h('span', { class: 'muted small' }, ` ${(ex[k] || []).length}`))));
      const help = { allow: t('Gilt vor allen Listen – auch für alle Unternamen. Treffer = Abfragen in den letzten 24 Stunden.'), deny: t('Wird zusätzlich zu den Listen gesperrt, mit allen Unternamen.'), bypass: t('Diese Clients bekommen alle Namen ungefiltert – dauerhaft oder auf Zeit (danach filtert der Leitstand wieder).') }[tab];
      const sel = rows.filter(r => pick.has(r.value));
      put(box,
        h('div', { class: 'dns-ex-top' }, tabs, h('span', { class: 'tb-space' }), search),
        h('div', { class: 'muted small' }, help, ' ', t('Änderungen hier wirken sofort – ohne „Speichern“.')),
        ro ? null : h('div', { class: 'dns-row dns-ex-add' }, valIn, dur, noteIn, h('button', { class: 'btn small-btn primary', onclick: doAdd }, t('Hinzufügen')), h('button', { class: 'btn small-btn', onclick: bulkPaste }, t('Mehrere …'))),
        ro || !sel.length ? null : h('div', { class: 'probe-pick-bar' }, h('span', { class: 'small' }, t('{0} ausgewählt', sel.length)), h('button', { class: 'btn small-btn danger', onclick: () => delSel(sel.map(r => r.value)) }, t('Entfernen …')), h('button', { class: 'link-btn small', onclick: () => { pick.clear(); draw(); } }, t('Auswahl aufheben'))),
        rows.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dns-ex-tbl' },
          h('thead', {}, h('tr', {}, ro ? null : h('th', { class: 'pick' }, h('input', { type: 'checkbox', checked: rows.length > 0 && rows.every(r => pick.has(r.value)), onchange: e => { for (const r of rows) { if (e.target.checked) pick.add(r.value); else pick.delete(r.value); } draw(); } })),
            h('th', {}, tab === 'bypass' ? t('Client') : t('Name')), tab === 'bypass' ? h('th', {}, t('Im Netzplan')) : null, h('th', {}, t('Kommentar')),
            h('th', { class: 'num' }, t('Treffer 24 h')), tab === 'bypass' ? h('th', {}, t('Gilt bis')) : null, h('th', {}, t('Eingetragen')), h('th', {}))),
          h('tbody', {}, rows.map(r => {
            const noteEl = input(r.note, { class: 'dns-ex-note', placeholder: '–', disabled: ro });
            noteEl.addEventListener('change', () => run(() => api('PUT', `${API}/dns/filter/exceptions`, { kind: tab, value: r.value, note: noteEl.value }), t('Gespeichert'), x => { ex = x; }));
            return h('tr', { class: 'row', oncontextmenu: e => popMenu(e, [
              r.ip ? { icon: 'mdi-account-search-outline', label: t('Client-Profil öffnen'), run: () => openProfile(r.ip) } : null,
              tab !== 'bypass' ? { icon: 'mdi-format-list-text', label: t('Abfragen zu diesem Namen zeigen'), run: () => { qFilter = { ...QF_EMPTY, name: r.value }; saveQF(); qTab = 'list'; setSection('queries'); } } : null,
              ro ? null : { icon: 'mdi-delete-outline', label: t('Entfernen …'), danger: true, run: () => delSel([r.value]) }]) },
              ro ? null : h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: pick.has(r.value), onchange: e => { if (e.target.checked) pick.add(r.value); else pick.delete(r.value); draw(); } })),
              h('td', { class: 'mono' }, r.value),
              tab === 'bypass' ? h('td', { class: 'small' }, r.info ? h('span', {}, h('strong', {}, r.info.hostname || r.info.fqdn || '–'), r.info.fqdn && r.info.fqdn !== r.info.hostname ? h('span', { class: 'muted mono' }, ` ${r.info.fqdn}`) : null, r.info.device ? h('span', { class: 'muted' }, ` · ${r.info.device}`) : null, r.info.description ? h('div', { class: 'muted' }, r.info.description) : null) : h('span', { class: 'muted' }, r.ip ? t('nicht im Netzplan') : t('Netz'))) : null,
              h('td', {}, noteEl),
              h('td', { class: 'num small' }, r.hits24 ? (tab === 'bypass' ? t('{0} Abfragen', numText(r.hits24.n)) : numText(r.hits24.n)) : '–'),
              tab === 'bypass' ? h('td', { class: 'small nowrap' }, r.until ? h('span', { class: 'warn-text', title: zf(r.until) }, t('noch {0}', untilText(r.until))) : h('span', { class: 'muted' }, t('dauerhaft'))) : null,
              h('td', { class: 'small muted nowrap' }, r.added_at ? ago(r.added_at) : '–'),
              h('td', { class: 'nowrap' }, h('div', { class: 'dns-ex-acts' },
                r.ip ? h('button', { class: 'icon-btn', title: t('Client-Profil öffnen'), onclick: () => openProfile(r.ip) }, icon('mdi-account-search-outline', '', 'sm')) : null,
                ro ? null : h('button', { class: 'icon-btn', title: t('Entfernen …'), onclick: () => delSel([r.value]) }, icon('mdi-delete-outline', '', 'sm')))));
          }))))
          : h('div', { class: 'ipam-empty muted' }, q ? t('Nichts gefunden.') : t('Noch kein Eintrag.')));
    };
    api('GET', `${API}/dns/filter/exceptions`).then(r => { ex = r; draw(); }).catch(err => put(box, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }
  const untilText = iso => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); return m >= 120 ? t('{0} Std.', Math.round(m / 60)) : t('{0} Min.', m); };

  // ---------- Client-Profil ----------
  let profileClient = (() => { try { return localStorage.getItem('leitstand.ipam.dns.profile') || ''; } catch { return ''; } })();
  let profileHours = 24;
  let profileTab = 'all';
  const openProfile = ip => { profileClient = ip; try { localStorage.setItem('leitstand.ipam.dns.profile', ip); } catch { /* egal */ } setSection('client'); };
  function profileView() {
    const wrap = h('div', { class: 'ipam-detail dns-profile' });
    const ipIn = input(profileClient, { class: 'mono', placeholder: t('IP des Clients, z. B. 192.168.5.40') });
    ipIn.addEventListener('keydown', e => { if (e.key === 'Enter' && ipIn.value.trim()) openProfile(ipIn.value.trim()); });
    const ranges = h('div', { class: 'seg' }, [[1, '1 h'], [24, '24 h'], [168, t('7 Tage')]].map(([v, l]) => h('button', { class: profileHours === v ? 'on' : '', onclick: () => { profileHours = v; paint(); } }, l)));
    const body = h('div', {}, profileClient ? h('div', { class: 'muted dns-loading' }, t('Lade …')) : h('div', { class: 'ipam-empty muted' }, t('IP eingeben und Enter – oder im Abfrage-Log mit Rechtsklick auf einen Client „Client-Profil“ wählen.')));
    put(wrap, h('div', { class: 'ipam-dhead' },
      h('div', { class: 'ipam-dtitle' }, icon('mdi-account-search-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Client-Profil')), h('span', { class: 'dt-name' }, t('was ein Gerät fragt und was der Filter ihm sperrt'))),
      h('div', { class: 'net-chips dns-prof-head' }, ipIn, ranges)), body);
    if (!profileClient) return wrap;
    const reload = () => paint();
    api('GET', `${API}/dns/clients/profile?client=${encodeURIComponent(profileClient)}&hours=${profileHours}`).then(async pr => {
      // nicht geblockte Namen gegen die Listen prüfen: „wäre geblockt“ (z. B. während der Client ungefiltert ist)
      const open = pr.names.filter(x => !x.blocked).map(x => x.name).slice(0, 300);
      let would = {};
      if (open.length) { try { would = (await api('POST', `${API}/dns/filter/why-many`, { names: open })).names || {}; } catch { would = {}; } }
      const wouldBy = n => { const v = would[n.toLowerCase()]; const by = (v?.by || []).filter(x => !/^erlaubt/.test(x)); return v?.blocked && by.length ? v : null; };
      const rows = pr.names.map(x => ({ ...x, would: !x.blocked ? wouldBy(x.name) : null }));
      const nBl = rows.filter(r => r.blocked).length;
      const nWould = rows.filter(r => r.would).length;
      const shown = rows.filter(r => profileTab === 'all' || (profileTab === 'blocked' ? r.blocked : profileTab === 'would' ? r.would : !r.blocked && !r.would));
      const info = pr.info;
      const act = (r) => [
        h('button', { class: 'link-btn small', title: t('für alle Clients erlauben (Immer erlaubt)'), onclick: () => run(() => addEx('allow', [r.name], { note: t('aus Client-Profil {0}', pr.client) }), t('{0} ist immer erlaubt', r.name), reload) }, t('erlauben')),
        r.blocked || r.would ? null : h('button', { class: 'link-btn small', title: t('auf die eigene Sperrliste'), onclick: () => run(() => addEx('deny', [r.name], { note: t('aus Client-Profil {0}', pr.client) }), t('{0} ist gesperrt', r.name), reload) }, t('sperren'))];
      const tabs = h('div', { class: 'seg small-seg' }, [['all', t('alle'), rows.length], ['blocked', t('geblockt'), nBl], ['would', t('wäre geblockt'), nWould], ['ok', t('erlaubt'), rows.length - nBl - nWould]]
        .map(([k, l, n]) => h('button', { class: profileTab === k ? 'on' : '', onclick: () => { profileTab = k; paint(); } }, l, h('span', { class: 'muted small' }, ` ${n}`))));
      put(body,
        h('div', { class: 'dhcp-kpis dns-prof-kpis' },
          h('div', { class: 'dhcp-kpi' }, h('span', { class: 'info-key' }, t('Gerät')), h('strong', {}, info?.hostname || info?.fqdn || pr.client), h('span', { class: 'muted small mono' }, [info?.hostname || info?.fqdn ? pr.client : '', info?.fqdn && info.fqdn !== info.hostname ? info.fqdn : '', info?.mac].filter(Boolean).join(' · ') || null), info?.device || info?.description ? h('span', { class: 'muted small' }, [info.device, info.description].filter(Boolean).join(' · ')) : (!info ? h('span', { class: 'muted small' }, t('nicht im Netzplan')) : null)),
          h('div', { class: 'dhcp-kpi' }, h('span', { class: 'info-key' }, t('Abfragen')), h('strong', {}, numText(pr.totals.queries)), h('span', { class: 'muted small' }, t('{0} verschiedene Namen', numText(pr.totals.names)))),
          h('div', { class: `dhcp-kpi${nBl ? ' warn' : ''}` }, h('span', { class: 'info-key' }, t('Geblockt')), h('strong', {}, numText(pr.totals.blocked)), h('span', { class: 'muted small' }, t('{0} Namen', nBl))),
          h('div', { class: `dhcp-kpi${pr.bypass ? ' warn' : ''}` }, h('span', { class: 'info-key' }, t('Filter für diesen Client')),
            h('strong', {}, pr.bypass ? t('aus') : pr.filter.enabled ? t('an') : t('Filter aus (für alle)')),
            pr.bypass ? h('span', { class: 'muted small' }, pr.bypass.until ? t('ungefiltert noch {0}', untilText(pr.bypass.until)) : t('dauerhaft ungefiltert ({0})', pr.bypass.net)) : h('span', { class: 'muted small' }, pr.last ? t('zuletzt gefragt {0}', ago(pr.last)) : t('im Zeitraum nichts gefragt')),
            canWrite() ? h('div', { class: 'dns-row' }, pr.bypass ? h('button', { class: 'btn small-btn', onclick: () => run(() => removeEx('bypass', [pr.bypass.net]), t('{0} wird wieder gefiltert', pr.client), reload) }, t('Wieder filtern'))
              : h('button', { class: 'btn small-btn', onclick: () => bypassDialog(pr.client, reload) }, t('Ohne Filter (Lernmodus) …'))) : null)),
        pr.bypass && nWould ? helpBox(h('p', {}, t('Lernmodus: Diese {0} Namen hat der Client gefragt, sie stehen aber auf einer Liste. Was das Gerät braucht, gezielt erlauben – danach „Wieder filtern“.', nWould))) : null,
        h('div', { class: 'dns-ex-top' }, tabs, h('span', { class: 'tb-space' }), h('span', { class: 'muted small' }, t('die {0} häufigsten Namen im Zeitraum', rows.length))),
        shown.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dns-prof-tbl' },
          h('thead', {}, h('tr', {}, h('th', {}, t('Name')), h('th', { class: 'num' }, t('Abfragen')), h('th', {}, t('Typen')), h('th', {}, t('Zustand')), h('th', {}, t('Liste')), h('th', {}, t('Zuletzt')), h('th', {}))),
          h('tbody', {}, shown.map(r => h('tr', { class: `row ${r.blocked ? 'q-bl' : r.would ? 'q-would' : 'q-ok'}`, oncontextmenu: e => popMenu(e, nameMenu(r.name, !!r.blocked, reload, pr.client)) },
            h('td', { class: 'mono dns-data' }, r.name),
            h('td', { class: 'num' }, numText(r.n)),
            h('td', { class: 'small mono muted' }, r.types.join(' ')),
            h('td', {}, r.blocked ? h('span', { class: 'q-chip bl' }, icon('mdi-shield-off-outline', '', 'xs'), t('geblockt')) : r.would ? h('span', { class: 'q-chip would', title: t('steht auf einer Liste – wurde nur durchgelassen, weil der Client ungefiltert ist') }, icon('mdi-shield-alert-outline', '', 'xs'), t('wäre geblockt')) : h('span', { class: 'q-chip ok' }, icon('mdi-check', '', 'xs'), t('erlaubt'))),
            h('td', { class: 'small q-why', 'data-n': r.blocked ? r.name : '' }, r.would ? listChips(r.would) : r.blocked ? whyCell(r.name) : null),
            h('td', { class: 'small muted nowrap' }, ago(r.last)),
            h('td', { class: 'nowrap' }, canWrite() && (r.blocked || r.would) ? act(r) : null)))))) : h('div', { class: 'ipam-empty muted' }, t('Keine Abfragen in diesem Zeitraum.')));
      const bl = rows.filter(r => r.blocked).map(r => r.name);
      if (bl.length) fillWhy(body, bl);
    }).catch(err => put(body, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }
  // Menü zu einem Namen (Abfrage-Log, Client-Profil)
  function nameMenu(name, blocked, reload, client) {
    const parts = name.split('.');
    const dom = parts.length > 2 ? parts.slice(-2).join('.') : null;
    return [
      { icon: 'mdi-filter-outline', label: t('Nur diesen Namen zeigen'), run: () => { qFilter = { ...qFilter, name }; saveQF(); qTab = 'list'; setSection('queries'); } },
      dom ? { icon: 'mdi-filter-outline', label: t('Alles mit „{0}“ zeigen', dom), run: () => { qFilter = { ...qFilter, name: dom }; saveQF(); qTab = 'list'; setSection('queries'); } } : null,
      { icon: 'mdi-content-copy', label: t('Namen kopieren'), run: () => { navigator.clipboard?.writeText(name); toast(t('Kopiert')); } },
      canWrite() ? { sep: true } : null,
      canWrite() ? { icon: 'mdi-check-circle-outline', label: t('Immer erlauben'), run: () => run(() => addEx('allow', [name], client ? { note: t('aus Client-Profil {0}', client) } : {}), t('{0} ist immer erlaubt', name), reload) } : null,
      canWrite() && dom ? { icon: 'mdi-check-circle-outline', label: t('„{0}“ mit allen Unternamen erlauben', dom), run: () => run(() => addEx('allow', [dom], client ? { note: t('aus Client-Profil {0}', client) } : {}), t('{0} ist immer erlaubt', dom), reload) } : null,
      canWrite() && !blocked ? { icon: 'mdi-shield-off-outline', label: t('Sperren'), run: () => run(() => addEx('deny', [name]), t('{0} ist gesperrt', name), reload) } : null,
      { icon: 'mdi-help-circle-outline', label: t('Warum geblockt?'), run: () => whyDialog(name) }];
  }
  function clientMenu(ip, reload) {
    return [
      { icon: 'mdi-account-search-outline', label: t('Client-Profil öffnen'), run: () => openProfile(ip) },
      { icon: 'mdi-filter-outline', label: t('Nur diesen Client zeigen'), run: () => { qFilter = { ...qFilter, client: ip }; saveQF(); qTab = 'list'; setSection('queries'); } },
      { icon: 'mdi-content-copy', label: t('IP kopieren'), run: () => { navigator.clipboard?.writeText(ip); toast(t('Kopiert')); } },
      canWrite() ? { sep: true } : null,
      canWrite() ? { icon: 'mdi-shield-off-outline', label: t('Ohne Filter (Lernmodus) …'), run: () => bypassDialog(ip, reload) } : null];
  }

  function filterView() {
    const wrap = h('div', { class: 'ipam-detail dns-filter' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-shield-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Filter')), h('span', { class: 'dt-name' }, t('Werbung, Tracker und Schadseiten sperren')))),
      h('div', { class: 'muted dns-loading' }, t('Lade …')));
    api('GET', `${API}/dns/filter`).then(f => { if (wrap.isConnected || wrap.closest('.dns-offscreen')) put(wrap, wrap.firstChild, ...filterBody(f)); })
      .catch(err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  function filterBody(f) {
    const c = JSON.parse(JSON.stringify(f.config));
    const b = c.blocking;
    const ro = !canWrite();
    const chk = (label, on, help) => { const i = h('input', { type: 'checkbox', checked: !!on, disabled: ro }); return { i, el: h('label', { class: 'check-row' }, i, h('span', {}, label, help ? h('div', { class: 'muted small' }, help) : null)) }; };
    const enabled = chk(t('Filter einschalten'), b.enabled, t('Namen aus den Listen bekommen keine Antwort – für alle Geräte, die ns1/ns2 als DNS-Server nutzen.'));
    const qlog = chk(t('Abfragen aufzeichnen'), c.query_log, t('Welches Gerät wann welchen Namen gefragt hat – Ansicht unter „Abfrage-Log“. Persönliche Daten: nur einschalten, wenn alle Bescheid wissen.'));
    const subs = chk(t('Auch alle Unternamen sperren'), b.subdomains, t('Steht ads.example.com auf einer Liste, ist auch x.ads.example.com gesperrt (empfohlen).'));
    const mode = selectEl([['nxdomain', t('Name gibt es nicht (NXDOMAIN) – empfohlen')], ['null', t('Adresse 0.0.0.0 / ::')]], b.mode);
    const hours = selectEl([[6, t('alle 6 Stunden')], [12, t('alle 12 Stunden')], [24, t('täglich')], [72, t('alle 3 Tage')], [168, t('wöchentlich')]].map(([v, l]) => [String(v), l]), String(b.update_hours));
    const days = input(String(c.retention_days), { type: 'number', min: 1, max: 90, class: 'dns-num' });
    // Listen
    let lists = b.lists.map(x => ({ ...x }));
    const listBox = h('div', {});
    const stateOfList = url => f.servers.map(sv => ({ sv, info: sv.status?.state?.lists?.[url] })).filter(x => x.info);
    const allOn = () => lists.length && lists.every(l => l.enabled !== false);
    const someOn = () => lists.some(l => l.enabled !== false);
    const setAll = on => { for (const l of lists) l.enabled = on; drawLists(); };
    const drawLists = () => put(listBox, lists.length ? h('div', {},
      ro ? null : h('div', { class: 'dns-list-bar small' },
        h('span', { class: 'muted' }, t('{0} von {1} aktiv', lists.filter(l => l.enabled !== false).length, lists.length)),
        h('button', { class: 'link-btn small', onclick: () => setAll(true) }, t('alle aktivieren')),
        h('button', { class: 'link-btn small', onclick: () => setAll(false) }, t('alle deaktivieren')),
        h('span', { class: 'muted' }, t('– wirksam nach „Speichern“'))),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
      h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, ro ? null : (() => { const cb = h('input', { type: 'checkbox', title: t('alle an/aus'), checked: allOn(), onchange: e => setAll(e.target.checked) }); cb.indeterminate = !allOn() && someOn(); return cb; })()), h('th', {}, t('Liste')), h('th', { class: 'num' }, t('Namen')),
        h('th', { class: 'num', title: t('Namen, die keine andere Liste enthält – wenige heißt: die Liste bringt kaum etwas, kostet aber Speicher') }, t('nur in dieser')), h('th', {}, t('Geladen')), h('th', {}))),
      h('tbody', {}, lists.map((li, i) => {
        const st = stateOfList(li.url);
        const info = st[0]?.info;
        const err = st.find(x => x.info.error)?.info.error;
        return h('tr', { class: `row${li.enabled === false ? ' muted' : ''}` },
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: li.enabled !== false, disabled: ro, onchange: e => { li.enabled = e.target.checked; drawLists(); } })),
          h('td', { class: 'dns-list-cell' },
            ro ? h('div', {}, li.name || li.url) : h('input', { class: 'dns-list-name', value: li.name || '', placeholder: t('Name der Liste'), oninput: e => { li.name = e.target.value; } }),
            ro ? (li.desc ? h('div', { class: 'small' }, li.desc) : null) : h('input', { class: 'dns-list-desc small', value: li.desc || '', placeholder: t('Beschreibung (optional), z. B. Werbung und Tracker'), oninput: e => { li.desc = e.target.value; } }),
            h('div', { class: 'muted small mono dns-data' }, li.url), err ? h('div', { class: 'kv-error small' }, err) : null),
          h('td', { class: 'num mono' }, info ? numText(info.count) : '–'),
          h('td', { class: `num mono${info && info.unique !== undefined && info.count > 1000 && info.unique / info.count < 0.05 ? ' warn-text' : ''}`, title: info && info.unique !== undefined && info.count ? t('{0} % der Namen gibt es nur in dieser Liste', Math.round((info.unique / info.count) * 100)) : '' },
            info && info.unique !== undefined ? numText(info.unique) : '–'),
          h('td', { class: 'small muted nowrap' }, info?.at ? ago(info.at) : t('noch nicht')),
          h('td', {}, ro ? null : h('button', { class: 'link-btn small danger-text', onclick: () => { lists.splice(i, 1); drawLists(); } }, t('entfernen'))));
      }))))) : h('div', { class: 'ipam-empty muted' }, t('Noch keine Liste – unten eine vorgeschlagene wählen oder eine Adresse eintragen.')));
    drawLists();
    const preset = selectEl([['', t('Vorgeschlagene Liste wählen …')], ...f.presets.filter(p => !lists.some(l => l.url === p.url)).map(p => [p.url, p.name])], '');
    const url = input('', { placeholder: 'https://…/hosts.txt', class: 'mono' });
    const addList = () => {
      const u = (preset.value || url.value).trim();
      if (!u) return;
      if (!/^https?:\/\/\S+$/.test(u)) return toast(t('Adresse mit http(s):// angeben'), 'error');
      if (lists.some(l => l.url === u)) return toast(t('Die Liste ist schon drin'), 'error');
      lists.push({ url: u, name: f.presets.find(p => p.url === u)?.name || '', desc: '', enabled: true });
      url.value = '';
      preset.value = '';
      drawLists();
    };
    const save = () => run(() => api('PUT', `${API}/dns/filter`, {
      query_log: qlog.i.checked, retention_days: Number(days.value),
      blocking: { enabled: enabled.i.checked, mode: mode.value, subdomains: subs.i.checked, update_hours: Number(hours.value), lists }
    }), r => { const bad = r.servers.filter(x => !x.ok); return bad.length ? t('Gespeichert – nicht übernommen auf {0}', bad.map(x => `${x.name} (${x.old ? t('Agent zu alt') : x.error})`).join(', ')) : t('Gespeichert – Listen werden geladen'); }, after);
    // Status je Server
    const srv = h('div', { class: 'dns-srv-cards' }, f.servers.map(sv => {
      const s = sv.status?.state;
      // Speicher: Bedarf der Sperrliste (geschätzt) gegen den Arbeitsspeicher des Servers.
      // Beim Neuladen braucht BIND sie kurz doppelt – deshalb zählt der doppelte Bedarf plus Cache.
      const m = s?.mem;
      const peak = s?.need_mb && m?.total_mb ? s.need_mb * 2 + (m.cache_mb || 256) + 200 : null;
      const tight = peak && peak > m.total_mb * 0.9;
      return h('div', { class: `dhcp-kpi${tight || s?.error ? ' warn' : ''}` }, h('span', { class: 'info-key' }, `${sv.name} · ${sv.role === 'primary' ? 'Primary' : 'Secondary'}`),
        !sv.ok ? h('span', { class: 'kv-error small' }, sv.old ? t('Agent zu alt – unter Einrichtung aktualisieren') : sv.error)
          : h('strong', {}, sv.status.config.enabled ? t('{0} gesperrte Namen', numText(s.count)) : t('Filter aus')),
        sv.ok ? h('span', { class: 'muted small' }, s.running ? t('lädt gerade die Listen …') : s.last ? t('Listen geladen {0}', ago(s.last)) : t('noch nicht geladen')) : null,
        sv.ok && m?.total_mb ? h('span', { class: `small${tight ? ' warn-text' : ' muted'}`, title: t('Sperrliste ca. {0} MB; beim Neuladen kurz doppelt, dazu bis {1} MB Cache', s.need_mb ?? '–', m.cache_mb) },
          s.need_mb ? t('Speicher: Liste ca. {0} MB, beim Neuladen bis ca. {1} MB von {2} MB', s.need_mb, peak, m.total_mb) : t('Speicher: {0} MB, frei {1} MB', m.total_mb, m.avail_mb),
          tight ? ` – ${t('knapp: Container-Speicher erhöhen oder Listen reduzieren')}` : '') : null,
        sv.ok && s.error ? h('span', { class: 'kv-error small' }, s.error) : null,
        sv.ok && !m && sv.status ? h('span', { class: 'muted small' }, t('Speicheranzeige ab Agent 1.5 – bitte aktualisieren.')) : null);
    }));
    // „Warum geblockt?“
    const whyIn = input('', { placeholder: t('Name prüfen, z. B. ads.example.com'), class: 'mono' });
    const whyOut = h('span', { class: 'small' });
    const whyBtn = busyBtn(t('Prüfen'), async () => {
      const n = whyIn.value.trim();
      if (!n) return;
      try { const w = await api('GET', `${API}/dns/filter/why?name=${encodeURIComponent(n)}`); put(whyOut, w.blocked ? h('span', { class: 'chip tiny warn' }, t('gesperrt durch: {0}', listText(w))) : h('span', { class: 'chip tiny ok' }, w.by.length ? listText(w) : t('nicht gesperrt'))); } catch (err) { put(whyOut, h('span', { class: 'kv-error' }, err.message)); }
    });
    // Voraussetzungen
    const p = current();
    const rec = p?.settings?.allow_recursion || [];
    return [
      pauseCtl(f, () => paint()),
      helpBox(h('p', {}, t('Wie Pi-hole, aber direkt in ns1/ns2: Namen aus Blocklisten (Werbung, Tracker, Schadseiten) bekommen keine Antwort. Jeder Server lädt die Listen selbst und hält sie aktuell.')),
        h('p', {}, t('Damit es wirkt, müssen deine Geräte ns1/ns2 als DNS-Server benutzen – am einfachsten per DHCP (Option „DNS-Server“) – und ns1/ns2 müssen für ihre Netze auflösen dürfen (Server › Einstellungen › „Rekursion erlaubt für“, jetzt: {0}).', rec.join(', ') || '–'))),
      h('div', { class: 'dns-srv-cards-wrap' }, srv),
      h('div', { class: 'dns-form' },
        enabled.el, subs.el,
        h('div', { class: 'ipam-two' }, field(t('Gesperrte Namen antworten mit'), mode), field(t('Listen neu laden'), hours)),
        h('div', { class: 'section-title' }, t('Blocklisten')), listBox,
        ro ? null : h('div', { class: 'dns-row dns-add-list' }, preset, h('span', { class: 'muted small' }, t('oder')), url, h('button', { class: 'btn small-btn', onclick: addList }, t('Hinzufügen'))),
        h('div', { class: 'section-title' }, t('Ausnahmen')), exceptionsBox(ro),
        h('div', { class: 'section-title' }, t('Abfrage-Protokoll')),
        qlog.el,
        field(t('Aufbewahren (Tage)'), days, t('1 bis 90 Tage – ältere Abfragen löscht der Leitstand stündlich')),
        ro ? null : h('div', { class: 'dns-row' }, busyBtn(t('Speichern'), save, 'btn primary'),
          busyBtn(t('Listen jetzt neu laden'), () => run(() => api('POST', `${API}/dns/filter/update`), t('Listen werden geladen'), after)))),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Warum gesperrt?'))),
      h('div', { class: 'dns-row' }, whyIn, whyBtn, whyOut)
    ];
  }

  // ---------- Seitenleiste ----------

  function paint() {
    if (!container?.isConnected) return;
    const p = current();
    const steps = setupSteps();
    const need = steps.filter(s => !s.optional);
    const setupDone = need.every(s => s.done);
    if (!section || section === 'overview') section = setupDone ? 'dash' : 'setup';
    // Mandanten ohne globale Rechte: nur ihre Zonen und deren Abgleich
    if (!infra() && !['sync', 'zones', 'guide'].includes(section) && !section.startsWith('z:')) section = 'zones';
    if (section.startsWith('z:') && !data.zones.some(z => `z:${z.id}` === section)) section = 'zones';
    if (section.startsWith('srv:') && !data.servers.some(s => `srv:${s.id}` === section)) section = 'dash';
    const item = (id, label, sub, iconName, badge = null, cls = '') => h('div', {
      class: `ipam-row k-space${section === id ? ' sel' : ''}${cls}`, style: { '--d': 0 }, onclick: () => setSection(id)
    }, h('span', { class: 'caret none' }), icon(iconName, label, 'sm'), h('span', { class: 'ipam-label' }, label),
      badge, sub !== null && sub !== undefined && !badge ? h('span', { class: `ipam-sub${sub ? '' : ' zero'}` }, String(sub)) : null);
    const iss = issueTotals(p);
    const zones = zonesOf(p);
    const zItem = z => h('div', { class: `ipam-row k-net${section === `z:${z.id}` ? ' sel' : ''}${z.present ? '' : ' muted'}`, style: { '--d': 1 }, title: z.name, onclick: () => setSection(`z:${z.id}`) },
      h('span', { class: 'caret none' }), h('span', { class: 'mono ipam-label' }, z.name));
    const fwd = zones.filter(z => !z.reverse);
    const rev = zones.filter(z => z.reverse);
    const primSel = primaries().length > 1 ? selectEl(primaries().map(s => [String(s.id), s.name]), String(p?.id || '')) : null;
    primSel?.addEventListener('change', () => { prim = Number(primSel.value); invalidate(); paint(); });
    const group = label => h('div', { class: 'dhcp-side-group muted small' }, label);
    const srvItem = (s, depth) => h('div', { class: `ipam-row k-space${section === `srv:${s.id}` ? ' sel' : ''}`, style: { '--d': depth }, onclick: () => setSection(`srv:${s.id}`), title: `${roleText(s.role)} · ${s.url}` },
      h('span', { class: 'caret none' }), dot(s), h('span', { class: 'ipam-label' }, s.name), h('span', { class: 'ipam-sub' }, s.role === 'primary' ? 'P' : 'S'),
      s.agentOld ? h('span', { class: 'mode-badge muted', title: t('Agent-Update verfügbar') }, '↑') : null);
    const loneSecs = data.servers.filter(s => s.role === 'secondary' && !primaries().some(pp => pp.id === s.primary_id));
    const revOpen = (() => { try { return localStorage.getItem('leitstand.ipam.dns.revopen') === '1'; } catch { return false; } })();
    const revToggle = h('div', { class: 'ipam-row k-space dns-rev-toggle', style: { '--d': 1 }, onclick: () => { try { localStorage.setItem('leitstand.ipam.dns.revopen', revOpen ? '0' : '1'); } catch { /* egal */ } paint(); } },
      h('span', { class: `caret${revOpen ? ' open' : ''}` }), h('span', { class: 'ipam-label' }, t('Reverse')), h('span', { class: 'ipam-sub' }, String(rev.length)));
    const side = h('div', { class: 'ipam-side side-nav' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, 'DNS'), primSel),
      // Gliederung wie bei den Probes: Überblick · Zonen · Werkzeuge und Filter · Server · Verwaltung
      h('div', { class: 'ipam-tree' },
        group(t('Überblick')),
        infra() ? item('dash', t('Dashboard'), null, 'mdi-view-dashboard-outline') : null,
        !infra() ? null : item('check', t('Prüfung'), null, 'mdi-clipboard-check-outline', iss.error ? h('span', { class: 'mode-badge err', title: t('{0} Fehler', iss.error) }, String(iss.error)) : iss.warn ? h('span', { class: 'mode-badge muted', title: t('{0} Warnungen', iss.warn) }, String(iss.warn)) : null),
        item('sync', t('Abgleich'), null, 'mdi-sync', openShown(p) ? h('span', { class: 'mode-badge', title: t('{0} offene Abweichungen', openShown(p)) }, String(openShown(p))) : null),
        group(t('Zonen')),
        item('zones', t('Alle Zonen'), zones.length, 'mdi-folder-network-outline'),
        ...fwd.map(zItem),
        rev.length ? revToggle : null, ...(revOpen ? rev.map(z => { const el = zItem(z); el.style.setProperty('--d', 2); return el; }) : []),
        infra() || canWrite() ? group(t('Werkzeuge und Filter')) : null,
        infra() ? item('tool', t('DNS-Werkzeug'), null, 'mdi-magnify') : null,
        canWrite() ? item('queries', t('Abfrage-Log'), null, 'mdi-format-list-text') : null,
        canWrite() ? item('client', t('Client-Profil'), profileClient || null, 'mdi-account-search-outline') : null,
        !canWrite() ? null : item('filter', t('Filter'), null, 'mdi-shield-outline', data.servers.some(sv => sv.status?.blocking?.paused_until && new Date(sv.status.blocking.paused_until) > new Date()) ? h('span', { class: 'mode-badge muted', title: t('Filter pausiert') }, t('Pause')) : null),
        canWrite() ? item('proxy', t('Proxy-Namen'), null, 'mdi-arrow-decision-outline') : null,
        infra() && data.servers.length ? group(t('Server')) : null,
        ...(infra() ? primaries().flatMap(pp => [srvItem(pp, 0), ...secondariesOf(pp).map(sc => srvItem(sc, 1))]) : []),
        ...(infra() ? loneSecs.map(sc => srvItem(sc, 0)) : []),
        group(t('Verwaltung')),
        !infra() ? null : item('setup', t('Einrichtung'), null, 'mdi-format-list-checks', setupDone ? null : h('span', { class: 'mode-badge', title: t('{0} von {1} Schritten erledigt', need.filter(st => st.done).length, need.length) }, `${need.filter(st => st.done).length}/${need.length}`)),
        infra() ? item('resolver', t('Namensauflösung'), null, 'mdi-magnify-scan') : null,
        canWrite() ? item('import', t('Zonendateien übernehmen'), null, 'mdi-file-import-outline') : null,
        item('guide', t('Anleitung'), null, 'mdi-book-open-variant')),
      h('div', { class: 'muted small reg-hint' }, p?.auto ? t('Änderungen gehen sofort zu {0}.', p.name) : t('Übertragen wird nur über den Abgleich – immer mit Vorschau.')));
    let main;
    if (section === 'setup') main = setupView();
    else if (section === 'check') main = checkView();
    else if (section === 'sync') main = syncView();
    else if (section === 'zones') main = zonesView();
    else if (section.startsWith('z:')) main = zoneView(data.zones.find(z => `z:${z.id}` === section));
    else if (section.startsWith('srv:')) main = serverView(data.servers.find(s => `srv:${s.id}` === section));
    else if (section === 'import') main = importView();
    else if (section === 'guide') main = guideView();
    else if (section === 'queries') main = queriesView();
    else if (section === 'filter') main = filterView();
    else if (section === 'client') main = profileView();
    else if (section === 'proxy') main = proxyView();
    else if (section === 'tool') main = toolView();
    else if (section === 'resolver') main = resolverView();
    else main = infra() ? dashboardView() : zonesView();
    if (section !== 'import') busyWith = '';
    // Gleiche Ansicht neu gezeichnet (z. B. durch die automatische Aktualisierung): die alte bleibt sichtbar,
    // bis die neue ihre Daten nachgeladen hat – kein kurzes Aufblitzen von „Lade …“, Scrollstand bleibt
    const old = container.querySelector(':scope > .ipam-detail');
    const same = old && lastPainted === section;
    lastPainted = section;
    clearTimeout(swapTimer);
    swapObs?.disconnect();
    if (!same) { put(container, side, split.el, main); split.apply(); return; }
    const top = old.scrollTop;
    const holder = h('div', { class: 'dns-offscreen', 'aria-hidden': 'true' }, main);
    put(container, side, split.el, old, holder);
    split.apply();
    const swap = () => {
      swapObs?.disconnect();
      clearTimeout(swapTimer);
      if (!holder.isConnected) return;
      put(container, side, split.el, main);
      main.scrollTop = top;
    };
    const ready = () => !main.querySelector('.dns-loading');
    if (ready()) return swap();
    swapObs = new MutationObserver(() => { if (ready()) swap(); });
    swapObs.observe(main, { childList: true, subtree: true });
    swapTimer = setTimeout(swap, 4000);
  }
  let lastPainted = null;
  let swapTimer = null;
  let swapObs = null;

  return {
    render: el => { if (container !== el || !el.childElementCount) put(el, h('div', { class: 'ipam-empty muted' }, t('Lade …'))); container = el; refresh(); },
    // nicht automatisch neu zeichnen, solange Formulare/Import offen sind
    isBusy: () => !!busyWith || section === 'setup' || section === 'tool' || section === 'sync' || section === 'filter' || (section.startsWith('srv:') && ['settings', 'conn', 'backup'].includes(srvTab)) || !!container?.querySelector('.dns-form input:focus, textarea:focus'),
    openZone: name => { const z = data.zones.find(x => x.name === name); if (z) section = `z:${z.id}`; }
  };
}
