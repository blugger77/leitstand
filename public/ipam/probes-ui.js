import { t, locale, lang } from './i18n.js';
import { ensureBarFade } from './barfade.js';
import { createValuesKit, valueText as valText } from './probes-values.js';
import { blocks as mdBlocks, chapters as mdChapters } from './help.js';
import { showTip } from './chart-tip.js';
import { hasTestHelp, testHelpBody } from './probe-help.js';
import { healthDot, reasonText } from './monitor-setup.js';
import { createColFilter, resetColFilter, resetButton, columnTable } from './colfilter.js';
import { zf, zAbbr, zOff, zp, zt, zMidnight, zSameDay, zName, zCity, toLocal, fromLocal, viewTz, tzMode, setTzMode, setSiteTz, siteTz, browserTz } from './tz.js';

// Probes im Netzplan: Messpunkte an Standorten. Dashboard (Zustand aller Probes, Probleme, Standorte),
// je Probe Position im Netz, Zustand und Tests mit Verlauf, Tests anlegen/zuweisen, Standortgruppen, Einrichtung.
// Wird erst geladen, wenn der Bereich gebraucht wird.

const SECTION_KEY = 'leitstand.ipam.probes';
const TOP_MIN_KEY = 'leitstand.ipam.probes.topMin';
const SHORT_KEY = 'leitstand.ipam.probes.short';
const FORECAST_KEY = 'leitstand.ipam.probes.forecast';
const IO_KEY = 'leitstand.ipam.probes.ioMirror';
const S = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, v);
  kids.flat().forEach(k => { if (k !== null && k !== undefined) n.append(k); });
  return n;
};
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const fmt = (v, d = 1) => (v === null || v === undefined ? '–' : Number(v).toLocaleString(locale(), { maximumFractionDigits: v < 10 ? d : 0 }));
const msText = v => (v === null || v === undefined ? '–' : v >= 1000 ? `${fmt(v / 1000, 2)} s` : `${fmt(v, v < 1 ? 2 : 1)} ms`);
const pctText = v => (v === null || v === undefined ? '–' : `${fmt(v)} %`);
const bytesText = b => (!b ? '–' : b >= 2 ** 30 ? `${fmt(b / 2 ** 30)} GB` : b >= 2 ** 20 ? `${fmt(b / 2 ** 20)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const durText = sec => { if (!sec && sec !== 0) return '–'; const m = Math.floor(sec / 60); const d = Math.floor(m / 1440); const hh = Math.floor((m % 1440) / 60); return d ? t('{0} T {1} h', d, hh) : hh ? t('{0} h {1} min', hh, m % 60) : t('{0} min', m % 60); };
const everyText = sec => (sec < 60 ? `${sec} s` : sec < 3600 ? `${Math.round(sec / 60)} min` : sec % 3600 ? `${fmt(sec / 3600)} h` : `${sec / 3600} h`);
const KIND = () => ({ device: t('Gerät'), ping: t('Ping'), smoke: t('Smoke-Ping'), dns: 'DNS', trace: 'Traceroute', http: 'HTTP', snmp: 'SNMP', p2p: t('Probe zu Probe'), speed: t('Speedtest'), api: 'API', ntp: 'NTP', dhcp: 'DHCP', ldap: 'LDAP', radius: 'RADIUS', smtp: 'SMTP', tcp: t('Port-Check'), ssh: 'SSH' });
const KIND_ICON = { device: 'mdi-devices', ping: 'mdi-access-point', smoke: 'mdi-weather-fog', dns: 'mdi-dns', trace: 'mdi-routes', http: 'mdi-web', snmp: 'mdi-router-network', p2p: 'mdi-swap-horizontal', speed: 'mdi-speedometer', api: 'mdi-api',
  ntp: 'mdi-clock-check-outline', dhcp: 'mdi-ip-network-outline', ldap: 'mdi-account-search-outline', radius: 'mdi-shield-account-outline', smtp: 'mdi-email-fast-outline', tcp: 'mdi-connection', ssh: 'mdi-console-network-outline' };
const LAYER_KINDS = new Set(['dns', 'http', 'ntp', 'ldap', 'radius', 'smtp', 'tcp', 'ssh']);
// höchste OSI-Schicht, die ein Test prüft (er prüft die darunter mit)
const OSI_OF = { ping: 'l3', smoke: 'l3', trace: 'l3', p2p: 'l3', tcp: 'l4' };
const osiOf = kind => OSI_OF[kind] || 'l7';
const MIN_IV = { ping: 15, dns: 15, http: 15, p2p: 15, api: 15, ntp: 15, tcp: 15, smoke: 60, trace: 300, speed: 600, snmp: 60, dhcp: 60, smtp: 60, ssh: 60 };
// Beispiel-Tests zum Klonen: Vorlage wählen, Adressen anpassen, speichern
const TEST_TEMPLATES = () => [
  { group: t('Erreichbarkeit'), kind: 'ping', name: t('Ping Gateway'), desc: t('Laufzeit, Verlust und Jitter zum Gateway der jeweiligen Probe'), interval: 60, params: { target: '{gateway}', count: 10, interval: 0.5, size: 56 }, thresholds: { warn: 5, crit: 20, loss_warn: 1, loss_crit: 20 } },
  { group: t('Erreichbarkeit'), kind: 'ping', name: t('Ping DNS-Server der Probe'), desc: t('Laufzeit zum ersten DNS-Server, den die Probe verwendet'), interval: 60, params: { target: '{dns1}', count: 10, interval: 0.5, size: 56 }, thresholds: { warn: 10, crit: 50, loss_warn: 1, loss_crit: 20 } },
  { group: t('Erreichbarkeit'), kind: 'ping', name: t('Ping Internet'), desc: t('Laufzeit ins Internet (Cloudflare)'), interval: 60, params: { target: '1.1.1.1', count: 10, interval: 0.5, size: 56 }, thresholds: { warn: 40, crit: 100, loss_warn: 1, loss_crit: 20 } },
  { group: t('Port-Check'), kind: 'tcp', name: t('Port-Check TCP'), desc: t('Ping und TCP-Verbindungsaufbau zu einem Port – z. B. 443 (HTTPS, Nginx Proxy Manager) oder 22 (SSH, Proxmox)'), interval: 60, params: { host: '192.168.5.2', port: 443, count: 3 } },
  { group: t('Port-Check'), kind: 'tcp', name: t('Port-Check UDP (Syslog)'), desc: t('UDP-Paket an Port 514 – Fehler nur bei Absage (Port geschlossen)'), interval: 60, params: { host: '192.168.5.10', port: 514, proto: 'udp', count: 1 } },
  { group: t('Erreichbarkeit'), kind: 'smoke', name: t('Smoke-Ping Internet'), desc: t('20 Pings alle 5 Minuten zu Cloudflare – Streuung und Verlust wie bei SmokePing'), interval: 300, params: { target: '1.1.1.1', count: 20, interval: 1, size: 56 }, thresholds: { warn: 40, crit: 100, loss_warn: 1, loss_crit: 20 } },
  { group: t('Erreichbarkeit'), kind: 'smoke', name: t('Smoke-Ping Gateway'), desc: t('20 Pings alle 5 Minuten zum Gateway der Probe – zeigt Schwankungen im eigenen Netz'), interval: 300, params: { target: '{gateway}', count: 20, interval: 1, size: 56 }, thresholds: { warn: 5, crit: 20, loss_warn: 1, loss_crit: 20 } },
  { group: t('Erreichbarkeit'), kind: 'trace', name: t('Weg ins Internet'), desc: t('Traceroute zu 1.1.1.1 – zeigt Wegwechsel'), interval: 900, params: { target: '1.1.1.1', max_hops: 30, count: 3 } },
  { group: 'DNS', kind: 'dns', name: t('DNS-Server der Probe'), desc: t('Fragt den ersten DNS-Server aus der Einrichtung der Probe ({dns1}) nach example.com. Jede Probe prüft damit automatisch ihren eigenen Resolver – ohne feste Adresse.'), use: t('Ein Test für alle Standorte: Ist der DNS-Server, den die Geräte dort wirklich nutzen, schnell und erreichbar?'), interval: 60, params: { name: 'example.com', server: '{dns1}', type: 'A' }, thresholds: { warn: 50, crit: 200 } },
  { group: 'DNS', kind: 'dns', name: t('DNS ns1 – Antwortzeit'), desc: t('Fragt ns1 fest nach example.com. Die Antwort kommt fast immer aus dem Cache, gemessen wird also vor allem, wie schnell ns1 selbst antwortet – nicht das Internet.'), use: t('Zeigt Ausfälle oder Überlastung von ns1. Niedrige Grenzwerte (20 ms), weil eine Antwort aus dem Cache nur wenige Millisekunden dauert.'), interval: 60, params: { name: 'example.com', server: '192.168.5.53', type: 'A' }, thresholds: { warn: 20, crit: 200 } },
  { group: 'DNS', kind: 'dns', name: t('DNS ns1 – echte Auflösung'), desc: t('Fragt ns1 bei jeder Messung nach einem zufälligen Namen, der in keinem Cache steht. ns1 muss ihn bis zu den Root- und Domain-Servern im Internet auflösen.'), use: t('Prüft die ganze Kette nach außen (Weiterleitung, Internetzugang, Upstream). Langsamer als „Antwortzeit“, daher höhere Grenzwerte und nur alle 5 Minuten.'), interval: 300, params: { name: 'example.com', server: '192.168.5.53', type: 'A', uncached: true }, thresholds: { warn: 150, crit: 1000 } },
  { group: 'DNS', kind: 'dns', name: t('DNS eigene Zone auf ns2'), desc: t('Fragt ns2 nach dem SOA-Eintrag der eigenen Zone my.home. Die Antwort kommt aus der Zone selbst, nicht aus dem Cache und nicht aus dem Internet.'), use: t('Prüft, ob ns2 die interne Zone (noch) ausliefert – z. B. nach einem Zonentransfer oder Neustart. Unabhängig vom Internet.'), interval: 300, params: { name: 'my.home', server: '192.168.5.54', type: 'SOA' } },
  { group: 'DNS', kind: 'dns', name: t('DNS Filter wirkt'), desc: t('Fragt ns1 nach einer Werbe-Domain, die der Filter sperrt. Gut ist der Test nur, wenn die Antwort NXDOMAIN (Name gibt es nicht) lautet.'), use: t('Merkt, wenn der DNS-Filter (Blockliste) aufhört zu wirken. Den Namen auf eine Domain aus der eigenen Sperrliste ändern.'), interval: 900, params: { name: 'doubleclick.net', server: '192.168.5.53', type: 'A', expect: 'NXDOMAIN' } },
  { group: 'DNS', kind: 'dns', name: t('DNS öffentlich (Vergleich)'), desc: t('Fragt Cloudflare (1.1.1.1) direkt nach example.com, am eigenen DNS-Server vorbei.'), use: t('Vergleichswert: Ist nur der eigene Resolver langsam oder gestört, oder das Internet? Zusammen mit „ns1 – Antwortzeit“ in ein Diagramm legen.'), interval: 300, params: { name: 'example.com', server: '1.1.1.1', type: 'A' }, thresholds: { warn: 50, crit: 300 } },
  { group: t('Netzdienste'), kind: 'ntp', name: t('Zeitserver (NTP)'), desc: t('Antwortzeit, Zeitabweichung und Stratum – für einen zweiten Zeitserver den Test kopieren und die Adresse ändern'), interval: 60, params: { server: 'ntp1.my.home', max_offset: 500 } },
  { group: t('Netzdienste'), kind: 'dhcp', name: t('DHCP antwortet'), desc: t('DHCPOFFER im Netz der Probe; meldet fremde DHCP-Server'), interval: 300, params: { expect_server: '192.168.5.1' } },
  { group: t('Netzdienste'), kind: 'ldap', name: t('LDAP / Active Directory'), desc: t('Anmeldung und Suche, z. B. am Domänencontroller'), interval: 120, params: { host: 'dc1.my.home', tls: 'ldaps', scope: 'base' } },
  { group: t('Netzdienste'), kind: 'radius', name: t('RADIUS-Anmeldung'), desc: t('Access-Request mit Testbenutzer (PAP)'), interval: 120, params: { server: '192.168.5.20', user: 'probe-test' } },
  { group: t('Netzdienste'), kind: 'ssh', name: t('SSH-Anmeldung'), desc: t('Anmelden und auf die Eingabeaufforderung warten, z. B. an Switch, Firewall oder Server'), interval: 300, params: { host: '192.168.5.1', port: 22, user: 'probe', auth: 'password' } },
  { group: t('Netzdienste'), kind: 'ssh', name: t('Linux Systemzustand (SSH)'), desc: t('Meldet sich an und prüft: systemd ohne fehlgeschlagene Dienste, Systemplatte unter 90 % voll, CPU-Temperatur unter 75 °C (wenn das Gerät einen Fühler hat). Nur dann kommt HEALTH_OK.'), use: t('Ein Test, der zeigt, ob ein Linux-Rechner gesund ist – Raspberry Pi OS, Debian, Ubuntu, Fedora. Braucht nur einen Benutzer ohne Admin-Rechte. In LXC-Containern meldet systemd oft „degraded“ – dort lieber nur Platte und Anmeldung prüfen.'), explain: () => [
    [t('systemd'), 'systemctl is-system-running', t('muss „running“ melden. „degraded“ heißt: mindestens ein Dienst ist fehlgeschlagen – welcher, zeigt systemctl --failed.')],
    [t('Platte'), "df -P / | awk 'NR==2{print $5+0}'", t('Belegung der Systemplatte in Prozent – muss unter 90 liegen.')],
    [t('Temperatur'), 'cat /sys/class/thermal/thermal_zone0/temp', t('CPU-Temperatur in tausendstel Grad – muss unter 75000 (75 °C) liegen. Hat das Gerät keinen Fühler (z. B. eine VM), zählt sie als 0.')],
    [t('Ergebnis'), 'echo HEALTH_$x', t('nur wenn alles stimmt, kommt HEALTH_OK. Das Wort steht absichtlich so nicht im Befehl – sonst zählte schon die mitgelesene Befehlszeile als Erfolg.')]], interval: 300, params: { host: '192.168.5.1', port: 22, user: 'probe', auth: 'password', command: 'x=OK; t=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null); [ "$(systemctl is-system-running)" = running ] && [ $(df -P /|awk \'NR==2{print $5+0}\') -lt 90 ] && [ ${t:-0} -lt 75000 ] && echo HEALTH_$x', expect: 'HEALTH_OK' } },
  { group: t('Netzdienste'), kind: 'ssh', name: t('Raspberry Pi Spannung und Drosselung (SSH)'), desc: t('Fragt vcgencmd get_throttled ab. Gut ist nur throttled=0x0 – jeder andere Wert heißt: seit dem Start gab es Unterspannung, Drosselung oder Überhitzung.'), use: t('Findet das häufigste Pi-Problem: ein zu schwaches Netzteil. Nur Raspberry Pi OS (oder Ubuntu mit libraspberrypi-bin). Der Benutzer braucht einmalig die Gruppe video: sudo usermod -aG video probe'), explain: () => [
    [t('Abfrage'), 'vcgencmd get_throttled', t('liest die Statusbits der Pi-Firmware.')],
    [t('Gut'), 'throttled=0x0', t('keine Unterspannung, keine Drosselung, keine Überhitzung seit dem Start.')],
    [t('Jetzt'), '0x1 · 0x2 · 0x4 · 0x8', t('Unterspannung · Takt begrenzt · gedrosselt · Temperaturgrenze – gerade eben.')],
    [t('Seit dem Start'), '0x10000 · 0x20000 · 0x40000 · 0x80000', t('dasselbe, ist seit dem Start mindestens einmal passiert – z. B. 0x50000 = Unterspannung und Drosselung.')],
    [t('Fehler'), 'VCHI initialization failed', t('der Benutzer ist nicht in der Gruppe video.')]], interval: 300, params: { host: '192.168.5.1', port: 22, user: 'probe', auth: 'password', command: 'vcgencmd get_throttled', expect: 'throttled=0x0' } },
  { group: t('Netzdienste'), kind: 'smtp', name: t('Mailserver (SMTP)'), desc: t('Begrüßung, STARTTLS, Zertifikat, optional Anmeldung'), interval: 300, params: { host: 'mail.my.home', port: 587, tls: 'starttls' } },
  { group: t('Web und Dienste'), kind: 'http', name: t('Webseite erreichbar'), desc: t('Zeiten für DNS, Verbindung, TLS und erstes Byte; Zertifikat'), interval: 120, params: { url: 'https://www.example.com/', follow: true, verify_tls: true }, thresholds: { warn: 1000, crit: 3000 } },
  { group: t('Web und Dienste'), kind: 'http', name: t('Eigener Dienst (selbst signiert)'), desc: t('z. B. Proxmox-Weboberfläche – ohne Zertifikatsprüfung'), interval: 120, params: { url: 'https://192.168.5.10:8006/', verify_tls: false, follow: true } },
  { group: t('Internet und Cloud'), kind: 'http', name: t('AWS Frankfurt (eu-central-1)'), desc: t('Antwort des DynamoDB-Endpunkts – zeigt Laufzeit zur AWS-Region'), interval: 120, params: { url: 'https://dynamodb.eu-central-1.amazonaws.com/ping', contains: 'healthy', follow: true, verify_tls: true } },
  { group: t('Internet und Cloud'), kind: 'http', name: t('Cloudflare-Rechenzentrum'), desc: t('/cdn-cgi/trace – zeigt im Inhalt, welches Cloudflare-Rechenzentrum (colo) antwortet'), interval: 300, params: { url: 'https://one.one.one.one/cdn-cgi/trace', contains: 'colo=', follow: true, verify_tls: true } },
  { group: t('Internet und Cloud'), kind: 'http', name: t('Google Erreichbarkeit'), desc: t('generate_204 – die Prüfung, die Android für „Internet da?“ nutzt'), interval: 120, params: { url: 'https://www.gstatic.com/generate_204', expect_status: '204', follow: false, verify_tls: true } },
  { group: t('Internet und Cloud'), kind: 'http', name: t('Microsoft 365 Anmeldung'), desc: t('Anmeldeseite von Entra ID (login.microsoftonline.com)'), interval: 300, params: { url: 'https://login.microsoftonline.com/', expect_status: '200, 302', follow: false, verify_tls: true } },
  { group: t('Internet und Cloud'), kind: 'ntp', name: t('NTP-Pool Österreich'), desc: t('öffentlicher Zeitserver aus at.pool.ntp.org – Vergleich zu den eigenen'), interval: 300, params: { server: 'at.pool.ntp.org', max_offset: 500 } },
  { group: t('Internet'), kind: 'speed', name: t('Speedtest stündlich'), desc: t('25 MB Download, 10 MB Upload gegen Cloudflare'), interval: 3600, params: { down_mb: 25, up_mb: 10 }, thresholds: { warn: 50, crit: 20 } },
  { group: 'SNMP', kind: 'snmp', name: t('OPNsense Interfaces und CPU'), desc: t('Interfaces plus CPU, Last, Speicher (Plugin os-net-snmp)'), interval: 60, params: { host: '192.168.5.1', port: 161, version: '2c', profile_key: 'snmp-netsnmp' } },
  { group: 'SNMP', kind: 'snmp', name: t('Cisco Switch'), desc: t('Interfaces plus CPU und Speicher'), interval: 60, params: { host: '192.168.5.2', port: 161, version: '2c', profile_key: 'snmp-cisco' } },
  { group: 'SNMP', kind: 'snmp', name: t('Palo Alto Firewall'), desc: t('Interfaces plus Sitzungen und CPU'), interval: 60, params: { host: '192.168.5.1', port: 161, version: '3', user: 'leitstand', profile_key: 'snmp-paloalto' } },
  { group: 'API', kind: 'api', name: 'Portainer', desc: t('Umgebungen und Container (laufend, gestoppt, ungesund)'), interval: 60, params: { url: 'https://portainer:9443', auth: 'header', auth_name: 'X-API-Key', verify_tls: false, profile_key: 'portainer' } },
  { group: 'API', kind: 'api', name: 'Proxmox VE', desc: t('Knoten online, CPU und RAM'), interval: 60, params: { url: 'https://proxmox:8006', auth: 'header', auth_name: 'Authorization', auth_prefix: 'PVEAPIToken=', verify_tls: false, profile_key: 'proxmox' } },
  { group: 'API', kind: 'api', name: 'Home Assistant', desc: t('API antwortet'), interval: 60, params: { url: 'http://homeassistant:8123', auth: 'bearer', profile_key: 'homeassistant' } },
  { group: 'API', kind: 'api', name: 'OPNsense API', desc: t('Speicher über die OPNsense-API'), interval: 60, params: { url: 'https://192.168.5.1', auth: 'basic', verify_tls: false, profile_key: 'opnsense-api' } }
];
const LEVEL = () => ({ ok: 'OK', warn: t('Warnung'), bad: t('Fehler'), none: t('noch kein Ergebnis') });

export function createProbesUI(ctx) {
  ensureBarFade();
  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, API, footer, field, input, selectEl, ago, visibleTenant, tenantOptions, tenantNameOf } = ctx;
  const model = () => ctx.model();
  const kit = createValuesKit({ h, icon, input, selectEl, field, api, API, toast });
  let data = { probes: [], tests: [], groups: [], canAdmin: false, agentLatest: '' };
  let section = (() => { try { return localStorage.getItem(SECTION_KEY) || 'dash'; } catch { return 'dash'; } })();
  // in der Probe aufgeklappte Tests (mehrere gleichzeitig, z. B. zum Vergleichen) – je Probe im Browser gemerkt
  const OPEN_KEY = 'leitstand.ipam.probes.open';
  const readOpen = () => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') || {}; } catch { return {}; } };
  const persistOpen = set => {
    if (!section.startsWith('p:')) return;
    const all = readOpen();
    const k = section.slice(2);
    if (set.size) all[k] = [...set]; else delete all[k];
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(all)); } catch { /* egal */ }
  };
  class OpenSet extends Set {
    add(v) { super.add(v); if (this.ready) persistOpen(this); return this; }
    delete(v) { const r = super.delete(v); if (this.ready) persistOpen(this); return r; }
    clear() { super.clear(); if (this.ready) persistOpen(this); }
    // beim Wechsel der Probe: deren gemerkte Tests laden (ohne zu speichern)
    load() { this.ready = false; super.clear(); if (section.startsWith('p:')) for (const id of readOpen()[section.slice(2)] || []) super.add(Number(id)); this.ready = true; }
  }
  const openTests = new OpenSet();
  openTests.load();
  let testSort = { key: 'name', dir: 1 };
  // Gliederung der Tests (gemerkt): nach OSI-Schicht, nach Sicht (Internet / intern) oder eine Liste
  const OSI_KEY = 'leitstand.ipam.probes.osi';
  // Tests auf einer Probe: alle, nur Dienste oder nur Geräte-Tests (Geräte-Monitoring)
  const PSCOPE_KEY = 'leitstand.ipam.probes.pscope';
  let probeScope = (() => { try { const v = localStorage.getItem(PSCOPE_KEY); return ['svc', 'dev'].includes(v) ? v : 'all'; } catch { return 'all'; } })();
  let groupMode = (() => { try { const v = localStorage.getItem(OSI_KEY); return v === '0' ? 'list' : v === 'reach' ? 'reach' : 'osi'; } catch { return 'osi'; } })();
  const setGroupMode = (v, after) => { groupMode = v; try { localStorage.setItem(OSI_KEY, v === 'list' ? '0' : v === 'reach' ? 'reach' : '1'); } catch { /* egal */ } after(); };
  const groupSeg = after => h('div', { class: 'seg small-seg', title: t('Gliederung: nach OSI-Schicht, nach Sicht (Internet oder eigenes Netz) oder alles in einer Liste') },
    [['osi', t('nach Schicht')], ['reach', t('Internet / intern')], ['list', t('eine Liste')]].map(([v, l]) => h('button', { class: groupMode === v ? 'on' : '', onclick: () => setGroupMode(v, after) }, l)));
  // Sicht eines Tests: im Test festgelegt oder aus dem Ziel erkannt – öffentliche Adressen und Namen = Internet,
  // private Adressen, Platzhalter ({gateway} …), Namen ohne Punkt, interne Endungen und Zonen des Plans = intern
  const REACH = () => [
    { key: 'inet', title: t('Internet'), sub: t('Ziele außerhalb des eigenen Netzes – Webseiten, öffentliche Dienste, Speedtest'), kinds: [] },
    { key: 'int', title: t('Intern'), sub: t('eigene Netze, Geräte und Dienste'), kinds: [] }];
  const INTERNAL_END = /\.(local|lan|home|internal|intranet|intra|corp|home\.arpa|localdomain|test)$/i;
  const privateIp = ip => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
      const [a, b] = ip.split('.').map(Number);
      return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
    }
    return /^(fc|fd|fe8|fe9|fea|feb)/i.test(ip) || ip === '::1';
  };
  function reachAuto(x) {
    const p = x.params || {};
    if (x.kind === 'speed') return 'inet';
    if (['snmp', 'dhcp'].includes(x.kind) || x.device_id) return 'int';
    if (x.kind === 'p2p') return p.via === 'public' ? 'inet' : 'int';
    const url = ['http', 'api'].includes(x.kind) ? p.url : null;
    let host = url ? (() => { try { return new URL(String(url).replace(/\{host\}/g, 'x')).hostname; } catch { return ''; } })()
      : x.kind === 'dns' ? p.name : ['ntp', 'radius'].includes(x.kind) ? p.server : ['tcp', 'ssh', 'smtp', 'ldap'].includes(x.kind) ? p.host : p.target;
    host = String(host || '').trim().replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (!host || /\{(gateway|dns1|dns2|host)\}/.test(host)) return 'int';
    if (/^[\d.]+$/.test(host) || host.includes(':')) return privateIp(host) ? 'int' : 'inet';
    if (!host.includes('.') || INTERNAL_END.test(host)) return 'int';
    const zones = ctx.model?.()?.dnsZones || [];
    if (zones.some(z => host === z || host.endsWith(`.${z}`))) return 'int';
    return 'inet';
  }
  const reachOf = x => (x.reach === 'internet' ? 'inet' : x.reach === 'internal' ? 'int' : reachAuto(x));
  // Blöcke für eine Gliederung: je Gruppe { g, items } – innerhalb nach Schicht (L7 oben … L3 unten)
  const osiRankOf = kind => { const i = OSI().findIndex(g => g.kinds.includes(kind)); return i < 0 ? 99 : i; };
  const groupBlocks = list => (groupMode === 'osi' ? OSI().map(g => ({ g, items: list.filter(x => g.kinds.includes(x.kind)) }))
    : groupMode === 'reach' ? REACH().map(g => ({ g, items: list.filter(x => reachOf(x) === g.key).sort((a, b) => osiRankOf(a.kind) - osiRankOf(b.kind)) }))
      : null);
  // Reihenfolge wie im OSI-Modell: oben L7, unten L3
  const OSI = () => [
    { key: 'l7w', title: t('L7 – Web und API'), sub: t('Webseiten, Schnittstellen, Speedtest'), kinds: ['http', 'api', 'speed'] },
    { key: 'l7n', title: t('L7 – Netzdienste'), sub: 'DNS, DHCP, NTP, LDAP, RADIUS, SMTP, SSH', kinds: ['dns', 'dhcp', 'ntp', 'ldap', 'radius', 'smtp', 'ssh'] },
    { key: 'dev', title: t('L7 – Geräte (SNMP)'), sub: t('Interfaces und Werte von Router, Firewall, Switch'), kinds: ['snmp'] },
    { key: 'l4', title: t('L4 – Transport'), sub: t('Port-Checks (TCP, UDP)'), kinds: ['tcp'] },
    { key: 'l3', title: t('L3 – Netzwerk'), sub: t('Erreichbarkeit per IP, Laufzeit, Verlust, Weg'), kinds: ['ping', 'smoke', 'trace', 'p2p'] }];
  // Zeitraum: Zahl = die letzten N Stunden (läuft mit, „Live“), sonst fest { key, from, to } – heute, ein Tag, eine Woche
  // oder frei gewählt/gezoomt (key 'custom'). Gemerkt; „voriger Zeitraum“ geht die Auswahl zurück.
  const RANGE_KEY = 'leitstand.ipam.probes.range';
  let range = (() => { try { const v = JSON.parse(localStorage.getItem(RANGE_KEY) || 'null'); if (typeof v === 'number' && v > 0) return v; if (v && v.from && v.to) return v; } catch { /* egal */ } return 24; })();
  const rangeHist = [];
  // Linie in den Verläufen: Durchschnitt, Höchstwert oder 95-%-Wert je Abschnitt (gemerkt)
  const STAT_KEY = 'leitstand.ipam.probes.stat';
  let lineStat = (() => { try { const v = localStorage.getItem(STAT_KEY); return ['avg', 'max', 'p95'].includes(v) ? v : 'avg'; } catch { return 'avg'; } })();
  // Abfrage-Teil für den Zeitraum
  const rq = () => (typeof range === 'number' ? `hours=${range}` : `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`);
  // Anfang und Ende auf der Zeitachse: fester Zeitraum bis zu seinem Ende (heute: bis Mitternacht), sonst bis jetzt
  const spanOf = s => {
    const t1 = s.to_req ? Date.parse(s.to_req) : s.to ? Date.parse(s.to) : Date.now();
    return [s.from ? Date.parse(s.from) : t1 - s.hours * 3600000, t1];
  };
  // feste Zeiträume in Ortszeit: heute, gestern, die Tage davor (bis 9 Tage zurück), diese und letzte Woche (ab Montag)
  function fixedRanges() {
    // in der Zone der Anzeige: „heute“ in New York beginnt um Mitternacht New Yorker Zeit
    const now = zp(Date.now());
    const day = n => zt(now.y, now.mo, now.d + n);
    const iso = v => new Date(v).toISOString();
    const wd = v => zf(v, { weekday: 'long', day: '2-digit', month: '2-digit' });
    const dm = v => zf(v, { day: '2-digit', month: '2-digit' });
    const out = [{ key: 'today', label: t('Heute'), from: iso(day(0)), to: iso(day(1)) }, { key: 'd1', label: `${t('Gestern')} · ${wd(day(-1))}`, from: iso(day(-1)), to: iso(day(0)) }];
    for (let n = 2; n <= 9; n++) out.push({ key: `d${n}`, label: wd(day(-n)), from: iso(day(-n)), to: iso(day(-n + 1)) });
    const back = (now.wd + 6) % 7;
    const mon = n => zt(now.y, now.mo, now.d - back + n);
    out.push({ key: 'w0', label: t('Diese Woche (ab {0})', dm(mon(0))), from: iso(mon(0)), to: iso(mon(7)) },
      { key: 'w1', label: t('Letzte Woche ({0}–{1})', dm(mon(-7)), dm(mon(-1))), from: iso(mon(-7)), to: iso(mon(0)) });
    // Monate (dieser und die 11 davor) und Jahre (dieses und die 9 davor)
    const mStart = n => zt(now.y, now.mo - n, 1);
    for (let n = 0; n < 12; n++) out.push({ key: `m${n}`, label: zf(mStart(n), { month: 'long', year: 'numeric' }), from: iso(mStart(n)), to: iso(mStart(n - 1)) });
    for (let n = 0; n < 10; n++) { const y = now.y - n; out.push({ key: `y${n}`, label: String(y), from: iso(zt(y, 0, 1)), to: iso(zt(y + 1, 0, 1)) }); }
    return out;
  }
  // gewählter fester Zeitraum nach Tageswechsel neu berechnen (heute bleibt heute)
  const refreshRange = () => { if (typeof range === 'object') { const r = fixedRanges().find(x => x.key === range.key); if (r) range = r; } };
  let container = null;
  // Trennleiste zwischen Seitenleiste und Ansicht – wie im IPAM-Baum: ziehen ändert die Breite (gemerkt),
  // Doppelklick passt sie an die Einträge an
  const SIDE_W_KEY = 'leitstand.ipam.probes.sidew';
  const splitter = h('div', { class: 'ipam-splitter probe-split', title: t('Ziehen: Breite ändern · Doppelklick: an den Inhalt anpassen'), role: 'separator', 'aria-orientation': 'vertical' });
  const gridEl = () => splitter.closest('.ipam-main');
  const setSideW = w => {
    const g = gridEl();
    if (!g) return 0;
    const v = Math.round(Math.min(Math.max(360, g.clientWidth * 0.6), Math.max(220, w)));
    g.style.setProperty('--probe-side-w', `${v}px`);
    return v;
  };
  const restoreSideW = () => { const w = Number(localStorage.getItem(SIDE_W_KEY) || 0); if (w) setSideW(w); };
  splitter.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    const side = splitter.previousElementSibling;
    const startX = e.clientX;
    const startW = side.getBoundingClientRect().width;
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add('drag');
    const mv = ev => setSideW(startW + ev.clientX - startX);
    const up = () => {
      splitter.removeEventListener('pointermove', mv);
      splitter.classList.remove('drag');
      try { localStorage.setItem(SIDE_W_KEY, String(Math.round(side.getBoundingClientRect().width))); } catch { /* egal */ }
    };
    splitter.addEventListener('pointermove', mv);
    splitter.addEventListener('pointerup', up, { once: true });
  });
  splitter.addEventListener('dblclick', () => {
    const side = splitter.previousElementSibling;
    if (!side) return;
    side.classList.add('measure');
    const need = Math.max(...[...side.querySelectorAll('.ipam-row')].map(r => r.scrollWidth), 0);
    side.classList.remove('measure');
    const w = setSideW(need + 28);
    try { localStorage.setItem(SIDE_W_KEY, String(w)); } catch { /* egal */ }
  });
  let timer = null;
  const setSection = s => { section = s; openTests.load(); resetColFilter('probe'); try { localStorage.setItem(SECTION_KEY, s); } catch { /* egal */ } paint(); };

  const probes = () => data.probes.filter(p => visibleTenant(p.tenant_id));
  const tests = () => data.tests.filter(x => visibleTenant(x.tenant_id));
  const groups = () => data.groups.filter(g => visibleTenant(g.tenant_id));
  let shortLoc = (() => { try { return !!localStorage.getItem(SHORT_KEY); } catch { return false; } })();
  // Seitenleiste: Standort voll (mit „…“ und Tooltip) oder nur mit Kurzname
  const sideLoc = id => { const l = id ? model().locations.get(id) : null; return !l ? '' : shortLoc ? l.code || l.name : l.name; };
  const locName = id => { const l = id ? model().locations.get(id) : null; return l ? (l.code ? `${l.name} (${l.code})` : l.name) : ''; };
  const locOptions = tid => [['', t('ohne Standort')], ...[...model().locations.values()].filter(l => !l.tenant_id || l.tenant_id === (tid ?? null)).sort((a, b) => a.name.localeCompare(b.name)).map(l => [String(l.id), l.code ? `${l.name} (${l.code})` : l.name])];

  const run = async (fn, okMsg, after) => {
    try {
      const r = await fn();
      if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      if (after) await after(r);
      return r;
    } catch (err) { toast(err.message, 'error'); return null; }
  };
  const busyBtn = (label, fn, cls = 'btn small-btn') => {
    const b = h('button', { class: cls }, label);
    b.addEventListener('click', async e => {
      e.stopPropagation();
      if (b.disabled) return;
      b.disabled = true;
      const old = b.textContent;
      b.textContent = t('Bitte warten …');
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
  const modal = (title, body, okLabel, onOk, opts = {}) => {
    // Eingabefenster: vor dem Verwerfen ungespeicherter Änderungen nachfragen
    const m = openModal({ title, body, wide: opts.wide, guard: opts.guard !== false, guardText: { title: t('Änderungen verwerfen?'), message: t('Die Eingaben in diesem Fenster sind noch nicht gespeichert.'), confirmText: t('Verwerfen'), cancelText: t('Weiter bearbeiten') } });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, okLabel, () => onOk(m), opts.extra || [])));
    return m;
  };
  const dot = p => {
    const st = !p.enrolled ? 'unknown' : p.disabled ? 'unknown' : p.online ? 'ok' : 'err';
    return h('span', { class: `dns-dot ${st}`, title: !p.enrolled ? t('noch nicht eingerichtet') : p.online ? t('meldet sich') : t('meldet sich nicht') });
  };
  const lvDot = lv => h('span', { class: `probe-lv ${lv}`, title: LEVEL()[lv] });
  const kpi = (label, value, sub, onclick, cls = '') => h(onclick ? 'button' : 'div', { class: `dhcp-kpi${cls}`, onclick }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
  // Mandant nur zeigen, wenn mehrere Mandanten gleichzeitig sichtbar sind (Gesamtansicht) – im Mandanten ist er überall gleich
  const tenantChip = tid => (tid && !ctx.viewTenant?.() ? h('span', { class: 'chip tiny', title: t('Mandant') }, tenantNameOf(tid)) : null);

  async function load() { [data] = await Promise.all([api('GET', `${API}/probes`), kit.loadProfiles(true).catch(() => null)]); }
  // Letzte Antwort je Adresse sofort zeigen (kein „Lade …“-Flackern beim Aktualisieren), dann frisch holen
  const cache = new Map();
  // Daten laden: aus dem Zwischenspeicher sofort zeichnen, dann frisch holen und nur bei Änderung neu zeichnen.
  // Scheitert das Zeichnen, steht die Meldung im Kasten – nie dauerhaft „Lade …“.
  function loadInto(el, url, fill, onErr) {
    const c = cache.get(url);
    let drawn = false;
    const run = d => {
      try { const r = fill(d); drawn = true; if (r?.catch) r.catch(err => { console.error(err); onErr(err); }); } catch (err) { console.error(err); onErr(err); }
    };
    if (c) run(c.d);
    api('GET', url).then(d => {
      const s = JSON.stringify(d);
      const same = drawn && c && c.s === s;
      cache.set(url, { d, s });
      if (el.isConnected && !same) run(d);
    }).catch(err => { if (el.isConnected) onErr(err); });
  }

  // Werte-Tests: der auffälligste Wert (sonst der erste) mit Bezeichnung, z. B. „Container ungesund 1“
  function mainValue(last, levels = last?.levels) {
    const vals = last.data?.values || [];
    if (!vals.length) return '';
    const lv = levels || [];
    let i = lv.indexOf('bad');
    if (i < 0) i = lv.indexOf('warn');
    if (i < 0) i = Math.max(0, vals.findIndex(q => q.value !== null && q.value !== undefined || q.text !== undefined));
    const v = vals[i];
    return `${v.label} ${v.error ? '–' : v.text !== undefined ? v.text : valText(v.value, v.unit)}`;
  }
  // Hauptwert eines Ergebnisses lesbar
  // Testarten, die erst ab einer Agent-Version gemessen werden – ältere Agents überspringen sie still
  const NEED_AGENT = { smoke: '1.5.7' };
  const verLess = (a, b) => { const pa = String(a || '0').split('.').map(Number); const pb = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0); } return false; };
  const agentTooOld = (kind, agent) => !!NEED_AGENT[kind] && !!agent && verLess(agent, NEED_AGENT[kind]);
  function valueText(kind, last) {
    if (!last) return '–';
    if (kind === 'ping' || kind === 'smoke') return last.ok ? msText(last.value) : t('keine Antwort');
    if (kind === 'trace') return last.data?.reached ? t('{0} Hops · {1}', last.data.hops?.length ?? '?', msText(last.value)) : t('Ziel nicht erreicht');
    if (kind === 'snmp' && !(last.data?.interfaces || []).length && (last.data?.values || []).length) return mainValue(last);
    if (kind === 'snmp') return !last.ok ? '–' : last.value !== null ? t('{0} Auslastung', pctText(last.value)) : last.data?.first ? t('erste Abfrage') : `↓ ${bpsText(last.a1)}`;
    if (kind === 'speed') return last.ok ? `↓ ${mbpsText(last.value)}` : '–';
    if (kind === 'p2p') return last.ok ? msText(last.value) : t('keine Antwort');
    if (kind === 'api') return !last.ok ? '–' : mainValue(last) || msText(last.data?.ms);
    return last.ok || last.value !== null ? msText(last.value) : '–';
  }
  // DNS-Fehler: was meist dahintersteckt
  function dnsHint(d) {
    const e = String(d.error || '');
    if (/Zeitüberschreitung|timed out/i.test(e)) return t('{0} antwortet nicht: IP falsch, Port 53 in der Firewall zu oder der Server lässt die Probe nicht fragen', d.server || t('der Server'));
    if (/^REFUSED/.test(e)) return t('der Server verweigert die Antwort – die Probe darf ihn nicht fragen (allow-query/allow-recursion) oder er ist für die Zone nicht zuständig');
    if (/^SERVFAIL/.test(e)) return t('der Server kann den Namen nicht auflösen – Forwarder nicht erreichbar oder DNSSEC-Fehler');
    if (/^NXDOMAIN/.test(e)) return t('den Namen gibt es nicht – oder er ist im Filter gesperrt (DNS › Filter › „Warum gesperrt?“)');
    if (/keine Antwort-Einträge/.test(e)) return t('der Name existiert, hat aber keinen Eintrag dieses Typs');
    return '';
  }
  // an welcher Schicht es hängt (Agent ab 1.3.0)
  const LAYER_NAME = () => ({ dns: t('Namensauflösung'), gw: t('Gateway'), l3: t('L3 Netzwerk'), l4: t('L4 Transport'), l7: t('L7 Anwendung') });
  // Hinweise je Testart, wenn die Schichten nichts sagen (z. B. DHCP per Broadcast)
  function kindHint(kind, d) {
    if (kind === 'dhcp' && /DHCPOFFER/.test(d?.error || '')) return t('Kein DHCP-Server hat geantwortet. Häufige Gründe: der DHCP-Dienst ist für dieses Interface/VLAN nicht eingeschaltet (bei Kea: Interface in den allgemeinen Einstellungen), es fehlt ein DHCP-Relay in dieses VLAN, oder UDP 67/68 wird gefiltert.');
    if (kind === 'dhcp' && /fremder/.test(d?.error || '')) return t('Es antwortet ein DHCP-Server, der nicht erwartet ist – z. B. ein zweiter Router oder ein Access Point mit eingeschaltetem DHCP.');
    if (kind === 'dhcp' && /erwarteter/.test(d?.error || '')) return t('Andere DHCP-Server antworten, der erwartete nicht – Dienst dort aus, oder das Interface ist dort nicht freigeschaltet.');
    return '';
  }
  // seit wann der Test ohne Unterbrechung fehlschlägt (aus dem Alarm, sonst aus den letzten Werten)
  function failSince(x) {
    const from = x.alert?.since || x.alert?.started_at || null;
    if (from) return t('seit {0}', durText((Date.now() - Date.parse(from)) / 1000));
    return '';
  }
  function layerHint(kind, d) {
    const f = d?.layer_fail;
    if (!f) return '';
    const L = d.layers || {};
    const tgt = d.server || d.ip || t('das Ziel');
    const port = L.l4?.port || { dns: 53, ntp: 123, radius: 1812 }[kind] || '';
    const txt = {
      dns: t('der Name des Ziels lässt sich nicht auflösen – die Probe kommt gar nicht bis zur Verbindung'),
      gw: t('schon das lokale Gateway {0} antwortet nicht – Problem im eigenen Netz (Kabel, WLAN, VLAN, Router)', L.gw?.ip || ''),
      l3: t('{0} ist per IP nicht erreichbar (kein Ping), das Gateway schon – Weg, Routing oder Ziel ausgefallen; manche Ziele beantworten Ping grundsätzlich nicht', tgt),
      l4: t('{0} ist erreichbar, aber Port {1} nimmt keine Verbindung an – Dienst läuft nicht oder Firewall', tgt, port),
      l7: kind === 'dns' ? t('Server und Port sind erreichbar, aber die DNS-Antwort passt nicht') : kind === 'http' ? t('Verbindung steht, aber der Dienst antwortet nicht wie erwartet (Status, Inhalt, Zertifikat)') : t('Verbindung steht, aber der Dienst antwortet nicht wie erwartet'),
    }[f];
    return `${t('Fehler auf Schicht {0}', LAYER_NAME()[f] || f)}: ${txt}`;
  }
  // Vorlage zu einem Test (Herkunft oder gleicher Befehl) – für Erklärungen im Dialog und im „mehr …“-Fenster
  const tplFor = x => TEST_TEMPLATES().find(tp => tp.kind === x?.kind && ((x.origin?.type === 'tpl' && x.origin.name === tp.name) || (tp.params?.command && tp.params.command === x.params?.command)));
  const tplExplain = tp => (!tp ? null : h('div', { class: 'probe-tpl-explain' },
    tp.desc ? h('p', { class: 'small' }, tp.desc) : null,
    tp.use ? h('p', { class: 'small' }, h('strong', {}, `${t('Wofür')}: `), tp.use) : null,
    tp.explain ? h('div', { class: 'probe-explain-rows' }, tp.explain().map(([k, c, d]) => h('div', { class: 'probe-explain-row' }, h('span', { class: 'muted small' }, k), h('code', {}, c), h('span', { class: 'small' }, d)))) : null));
  // Was ein Test genau macht und was zuletzt herauskam
  function testInfo(x, pr = null) {
    const p = x.params || {};
    const d = x.last?.data || {};
    const kv = (k, v, mono = false) => (v === undefined || v === null || v === '' ? null : h('div', { class: 'probe-info-kv' }, h('span', { class: 'muted small' }, k), mono ? h('code', {}, String(v)) : h('span', {}, String(v))));
    const body = h('div', { class: 'dns-form probe-info' },
      h('div', { class: 'probe-info-grid' },
        kv(t('Art'), KIND()[x.kind]), kv(t('Abstand'), everyText(x.interval)), kv(t('Ziel'), targetText0({ ...x, params: { ...p, command: '' } }), true),
        x.kind === 'ssh' ? [kv(t('Befehl nach der Anmeldung'), p.command, true), kv(t('Ausgabe muss enthalten'), p.expect, true), kv(t('Eingabeaufforderung (Muster)'), p.prompt || t('automatisch'), true)] : null),
      tplExplain(tplFor(x)),
      x.last ? [h('div', { class: 'section-title' }, t('Letzte Messung')), h('div', { class: 'small' }, `${x.last.ok ? 'OK' : t('fehlgeschlagen')} · ${ago(x.last.at)}${pr ? ` · ${pr.name}` : ''}`),
        extraText(x.kind, x.last) ? h('div', { class: `small${x.last.ok ? '' : ' warn-text'}` }, extraText(x.kind, x.last)) : null,
        d.output ? [h('div', { class: 'muted small' }, t('Ausgabe des Befehls')), h('pre', { class: 'dns-code' }, d.output)] : null] : null);
    openModal({ title: x.name, body, wide: true });
  }
  // langer Text in einer Tabellenzelle: gekürzt mit „mehr …“ (öffnet testInfo)
  // Text läuft bis zur Spaltenbreite und endet mit „…“, der Knopf bleibt immer sichtbar
  const CLIP = 40;
  const clipCell = (text, x, pr = null) => {
    const s0 = String(text ?? '');
    if (s0.length <= CLIP) return s0;
    return h('span', { class: 'probe-clip' }, h('span', { class: 'probe-clip-t', title: s0 }, s0.length > 300 ? `${s0.slice(0, 299)}…` : s0),
      h('button', { class: 'link-btn small probe-more', onclick: e => { e.stopPropagation(); testInfo(x, pr); } }, t('mehr …')));
  };
  function extraText(kind, last) {
    if (!last) return '';
    const d = last.data || {};
    if (d.error) return d.ip && kind === 'http' ? `${d.error} · ${t('an {0}', d.ip)}` : d.error;
    if (kind === 'ping') return t('Verlust {0} · Jitter {1}', pctText(d.loss), msText(d.jitter));
    if (kind === 'smoke') return [t('Verlust {0}', pctText(d.loss)), d.min !== null && d.min !== undefined ? t('Streuung {0} – {1}', msText(d.min), msText(d.max)) : '', d.sent ? t('{0} Pings', d.sent) : ''].filter(Boolean).join(' · ');
    if (kind === 'dns') return [d.rcode, d.answers?.length ? d.answers.slice(0, 2).join(', ') : '', d.server ? t('über {0}', d.server) : ''].filter(Boolean).join(' · ');
    if (kind === 'http') return [d.status ? `HTTP ${d.status}` : '', d.ttfb !== undefined ? t('erstes Byte {0}', msText(d.ttfb)) : '', d.cert_days !== null && d.cert_days !== undefined ? t('Zertifikat noch {0} Tage', Math.floor(d.cert_days)) : ''].filter(Boolean).join(' · ');
    if (kind === 'trace') return d.dest ? t('Ziel {0}', d.dest) : '';
    if (kind === 'snmp') return [d.sysname, (d.interfaces || []).length ? t('{0} Interfaces', (d.interfaces || []).length) : '', (d.values || []).length ? t('{0} Werte', d.values.length) : '', d.in_bps !== null && d.in_bps !== undefined ? `↓ ${bpsText(d.in_bps)} ↑ ${bpsText(d.out_bps)}` : '', d.down ? t('{0} nicht verbunden', d.down) : ''].filter(Boolean).join(' · ');
    if (kind === 'speed') return [d.up_mbps !== undefined ? `↑ ${mbpsText(d.up_mbps)}` : '', d.latency !== undefined ? t('Latenz {0}', msText(d.latency)) : ''].filter(Boolean).join(' · ');
    if (kind === 'p2p') return [t('Verlust {0} · Jitter {1}', pctText(d.loss), msText(d.jitter)), d.reorder ? t('{0} vertauscht', d.reorder) : '', d.peer ? t('zu {0}', d.peer) : ''].filter(Boolean).join(' · ');
    const cert = d.cert_days !== null && d.cert_days !== undefined ? t('Zertifikat noch {0} Tage', Math.floor(d.cert_days)) : '';
    if (kind === 'ssh') return [d.login_ms !== undefined ? t('angemeldet in {0}', msText(d.login_ms)) : '', d.prompt ? t('Eingabeaufforderung „{0}“', d.prompt.slice(-30)) : '', d.banner ? d.banner.replace(/^SSH-2\.0-/, '').slice(0, 30) : '', d.command_ms !== undefined ? t('Befehl {0}', msText(d.command_ms)) : ''].filter(Boolean).join(' · ');
    if (kind === 'tcp') return [t('Ping {0}', msText(d.rtt)), d.note || '', d.sent ? t('{0} von {1} Versuchen', d.ok_n, d.sent) : '', d.max !== null && d.max !== undefined ? t('max. {0}', msText(d.max)) : ''].filter(Boolean).join(' · ');
    if (kind === 'ntp') return [t('Abweichung {0}', msText(d.offset)), t('Stratum {0}', d.stratum), d.refid ? t('Quelle {0}', d.refid) : ''].filter(Boolean).join(' · ');
    if (kind === 'dhcp') { const o = (d.offers || [])[0]; return [o ? t('{0} bietet {1}', o.server, o.ip) : '', (d.servers || []).length > 1 ? t('{0} DHCP-Server', d.servers.length) : '', d.warn || ''].filter(Boolean).join(' · '); }
    if (kind === 'ldap') return [d.bind_rc ? t('Anmeldung {0}', d.bind_rc) : '', d.entries !== undefined ? t('{0} Treffer', d.entries) : '', cert].filter(Boolean).join(' · ');
    if (kind === 'radius') return [d.code, d.reply || ''].filter(Boolean).join(' · ');
    if (kind === 'smtp') return [d.banner ? d.banner.slice(0, 40) : '', d.tls_version || '', d.login ? t('Anmeldung ok') : '', cert].filter(Boolean).join(' · ');
    if (kind === 'api') {
      const bad = (d.values || []).filter(v => v.error && !v.first);
      return [d.status ? `HTTP ${d.status}` : '', d.ms !== undefined ? msText(d.ms) : '', t('{0} Werte', (d.values || []).length), bad.length ? t('{0} nicht gefunden', bad.length) : ''].filter(Boolean).join(' · ');
    }
    return '';
  }
  // auf der Seite einer Probe: Platzhalter durch ihre Werte ersetzen (Gateway, DNS-Server)
  function targetText(x, pr = null) {
    const s0 = targetText0(x);
    if (!pr || !/\{(gateway|dns1|dns2)\}/.test(s0)) return s0;
    const pos = pr.position || {};
    const res = (pos.resolvers || []).filter(Boolean);
    const vals = { gateway: pos.gateway?.via, dns1: res[0], dns2: res[1] || res[0] };
    return s0.replace(/\{(gateway|dns1|dns2)\}/g, (m, k) => (vals[k] ? `${vals[k]} (${PH_LABEL()[k]})` : `${m} (${t('noch unbekannt')})`));
  }
  function targetText0(x) {
    const p = x.params || {};
    if (x.kind === 'dns') return `${p.uncached ? '*.' : ''}${p.name} ${p.type}${p.server ? ` @${p.server}` : ''}`;
    if (x.kind === 'http') return p.url;
    if (x.kind === 'tcp') return `${p.proto === 'udp' ? 'UDP' : 'TCP'} ${p.host}:${p.port}`;
    if (x.kind === 'ssh') return `${p.user}@${p.host}${p.port && p.port !== 22 ? `:${p.port}` : ''}${p.command ? ` · ${p.command}` : ''}`;
    if (x.kind === 'ntp') return `${p.server}${p.port && p.port !== 123 ? `:${p.port}` : ''}`;
    if (x.kind === 'dhcp') return `${p.interface || t('Standard-Netzwerkkarte')}${p.expect_server ? ` · ${t('erwartet {0}', p.expect_server)}` : ''}`;
    if (x.kind === 'ldap') return `${p.tls === 'ldaps' ? 'ldaps' : 'ldap'}://${p.host}:${p.port}${p.tls === 'starttls' ? ' +StartTLS' : ''}${p.bind_dn ? ` · ${p.bind_dn}` : ` · ${t('anonym')}`}`;
    if (x.kind === 'radius') return `${p.server}:${p.port} · ${p.user}`;
    if (x.kind === 'smtp') return `${p.host}:${p.port} · ${p.tls === 'ssl' ? 'SSL/TLS' : p.tls === 'starttls' ? 'STARTTLS' : t('ohne TLS')}${p.user ? ` · ${p.user}` : ''}`;
    if (x.kind === 'snmp') return `${p.host}${p.port && p.port !== 161 ? `:${p.port}` : ''} · v${p.version}${p.interfaces ? ` · ${p.interfaces}` : ''}${p.profile_id ? ` · ${profName(p.profile_id)}` : ''}`;
    if (x.kind === 'api') return `${p.url}${p.profile_id ? ` · ${profName(p.profile_id)}` : ''}`;
    if (x.kind === 'p2p') { const peer = data.probes.find(q => q.id === p.peer_id); return `${peer?.name || '?'} · ${p.via === 'public' ? t('öffentlich') : p.via === 'address' ? p.address : t('intern')}`; }
    if (x.kind === 'speed') { let host = 'speed.cloudflare.com'; try { if (p.down_url) host = new URL(p.down_url.replace('{bytes}', '0')).host; } catch { /* egal */ } return t('{0} · ↓ {1} MB ↑ {2} MB', host, p.down_mb, p.up_mb); }
    return p.target;
  }
  const profName = id => kit.profilesNow().find(q => q.id === id)?.name || t('Profil');
  function assignText(x) {
    const tg = x.target || {};
    if (tg.all) return t('alle Probes');
    const parts = [];
    if (tg.probes?.length) parts.push(tg.probes.map(id => data.probes.find(p => p.id === id)?.name || '?').join(', '));
    if (tg.locations?.length) parts.push(tg.locations.map(locName).join(', '));
    if (tg.groups?.length) parts.push(tg.groups.map(id => data.groups.find(g => g.id === id)?.name || '?').join(', '));
    return parts.join(' · ') || t('keiner Probe zugewiesen');
  }

  // kleine Verlaufskurve (ohne Achsen)
  function spark(series, key, { max = null } = {}) {
    const pts = series.map(x => x[key]).filter(v => v !== null && v !== undefined);
    if (pts.length < 2) return h('span', { class: 'dash-spark none', title: t('Verlauf ab dem nächsten Wert (alle 5 Minuten)') });
    const top = max ?? Math.max(...pts, 1e-9) * 1.15;
    const W = 120;
    const H = 26;
    const step = W / (series.length - 1 || 1);
    let d = '';
    series.forEach((x, i) => { const v = x[key]; if (v === null || v === undefined) return; d += `${d ? 'L' : 'M'}${(i * step).toFixed(1)},${(H - (Math.min(top, v) / top) * (H - 2) - 1).toFixed(1)}`; });
    return S('svg', { class: 'dash-spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' }, S('path', { d, class: 'ln' }), S('path', { d: `${d}L${W},${H}L0,${H}Z`, class: 'ar' }));
  }
  const lastOf = (series, key) => { for (let i = series.length - 1; i >= 0; i--) if (series[i][key] !== null && series[i][key] !== undefined) return series[i][key]; return null; };

  // ---------- Dashboard ----------

  function probeTile(p) {
    const hl = p.health || {};
    const ser = p.healthSeries || [];
    const pub = p.position?.public || {};
    const mem = hl.mem_total ? (1 - hl.mem_avail / hl.mem_total) * 100 : null;
    const disk = hl.disk_total ? (1 - hl.disk_free / hl.disk_total) * 100 : null;
    const warn = [];
    if (p.enrolled && !p.online) warn.push(p.last_seen ? t('meldet sich nicht seit {0}', ago(p.last_seen)) : t('hat sich noch nie gemeldet'));
    if (hl.backlog > 100) warn.push(t('{0} Messungen noch nicht übertragen', hl.backlog));
    if (hl.ntp === false) warn.push(t('Uhrzeit nicht synchron'));
    if (disk !== null && disk > 90) warn.push(t('Platte fast voll'));
    const lv = p.levels || {};
    const row = (label, value, sub, sp) => h('div', { class: 'dash-m' }, h('span', { class: 'info-key' }, label), h('span', { class: 'dash-mv' }, value, sub ? h('span', { class: 'muted small' }, ` ${sub}`) : null), sp);
    return h('div', { class: `dash-srv${warn.length || lv.bad ? ' bad' : ''}`, onclick: () => setSection(`p:${p.id}`) },
      h('div', { class: 'dash-srv-head' }, dot(p), h('strong', {}, p.name), locName(p.location_id) ? h('span', { class: 'chip tiny' }, locName(p.location_id)) : null, tenantChip(p.tenant_id), h('span', { class: 'tb-space' }),
        p.agentOld ? h('span', { class: 'chip tiny warn', title: t('Agent {0} – neu: {1}', p.agent, p.agentLatest) }, t('Update')) : null,
        h('span', { class: `dash-state ${warn.length || lv.bad ? 'bad' : 'ok'}` }, !p.enrolled ? t('nicht eingerichtet') : p.online ? t('meldet sich') : t('offline'))),
      h('div', { class: 'muted small dash-srv-meta' }, [pub.ip ? t('öffentlich {0}', pub.ip) : '', pub.org || '', [pub.city, pub.country].filter(Boolean).join(', '),
        p.last_seen ? t('zuletzt {0}', ago(p.last_seen)) : ''].filter(Boolean).join(' · ')),
      h('div', { class: 'probe-levels small' }, t('{0} Tests', p.tests || 0), lv.ok ? h('span', { class: 'probe-lv-n ok' }, `${lv.ok} ✓`) : null, lv.warn ? h('span', { class: 'probe-lv-n warn' }, `${lv.warn} !`) : null, lv.bad ? h('span', { class: 'probe-lv-n bad' }, `${lv.bad} ✕`) : null),
      warn.length ? h('div', { class: 'dhcp-msg err small' }, warn.join(' · ')) : null,
      hl.agent ? h('div', { class: 'dash-ms probe-tile-ms' },
        row(t('CPU'), pctText(hl.cpu), hl.ncpu ? t('{0} Kerne', hl.ncpu) : '', spark(ser, 'cpu', { max: 100 })),
        row(t('Speicher'), pctText(mem), hl.mem_total ? t('von {0}', bytesText(hl.mem_total)) : '', spark(ser, 'mem', { max: 100 })),
        row(t('Platte'), pctText(disk), hl.disk_free ? t('{0} frei', bytesText(hl.disk_free)) : '', spark(ser, 'disk', { max: 100 }))) : null);
  }

  function dashboardView() {
    const wrap = h('div', { class: 'ipam-detail dns-dash' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-view-dashboard-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Probes-Dashboard'))),
        h('div', { class: 'net-chips' }, data.canAdmin ? h('button', { class: 'btn small-btn', onclick: () => createProbeDialog() }, t('Probe anlegen …')) : null,
          h('button', { class: 'btn small-btn', onclick: () => testDialog() }, t('Test anlegen …')))));
    if (!data.probes.length) {
      wrap.append(h('div', { class: 'ipam-empty' }, h('p', {}, t('Noch keine Probe. Eine Probe ist ein kleiner Messpunkt (LXC oder Rechner) an einem Standort, der von dort aus misst und an den Leitstand meldet.')),
        data.canAdmin ? h('button', { class: 'btn primary', onclick: () => setSection('setup') }, t('Einrichtung öffnen')) : null));
      return wrap;
    }
    const body = h('div', {}, h('div', { class: 'muted dns-loading' }, t('Lade …')));
    wrap.append(body);
    loadInto(wrap, `${API}/probes/dashboard`, d => {
      const ps = d.probes.filter(p => visibleTenant(p.tenant_id));
      const shown = new Set(ps.map(p => p.id));
      const problems = d.problems.filter(x => shown.has(x.probe_id) && !x.muted).concat(d.problems.filter(x => shown.has(x.probe_id) && x.muted));
      const loud = problems.filter(x => !x.muted);
      const backlog = ps.reduce((n, p) => n + (p.health?.backlog || 0), 0);
      const locs = new Map();
      for (const p of ps) {
        const k = p.location_id || 0;
        const e = locs.get(k) || locs.set(k, { id: p.location_id, probes: 0, online: 0, ok: 0, warn: 0, bad: 0, none: 0 }).get(k);
        e.probes++; if (p.online) e.online++;
        for (const lv of ['ok', 'warn', 'bad', 'none']) e[lv] += p.levels?.[lv] || 0;
      }
      const lvBar = e => {
        const tot = e.ok + e.warn + e.bad + e.none;
        return tot ? h('div', { class: 'dns-types-bar probe-lvbar' }, ['ok', 'warn', 'bad', 'none'].filter(k => e[k]).map(k => h('span', { class: `lv-${k}`, style: { width: `${(e[k] / tot) * 100}%` }, title: `${LEVEL()[k]}: ${e[k]}` }))) : h('span', { class: 'muted small' }, '–');
      };
      // Standortgruppen: Zusammenfassung über ihre Standorte
      const grpRows = groups().map(g => {
        const e = { ok: 0, warn: 0, bad: 0, none: 0, probes: 0, online: 0 };
        for (const p of ps.filter(x => x.location_id && g.location_ids.includes(x.location_id))) {
          e.probes++; if (p.online) e.online++;
          for (const lv of ['ok', 'warn', 'bad', 'none']) e[lv] += p.levels?.[lv] || 0;
        }
        return { g, e };
      });
      put(body,
        h('div', { class: 'dhcp-kpis' },
          kpi(t('Probes'), `${ps.filter(p => p.online).length} / ${ps.length}`, t('melden sich')),
          kpi(t('Tests'), String(ps.reduce((n, p) => n + (p.tests || 0), 0)), t('Messungen auf allen Probes')),
          kpi(t('Alarme'), String(loud.filter(x => !x.pending).length), loud.some(x => x.pending) ? t('{0} Verletzungen noch unter der Alarm-Dauer', loud.filter(x => x.pending).length) : loud.length ? t('Fehler oder Warnung bestätigt') : problems.length ? t('{0} stummgeschaltet', problems.length) : t('alles in Ordnung'), () => setSection('alerts'), loud.some(x => x.level === 'bad' && !x.pending) ? ' warn' : loud.length ? ' pend' : ''),
          kpi(t('Nicht übertragen'), String(backlog), t('Messungen warten auf der Probe'), null, backlog > 100 ? ' pend' : '')),
        // weichen alle synchronen Probes in dieselbe Richtung ab, geht vermutlich die Uhr des Leitstands falsch
        d.leitstandClock ? h('div', { class: 'dhcp-msg warn' }, t('Die Uhr des Leitstands geht vermutlich {0} s falsch – {1} Probes mit NTP weichen alle gleich ab. NTP auf dem Docker-Host prüfen: timedatectl status.', `${d.leitstandClock.skew_ms >= 0 ? '+' : '−'}${fmt(Math.abs(d.leitstandClock.skew_ms) / 1000, 1)}`, d.leitstandClock.probes)) : null,
        h('div', { class: 'dash-sec' }, t('Probes')),
        h('div', { class: 'dash-srvs' }, ps.map(probeTile)),
        problems.length ? h('div', { class: 'dns-rank dash-top' },
          h('div', { class: 'dns-rank-head' }, icon('mdi-alert-outline', '', 'sm'), h('span', { class: 'dns-rank-title' }, t('Probleme')), h('span', { class: 'muted small' }, t('Alarme und laufende Verletzungen – Klick öffnet den Verlauf'))),
          h('div', { class: 'dns-rank-list' }, problems.map(x => h('div', { class: `probe-prob-row${x.muted ? ' muted-row' : ''}`, title: x.muted ? muteText(x.muted) : '', onclick: () => { section = `p:${x.probe_id}`; openTests.load(); if (x.test_id) openTests.add(x.test_id); resetColFilter('probe'); try { localStorage.setItem(SECTION_KEY, section); } catch { /* egal */ } paint(); } },
            x.muted ? h('span', { class: 'probe-muted-ic' }, icon('mdi-bell-off-outline', '', 'sm')) : lvDot(x.level), h('span', { class: 'dns-rank-k' }, h('span', { class: 'dns-rank-name' }, x.test), h('span', { class: 'dns-rank-ip' }, x.probe)),
            h('span', { class: `small ${x.level === 'bad' ? 'warn-text' : 'muted'}` }, x.error || ((x.kind === 'ping' || x.kind === 'smoke' || x.kind === 'p2p') && x.a1 ? t('Verlust {0}', pctText(x.a1)) : x.kind === 'snmp' ? t('{0} Auslastung', pctText(x.value)) : x.kind === 'speed' ? `↓ ${mbpsText(x.value)}` : msText(x.value))),
            h('span', { class: 'muted small num nowrap' }, x.pending ? t('verletzt seit {0} · Alarm nach {1}', durText(Math.max(0, (Date.now() - Date.parse(x.since)) / 1000)), durText(x.alert_after_s)) : x.since ? t('seit {0}', durText(Math.max(0, (Date.now() - Date.parse(x.since)) / 1000))) : x.at ? ago(x.at) : ''))))) : null,
        linesBox(d.lines.filter(l => shown.has(l.probe_id))),
        h('div', { class: 'dash-sec' }, t('Standorte')),
        h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-loc-table' },
          h('thead', {}, h('tr', {}, h('th', {}, t('Standort')), h('th', { class: 'num' }, t('Probes')), h('th', {}, t('Tests')), h('th', { class: 'num' }, t('Fehler')), h('th', { class: 'num' }, t('Warnungen')))),
          h('tbody', {},
            [...locs.values()].sort((a, b) => locName(a.id).localeCompare(locName(b.id))).map(e => h('tr', {},
              h('td', {}, e.id ? locName(e.id) : h('span', { class: 'muted' }, t('ohne Standort'))), h('td', { class: 'num mono' }, `${e.online}/${e.probes}`), h('td', {}, lvBar(e)),
              h('td', { class: `num mono${e.bad ? ' warn-text' : ''}` }, String(e.bad)), h('td', { class: 'num mono' }, String(e.warn)))),
            grpRows.map(({ g, e }) => h('tr', { class: 'probe-grp-row' },
              h('td', {}, icon('mdi-folder-outline', '', 'sm'), ' ', g.name, h('span', { class: 'muted small' }, ` · ${t('{0} Standorte', g.location_ids.length)}`)), h('td', { class: 'num mono' }, `${e.online}/${e.probes}`), h('td', {}, lvBar(e)),
              h('td', { class: `num mono${e.bad ? ' warn-text' : ''}` }, String(e.bad)), h('td', { class: 'num mono' }, String(e.warn))))))));
    }, err => put(body, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // Leitungen (SNMP): Gerät, am stärksten ausgelastetes Interface, Summen – zum Vergleich mit den Messungen
  function linesBox(lines) {
    if (!lines.length) return null;
    const open = l => { section = `p:${l.probe_id}`; openTests.load(); openTests.add(l.test_id); resetColFilter('probe'); try { localStorage.setItem(SECTION_KEY, section); } catch { /* egal */ } paint(); };
    return [h('div', { class: 'dash-sec' }, t('Leitungen (SNMP)')),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-lines' },
        h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, t('Gerät')), h('th', {}, t('Probe')), h('th', {}, t('Am stärksten ausgelastet')), h('th', {}, t('Auslastung')), h('th', { class: 'num' }, t('Eingehend')), h('th', { class: 'num' }, t('Ausgehend')), h('th', { class: 'num' }, t('Zuletzt')))),
        h('tbody', {}, lines.map(l => h('tr', { class: 'row', onclick: () => open(l) },
          h('td', { class: 'pick' }, lvDot(l.level)),
          h('td', {}, h('div', {}, l.sysname || l.test), h('div', { class: 'muted small mono' }, l.host)),
          h('td', { class: 'small' }, l.probe, l.location_id ? h('div', { class: 'muted small' }, locName(l.location_id)) : null),
          h('td', { class: 'small' }, l.error ? h('span', { class: 'warn-text' }, l.error) : l.top ? [h('span', { class: l.top.label ? '' : 'mono' }, l.top.label || l.top.name), l.top.label ? h('span', { class: 'muted mono' }, ` · ${l.top.name}`) : l.top.alias ? h('span', { class: 'muted' }, ` · ${l.top.alias}`) : null] : h('span', { class: 'muted' }, t('Geschwindigkeit unbekannt'))),
          h('td', {}, l.top ? h('div', { class: 'probe-util-cell' }, h('div', { class: 'dns-types-bar probe-utilbar' }, h('span', { class: l.top.util >= 80 ? 'lv-warn' : 'lv-ok', style: { width: `${Math.min(100, l.top.util)}%` } })), h('span', { class: 'mono small' }, pctText(l.top.util))) : '–'),
          h('td', { class: 'num mono' }, bpsText(l.in_bps)), h('td', { class: 'num mono' }, bpsText(l.out_bps)),
          h('td', { class: 'num muted small nowrap' }, l.at ? ago(l.at) : '–'))))))];
  }

  // ---------- Probe ----------

  // Laufendes Agent-Update: angefordert/automatisch, wartet auf die Probe; hängt es, Hinweis auf das Protokoll
  function updateChip(p) {
    if (p.update_stuck) return h('span', { class: 'chip warn', title: t('Im Container: journalctl -u leitstand-probe -n 50') }, icon('mdi-alert-outline', '', 'sm'), ` ${t('Update auf {0} läuft nicht an – Probe arbeitet mit {1} weiter', p.agentLatest, p.agent)}`);
    return h('span', { class: 'chip probe-updating', title: t('angefordert {0}', ago(p.update_at)) }, h('span', { class: 'probe-spin' }), ` ${p.update_auto ? t('Automatisches Update {0} → {1} läuft …', p.agent, p.agentLatest) : t('Update {0} → {1} läuft …', p.agent, p.agentLatest)}`);
  }
  // Erklärung der Zustände in der Status-Spalte
  function statusHelp() {
    const badge = (lv, label) => h('span', { class: `probe-st-badge ${lv}` }, label);
    const rows = [
      [badge('ok', 'OK'), t('Die letzte Messung liegt innerhalb der Grenzwerte.'), t('nichts – die geltenden Grenzen stehen in den Spalten „Grenzwerte“')],
      [badge('warn', t('Warnung')), t('Die Warnschwelle ist erreicht, der Dienst antwortet.'), t('der Grund, z. B. Zeit, Verlust, Abweichung von der Baseline, Auslastung oder ein bald ablaufendes Zertifikat')],
      [badge('bad', t('Grenze überschritten')), t('Die Fehlerschwelle ist erreicht, der Dienst antwortet aber.'), t('der Grund, z. B. „Wert 120 ms ≥ Grenze 100 ms“')],
      [badge('bad', t('Fehler')), t('Keine Antwort oder der Test ist fehlgeschlagen.'), t('nichts – die Fehlermeldung steht unter „Details“')],
      [badge('bad', t('Alarm offen')), t('Die letzte Messung ist wieder in Ordnung, der Alarm ist aber noch nicht entwarnt.'), t('die Meldung des Alarms; entwarnt wird nach der Zeit unter „Entwarnung nach“')],
      [badge('none', t('noch kein Wert')), t('Der Test hat auf dieser Probe noch nicht gemessen.'), '–']
    ];
    const extras = [
      [h('span', { class: 'small warn-text' }, t('Alarm seit {0}', '…')), t('Ein Alarm ist ausgelöst – er steht auch unter „Alarme“.')],
      [h('span', { class: 'small muted' }, t('wird geprüft seit {0}', '…')), t('Ein Grenzwert ist verletzt, aber noch nicht so lange wie unter „Alarm nach“ eingestellt. Erst dann wird daraus ein Alarm.')]
    ];
    const body = h('div', { class: 'dns-form probe-help' },
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-help-tbl' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Status')), h('th', {}, t('Bedeutung')), h('th', {}, t('Darunter steht')))),
        h('tbody', {}, rows.map(([b, m, u]) => h('tr', {}, h('td', { class: 'nowrap' }, b), h('td', {}, m), h('td', { class: 'muted small' }, u)))))),
      h('div', { class: 'section-title' }, t('Zusätze')),
      h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-help-tbl' },
        h('tbody', {}, extras.map(([b, m]) => h('tr', {}, h('td', { class: 'nowrap' }, b), h('td', {}, m)))))),
      h('div', { class: 'muted small' }, t('Gezeigt wird immer der schlechtere Zustand aus der letzten Messung und dem Alarm. Der Punkt ganz links in der Zeile hat dieselbe Farbe. Grenzwerte, „Alarm nach“ und „Entwarnung nach“ stellst du im Test unter „Grenzwerte und Alarm“ ein.')));
    openModal({ title: t('Zustände der Tests'), body, wide: true });
  }
  function probeView(p) {
    const wrap = h('div', { class: 'ipam-detail dns-dash' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, dot(p), h('span', { class: 'dt-net' }, p.name), h('span', { class: 'dt-name' }, [locName(p.location_id), p.description].filter(Boolean).join(' · ')), p.area ? h('span', { class: 'chip tiny', title: t('Einsatzbereich') }, p.area) : null, tenantChip(p.tenant_id)),
        h('div', { class: 'net-chips' },
          h('span', { class: 'probe-top-slot' }),
          p.enrolled ? busyBtn(t('Position neu ermitteln'), () => run(() => api('POST', `${API}/probes/${p.id}/position`), t('Kommt mit der nächsten Meldung der Probe'))) : null,
          p.updating ? updateChip(p) : p.update_failed ? h('span', { class: 'chip warn', title: t('Im Container: journalctl -u leitstand-probe -n 50') }, t('Update auf {0} lief nicht an – Probe arbeitet mit {1} weiter', p.update_failed.version, p.agent)) : null,
          !p.updating && data.canAdmin && p.agentOld ? busyBtn(p.update_failed ? t('Noch einmal versuchen') : t('Agent aktualisieren ({0} → {1})', p.agent, p.agentLatest), () => run(() => api('POST', `${API}/probes/${p.id}/update`), t('Update angefordert – die Probe holt es mit der nächsten Meldung'), refresh)) : null,
          data.canAdmin ? h('button', { class: 'btn small-btn', onclick: () => probeDialog(p) }, t('Bearbeiten …')) : null,
          data.canAdmin ? h('button', { class: 'btn small-btn', onclick: () => reEnrollDialog(p) }, p.enrolled ? t('Neu einrichten …') : t('Einrichtungsbefehl …')) : null,
          data.canAdmin ? h('button', { class: 'btn small-btn danger', title: t('alle Messwerte dieser Probe löschen – im Leitstand und im Puffer der Probe'), onclick: async () => {
            const ok = await confirmDialog({ title: t('Messwerte zurücksetzen'), confirmText: t('Zurücksetzen'), cancelText: t('Abbrechen'),
              message: t('Alle Messwerte von „{0}“ löschen: Einzel- und Stundenwerte, letzter Stand, Zustand, Alarme und Baselines – im Leitstand und im Puffer der Probe. Tests, Grenzwerte und Einrichtung bleiben. Das lässt sich nicht rückgängig machen.', p.name) });
            if (!ok) return;
            run(() => api('POST', `${API}/probes/${p.id}/reset-stats`), t('Messwerte gelöscht – die Probe beginnt bei 0'), async () => { openTests.load(); await load(); paint(); });
          } }, t('Messwerte zurücksetzen …')) : null)),
      h('div', { class: 'muted dns-loading' }, t('Lade …')));
    loadInto(wrap, `${API}/probes/${p.id}`, d => {
      const pr = d.probe;
      const hl = pr.health || {};
      const pos = pr.position || {};
      const pub = pos.public || {};
      const kv = (k, v) => h('div', { class: 'info-item' }, h('span', { class: 'info-key' }, k), h('span', { class: 'info-val' }, v ?? '–'));
      const mem = hl.mem_total ? (1 - hl.mem_avail / hl.mem_total) * 100 : null;
      const disk = hl.disk_total ? (1 - hl.disk_free / hl.disk_total) * 100 : null;
      const boxHead = (ic, title, meta) => h('div', { class: 'dhcp-conf-head probe-box-head' }, icon(ic, '', 'xs'), h('span', { class: 'section-title' }, title), h('span', { class: 'muted small' }, meta));
      const posBox = h('div', { class: 'dhcp-conf probe-box' },
        boxHead('mdi-lan', t('Position im Netz'), pr.position_at ? t('ermittelt {0}', ago(pr.position_at)) : t('noch nicht gemeldet')),
        h('div', { class: 'dhcp-conf-grid' },
          kv(t('Interne Adressen'), (pos.interfaces || []).length ? h('span', { class: 'mono' }, (pos.interfaces || []).map(i => h('div', {}, `${i.addrs.join(', ')} `, h('span', { class: 'muted small' }, i.name)))) : '–'),
          kv(t('Gateway'), pos.gateway?.via ? h('span', { class: 'mono' }, pos.gateway.via) : '–'),
          kv(t('DNS-Server der Probe'), (pos.resolvers || []).length ? h('span', { class: 'mono' }, pos.resolvers.join(', ')) : '–'),
          kv(t('Öffentliche Adresse'), pub.ip ? h('span', {}, h('span', { class: 'mono' }, pub.ip), pub.nat ? h('span', { class: 'chip tiny', title: t('Die öffentliche Adresse liegt nicht auf der Probe – sie geht über NAT ins Internet') }, 'NAT') : null) : pub.error ? h('span', { class: 'warn-text small', title: pub.error }, t('nicht ermittelbar – Internet oder Dienst nicht erreichbar')) : '–'),
          kv(t('Anbieter'), pub.org || '–'),
          kv(t('Ort (laut Anbieter)'), [pub.city, pub.region, pub.country].filter(Boolean).join(', ') || '–')));
      // Uhrzeit: Uhr der Probe (laufend, in ihrer Zeitzone), Abweichung zur Uhr des Leitstands, Zeitquelle und NTP-Server
      const ck = hl.clock || null;
      const skew = ck?.skew_ms;
      const probeTz = (() => { try { new Intl.DateTimeFormat(locale(), { timeZone: ck?.tz }); return ck?.tz; } catch { return undefined; } })();
      const clockEl = h('span', { class: 'mono' }, '–');
      const tick = () => {
        if (!ck || skew === undefined || skew === null) return;
        clockEl.textContent = `${zf(Date.now() + skew, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }, probeTz || viewTz())} ${zAbbr(Date.now(), probeTz || viewTz())}`;
      };
      tick();
      const clockTimer = setInterval(() => { if (!clockEl.isConnected) { clearInterval(clockTimer); return; } tick(); }, 1000);
      const skewText = v => (v === null || v === undefined ? '–' : Math.abs(v) < 1000 ? `${v >= 0 ? '+' : '−'}${Math.abs(v)} ms` : `${v >= 0 ? '+' : '−'}${fmt(Math.abs(v) / 1000, 1)} s`);
      const SRC = { chrony: 'chrony', timesyncd: 'systemd-timesyncd', host: t('Uhr des Hosts') };
      const timeBox = h('div', { class: 'dhcp-conf probe-box' },
        boxHead('mdi-clock-outline', t('Uhrzeit'), ck?.checked ? t('verglichen {0}', ago(ck.checked)) : t('ab Agent 1.5.3')),
        ck ? h('div', { class: 'dhcp-conf-grid' },
          kv(t('Uhrzeit der Probe'), h('span', {}, clockEl, ck.tz ? h('span', { class: 'muted small' }, ` ${ck.tz}`) : null)),
          kv(t('Abweichung zum Leitstand'), h('span', { class: Math.abs(skew || 0) >= 2000 ? 'warn-text' : '', title: t('Uhr der Probe minus Uhr des Leitstands beim Empfang der Meldung (die Laufzeit der Meldung ist enthalten)') }, skewText(skew))),
          kv(t('Synchron'), ck.synced === true ? t('ja') : ck.synced === false ? h('span', { class: 'warn-text' }, t('nein')) : '–'),
          kv(t('Zeitquelle'), [SRC[ck.source] || ck.source || '–', ck.virt ? t('(Container: {0})', ck.virt) : ''].filter(Boolean).join(' ')),
          kv(t('NTP-Server'), ck.server_ip ? h('span', {}, h('span', { class: 'mono' }, ck.server_ip), ck.server ? h('span', { class: 'muted small' }, ` ${ck.server}`) : null) : '–'),
          kv(t('Stratum'), ck.stratum !== null && ck.stratum !== undefined ? String(ck.stratum) : '–'),
          kv(t('Abweichung zum NTP-Server'), ck.offset_ms !== null && ck.offset_ms !== undefined ? `${ck.offset_ms >= 0 ? '+' : '−'}${fmt(Math.abs(ck.offset_ms), 3)} ms` : '–'),
          kv(t('Abfrage alle'), ck.poll_s ? durText(ck.poll_s) : '–')) : h('div', { class: 'muted small' }, t('Die Probe meldet Uhrzeit und NTP ab Agent 1.5.3.')),
        ck?.source === 'host' ? h('div', { class: 'muted small' }, t('Im Container stellt der Host die Uhr (z. B. Proxmox) – NTP also dort einrichten und prüfen, im Container gibt es keinen eigenen Zeitdienst.')) : null,
        ck && ck.synced === false && ck.source !== 'host' ? h('div', { class: 'dhcp-msg warn' }, t('Die Uhr der Probe ist nicht per NTP synchron – auf der Probe prüfen: timedatectl status (bzw. chronyc tracking).')) : null,
        ck && Math.abs(skew || 0) >= 2000 ? h('div', { class: 'dhcp-msg warn' }, t('Die Uhr der Probe weicht um {0} von der Uhr des Leitstands ab – Messzeiten und Diagramme sind entsprechend verschoben. Auf beiden Seiten NTP prüfen.', skewText(skew))) : null);
      // Ressourcen: je Wert Balken, Zahl, Zusatz und Verlauf der letzten 24 h
      const meterLv = v => (v === null || v === undefined ? '' : v >= 90 ? ' bad' : v >= 75 ? ' warn' : '');
      const meter = (label, v, sub, sp, isPct = true) => h('div', { class: 'probe-meter' },
        h('span', { class: 'info-key' }, label),
        h('span', { class: 'probe-meter-val' }, h('strong', {}, isPct ? pctText(v) : v), sub ? h('span', { class: 'muted small' }, sub) : null),
        isPct ? h('span', { class: `probe-meter-bar${meterLv(v)}` }, h('span', { style: { width: `${Math.max(0, Math.min(100, v || 0))}%` } })) : h('span', {}),
        h('span', { class: 'probe-meter-spark' }, sp));
      const resBox = h('div', { class: 'dhcp-conf probe-box' },
        boxHead('mdi-chart-donut', t('Ressourcen'), pr.last_seen ? t('zuletzt gemeldet {0}', ago(pr.last_seen)) : t('hat sich noch nie gemeldet')),
        hl.agent ? h('div', { class: 'probe-meters' },
          meter(t('CPU'), hl.cpu, hl.load !== null && hl.load !== undefined ? t('Last {0}', fmt(hl.load, 2)) : '', spark(d.health, 'cpu', { max: 100 })),
          meter(t('Speicher'), mem, hl.mem_total ? t('von {0}', bytesText(hl.mem_total)) : '', spark(d.health, 'mem', { max: 100 })),
          meter(t('Platte'), disk, hl.disk_free ? t('{0} frei', bytesText(hl.disk_free)) : '', spark(d.health, 'disk', { max: 100 })),
          meter(t('Puffer'), t('{0} offen', hl.backlog ?? 0), hl.backlog && hl.backlog_oldest ? t('ältestes {0}', ago(hl.backlog_oldest)) : t('alles übertragen'), spark(d.health, 'backlog'), false))
          : h('div', { class: 'muted small' }, t('Noch keine Werte – sie kommen mit der ersten Meldung der Probe.')));
      // System: Agent, Betriebssystem, Laufzeit, Datenbank, Gegenstelle, Werkzeuge – je eine Zeile statt eines langen Satzes
      const yes = txt => h('span', { class: 'probe-yes' }, icon('mdi-check', '', 'xs'), ` ${txt}`);
      const no = (txt, warn) => h('span', { class: warn ? 'warn-text' : 'muted' }, icon(warn ? 'mdi-alert-outline' : 'mdi-minus', '', 'xs'), ` ${txt}`);
      const needSnmp = d.tests.some(x => x.kind === 'snmp');
      const sysBox = h('div', { class: 'dhcp-conf probe-box' },
        boxHead('mdi-chip', t('System'), pr.hostname || ''),
        hl.agent ? h('div', { class: 'dhcp-conf-grid' },
          (() => { const pf = platformOf(pr); return kv(t('Typ'), pf.label ? h('span', { class: 'probe-plat', title: pf.own ? (pf.det ? t('selbst eingetragen – erkannt: {0}', pf.det) : t('selbst eingetragen')) : t('vom Agent erkannt') }, icon(pf.icon, '', 'xs'), pf.label) : '–'); })(),
          kv(t('Einsatzbereich'), pr.area || '–'),
          kv(t('Agent'), h('span', {}, h('span', { class: 'mono' }, hl.agent), p.agentOld ? h('span', { class: 'chip tiny warn', title: t('Agent {0} – neu: {1}', p.agent, p.agentLatest) }, t('{0} verfügbar', p.agentLatest)) : null)),
          kv(t('Betriebssystem'), hl.os || '–'),
          kv(t('Läuft seit'), hl.uptime ? durText(hl.uptime) : '–'),
          kv(t('Datenbank'), bytesText(hl.db_size)),
          kv(t('Meldet sich von'), pr.last_ip ? h('span', { class: 'mono' }, pr.last_ip) : '–'),
          kv(t('Für andere Probes'), hl.p2p?.port ? h('span', { title: t('antwortet anderen Probes auf UDP {0}', hl.p2p.port) }, t('antwortet auf UDP {0}', hl.p2p.port)) : no(t('aus'))),
          kv(t('Werkzeuge'), hl.tools ? h('span', { class: 'probe-tools' }, hl.tools.mtr ? yes('mtr') : no(t('mtr fehlt'), false), hl.tools.snmpbulkwalk === false ? no(t('snmp fehlt'), needSnmp) : yes('snmp')) : '–'),
          hl.clock ? null : kv(t('Uhrzeit synchron'), hl.ntp === false ? no(t('nein'), true) : hl.ntp ? yes(t('ja')) : '–'))
          : h('div', { class: 'muted small' }, t('Noch keine Werte – sie kommen mit der ersten Meldung der Probe.')),
        hl.ntp === false ? h('div', { class: 'dhcp-msg warn' }, t('Uhrzeit nicht synchron – Messwerte ungenau')) : null,
        hl.tools && hl.tools.snmpbulkwalk === false && needSnmp ? h('div', { class: 'dhcp-msg warn' }, t('für SNMP fehlt das Paket „snmp“ – im Container: apt install snmp')) : null,
        hl.tools && !hl.tools.mtr && d.tests.some(x => x.kind === 'trace') ? h('div', { class: 'muted small' }, t('mtr fehlt – Traceroute mit traceroute')) : null);
      // Kompaktansicht: eine Zeile mit den wichtigsten Werten; gemerkt für alle Probes
      const topBox = h('div', {});
      const chipKv = (ic, label, val, cls = '') => h('span', { class: `probe-mini${cls}`, title: label }, icon(ic, '', 'xs'), h('span', { class: 'muted' }, label), h('strong', {}, val));
      const paintTop = () => {
        const min = lsGet(TOP_MIN_KEY, false);
        const toggle = h('button', { class: 'btn small-btn', title: min ? t('alle Angaben zur Probe zeigen') : t('auf eine Zeile verkleinern'), onclick: () => { lsSet(TOP_MIN_KEY, !min); paintTop(); } },
          icon(min ? 'mdi-chevron-down' : 'mdi-chevron-up', '', 'xs'), ` ${min ? t('Ausführlich') : t('Kompakt')}`);
        const firstIp = (pos.interfaces || [])[0]?.addrs?.[0];
        const skewBad = Math.abs(skew || 0) >= 2000;
        put(topBox, min
          ? h('div', { class: 'probe-top-mini' },
            chipKv('mdi-access-point', t('Gemeldet'), pr.last_seen ? ago(pr.last_seen) : t('nie'), pr.online ? '' : ' warn'),
            hl.agent ? [chipKv('mdi-cpu-64-bit', t('CPU'), pctText(hl.cpu), meterLv(hl.cpu)), chipKv('mdi-memory', t('Speicher'), pctText(mem), meterLv(mem)), chipKv('mdi-harddisk', t('Platte'), pctText(disk), meterLv(disk)),
              chipKv('mdi-tray-arrow-up', t('Puffer'), String(hl.backlog ?? 0), hl.backlog ? ' warn' : '')] : null,
            firstIp ? chipKv('mdi-ip-network-outline', t('Adresse'), firstIp) : null,
            ck ? chipKv('mdi-clock-outline', t('Uhr'), skewText(skew), skewBad || ck.synced === false ? ' warn' : '') : null,
            hl.agent ? chipKv('mdi-package-variant', t('Agent'), hl.agent, p.agentOld ? ' warn' : '') : null)
          : h('div', { class: 'probe-top' }, posBox, resBox, sysBox, timeBox));
        const slot = wrap.querySelector('.probe-top-slot');
        if (slot) put(slot, toggle);
      };
      paintTop();
      // Tests: sortierbar, durchsuchbar, mehrere gleichzeitig aufklappbar
      const LVO = { bad: 0, warn: 1, ok: 2, none: 3 };
      const SORT = {
        level: (a, b) => LVO[a.level] - LVO[b.level],
        name: (a, b) => a.name.localeCompare(b.name, locale()),
        kind: (a, b) => KIND()[a.kind].localeCompare(KIND()[b.kind], locale()),
        target: (a, b) => String(targetText(a)).localeCompare(String(targetText(b)), locale()),
        interval: (a, b) => (a.interval || 0) - (b.interval || 0),
        value: (a, b) => (a.last?.value ?? -Infinity) - (b.last?.value ?? -Infinity),
        details: (a, b) => extraText(a.kind, a.last).localeCompare(extraText(b.kind, b.last), locale()),
        at: (a, b) => (a.last?.at || '').localeCompare(b.last?.at || '')
      };
      const holder = h('div', {});
      // Suche wie bei IPAM › Adressen: Freitext oben, darunter je Spalte ein Feld (Zustand und Art als Auswahl)
      const cf = createColFilter(h, 'probe', { onChange: () => renderTable() }).setCols([
        null,
        { key: 'name', get: x => x.name },
        { key: 'kind', get: x => x.kind, options: Object.keys(KIND()).filter(k => d.tests.some(x => x.kind === k)).map(k => [k, KIND()[k]]) },
        { key: 'target', get: x => targetText(x, pr) },
        { key: 'interval', get: x => everyText(x.interval) },
        { key: 'value', get: x => valueText(x.kind, x.last ? { ...x.last, levels: x.value_levels } : null) },
        { key: 'details', get: x => extraText(x.kind, x.last) },
        null, null, null, null,
        { key: 'status', get: x => x.level || 'none', options: Object.entries(LEVEL()) },
        null,
        { key: 'at', get: x => (x.last ? ago(x.last.at) : '') }
      ]);
      const renderTable = () => {
        const list = cf.filter(d.tests).filter(x => probeScope === 'all' || (probeScope === 'dev') === !!x.device_id).sort((a, b) => SORT[testSort.key](a, b) * testSort.dir || a.name.localeCompare(b.name, locale()));
        const th = (key, label, cls = '') => h('th', {
          class: `sortable${testSort.key === key ? ' on' : ''} ${cls}`, title: t('Sortieren'),
          onclick: () => { testSort = testSort.key === key ? { key, dir: -testSort.dir } : { key, dir: key === 'at' || key === 'value' ? -1 : 1 }; renderTable(); }
        }, label, testSort.key === key ? h('span', { class: 'sort-arrow' }, testSort.dir > 0 ? ' ▲' : ' ▼') : null);
        // Status: Zustand als Badge, darunter warum (Grenze, Verlust, Baseline, Fehler) bzw. bei „in Ordnung“ die wirksamen Grenzen; Alarm/Prüfung
        // gezeigter Zustand: der schlechtere aus letzter Messung und Alarmzustand (Punkt links und Status-Spalte gleich)
        const RANK = { none: 0, ok: 1, warn: 2, bad: 3 };
        const shownLv = x => { const cur = x.raw_level || x.level || 'none'; return RANK[x.level || 'none'] > RANK[cur] ? x.level : cur; };
        const statusCell = x => {
          const cur = x.raw_level || x.level || 'none'; // aktuelle Messung
          const lv = shownLv(x);
          const as = x.alert;
          // Grund: bei Ausfall steht der Fehler schon unter „Details“; sonst die Grenzwert-, Verlust- oder Baseline-Verletzung, bei offenem Alarm dessen Meldung
          const why = lv === 'ok' || lv === 'none' || !x.last?.ok ? null : cur !== 'ok' ? x.reason : as?.alert?.message || '';
          const label = lv === 'none' ? t('noch kein Wert') : lv === 'ok' ? 'OK' : !x.last?.ok ? t('Fehler') : cur === 'ok' ? t('Alarm offen') : lv === 'bad' ? t('Grenze überschritten') : t('Warnung');
          // fester Aufbau, damit jede Zeile gleich hoch bleibt: Zeile 1 = Zustand + Alarm-Hinweis, Zeile 2 = Grund (abgekürzt)
          const seen = (id, lbl) => (data.canTests ? h('button', { class: 'icon-btn tiny-btn probe-ack-btn', title: lbl, onclick: e => { e.stopPropagation(); ackDialog([id], `${x.name}`, [{ probe_id: pr.id, test_id: x.id }]); } }, icon('mdi-check', '', 'sm')) : null);
          let hint = null;
          const mu = x.mute;
          const muteEl = mu ? h('button', { class: 'probe-mute-chip', title: `${muteText(mu)}${mu.levels === 'warn' ? ` · ${t('nur Warnungen')}` : ''}${mu.note ? `\n${mu.note}` : ''}${data.canTests ? `\n${t('Klick hebt die Stummschaltung auf')}` : ''}`, disabled: !data.canTests, onclick: e => { e.stopPropagation(); unmute(mu, x.name); } }, icon('mdi-bell-off-outline', '', 'sm'), mu.until_ok ? '' : ` ${zf(mu.until, zSameDay(mu.until, Date.now()) ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit' })}`) : null;
          const show = a => { openTests.add(x.id); alarmRange(a); };
          if (as?.alert) hint = [hoverCard(h('button', { class: 'probe-st-al warn-text probe-al-chip', onclick: e => { e.stopPropagation(); show(as.alert); } }, t('Alarm {0}', ago(as.alert.started_at))), close => [
            h('div', { class: 'probe-pop-head small' }, t('Offener Alarm · {0}', x.name)),
            alarmItem(as.alert, a => { close(); show(a); }),
            as.alert.ack_at ? h('div', { class: 'muted small probe-pop-note' }, t('übernommen von {0}', as.alert.ack_by || '–'), as.alert.ack_note ? ` – ${as.alert.ack_note}` : '') : null,
            h('div', { class: 'muted small probe-pop-note' }, t('Klick zeigt den Verlauf um den Alarm'))].filter(Boolean)),
            as.alert.ack_at ? h('span', { class: 'probe-st-al muted', title: `${t('übernommen von {0}', as.alert.ack_by || '–')}${as.alert.ack_note ? ` – ${as.alert.ack_note}` : ''}` }, icon('mdi-account-check-outline', '', 'sm')) : seen(as.alert.id, t('Quittieren – ich kümmere mich'))];
          else if (x.recent_alert) {
            const ra = x.recent_alert;
            const when = zSameDay(ra.started_at, Date.now()) ? t('Alarm {0}–{1}', zf(ra.started_at, { hour: '2-digit', minute: '2-digit' }), zf(ra.ended_at, { hour: '2-digit', minute: '2-digit' })) : t('Alarm {0}', zf(ra.started_at, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));
            const list = ra.list?.length ? ra.list : [ra];
            hint = [hoverCard(h('button', { class: `probe-recent-al small ${ra.level}`, onclick: e => { e.stopPropagation(); show(ra); } }, when, list.length > 1 ? h('span', { class: 'muted' }, ` +${list.length - 1}`) : null), close => [
              h('div', { class: 'probe-pop-head small' }, list.length > 1 ? t('{0} Alarme · {1}', list.length, x.name) : t('Alarm · {0}', x.name)),
              h('div', { class: 'probe-al-list' }, list.map(a => alarmItem(a, y => { close(); show(y); }))),
              h('div', { class: 'muted small probe-pop-note' }, t('Klick zeigt den Verlauf um den Alarm – quittieren mit dem Haken in der Zeile'))]),
              seen(ra.id, t('Quittieren – gesehen'))];
          } else if (as?.pending || (cur !== 'ok' && cur !== 'none' && x.level !== cur)) hint = [h('span', { class: 'probe-st-al muted', title: t('Alarm erst, wenn der Zustand die eingestellte Zeit anhält („Alarm nach“)') }, as?.pending_since ? t('wird geprüft seit {0}', ago(as.pending_since)) : t('wird geprüft'))];
          if (mu) hint = [...(as?.alert ? hint.slice(0, 1) : []), muteEl];
          return h('div', { class: 'probe-st' },
            h('div', { class: 'probe-st-l1' }, h('span', { class: `probe-st-badge ${lv}` }, label), ...(hint || [])),
            why ? h('div', { class: 'probe-st-why small', title: why }, why) : null);
        };
        const rowsOf = items => items.flatMap(x => {
            const open = openTests.has(x.id);
            const tr = h('tr', { class: `row${open ? ' picked' : ''}`, title: open ? t('Verlauf schließen') : t('Verlauf öffnen'), onclick: () => { if (open) openTests.delete(x.id); else openTests.add(x.id); renderTable(); } },
              h('td', { class: 'pick' }, lvDot(shownLv(x))),
              h('td', { title: x.name }, h('div', { class: 'probe-tname' }, h('span', { class: `probe-caret${open ? ' open' : ''}`, 'aria-hidden': 'true' }, open ? '▾' : '▸'), h('span', { class: 'probe-tname-t' }, x.name), x.alarms === false ? h('span', { class: 'probe-noalarm', title: t('Alarmiert nicht – misst und zeichnet nur auf') }, icon('mdi-bell-off-outline', '', 'xs')) : null,
                hasTestHelp(x.kind) ? h('button', { class: 'probe-help-btn', title: t('Was misst dieser Test?'), onclick: e => { e.stopPropagation(); testHelp(x.kind); } }, icon('mdi-help-circle-outline', '', 'xs')) : null)),
              h('td', { class: 'nowrap' }, h('span', { class: 'probe-tname' }, icon(KIND_ICON[x.kind], '', 'sm'), h('span', {}, KIND()[x.kind]))),
              h('td', { class: 'mono small' }, clipCell(targetText(x, pr), x, pr)),
              h('td', { class: 'nowrap small' }, everyText(x.interval)),
              h('td', { class: 'num mono' }, valueText(x.kind, x.last ? { ...x.last, levels: x.value_levels } : null)),
              h('td', { class: `small${x.level === 'bad' ? ' warn-text' : ' muted'}`, title: x.kind === 'dns' && x.last?.data?.error ? dnsHint(x.last.data) : '' },
                agentTooOld(x.kind, pr.agent) ? h('span', { class: 'warn-text' }, t('braucht Agent {0} – die Probe hat {1}; „Agent aktualisieren“ oben', NEED_AGENT[x.kind], pr.agent || '?')) : null,
                clipCell(extraText(x.kind, x.last), x, pr), x.kind === 'dns' && x.last?.data?.error && dnsHint(x.last.data) ? h('span', { class: 'muted' }, ' ⓘ') : null),
              ...thCells(x),
              h('td', {}, statusCell(x)),
              h('td', {}, spark(x.spark, x.kind === 'snmp' && !x.spark.some(q => q.avg !== null) ? 'a1' : 'avg')),
              h('td', { class: 'num muted small nowrap' }, x.last ? ago(x.last.at) : '–'));
            if (!open) return [tr];
            return [tr, h('tr', { class: 'probe-detail-row' }, h('td', { colspan: 14 },
              alertLine(x), boxMode[x.id] === 'kpi' ? kpiBox(pr, x) : seriesBox(pr, x, d.tests),
              // unten: Schließen, damit man nach dem Lesen nicht zurück nach oben muss
              h('div', { class: 'probe-detail-foot' }, h('button', { class: 'link-btn small', title: t('Verlauf schließen'), onclick: e => { e.stopPropagation(); openTests.delete(x.id); renderTable(); } }, t('▴ {0} schließen', x.name)))))];
          });
        const groupHead = (g, items) => {
          const bad = items.filter(x => x.level === 'bad').length;
          const warn = items.filter(x => x.level === 'warn').length;
          return h('div', { class: 'probe-osi-head' }, h('span', { class: 'probe-osi-title' }, g.title), h('span', { class: 'muted small' }, g.sub),
            h('span', { class: 'probe-osi-count small' }, bad ? h('span', { class: 'warn-text' }, t('{0} Fehler', bad)) : null, warn ? h('span', { class: 'muted' }, t('{0} Warnungen', warn)) : null, h('span', { class: 'muted' }, t('{0} Tests', items.length))));
        };
        const R2 = el => { el.rowSpan = 2; return el; };
        const thead = (filter = '') => h('thead', {}, h('tr', {}, R2(th('level', '', 'pick')), R2(th('name', t('Test'))), R2(th('kind', t('Art'))), R2(th('target', t('Ziel'))), R2(th('interval', t('Abstand'))), R2(th('value', t('Letzter Wert'), 'num')), R2(th('details', t('Details'))),
            h('th', { colspan: 4, class: 'probe-thg' }, t('Grenzwerte')),
            R2(th('level', h('span', { class: 'probe-th-help' }, t('Status'), h('button', { class: 'icon-btn probe-help-q', title: t('Was bedeuten die Zustände?'), onclick: e => { e.stopPropagation(); statusHelp(); } }, icon('mdi-help-circle-outline', '', 'xs'))))), R2(h('th', {}, t('Letzte 24 h'))), R2(th('at', t('Zuletzt'), 'num'))),
          h('tr', { class: 'probe-thsub' }, h('th', { class: 'num probe-thg-first' }, lvDot('warn'), ` ${t('Warnung')}`), h('th', { class: 'num' }, lvDot('bad'), ` ${t('Fehler')}`), h('th', { class: 'num' }, lvDot('warn'), ` ${t('Verlust')}`), h('th', { class: 'num probe-thg-last' }, lvDot('bad'), ` ${t('Verlust')}`)), filter ? cf.row({ tag: filter }) : null);
        // wirksame Grenzwerte dieser Probe (eigene oder aus dem Grenzwert-Profil)
        const thCells = x => {
          const eth = x.th_eff || {};
          const main = x.kind === 'speed' ? mbpsText : x.kind === 'snmp' ? pctText : msText;
          const pre = x.kind === 'speed' || eth.dir === 'below' ? '< ' : '';
          const noMain = x.kind === 'api' || (x.kind === 'snmp' && x.params?.no_interfaces);
          const w = noMain ? null : eth.warn ?? (x.kind === 'snmp' ? 80 : null); const c = noMain ? null : eth.crit ?? (x.kind === 'snmp' ? 95 : null);
          const loss = LOSS_KINDS.has(x.kind);
          const cell = (v, f, cls = '') => h('td', { class: `num nowrap small probe-thv${cls}` }, v === null || v === undefined ? h('span', { class: 'muted' }, '–') : f(v));
          return [cell(w, v => `${pre}${main(v)}`, ' probe-thg-first'), cell(c, v => `${pre}${main(v)}`), cell(loss ? eth.loss_warn ?? 1 : null, pctText), cell(loss ? eth.loss_crit ?? 20 : null, pctText, ' probe-thg-last')];
        };
        // feste Spaltenbreiten: die Tabellen der Schichten stehen genau untereinander
        const cols = () => h('colgroup', {}, ['c-lv', 'c-name', 'c-kind', 'c-tgt', 'c-iv', 'c-val', 'c-det', 'c-thv', 'c-thv', 'c-thv', 'c-thv', 'c-st', 'c-spark', 'c-at'].map(c => h('col', { class: c })));
        // Filterzeile in jeder Tabelle (gemeinsame Suche); ohne Treffer bleibt eine leere Tabelle mit Filterzeile stehen
        let blockNo = 0;
        const table = items => { const f = `b${blockNo++}`; return h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-tests probe-fixed', 'data-cols': 'probe' }, cols(), thead(f),
          h('tbody', {}, items.length ? rowsOf(items) : h('tr', {}, h('td', { colspan: 14, class: 'ipam-empty muted' }, t('Kein Test passt zur Suche.')))))); };
        // je Schicht ein eigener Block mit Abstand – oben L7, unten L3
        // „eine Liste“: ebenfalls nach Schicht geordnet (L7 oben … L3 unten), innerhalb der Schicht nach der gewählten Spalte
        const gb = groupBlocks(list);
        const blocks = gb ? gb.filter(b => b.items.length).map(({ g, items }) => h('div', { class: `probe-osi-block ${g.key}` }, groupHead(g, items), table(items)))
          : [table(list.slice().sort((a, b) => osiRankOf(a.kind) - osiRankOf(b.kind)))];
        put(holder, h('div', { class: 'probe-osi-blocks' }, blocks.length ? blocks : table([])));
        fitLater(holder, 'probe', 'c-det');
        put(tools, cf.search(t('Alle Spalten durchsuchen …')), h('span', { class: 'tb-space' }),
          h('span', { class: 'muted small' }, cf.active() ? t('{0} von {1} Tests', list.length, d.tests.length) : t('{0} Tests', d.tests.length)), resetButton(h, cf, renderTable),
          d.tests.some(x => x.device_id) ? h('div', { class: 'seg small-seg', title: t('Dienste: eigenständige Messungen (Ping, DNS, Webseiten …); Geräte: Tests, die zu einem CMDB-Gerät gehören (Geräte-Monitoring)') },
            [['all', t('Alle')], ['svc', t('Dienste')], ['dev', t('Geräte')]].map(([v, l]) => h('button', { class: probeScope === v ? 'on' : '', onclick: () => { probeScope = v; try { localStorage.setItem(PSCOPE_KEY, v); } catch { /* egal */ } renderTable(); } }, `${l} ${v === 'all' ? d.tests.length : d.tests.filter(x => (v === 'dev') === !!x.device_id).length}`))) : null,
          groupSeg(renderTable),
          h('button', { class: 'btn small-btn', onclick: () => { for (const x of list) openTests.add(x.id); renderTable(); } }, t('Alle aufklappen')),
          h('button', { class: 'btn small-btn', disabled: !openTests.size, onclick: () => { openTests.clear(); cursor.t = null; cursor.pinned = false; renderTable(); } }, t('Alle zuklappen')));
      };
      const tools = h('div', { class: 'probe-test-tools' });
      if (d.tests.length) renderTable();
      const testRows = d.tests.length ? [tools, holder, h('div', { class: 'muted small' }, t('Tipp: Im Verlauf zeigt die Maus eine Zeitlinie in allen offenen Diagrammen gleichzeitig; Klick hält sie fest, erneuter Klick löst sie.'))]
        : h('div', { class: 'ipam-empty muted' }, t('Dieser Probe ist noch kein Test zugewiesen.'), ' ', h('button', { class: 'link-btn', onclick: () => testDialog(null, { probes: [pr.id] }) }, t('Test anlegen …')));
      put(wrap, wrap.firstChild,
        !pr.enrolled ? h('div', { class: 'dhcp-msg warn' }, pr.enroll_pending ? t('Noch nicht eingerichtet – Einrichtungscode gültig bis {0}.', zf(pr.enroll_exp)) : t('Noch nicht eingerichtet und kein gültiger Code.'), ' ',
          data.canAdmin ? h('button', { class: 'link-btn', onclick: () => reEnrollDialog(pr) }, t('Einrichtungsbefehl anzeigen')) : null) : null,
        topBox,
        h('div', { class: 'dash-sec' }, t('Tests auf dieser Probe')),
        testRows);
    }, err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // Verlauf eines Tests: Linie (Durchschnitt) mit Bereich Min–Max, Fehlschläge als Marken; Ping zusätzlich Verlust als Balken
  const bpsText = v => (v === null || v === undefined ? '–' : v >= 1e9 ? `${fmt(v / 1e9, 2)} Gbit/s` : v >= 1e6 ? `${fmt(v / 1e6, 1)} Mbit/s` : v >= 1e3 ? `${fmt(v / 1e3, 1)} kbit/s` : `${Math.round(v)} bit/s`);
  const mbpsText = v => (v === null || v === undefined ? '–' : `${fmt(v, 1)} Mbit/s`);
  const speedText = mbit => (!mbit ? '–' : mbit >= 1000 ? `${fmt(mbit / 1000)} Gbit/s` : `${fmt(mbit)} Mbit/s`);
  let compare = null; // { testId, iface } – Auslastung einer Leitung im Verlauf mit anzeigen

  // Kopf eines Verlaufs: Verlauf/Kennzahlen, Zeitraum, Prognose ein/aus
  let forecastOn = (() => { try { return localStorage.getItem(FORECAST_KEY) === '1'; } catch { return false; } })();
  const boxMode = {}; // Test → 'series' | 'kpi'
  const HOUR = 3600000;
  const PRESETS = () => [[0.25, '15 min'], [0.5, '30 min'], [1, '1 h'], [3, '3 h'], [6, '6 h'], [12, '12 h'], [24, '24 h'], [48, t('2 Tage')], [168, t('7 Tage')], [336, t('14 Tage')], [720, t('30 Tage')], [2160, t('90 Tage')], [4380, t('6 Monate')], [8760, t('1 Jahr')], [17520, t('2 Jahre')], [43800, t('5 Jahre')]];
  const MAX_H = 24 * 366 * 20;
  // ältester Messwert über alle Tests: so weit lässt sich zurückgehen
  const dataFromMs = () => { const v = data?.dataFrom ? Date.parse(data.dataFrom) : NaN; return Number.isFinite(v) ? v : null; };
  const availHours = () => { const df = dataFromMs(); return df === null ? Infinity : Math.max(0, (Date.now() - df) / HOUR); };
  const curSpan = () => { const now = Date.now(); return typeof range === 'number' ? [now - range * HOUR, now] : [Date.parse(range.from), Math.min(now, Date.parse(range.to))]; };
  const isoOf = ms => new Date(ms).toISOString();
  // Von/Bis-Felder in der Zone der Anzeige
  const localDT = ms => new Date(toLocal(ms)).toISOString().slice(0, 16);
  const parseLocalDT = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); return m ? zt(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN; };
  const hoursText = hh => (hh < 1 ? `${Math.round(hh * 60)} min` : hh < 48 ? `${fmt(Math.round(hh * 10) / 10)} h` : t('{0} Tage', Math.round(hh / 24)));
  const spanText = (a, b) => {
    const dt = v => zf(v, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return zSameDay(a, b) ? `${dt(a)}–${zf(b, { hour: '2-digit', minute: '2-digit' })}` : `${dt(a)} – ${dt(b)}`;
  };
  const rangeLabel = () => (typeof range === 'object' ? (range.key === 'custom' ? spanText(Date.parse(range.from), Date.parse(range.to)) : range.label) : PRESETS().find(([v]) => v === range)?.[1] || hoursText(range));
  // Zeitraum setzen: nicht vor den ältesten Messwert; ein freier Zeitraum, der bis jetzt reicht, läuft wieder mit („Live“)
  function setRange(r, { push = true } = {}) {
    const now = Date.now();
    const df = dataFromMs();
    if (typeof r === 'number') r = Math.min(Math.max(0.25, Math.round(r * 60) / 60), MAX_H);
    else if (r.key === 'custom') {
      let a = Date.parse(r.from); let b = Math.min(now, Date.parse(r.to));
      if (df !== null && a < df) a = df;
      if (b - a < 60000) b = a + 60000;
      r = b >= now - 30000 ? Math.max(0.25, Math.round((b - a) / 60000) / 60) : { key: 'custom', from: isoOf(a), to: isoOf(b), label: spanText(a, b) };
    }
    if (push && JSON.stringify(r) !== JSON.stringify(range)) { rangeHist.push(range); if (rangeHist.length > 30) rangeHist.shift(); }
    range = r;
    try { localStorage.setItem(RANGE_KEY, JSON.stringify(range)); } catch { /* egal */ }
    paint();
  }
  // Zeitraum um einen Alarm: davor und danach je die Dauer, mindestens 30 Minuten
  function alarmRange(a) {
    const s0 = Date.parse(a.started_at); const e0 = a.ended_at ? Date.parse(a.ended_at) : Date.now();
    const padMs = Math.max(30 * 60000, e0 - s0);
    setRange({ key: 'custom', from: isoOf(s0 - padMs), to: isoOf(Math.min(Date.now(), e0 + padMs)) });
  }
  // um eine Fensterbreite früher/später; später bis jetzt = wieder „Live“
  function shiftRange(dir) {
    const [a, b] = curSpan();
    const sp = b - a;
    const df = dataFromMs();
    let na = a + dir * sp;
    if (df !== null && na < df) na = df;
    setRange({ key: 'custom', from: isoOf(na), to: isoOf(na + sp) });
  }
  // herauszoomen: doppelt so lang um dieselbe Mitte, höchstens bis jetzt und bis zum ältesten Messwert
  function zoomOut() {
    const [a, b] = curSpan();
    const now = Date.now();
    const sp = Math.min((b - a) * 2, MAX_H * HOUR);
    let nb = Math.min(now, (a + b) / 2 + sp / 2);
    let na = nb - sp;
    const df = dataFromMs();
    if (df !== null && na < df) { na = df; nb = Math.min(now, na + sp); }
    setRange({ key: 'custom', from: isoOf(na), to: isoOf(nb) });
  }
  // relative Angabe: „90m“, „4h“, „3d“/„3t“, „2w“ – ohne Einheit Stunden
  const parseRel = v => {
    const m = String(v || '').trim().toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*(m|min|minuten?|h|std|stunden?|d|t|tage?|days?|w|wo|wochen?|weeks?)?$/);
    if (!m) return null;
    const n = Number(m[1].replace(',', '.'));
    const u = m[2] || 'h';
    return n * (u.startsWith('m') ? 1 / 60 : u.startsWith('h') || u.startsWith('s') ? 1 : u.startsWith('w') ? 168 : 24);
  };
  function rangePop(anchor) {
    document.querySelector('.probe-tr-pop')?.remove();
    const now = Date.now();
    const df = dataFromMs();
    const avail = availHours();
    const [a, b] = curSpan();
    let off;
    const pop = h('div', { class: 'probe-tr-pop glass', onmousedown: e => e.stopPropagation() });
    const close = () => { pop.remove(); document.removeEventListener('mousedown', off, true); document.removeEventListener('keydown', off, true); };
    off = ev => { if (ev.type === 'keydown' && ev.key !== 'Escape') return; if (ev.type === 'mousedown' && pop.contains(ev.target)) return; close(); };
    const pick = r => { close(); setRange(r); };
    // nur Zeiträume, für die es Messwerte gibt – der längste ist „alles seit …“
    const presets = PRESETS().filter(([v]) => v <= avail + 0.05);
    const allBtn = df !== null && avail > 0.25 ? h('button', { class: `probe-tr-p all${typeof range === 'number' && Math.abs(range - avail) < 0.1 ? ' on' : ''}`, title: t('vom ältesten Messwert bis jetzt'), onclick: () => pick(avail) },
      t('alles seit {0}', zf(df, { day: '2-digit', month: '2-digit', year: '2-digit' }))) : null;
    const rel = input('', { placeholder: t('z. B. 90m, 4h, 3d, 2w') });
    const relMsg = h('div', { class: 'muted small' });
    const doRel = () => {
      const hh = parseRel(rel.value);
      if (!hh) { relMsg.textContent = t('Bitte z. B. 90m, 4h, 3d oder 2w eingeben'); relMsg.classList.add('warn-text'); return; }
      pick(Math.min(hh, Number.isFinite(avail) ? Math.max(0.25, avail) : hh));
    };
    rel.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doRel(); } });
    const dtIn = v => { const el = input(localDT(v), { type: 'datetime-local' }); if (df !== null) el.min = localDT(df); el.max = localDT(now); return el; };
    const fromIn = dtIn(a);
    const toIn = dtIn(b);
    const absMsg = h('div', { class: 'muted small' });
    const doAbs = () => {
      const fa = parseLocalDT(fromIn.value); const fb = parseLocalDT(toIn.value);
      if (!Number.isFinite(fa) || !Number.isFinite(fb) || fb <= fa) { absMsg.textContent = t('„Bis“ muss nach „Von“ liegen'); absMsg.classList.add('warn-text'); return; }
      pick({ key: 'custom', from: isoOf(fa), to: isoOf(fb) });
    };
    for (const el of [fromIn, toIn]) el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doAbs(); } });
    refreshRange();
    const fixed = fixedRanges().filter(o => df === null || Date.parse(o.to) > df);
    const fixedBtn = o => h('button', { class: `probe-tr-p${typeof range === 'object' && range.key === o.key ? ' on' : ''}`, onclick: () => pick(o) }, o.label);
    // Zeitzone der Anzeige: Standort (Ortszeit der Probe), Browser oder UTC
    const site = siteTz();
    const zoneOpts = [['site', site ? t('Standort · {0}', zCity(site)) : t('Standort – hier Browser-Zeit'), site ? zName(site) : t('mehrere Probes – es gibt keine einzelne Ortszeit, gezeigt wird die Zeit des Browsers')],
      ['browser', t('Browser · {0}', zCity(browserTz)), zName(browserTz)], ['utc', 'UTC', t('koordinierte Weltzeit – gleich für alle, z. B. zum Abgleich mit Logs')]];
    pop.append(...[
      h('div', { class: 'probe-tr-sec' }, t('Zeitzone')),
      h('div', { class: 'probe-tr-grid zones' }, zoneOpts.map(([v, l, tip]) => h('button', { class: `probe-tr-p${tzMode() === v ? ' on' : ''}`, title: tip, onclick: () => { close(); setTzMode(v); refreshRange(); paint(); } }, l))),
      h('div', { class: 'probe-tr-sec' }, t('Die letzten …')),
      h('div', { class: 'probe-tr-grid' }, presets.map(([v, l]) => h('button', { class: `probe-tr-p${range === v ? ' on' : ''}`, onclick: () => pick(v) }, l)), allBtn),
      h('div', { class: 'probe-tr-sec' }, t('Eigene Dauer')),
      h('div', { class: 'probe-tr-row' }, rel, h('button', { class: 'btn small-btn', onclick: doRel }, t('Anzeigen'))), relMsg,
      h('div', { class: 'probe-tr-sec' }, t('Von – bis ({0})', zAbbr())),
      h('div', { class: 'probe-tr-row dt' }, fromIn, h('span', { class: 'muted' }, '–'), toIn), h('div', { class: 'probe-tr-row end' }, h('button', { class: 'btn small-btn', onclick: doAbs }, t('Anzeigen'))), absMsg,
      fixed.some(o => o.key === 'today' || /^[dw]/.test(o.key)) ? [h('div', { class: 'probe-tr-sec' }, t('Tag / Woche')),
        h('div', { class: 'probe-tr-grid days' }, fixed.filter(o => o.key === 'today' || o.key.startsWith('d')).map(fixedBtn)),
        h('div', { class: 'probe-tr-grid days' }, fixed.filter(o => o.key.startsWith('w')).map(fixedBtn))] : null,
      fixed.some(o => o.key.startsWith('m')) ? [h('div', { class: 'probe-tr-sec' }, t('Monat')), h('div', { class: 'probe-tr-grid months' }, fixed.filter(o => o.key.startsWith('m')).map(fixedBtn))] : null,
      fixed.some(o => o.key.startsWith('y')) ? [h('div', { class: 'probe-tr-sec' }, t('Jahr')), h('div', { class: 'probe-tr-grid' }, fixed.filter(o => o.key.startsWith('y')).map(fixedBtn))] : null,
      h('div', { class: 'muted small probe-tr-foot' }, [df !== null ? t('Messwerte gibt es ab {0}.', zf(df, { dateStyle: 'short', timeStyle: 'short' })) : t('Noch keine Messwerte.'),
        t('Im Diagramm mit der Maus ziehen verschiebt den Zeitraum, mit gedrückter Umschalttaste einen Bereich aufziehen zoomt hinein.')].join(' '))].flat().filter(Boolean));
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    pop.style.top = `${Math.min(window.innerHeight - pr.height - 8, r.bottom + 6)}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pr.width - 8, r.right - pr.width))}px`;
    setTimeout(() => { document.addEventListener('mousedown', off, true); document.addEventListener('keydown', off, true); }, 0);
  }
  function rangePicker() {
    const [a, b] = curSpan();
    const df = dataFromMs();
    const live = typeof range === 'number';
    const atStart = df !== null && a <= df + 60000;
    const ib = (ic, title, on, dis) => h('button', { class: 'icon-btn probe-tr-btn', title, disabled: !!dis, onclick: e => { e.stopPropagation(); on(); } }, icon(ic, '', 'xs'));
    const main = h('button', { class: `probe-tr-main${live ? '' : ' fixed'}`, title: t('Zeitraum wählen'), onclick: e => { e.stopPropagation(); rangePop(main); } },
      icon('mdi-clock-outline', '', 'xs'), h('span', {}, live ? t('letzte {0}', rangeLabel()) : rangeLabel()), h('span', { class: 'probe-tr-zone', title: zName() }, zAbbr()), icon('mdi-chevron-down', '', 'xs'));
    return h('div', { class: 'probe-tr' },
      ib('mdi-chevron-left', atStart ? t('früher gibt es keine Messwerte') : t('früher (eine Fensterbreite)'), () => shiftRange(-1), atStart),
      main,
      ib('mdi-chevron-right', live ? t('schon bis jetzt') : t('später (eine Fensterbreite)'), () => shiftRange(1), live),
      ib('mdi-magnify-minus-outline', t('herauszoomen (doppelter Zeitraum)'), zoomOut, atStart && live),
      rangeHist.length ? ib('mdi-undo', t('voriger Zeitraum'), () => setRange(rangeHist.pop(), { push: false })) : null,
      h('button', { class: `chip probe-tr-live${live ? ' on' : ''}`, title: live ? t('läuft mit der aktuellen Zeit mit') : t('gleich langer Zeitraum bis jetzt'), onclick: e => { e.stopPropagation(); if (!live) setRange((b - a) / HOUR); } }, t('Live')));
  }
  // Linie: Ø, Max oder 95 % je Abschnitt – Min bis Max steht als blasses Band dahinter
  const STAT_LABEL = () => ({ avg: t('Durchschnitt'), max: t('Höchstwert'), p95: t('95 %') });
  const statKey = s => (lineStat === 'p95' && !s.points.some(q => q.p95 !== null && q.p95 !== undefined) ? 'avg' : lineStat);
  const STAT_KINDS = new Set(['ping', 'p2p', 'tcp', 'trace', 'ntp', 'ldap', 'radius', 'smtp', 'ssh', 'dns', 'http']);
  function rangeSeg(x = null) {
    const stop = e => e.stopPropagation();
    const mode = x ? boxMode[x.id] || 'series' : 'series';
    return h('div', { class: 'probe-range', onclick: stop },
      x ? h('div', { class: 'seg' }, [['series', t('Verlauf')], ['kpi', t('Kennzahlen')]].map(([v, l]) => h('button', { class: mode === v ? 'on' : '', onclick: () => { boxMode[x.id] = v; paint(); } }, l))) : null,
      mode === 'series' && x && STAT_KINDS.has(x.kind) ? h('div', { class: 'seg', title: t('Linie je Abschnitt: Durchschnitt, Höchstwert oder 95-%-Wert – das Band dahinter reicht von Min bis Max') },
        [['avg', 'Ø'], ['max', 'Max'], ['p95', 'P95']].map(([v, l]) => h('button', { class: lineStat === v ? 'on' : '', onclick: () => { lineStat = v; try { localStorage.setItem(STAT_KEY, v); } catch { /* egal */ } paint(); } }, l))) : null,
      mode === 'series' ? (() => {
        const nx = SHAPES[(SHAPES.indexOf(lineShape) + 1) % SHAPES.length];
        return h('button', { class: `chip probe-smooth${lineShape !== 'linear' ? ' on' : ''}`, title: t('Linienform: {0} – Klick: {1}', SHAPE_INFO()[lineShape][0], SHAPE_INFO()[nx][0]),
          onclick: () => { lineShape = nx; try { localStorage.setItem(SHAPE_KEY, nx); } catch { /* egal */ } paint(); } }, icon(SHAPE_INFO()[lineShape][1], '', 'xs'));
      })() : null,
      mode === 'series' ? h('button', { class: `chip probe-smooth${gateOn ? ' on' : ''}`, title: gateOn ? t('Festgehaltene Zeitlinie öffnet sich zum Tor über den Abschnitt – Klick: aus') : t('Festgehaltene Zeitlinie ohne Tor – Klick: ein'),
        onclick: () => { gateOn = !gateOn; try { localStorage.setItem(GATE_KEY, gateOn ? '1' : '0'); } catch { /* egal */ } paint(); } }, icon('mdi-arrow-expand-horizontal', '', 'xs')) : null,
      mode === 'series' ? h('button', { class: `chip probe-smooth${axesAll ? ' on' : ''}`, title: axesAll ? t('Zeitachse unter jeder Grafik – Klick: nur oben') : t('Zeitachse nur oben – Klick: unter jeder Grafik'),
        onclick: () => { axesAll = !axesAll; try { localStorage.setItem(AXES_KEY, axesAll ? '1' : '0'); } catch { /* egal */ } paint(); } }, icon('mdi-ruler', '', 'xs')) : null,
      mode === 'series' ? h('button', { class: `chip probe-smooth${tipsAll ? ' on' : ''}`, title: tipsAll ? t('Tooltips in allen Grafiken (die anderen kompakt) – Klick: nur in der Grafik unter der Maus') : t('Tooltip nur in der Grafik unter der Maus – Klick: in allen Grafiken (die anderen kompakt)'),
        onclick: () => { tipsAll = !tipsAll; try { localStorage.setItem(TIPS_KEY, tipsAll ? '1' : '0'); } catch { /* egal */ } paint(); } }, icon('mdi-tooltip-text-outline', '', 'xs')) : null,
      mode === 'series' ? rangePicker() : null,
      mode === 'series' && typeof range === 'number' ? h('button', { class: `chip probe-fc-toggle${forecastOn ? ' on' : ''}`, title: t('Trendlinie aus den Werten im Zeitraum, in die Zukunft verlängert'), onclick: () => { forecastOn = !forecastOn; try { localStorage.setItem(FORECAST_KEY, forecastOn ? '1' : ''); } catch { /* egal */ } paint(); } }, t('Prognose')) : null);
  }
  // Baseline als Band (Normalwert bis 95 %) und gestrichelte Linie (Normalwert) hinter den Werten
  function baselineShapes(s, xs, y, t0, t1) {
    // Stufen je Stunde: der Normalwert gilt für die ganze Stunde
    const band = (s.baseline?.band || []).map(q => ({ a: Math.max(t0, Date.parse(q.t)), b: Math.min(t1, Date.parse(q.t) + 3600000), m: q.m, p: q.p })).filter(q => q.b > q.a);
    if (!band.length) return [];
    let top = ''; let bot = ''; let mid = '';
    band.forEach((q, i) => {
      top += `${i ? 'L' : 'M'}${xs(q.a).toFixed(1)},${y(q.p).toFixed(1)}L${xs(q.b).toFixed(1)},${y(q.p).toFixed(1)}`;
      mid += `${i ? 'L' : 'M'}${xs(q.a).toFixed(1)},${y(q.m).toFixed(1)}L${xs(q.b).toFixed(1)},${y(q.m).toFixed(1)}`;
    });
    band.slice().reverse().forEach(q => { bot += `L${xs(q.b).toFixed(1)},${y(q.m).toFixed(1)}L${xs(q.a).toFixed(1)},${y(q.m).toFixed(1)}`; });
    return [S('path', { d: `${top}${bot}Z`, class: 'probe-bl-band' }), S('path', { d: mid, class: 'probe-bl-line' })];
  }
  const blRow = (q, fmt) => (q && q.bl !== undefined && q.bl !== null ? { sw: 'bl', shape: 'line', label: t('Baseline (normal)'), value: fmt(q.bl), note: q.bl95 !== undefined ? `· 95 % ${fmt(q.bl95)}` : '', muted: true } : null);
  // Lineare Regression (wie im Leitstand für Kennzahlen): Steigung, Achsenabschnitt, Streuung
  function regression(pts) {
    const n = pts.length;
    if (n < 4) return null;
    const mx = pts.reduce((a, q) => a + q.x, 0) / n;
    const my = pts.reduce((a, q) => a + q.y, 0) / n;
    let sxx = 0; let sxy = 0;
    for (const q of pts) { sxx += (q.x - mx) ** 2; sxy += (q.x - mx) * (q.y - my); }
    if (!sxx) return null;
    const slope = sxy / sxx;
    const icpt = my - slope * mx;
    const sd = Math.sqrt(pts.reduce((a, q) => a + (q.y - (icpt + slope * q.x)) ** 2, 0) / Math.max(1, n - 2));
    return { slope, icpt, sd, at: xx => icpt + slope * xx };
  }
  // Zeitpunkt, an dem die Trendlinie einen Grenzwert erreicht (null = nicht in Sicht)
  function etaOf(reg, x0, limit, below, maxAhead) {
    if (!reg || limit === undefined || limit === null || !reg.slope) return null;
    if (below ? reg.slope >= 0 : reg.slope <= 0) return null;
    const xx = (limit - reg.icpt) / reg.slope;
    if (xx <= x0) return 'now';
    return xx - x0 <= maxAhead ? xx : null;
  }
  // Neuer Zeitraum (z. B. nach dem Verschieben): bis die neuen Werte da sind, bleibt die bisherige Grafik
  // gedimmt stehen statt „Lade …“ – so springt die Seite nicht
  const prevSeries = new Map();
  function reloadOf(key, box) {
    const rk = JSON.stringify(range);
    const prev = prevSeries.get(key);
    prevSeries.set(key, { box, rk });
    const old = prev?.box;
    if (!old || old === box || !old.querySelector('svg')) return null;
    const kids = [...old.children].slice(1).filter(k => !k.classList.contains('dhcp-msg'));
    // gleicher Zeitraum (Aktualisieren im Live-Betrieb): unverändert stehen lassen, nur bei neuem Zeitraum gedimmt
    return kids.length ? h('div', { class: prev.rk === rk ? 'probe-keep' : 'probe-reload' }, ...kids) : null;
  }
  function seriesBox(p, x, all = []) {
    if (x.kind === 'api' || (x.kind === 'snmp' && !(x.last?.data?.interfaces || []).length && (x.last?.data?.values || []).length)) return valuesBox(p, x);
    if (x.kind === 'snmp') return snmpBox(p, x);
    const box = h('div', { class: 'probe-series' });
    // Vergleich: Auslastung einer Leitung (SNMP-Test dieser Probe) dahinter zeigen
    const snmpTests = all.filter(y => y.kind === 'snmp' && y.last?.data?.interfaces?.length);
    const cmpOpts = [['', t('ohne Vergleich')], ...snmpTests.flatMap(y => y.last.data.interfaces.flatMap(i => {
      const n = `${y.last.data.sysname || y.name} · ${ifName(i)}${i.alias && !i.label ? ` (${i.alias})` : ''}`;
      return [[`${y.id}:${i.idx}:util`, t('{0} – Auslastung', n)], [`${y.id}:${i.idx}:bps`, t('{0} – Durchsatz', n)]];
    }))];
    const cmpSel = snmpTests.length ? selectEl(cmpOpts, compare ? `${compare.testId}:${compare.iface}:${compare.mode || 'util'}` : '') : null;
    cmpSel?.addEventListener('click', e => e.stopPropagation());
    cmpSel?.addEventListener('change', () => { const [tid, ifc, mode] = cmpSel.value.split(':'); compare = tid ? { testId: Number(tid), iface: ifc, mode: mode || 'util' } : null; paint(); });
    const hint = x.kind === 'dns' && x.last?.data?.error ? dnsHint(x.last.data) : '';
    const lhint = x.last && !x.last.ok ? layerHint(x.kind, x.last.data) : '';
    const khint = x.last && !x.last.ok ? kindHint(x.kind, x.last.data) : '';
    const err = x.last && !x.last.ok ? x.last.data?.error || t('fehlgeschlagen') : '';
    const since = err ? failSince(x) : '';
    const hintEl = err ? h('div', { class: 'dhcp-msg warn' }, [t('Letzte Messung fehlgeschlagen'), since ? ` (${since})` : '', ': ', hint ? `${err}: ${hint}` : err],
      lhint ? h('div', { class: 'small' }, lhint) : null, khint ? h('div', { class: 'small' }, khint) : null) : null;
    const blBtn = x.kind === 'api' || x.kind === 'snmp' ? null : h('button', { class: 'chip probe-fc-toggle', title: t('Normalwert je Stunde: ansehen, Schnappschuss setzen'), onclick: e => { e.stopPropagation(); baselineDialog(p, x); } }, t('Baseline …'));
    const muteBtn = !data.canTests ? null : x.mute
      ? h('button', { class: 'chip on probe-fc-toggle', title: t('Klick hebt die Stummschaltung auf'), onclick: e => { e.stopPropagation(); unmute(x.mute, x.name); } }, icon('mdi-bell-off-outline', '', 'sm'), ` ${muteText(x.mute)}`)
      : h('button', { class: 'chip probe-fc-toggle', title: t('Warnungen und Alarme dieses Tests für eine Zeit stummschalten, z. B. bei einer bekannten Störung oder Wartung'), onclick: e => { e.stopPropagation(); muteDialog([{ probe_id: p.id, test_id: x.id }], t('{0} auf {1}', x.name, p.name)); } }, icon('mdi-bell-off-outline', '', 'sm'), ` ${t('Stummschalten …')}`);
    const outBtn = x.kind === 'api' || x.kind === 'snmp' || !data.canTests ? null : h('button', { class: 'chip probe-fc-toggle', title: t('Messfehler und Ausreißer ausblenden – auch direkt im Diagramm per Rechtsklick'), onclick: e => { e.stopPropagation(); outlierDialog(p, x); } }, t('Ausreißer …'));
    put(box, h('div', { class: 'probe-series-head' }, h('span', { class: 'section-title' }, x.name), h('span', { class: 'tb-space' }),
      cmpSel ? h('label', { class: 'probe-cmp small muted' }, t('Vergleichen mit'), cmpSel) : null, blBtn, outBtn, muteBtn, rangeSeg(x)),
      hintEl, reloadOf(`${p.id}:${x.id}`, box) || h('div', { class: 'muted small' }, t('Lade …')));
    const cmpOk = compare && snmpTests.some(y => y.id === compare.testId);
    const overlayP = cmpOk ? api('GET', `${API}/probes/${p.id}/series/${compare.testId}?${rq()}&iface=${encodeURIComponent(compare.iface)}`).catch(() => null) : Promise.resolve(null);
    // ohne Vergleich gleich zeichnen (aus dem Zwischenspeicher ohne „Lade …“ dazwischen)
    // (der Kasten hängt beim Zeichnen aus dem Zwischenspeicher noch nicht auf der Seite – darum hier nicht prüfen)
    const withOv = f => (cmpOk ? overlayP.then(ov => { if (box.isConnected) f(ov); }) : f(null));
    loadInto(box, `${API}/probes/${p.id}/series/${x.id}?${rq()}`, s => withOv(ov => {
      s._ex = excluder(p, x, s);
      const overlay = ov ? { points: ov.points, bucketMs: ov.bucketMs, mode: compare.mode || 'util', label: compare.mode === 'bps' ? t('Durchsatz {0}', ifName(ov.iface)) : t('Auslastung {0}', ifName(ov.iface)) } : null;
      // Kennzahlen aus allen einzelnen Messungen im Zeitraum (vom Server), nicht aus den gemittelten Abschnitten
      const st = s.stats || null;
      const n = st ? st.n : s.points.reduce((a, q) => a + q.n, 0);
      const okRate = st ? (st.ok === null ? null : st.ok * 100) : s.points.length ? s.points.reduce((a, q) => a + (q.ok ?? 0) * q.n, 0) / Math.max(1, n) * 100 : null;
      const vals = s.points.map(q => q.avg).filter(v => v !== null);
      const avg = st ? st.avg : vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      const pkt = x.kind === 'ping' || x.kind === 'smoke' || x.kind === 'p2p';
      const best = st ? st.pmin ?? st.min : vals.length ? Math.min(...s.points.map(q => q.pmin ?? q.min ?? q.avg).filter(v => v !== null && v !== undefined)) : null;
      const worst = st ? st.pmax ?? st.max : vals.length ? Math.max(...s.points.map(q => q.pmax ?? q.max ?? q.avg).filter(v => v !== null && v !== undefined)) : null;
      const srcNote = st?.src === 'hourly' ? t('aus Stundenwerten') : st?.src === 'daily' ? t('aus Tageswerten') : t('aus {0} Messungen', n);
      const kids = [];
      if (x.kind === 'speed') {
        const avgOf = k => { const l = s.points.map(q => q[k]).filter(v => v !== null && v !== undefined); return l.length ? l.reduce((a, b) => a + b, 0) / l.length : null; };
        kids.push(h('div', { class: 'dhcp-kpis probe-series-kpis' },
          kpi(t('Download'), mbpsText(avgOf('avg')), t('Durchschnitt im Zeitraum')),
          kpi(t('Upload'), mbpsText(avgOf('a1')), t('Durchschnitt im Zeitraum')),
          kpi(t('Latenz ohne Last'), msText(avgOf('a2')), t('Durchschnitt im Zeitraum')),
          kpi(t('Erfolgreich'), pctText(okRate), t('{0} Messungen', n), null, okRate !== null && okRate < 99 ? ' warn' : '')),
        // Linien mit Punkten an jeder Messung (Download und Upload über der Achse)
        seriesChart(s, { lines: [{ key: 'avg', cls: 'io-in', label: t('Download') }, { key: 'a1', cls: 'io-out', label: t('Upload') }], fmt: v => bpsText(v * 1e6), ...thOpts(x), overlay, forecast: true, dots: true, title: t('Download und Upload') }));
      } else {
        const unit = x.kind === 'tcp' ? t('TCP-Verbindungsaufbau') : x.kind === 'trace' ? t('Antwortzeit letzter Hop') : x.kind === 'http' || x.kind === 'ldap' || x.kind === 'smtp' ? t('Gesamtzeit') : x.kind === 'dhcp' ? t('bis zum Angebot') : x.kind === 'ssh' ? (x.params?.command ? t('Anmeldung und Befehl') : t('bis zur Eingabeaufforderung')) : ['dns', 'ntp', 'radius'].includes(x.kind) ? t('Antwortzeit') : t('Laufzeit (RTT)');
        if (x.kind === 'ntp') for (const q of s.points) q.off = q.a1 === null || q.a1 === undefined ? null : Math.abs(q.a1);
        kids.push(h('div', { class: 'dhcp-kpis probe-series-kpis' },
          kpi(t('Erfolgreich'), pctText(okRate), t('{0} Messungen', n), null, okRate !== null && okRate < 99 ? ' warn' : ''),
          kpi(t('Durchschnitt'), msText(avg), `${unit} · ${srcNote}`),
          kpi(t('95 %'), msText(st?.p95 ?? null), st?.src === 'hourly' || st?.src === 'daily' ? t('nur aus Einzelwerten') : t('95 % der Messungen waren schneller')),
          kpi(t('Bester Wert'), msText(best), pkt ? t('schnellstes Paket') : t('schnellste Messung')),
          kpi(t('Schlechtester Wert'), msText(worst), pkt ? t('langsamstes Paket') : t('langsamste Messung'))),
        ...(hasLayers(s) ? [hasPhases(s) && phaseMode ? phaseChart(s, x) : layerChart(s, x, overlay), layerStrip(s, x)]
          : x.kind === 'dhcp' ? [(() => { const o = thOpts(x); return ioChart(s, { up: { key: 'avg', cls: 'io-l7', label: t('Zeit bis zum Angebot') }, fmt: msText, bars: true, intervalMs: (x.interval || 0) * 1000, upTh: { warn: o.warnLine ? o.warn : undefined, crit: o.critLine ? o.crit : undefined } }); })()]
            : [lineChart(s, x, overlay), x.kind === 'trace' ? traceChart(s, x, hopShades(s)) : null]),
        x.kind === 'ntp' ? barChart(s, 'off', t('Zeitabweichung (Betrag)'), v => msText(v)) : null,
        x.kind === 'dhcp' ? dhcpOffers(s.last?.data) : null,
        x.kind === 'ping' || x.kind === 'smoke' || x.kind === 'p2p' ? barChart(s, 'a1', t('Paketverlust je Abschnitt'), v => pctText(v), 'bad', x) : null,
        x.kind === 'tcp' ? barChart(s, 'a1', t('Fehlgeschlagene Verbindungen je Abschnitt'), v => pctText(v), 'bad', x) : null,
        x.kind === 'http' ? barChart(s, 'a1', t('Zeit bis zum ersten Byte'), v => msText(v), '', x) : null);
      }
      if (x.kind === 'trace' && s.last?.data?.hops) {
        const sh = hopShades(s);
        // Maus auf einer Zeile/IP hebt denselben Hop im Diagramm hervor
        const hopFocus = i => kids.find(k => k?.focusHop)?.focusHop(i);
        // ASN und Anbieter je Hop (vom Leitstand nachgeschlagen, eine Woche gemerkt) – Zellen füllen sich nach dem Laden
        const asnCells = new Map();
        const asnCell = ip => { const c = [h('td', { class: 'mono small muted' }, ip && ip !== '*' ? '…' : ''), h('td', { class: 'small muted' }, '')]; if (ip && ip !== '*') (asnCells.get(ip) || asnCells.set(ip, []).get(ip)).push(c); return c; };
        kids.push(h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-hops' },
          h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '#'), h('th', {}, t('Adresse')), h('th', {}, 'ASN'), h('th', {}, t('Anbieter / Netz')), h('th', { class: 'num' }, t('Verlust')), h('th', { class: 'num' }, t('Ø')), h('th', { class: 'num' }, t('Bester')), h('th', { class: 'num' }, t('Schlechtester')))),
          h('tbody', {}, s.last.data.hops.map((hp, hi) => h('tr', { 'data-hop': (hp.hop || hi + 1) - 1, onmouseenter: () => hopFocus((hp.hop || hi + 1) - 1), onmouseleave: () => hopFocus(null) }, h('td', { class: 'num mono' }, String(hp.hop ?? '')), h('td', { class: 'mono' }, hopSw(sh, (hp.hop || 1) - 1, hp.ip), hp.ip || '*'),
            ...asnCell(hp.ip),
            h('td', { class: `num mono${hp.loss > 0 ? ' warn-text' : ''}` }, pctText(hp.loss)), h('td', { class: 'num mono' }, msText(hp.avg)), h('td', { class: 'num mono' }, msText(hp.best)), h('td', { class: 'num mono' }, msText(hp.worst))))))));
        const pathSpans = new Map(); // IP → Spans bei den Wegwechseln (Tooltip mit ASN)
        const KINDS_TXT = { private: t('privates Netz'), cgnat: t('CGNAT (Netz des Anbieters)'), local: t('lokal'), reserved: t('reserviert (Dokumentation/Test)'), unknown: t('nicht gefunden') };
        const asnIps = [...new Set([...s.last.data.hops.map(hp => hp.ip), ...(s.paths || []).flatMap(pa => pa.hops)].filter(ip => ip && ip !== '*'))];
        if (asnIps.length) api('GET', `${API}/probe-asn?ips=${encodeURIComponent(asnIps.slice(0, 64).join(','))}`).then(r => {
          for (const [ip, cells] of asnCells) {
            const a = r.ips?.[ip] || {};
            for (const [ca, cn] of cells) {
              ca.textContent = a.asn ? `AS${a.asn}` : '–';
              ca.classList.toggle('muted', !a.asn);
              // aus dem Netzplan: Hostname und Netz (bei internen Adressen statt „privates Netz“), dazu der Anbieter
              const ip2 = a.ipam;
              const own = ip2 ? [ip2.host, ip2.net_name ? `${ip2.net_name} (${ip2.net})` : ip2.net].filter(Boolean).join(' · ') : '';
              const prov = a.asn ? [a.name, a.cc].filter(Boolean).join(' · ') : '';
              cn.replaceChildren(...(own ? [h('span', { class: 'probe-hop-own' }, own), prov ? h('span', { class: 'muted' }, ` · ${prov}`) : null] : [prov || KINDS_TXT[a.kind] || '–']).filter(Boolean));
              cn.classList.toggle('muted', !own && !a.asn);
              cn.title = [ip2 ? t('aus dem Netzplan ({0})', ip2.space) : '', a.prefix ? t('Netz laut Anbieter: {0}', a.prefix) : ''].filter(Boolean).join(' · ');
            }
          }
          for (const [ip, spans] of pathSpans) { const a = r.ips?.[ip] || {}; for (const sp of spans) sp.title = [sp.title, a.ipam ? [a.ipam.host, a.ipam.net_name || a.ipam.net].filter(Boolean).join(' · ') : '', a.asn ? `AS${a.asn} ${a.name || ''}`.trim() : a.ipam ? '' : KINDS_TXT[a.kind] || ''].filter(Boolean).join(' · '); }
        }).catch(() => { for (const cells of asnCells.values()) for (const [ca] of cells) ca.textContent = '–'; });
        if ((s.paths || []).length > 1) {
          kids.push(h('div', { class: 'dns-rank' }, h('div', { class: 'dns-rank-head' }, icon('mdi-source-branch', '', 'sm'), h('span', { class: 'dns-rank-title' }, t('Wegwechsel')), h('span', { class: 'muted small' }, t('{0} verschiedene Wege im Zeitraum', s.paths.length))),
            // je Hop: gleich wie beim Weg davor leicht grün, ab der ersten Änderung abgesetzt
            h('div', { class: 'dns-rank-list' }, s.paths.map((pa, i) => {
              const before = s.paths[i - 1]?.hops || null;
              const first = before ? pa.hops.findIndex((ip, j) => ip !== before[j]) : -1;
              return h('div', { class: 'probe-path-row small' }, h('span', { class: 'muted nowrap' }, zf(pa.at, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })),
                h('span', { class: 'mono probe-path' }, pa.hops.flatMap((ip, j) => [j ? h('span', { class: 'muted' }, ' › ') : null,
                  ((el) => { (pathSpans.get(ip) || pathSpans.set(ip, []).get(ip)).push(el); return el; })(h('span', { 'data-hop': j, onmouseenter: () => hopFocus(j), onmouseleave: () => hopFocus(null), class: !before || ip === before[j] ? '' : 'path-new', title: !before ? '' : ip === before[j] ? t('wie beim Weg davor') : j === first ? t('hier weicht der Weg ab') : t('anders als beim Weg davor') }, hopSw(sh, j, ip), ip))]),
                  before && before.length > pa.hops.length ? h('span', { class: 'path-new', title: t('Weg ist kürzer als davor') }, t(' (−{0} Hops)', before.length - pa.hops.length)) : null));
            }).reverse())));
        }
      }
      put(box, box.firstChild, hintEl, blNote(s.baseline, x), ...kids);
    }), err => put(box, box.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }
  // Zeile unter dem Kopf: welche Baseline gilt, wie weit weicht der letzte Wert ab
  function blNote(b, x) {
    if (!b) return null;
    if (b.missing) return h('div', { class: 'dhcp-msg' }, b.kind === 'rolling' ? t('Baseline: noch zu wenige Messwerte ({0})', b.error || '') : t('Baseline: noch kein Schnappschuss gesetzt – unter „Baseline …“ setzen'));
    const be = x.baseline;
    const kind = b.kind === 'rolling' ? t('mitlaufend, letzte 14 Tage') : b.kind === '7d' ? t('Schnappschuss 7 Tage') : b.kind === 'day' ? t('Schnappschuss 1 Tag') : t('Schnappschuss');
    const src = b.src && data.probes.find(q => q.id === b.src);
    const dev = be ? (be.method === 'pct' ? `${be.dev >= 0 ? '+' : ''}${Math.round(be.dev)} %` : `${be.dev >= 0 ? '+' : ''}${fmt(be.dev, 1)} × ${t('Streuung')}`) : '';
    return h('div', { class: `muted small probe-bl-note${be && be.level !== 'ok' ? ' warn-text' : ''}` }, h('span', { class: 'ct-sw line probe-sw bl' }), ' ',
      [t('Baseline: {0}', kind), src ? t('von {0}', src.name) : '', t('{0} Werte', b.n), be ? t('letzter Wert {0} gegenüber normal {1}', dev, msText(be.m)) : ''].filter(Boolean).join(' · '));
  }
  // Baseline einer Probe für einen Test: Profil je Stunde ansehen, Schnappschuss setzen oder löschen
  function baselineDialog(p, x) {
    const body = h('div', { class: 'dns-form' }, h('div', { class: 'muted' }, t('Lade …')));
    const m = openModal({ title: t('Baseline – {0} auf {1}', x.name, p.name), body, wide: true });
    const range = selectEl([['day', t('die letzten 24 Stunden')], ['7d', t('die letzten 7 Tage')], ['custom', t('eigener Zeitraum')]], 'day');
    const from = input('', { type: 'datetime-local' });
    const to = input('', { type: 'datetime-local' });
    const wd = h('input', { type: 'checkbox' });
    const profChart = (prof, all) => {
      if (!prof) return null;
      const n = prof.length;
      const W = 720; const H = 120; const pad = { l: 56, r: 8, t: 8, b: 20 };
      const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
      const top = Math.max(0.01, ...prof.filter(Boolean).map(q => q.p)) * 1.1;
      const y = v => pad.t + ih - (v / top) * ih;
      const bw = iw / n;
      const kids = [S('line', { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: 'grid base' }), S('text', { x: pad.l - 6, y: y(top / 1.1) + 4, class: 'lbl', 'text-anchor': 'end' }, msText(top / 1.1))];
      prof.forEach((q, i) => {
        const x0 = pad.l + i * bw;
        if (n === 24 || i % 24 === 0) kids.push(S('text', { x: x0 + bw / 2, y: H - 6, class: 'lbl', 'text-anchor': 'middle' }, n === 24 ? (i % 3 === 0 ? String(i) : '') : [t('Mo'), t('Di'), t('Mi'), t('Do'), t('Fr'), t('Sa'), t('So')][i / 24]));
        if (!q) return;
        kids.push(S('rect', { x: x0 + 1, width: Math.max(1, bw - 2), y: y(q.p), height: Math.max(0.5, y(q.m) - y(q.p)), class: 'probe-bl-bar' }), S('rect', { x: x0 + 1, width: Math.max(1, bw - 2), y: y(q.m) - 1, height: 2, class: 'probe-bl-med' }));
      });
      const svg = S('svg', { class: 'dhcp-days-svg', width: '100%', height: H, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' }, ...kids);
      return h('div', {}, h('div', { class: 'muted small' }, t('Normalwert (Strich) und 95 % (Balken) je Stunde{0}', all ? ` · ${t('gesamt: normal {0}, 95 % {1}, Streuung {2}', msText(all.m), msText(all.p), msText(all.s))}` : '')), h('div', { class: 'dhcp-days-box' }, svg));
    };
    const paint = info => {
      const c = info.config;
      const a = info.active;
      const sn = info.snapshot;
      const when = v => zf(v, { dateStyle: 'short', timeStyle: 'short' });
      const srcName = id => data.probes.find(q => q.id === id)?.name || '?';
      const paintRange = () => { from.disabled = to.disabled = range.value !== 'custom'; wd.disabled = range.value === 'day'; };
      range.onchange = paintRange; paintRange();
      put(body,
        h('div', { class: 'dhcp-msg' }, !c?.on ? t('Für diesen Test ist die Prüfung gegen die Baseline aus – einschalten im Test-Dialog unter „Baseline“ (oder im Grenzwert-Profil). Einen Schnappschuss kannst du trotzdem schon setzen.')
          : [t('Geprüft wird gegen: {0}', c.period === 'snapshot' ? t('festen Schnappschuss') : t('mitlaufende Baseline (letzte 14 Tage)')), c.source !== 'self' ? t('der Referenz-Probe {0}', srcName(Number(c.source))) : t('dieser Probe'),
            c.method === 'pct' ? t('Abweichung in Prozent: Warnung ab {0} %, Fehler ab {1} %', c.warn ?? info.defaults.pct.warn, c.crit ?? info.defaults.pct.crit) : t('Abweichung als Vielfaches der Streuung: Warnung ab {0} ×, Fehler ab {1} ×', c.warn ?? info.defaults.sigma.warn, c.crit ?? info.defaults.sigma.crit)].join(' · ')),
        a && !a.missing ? [h('div', { class: 'section-title' }, t('Gilt gerade')), h('div', { class: 'small' }, [a.kind === 'rolling' ? t('mitlaufend') : t('Schnappschuss'), `${when(a.from)} – ${when(a.to)}`, t('{0} Werte', a.n), a.weekdays ? t('Wochentage getrennt') : t('je Stunde'), a.hourly ? t('aus Stundenwerten (grob)') : ''].filter(Boolean).join(' · ')), profChart(a.profile, a.all)]
          : a?.missing ? h('div', { class: 'dhcp-msg warn' }, a.kind === 'rolling' ? t('Mitlaufende Baseline noch nicht möglich: {0}', a.error) : t('Noch kein Schnappschuss – unten setzen.')) : null,
        h('div', { class: 'section-title' }, t('Schnappschuss dieser Probe')),
        sn ? h('div', { class: 'small' }, [`${when(sn.from)} – ${when(sn.to)}`, t('{0} Werte', sn.n), sn.weekdays ? t('Wochentage getrennt') : t('je Stunde'), t('gesetzt {0}', ago(sn.created_at))].join(' · ')) : h('div', { class: 'muted small' }, t('noch keiner')),
        sn && (!a || a.kind === 'rolling') ? profChart(sn.profile, sn.all) : null,
        h('div', { class: 'ipam-three dns-three' }, field(t('Zeitraum'), range), field(t('von'), from), field(t('bis'), to)),
        h('label', { class: 'check-row' }, wd, h('span', {}, t('Wochentage getrennt'), h('div', { class: 'muted small' }, t('nur ab 7 Tagen sinnvoll: Montag 9 Uhr gegen Montag 9 Uhr')))),
        h('div', { class: 'muted small' }, t('Nimm einen Zeitraum, in dem alles normal lief. Einzelwerte gibt es {0} Tage lang – ältere Zeiträume gehen nicht. Fehlgeschlagene Messungen zählen nicht mit. Zeitzone: {1}.', info.raw_days, info.tz)),
        h('div', { class: 'probe-pick-bar' },
          h('button', { class: 'btn small-btn', onclick: () => run(() => api('POST', `${API}/probes/${p.id}/baseline/${x.id}`, { range: range.value, weekdays: wd.checked, from: from.value ? new Date(from.value).toISOString() : '', to: to.value ? new Date(to.value).toISOString() : '' }), t('Baseline gesetzt'), r => paint(r)) }, sn ? t('Schnappschuss neu setzen') : t('Schnappschuss setzen')),
          sn ? h('button', { class: 'btn small-btn danger', onclick: () => run(() => api('DELETE', `${API}/probes/${p.id}/baseline/${x.id}`), t('Gelöscht'), () => load()) }, t('Schnappschuss löschen')) : null));
    };
    const load = () => api('GET', `${API}/probes/${p.id}/baseline/${x.id}`).then(paint).catch(err => put(body, h('div', { class: 'kv-error' }, err.message)));
    load();
    return m;
  }

  // Alarmzustand eines Tests: bestätigter Alarm (seit, Spitze) oder Verletzung, die noch unter der Alarm-Dauer liegt
  function alertLine(x) {
    const a = x.alert;
    if (!a) return null;
    const since = v => durText(Math.max(0, (Date.now() - Date.parse(v)) / 1000));
    if (a.alert) return h('div', { class: `dhcp-msg ${a.alert.level === 'bad' ? 'err' : 'warn'}` }, t('Alarm ({0}) seit {1}', LEVEL()[a.alert.level], since(a.alert.started_at)), a.alert.message ? ` – ${a.alert.message}` : '',
      a.pending === 'ok' ? h('span', { class: 'muted' }, ` · ${t('wieder in Ordnung seit {0} – Entwarnung nach {1}', since(a.pending_since), durText(x.effective?.clear_s ?? 0))}`) : null);
    if (a.pending && a.pending !== 'ok') return h('div', { class: 'dhcp-msg' }, t('Grenzwert verletzt seit {0} – Alarm, wenn es {1} anhält', since(a.pending_since), durText(x.effective?.breach_s ?? 0)));
    return null;
  }

  // Kennzahlen: Stunden-/Tages-/Wochenwert (Max, Ø, Min) mit Grenzwerten, Überschreitungen und Prognose
  const kpiState = {}; // Test → { period, stat, value }
  function kpiBox(p, x) {
    const st = kpiState[x.id] || (kpiState[x.id] = { period: 'day', stat: 'max', value: (x.kind === 'api' || (x.value_cfg || []).length) ? 0 : null });
    const box = h('div', { class: 'probe-series' });
    const seg = (opts, key) => h('div', { class: 'seg' }, opts.map(([v, l]) => h('button', { class: st[key] === v ? 'on' : '', onclick: e => { e.stopPropagation(); st[key] = v; paint(); } }, l)));
    const valSel = (x.value_cfg || []).length ? selectEl([...(x.kind === 'snmp' ? [['', t('Hauptwert (Auslastung)')]] : []), ...x.value_cfg.map((c, i) => [String(i), c.label])], st.value === null ? '' : String(st.value)) : null;
    valSel?.addEventListener('click', e => e.stopPropagation());
    valSel?.addEventListener('change', () => { st.value = valSel.value === '' ? null : Number(valSel.value); paint(); });
    const head = h('div', { class: 'probe-series-head' }, h('span', { class: 'section-title' }, x.name), h('span', { class: 'tb-space' }), valSel,
      seg([['hour', t('Stunde')], ['day', t('Tag')], ['week', t('Woche')]], 'period'), seg([['max', 'Max'], ['avg', 'Ø'], ['min', 'Min']], 'stat'), rangeSeg(x));
    put(box, head, h('div', { class: 'muted small' }, t('Lade …')));
    const url = `${API}/probes/${p.id}/kpi/${x.id}?period=${st.period}&stat=${st.stat}&tz=${-Math.round(zOff(Date.now()) / 60000)}${st.value !== null ? `&value=${st.value}` : ''}`;
    const fmtV = v => (st.value !== null ? valText(v, x.value_cfg?.[st.value]?.unit) : x.kind === 'snmp' ? pctText(v) : x.kind === 'speed' ? mbpsText(v) : msText(v));
    loadInto(box, url, k => {
      const pl = { hour: t('Stunde'), day: t('Tag'), week: t('Woche') }[k.period];
      const statL = { max: t('Maximum'), avg: t('Durchschnitt'), min: t('Minimum') }[k.stat];
      const fc = k.forecast;
      const etaT = v => (v === 'now' ? t('schon erreicht') : v ? zf(v, { day: '2-digit', month: '2-digit', year: 'numeric' }) : t('nicht in Sicht'));
      const kids = [
        h('div', { class: 'dhcp-kpis probe-series-kpis' },
          kpi(t('{0} je {1}', statL, pl), fmtV(k.summary.max), t('höchster Wert in {0} Perioden', k.summary.periods)),
          kpi(t('Durchschnitt'), fmtV(k.summary.avg), t('über alle Perioden')),
          kpi(t('Über Grenzwert'), t('{0} / {1}', k.summary.warn + k.summary.bad, k.summary.periods), t('{0} Warnung · {1} Fehler', k.summary.warn, k.summary.bad), null, k.summary.bad ? ' warn' : k.summary.warn ? ' pend' : ''),
          kpi(t('Prognose'), fc ? `${fc.slope >= 0 ? '+' : ''}${fmtV(fc.slope)}` : '–', fc ? t('je {0} · Warnung {1} · Fehler {2}', pl, etaT(fc.warn_at), etaT(fc.crit_at)) : t('zu wenig Perioden'), null, fc?.crit_at ? ' warn' : fc?.warn_at ? ' pend' : '')),
        k.summary.periods < KPI_ENOUGH[k.period] ? h('div', { class: 'dhcp-msg' }, t('Erst {0} von mindestens {1} Perioden – die Kennzahlen werden mit der Zeit aussagekräftig. Für den Anfang „Stunde“ wählen; „Tag“ lohnt sich nach etwa einer Woche, „Woche“ nach etwa einem Monat.', k.summary.periods, KPI_ENOUGH[k.period])) : null,
        kpiChart(k, fmtV),
        k.buckets.length ? h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Werte je {0}', pl)),
          h('div', { class: 'ipam-table-wrap pv-walk' }, h('table', { class: 'ipam-table' },
            h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, pl), h('th', { class: 'num' }, statL), h('th', { class: 'num' }, t('Messungen')))),
            h('tbody', {}, k.buckets.slice().reverse().map(b => h('tr', {}, h('td', { class: 'pick' }, lvDot(b.level)), h('td', { class: 'nowrap' }, periodLabel(b.t, k.period)),
              h('td', { class: 'num mono' }, fmtV(b.v)), h('td', { class: 'num muted' }, String(b.n)))))))) : null,
        h('div', { class: 'muted small' }, t('Je Periode ein Balken mit dem höchsten, mittleren oder niedrigsten Wert – Farbe nach Grenzwert. Gut für den Langzeitvergleich (wird es Woche für Woche schlechter?), für Berichte und um zu sehen, wann ein Grenzwert erreicht würde. Aus den Stundenwerten (bis 400 Tage); Prognose: Trend über alle Perioden, gestrichelt die nächsten Perioden mit Schwankungsband.'))];
      put(box, head, ...kids);
    }, err => put(box, head, h('div', { class: 'kv-error' }, err.message)));
    return box;
  }
  const KPI_MIN_SHOW = { hour: 24, day: 14, week: 12 };
  // ab so vielen Perioden sind Kennzahlen und Trend aussagekräftig
  const KPI_ENOUGH = { hour: 24, day: 7, week: 4 };
  const periodLabel = (iso, period) => {
    if (period === 'hour') return `${zf(iso, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} ${zAbbr(iso)}`;
    if (period === 'day') return zf(iso, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
    return t('Woche ab {0}', zf(iso, { day: '2-digit', month: '2-digit', year: 'numeric' }));
  };
  // Balken je Periode (Farbe = Stufe), Grenzwerte als Linien, Prognose gestrichelt mit Band
  function kpiChart(k, fmtV) {
    if (!k.buckets.length) return h('div', { class: 'muted' }, t('Noch keine Stundenwerte – sie entstehen mit den Messungen.'));
    const box = h('div', { class: 'dhcp-days-box probe-chart kpi' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, box, tip);
    const H = (180) + TOP_LBL;
    box.style.height = `${H}px`; // Rahmen so hoch wie die Grafik (mit Tagesbeschriftung oben)
    const pad = { l: 64, r: 14, t: 10 + TOP_LBL, b: 26 };
    const len = k.period === 'hour' ? 3600000 : k.period === 'day' ? 86400000 : 7 * 86400000;
    const fcp = k.forecast?.points || [];
    // mindestens 24 Stunden / 14 Tage / 12 Wochen zeigen – sonst füllt eine einzige Periode die ganze Breite
    const minP = KPI_MIN_SHOW[k.period] || 14;
    const lastT = Date.parse(k.buckets[k.buckets.length - 1].t) + len;
    const t0 = Math.min(Date.parse(k.buckets[0].t), lastT - minP * len);
    const t1 = Math.max(lastT, ...fcp.map(q => Date.parse(q.t) + len));
    const th = k.thresholds || {};
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const dataTop = Math.max(1e-6, ...k.buckets.map(b => b.v ?? 0), ...fcp.map(q => q.hi));
      const near = x => (x !== undefined && x !== null && x <= dataTop * 2.5 ? x : 0);
      const top = Math.max(dataTop, near(th.warn), near(th.crit)) * 1.12;
      const y = v => pad.t + ih - (Math.min(top, Math.max(0, v)) / top) * ih;
      const kids = [];
      for (let i = 0; i <= 4; i++) { const v = (top / 4) * i; kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid' }), S('text', { x: pad.l - 6, y: y(v) + 4, class: 'lbl', 'text-anchor': 'end' }, fmtV(v))); }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      const bw = Math.max(1.5, xs(t0 + len) - xs(t0) - 2);
      for (const b of k.buckets) { if (b.v === null) continue; const x0 = xs(Date.parse(b.t)) + 1; kids.push(S('rect', { x: x0, width: bw, y: y(b.v), height: Math.max(1, y(0) - y(b.v)), class: `b kpi-${b.level}` })); }
      if (fcp.length) {
        let d = ''; let band = '';
        fcp.forEach((q, i) => { d += `${i ? 'L' : 'M'}${(xs(Date.parse(q.t)) + bw / 2).toFixed(1)},${y(q.v).toFixed(1)}`; });
        band = fcp.map((q, i) => `${i ? 'L' : 'M'}${(xs(Date.parse(q.t)) + bw / 2).toFixed(1)},${y(q.hi).toFixed(1)}`).join('') + fcp.slice().reverse().map(q => `L${(xs(Date.parse(q.t)) + bw / 2).toFixed(1)},${y(q.lo).toFixed(1)}`).join('') + 'Z';
        kids.push(S('rect', { x: xs(Date.parse(fcp[0].t)), y: pad.t, width: xs(t1) - xs(Date.parse(fcp[0].t)), height: ih, class: 'probe-future' }));
        kids.push(S('path', { d: band, class: 'probe-fc-band' }), S('path', { d, class: 'probe-fc-line' }));
      }
      if (th.warn !== undefined && th.warn !== null && th.warn <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(th.warn), y2: y(th.warn), class: 'warn-line' }));
      if (th.crit !== undefined && th.crit !== null && th.crit <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(th.crit), y2: y(th.crit), class: 'warn-line crit' }));
      kids.unshift(S('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' }));
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, describe: tt => {
        const f = fcp.find(q => tt >= Date.parse(q.t) && tt < Date.parse(q.t) + len);
        if (f) return { at: Date.parse(f.t) + len / 2, span: [Date.parse(f.t), Date.parse(f.t) + len], title: periodLabel(f.t, k.period), sub: t('Prognose'), rows: [{ sw: 'fc', shape: 'line', label: t('erwartet'), value: fmtV(f.v), note: `(${fmtV(f.lo)}–${fmtV(f.hi)})` }] };
        const b = k.buckets.find(q => tt >= Date.parse(q.t) && tt < Date.parse(q.t) + len);
        return b ? { at: Date.parse(b.t) + len / 2, span: [Date.parse(b.t), Date.parse(b.t) + len], title: periodLabel(b.t, k.period), rows: [{ sw: 'bar', label: t('Wert'), value: fmtV(b.v) }], foot: t('{0} Messungen', b.n) } : '';
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }

  // Werte (API, eigene SNMP-Werte): Tabelle mit Stufe, Klick zeigt den Verlauf des Werts
  let openValue = {};
  let snmpShow = {}; // SNMP mit Interfaces und eigenen Werten: 'value' = Verlauf eines Werts statt eines Interfaces
  function valuesTable(p, x, holder, redraw = paint) {
    const d = x.last?.data || {};
    const vals = d.values || [];
    const cfg = x.value_cfg || [];
    const sel = Math.min(openValue[x.id] ?? vals.findIndex(v => v.value !== null && v.value !== undefined), vals.length - 1);
    const thText = c => {
      if (!c) return '';
      if (c.kind === 'text') return c.ok ? t('in Ordnung bei: {0}', c.ok) : '';
      const op = c.dir === 'below' ? '≤' : '≥';
      return [c.warn !== undefined && c.warn !== null ? `${t('Warnung')} ${op} ${valText(c.warn, c.unit)}` : '', c.crit !== undefined && c.crit !== null ? `${t('Fehler')} ${op} ${valText(c.crit, c.unit)}` : ''].filter(Boolean).join(' · ');
    };
    const table = h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-vals' },
      h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, t('Wert')), h('th', { class: 'num' }, t('Aktuell')), h('th', {}, t('Grenzwerte')))),
      h('tbody', {}, vals.map((v, i) => h('tr', { class: `row${i === sel && holder ? ' picked' : ''}`, onclick: e => { e.stopPropagation(); openValue[x.id] = i; snmpShow[x.id] = 'value'; redraw(); } },
        h('td', { class: 'pick' }, lvDot(x.value_levels?.[i] || 'none')),
        h('td', {}, v.label),
        h('td', { class: `num mono${v.error && !v.first ? ' warn-text' : ''}` }, v.error ? (v.first ? t('erste Abfrage') : v.error) : v.text !== undefined ? v.text : v.first ? t('erste Abfrage') : valText(v.value, v.unit)),
        h('td', { class: 'small muted' }, thText(cfg[i])))))));
    if (sel >= 0 && holder) {
      loadInto(holder, `${API}/probes/${p.id}/series/${x.id}?${rq()}&value=${sel}`, s => {
        const unit = s.value?.unit || '';
        const isText = s.value?.kind === 'text';
        holder.style.minHeight = '';
        put(holder, isText ? barChart({ ...s, points: s.points.map(q => ({ ...q, a1: (1 - (q.ok ?? 1)) * 100 })) }, 'a1', t('{0} – Abweichungen je Abschnitt', s.value?.label || ''), v => pctText(v), 'bad')
          : seriesChart(s, { lines: [{ key: 'avg', cls: '', label: s.value?.label || t('Wert') }], band: true, fmt: v => valText(v, unit), warn: s.value?.warn, crit: s.value?.crit, below: s.value?.dir === 'below', title: s.value?.label, forecast: true }),
        s.limited ? h('div', { class: 'muted small' }, t('Je Wert gibt es einen Verlauf nur für die Aufbewahrung der Einzelwerte ({0} Tage).', Math.round(s.hours / 24))) : null);
      }, err => { holder.style.minHeight = ''; put(holder, h('div', { class: 'kv-error' }, err.message)); });
    }
    return table;
  }
  function valuesBox(p, x, keepH = 0) {
    const box = h('div', { class: 'probe-series' });
    const d = x.last?.data || {};
    const head = h('div', { class: 'probe-series-head' }, h('span', { class: 'section-title' }, x.name), h('span', { class: 'tb-space' }), rangeSeg(x));
    if (!(d.values || []).length) { put(box, head, h('div', { class: d.error ? 'kv-error' : 'muted' }, d.error || t('Noch keine Werte – die erste Abfrage kommt gleich.'))); return box; }
    const holder = h('div', { style: keepH ? { minHeight: `${keepH}px` } : {} }, h('div', { class: 'muted small' }, t('Lade …')));
    const redraw = () => swapBox(box, valuesBox(p, x, holder.offsetHeight));
    put(box, head,
      d.error ? h('div', { class: 'kv-error' }, d.error) : null,
      h('div', { class: 'muted small' }, x.kind === 'api' ? [d.status ? `HTTP ${d.status}` : '', d.ms !== undefined ? t('Antwort in {0}', msText(d.ms)) : '', d.format ? d.format.toUpperCase() : '', d.ip ? t('an {0}', d.ip) : ''].filter(Boolean).join(' · ') : [d.sysname, d.host].filter(Boolean).join(' · ')),
      valuesTable(p, x, holder, redraw), holder);
    return box;
  }

  // SNMP: Gerät, Interfaces mit aktuellem Durchsatz, Auslastung und Fehlern; Klick zeigt den Verlauf des Interfaces
  let snmpIface = {};
  const ifName = i => i?.label || i?.name || '';
  // Interface-Zelle: eigener Name groß, Gerätename und Beschreibung klein darunter
  const ifCell = i => [h('div', { class: i.label ? '' : 'mono' }, i.label || i.name), i.label || i.alias ? h('div', { class: 'muted small' }, [i.label ? h('span', { class: 'mono' }, i.name) : null, i.label && i.alias ? ' · ' : null, i.alias || null]) : null];
  // nur diesen Kasten neu zeichnen (nicht die ganze Seite) – die Ansicht bleibt, wo sie ist
  function swapBox(old, nb) {
    if (!old.isConnected) return;
    const sc = old.closest('.ipam-detail');
    const top = sc ? sc.scrollTop : 0;
    old.replaceWith(nb);
    if (sc) sc.scrollTop = top;
  }
  function snmpBox(p, x, keepH = 0) {
    const box = h('div', { class: 'probe-series' });
    put(box, h('div', { class: 'probe-series-head' }, h('span', { class: 'section-title' }, x.name), h('span', { class: 'tb-space' }), rangeSeg(x)), h('div', { class: 'muted small' }, t('Lade …')));
    const d = x.last?.data || {};
    const ifs = d.interfaces || [];
    if (!ifs.length) { put(box, box.firstChild, h('div', { class: 'muted' }, d.error || t('Noch keine Werte – die erste Abfrage kommt gleich.'))); return box; }
    const sel = snmpIface[x.id] && ifs.some(i => String(i.idx) === String(snmpIface[x.id])) ? String(snmpIface[x.id]) : String((ifs.filter(i => i.util !== null).sort((a, b) => b.util - a.util)[0] || ifs[0]).idx);
    const cur = ifs.find(i => String(i.idx) === sel);
    let chartHolder = null;
    const redraw = () => swapBox(box, snmpBox(p, x, chartHolder?.offsetHeight || 0));
    const showValue = snmpShow[x.id] === 'value' && (d.values || []).length > 0;
    const volCells = {};
    const volIn = kpi(t('Volumen eingehend'), '…', '');
    const volOut = kpi(t('Volumen ausgehend'), '…', '');
    const table = h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-ifs' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Interface')), h('th', {}, t('Status')), h('th', { class: 'num' }, t('Geschwindigkeit')), h('th', { class: 'num' }, t('Eingehend')), h('th', { class: 'num' }, t('Ausgehend')), h('th', {}, t('Auslastung')), h('th', { class: 'num', title: t('Datenmenge im gewählten Zeitraum ({0})', rangeLabel()) }, t('Volumen ein')), h('th', { class: 'num', title: t('Datenmenge im gewählten Zeitraum ({0})', rangeLabel()) }, t('Volumen aus')), h('th', { class: 'num' }, t('Fehler/Verworfen')))),
      h('tbody', {}, ifs.map(i => {
        const errs = ['in_err', 'out_err', 'in_disc', 'out_disc'].reduce((a, k) => a + (i[k] || 0), 0);
        return h('tr', { class: `row${String(i.idx) === sel && !showValue ? ' picked' : ''}`, onclick: e => { e.stopPropagation(); snmpIface[x.id] = i.idx; snmpShow[x.id] = 'iface'; redraw(); } },
          h('td', {}, ifCell(i)),
          h('td', {}, h('span', { class: `chip tiny${i.oper === 'up' ? '' : ' warn'}` }, i.oper)),
          h('td', { class: 'num mono small' }, speedText(i.speed), i.bw_in ? h('div', { class: 'muted small', title: t('eingetragene Bandbreite ein/aus – die Auslastung rechnet damit') }, `${t('Vertrag')} ${i.bw_in}/${i.bw_out}`) : null),
          h('td', { class: 'num mono' }, bpsText(i.in_bps)),
          h('td', { class: 'num mono' }, bpsText(i.out_bps)),
          h('td', {}, i.util !== null && i.util !== undefined ? h('div', { class: 'probe-util-cell' }, h('div', { class: 'dns-types-bar probe-utilbar' }, h('span', { class: i.util >= 80 ? 'lv-warn' : 'lv-ok', style: { width: `${Math.min(100, i.util)}%` } })), h('span', { class: 'mono small' }, pctText(i.util))) : h('span', { class: 'muted small' }, i.speed ? '–' : t('Geschwindigkeit unbekannt'))),
          volCells[i.idx] = [h('td', { class: 'num mono small muted' }, '…'), h('td', { class: 'num mono small muted' }, '…')],
          h('td', { class: `num mono small${errs ? ' warn-text' : ' muted'}` }, i.in_err === undefined ? '–' : String(errs)));
      }))));
    chartHolder = h('div', { style: keepH ? { minHeight: `${keepH}px` } : {} }, h('div', { class: 'muted small' }, t('Lade …')));
    put(box, box.firstChild,
      h('div', { class: 'dhcp-kpis probe-series-kpis' },
        kpi(t('Gerät'), d.sysname || d.host || '–', [d.host, d.uptime ? t('läuft seit {0}', durText(d.uptime)) : ''].filter(Boolean).join(' · ')),
        kpi(t('Interfaces'), String(ifs.length), d.down ? t('{0} nicht verbunden', d.down) : t('alle verbunden'), null, d.down ? ' warn' : ''),
        volIn, volOut),
      d.sysdescr ? h('div', { class: 'muted small' }, d.sysdescr) : null,
      (d.values || []).length ? valuesTable(p, x, showValue ? chartHolder : null, redraw) : null,
      table, chartHolder);
    // Datenvolumen je Interface im Zeitraum (Tabelle) und für das gewählte Interface (Kacheln)
    loadInto(table, `${API}/probes/${p.id}/ifvolume/${x.id}?${rq()}`, v => {
      for (const [idx, [ci, co]] of Object.entries(volCells)) {
        const o = v.ifaces?.[idx];
        ci.textContent = o ? bytesText(o.in) : '–'; co.textContent = o ? bytesText(o.out) : '–';
        ci.classList.toggle('muted', !o); co.classList.toggle('muted', !o);
      }
      const o = v.ifaces?.[sel];
      const part = o && v.span_s ? Math.min(100, (o.covered_s / v.span_s) * 100) : null;
      const sub = [ifName(cur), rangeLabel(), part !== null && part < 95 ? t('erfasst {0} des Zeitraums', pctText(part)) : '', v.limited ? t('nur aus den aufbewahrten Einzelwerten') : ''].filter(Boolean).join(' · ');
      volIn.replaceWith(kpi(t('Volumen eingehend'), o ? bytesText(o.in) : '–', sub));
      volOut.replaceWith(kpi(t('Volumen ausgehend'), o ? bytesText(o.out) : '–', sub));
    }, () => { for (const [ci, co] of Object.values(volCells)) { ci.textContent = '–'; co.textContent = '–'; } });
    if (!showValue) loadInto(chartHolder, `${API}/probes/${p.id}/series/${x.id}?${rq()}&iface=${encodeURIComponent(sel)}`, s => {
      chartHolder.style.minHeight = '';
      put(chartHolder,
        ioChart(s, { up: { key: 'in', cls: 'io-in', label: t('Eingehend') }, down: { key: 'out', cls: 'io-out', label: t('Ausgehend') }, fmt: bpsText, fails: false, title: t('{0} – Durchsatz', ifName(cur)),
          upTh: ioTh(x, (s.iface?.bw?.in || s.iface?.speed || 0) * 1e6, !!s.iface?.bw), downTh: ioTh(x, (s.iface?.bw?.out || s.iface?.speed || 0) * 1e6, !!s.iface?.bw), onToggle: redraw,
          // Bandbreiten-Linien nur, wenn „Linien im Diagramm“ nicht aus ist
          ...(s.iface?.bw && (x.effective?.lines || 'none') !== 'none' ? { upCap: s.iface.bw.in * 1e6, downCap: s.iface.bw.out * 1e6 } : {}) }),
        // Auslastung je Richtung: eingehend gegen die Bandbreite ein, ausgehend gegen die Bandbreite aus (ohne Eintrag: gegen die Port-Geschwindigkeit)
        s.points.some(q => q.util_in !== null && q.util_in !== undefined) ? (() => {
          const o = thOpts(x);
          const ln = Object.keys(ioTh(x, 100, !!s.iface?.bw)).length > 0;
          const bw = s.iface?.bw;
          const opt = { warn: o.warn ?? 80, crit: o.crit ?? 95, lines: ln };
          return h('div', { class: 'probe-util-pair' },
            utilChart(s, { key: 'util_in', cls: 'io-in', title: bw ? t('{0} – Auslastung eingehend (von {1})', ifName(cur), mbpsText(bw.in)) : t('{0} – Auslastung eingehend (Port)', ifName(cur)), ...opt }),
            utilChart(s, { key: 'util_out', cls: 'io-out', title: bw ? t('{0} – Auslastung ausgehend (von {1})', ifName(cur), mbpsText(bw.out)) : t('{0} – Auslastung ausgehend (Port)', ifName(cur)), ...opt }));
        })()
          : s.points.some(q => q.util !== null) ? barChart({ ...s, points: s.points.map(q => ({ ...q, a1: q.util })) }, 'a1', t('Auslastung (höherer Wert von ein/aus)'), v => pctText(v)) : null,
        // Fehler und verworfene Pakete je Abschnitt (ein + aus), klein darunter
        s.points.some(q => q.err !== null && q.err !== undefined) ? (s.points.some(q => q.err || q.disc)
          ? ioChart(s, { up: { key: 'err', cls: 'io-err', label: t('Fehler') }, down: { key: 'disc', cls: 'io-disc', label: t('Verworfen') }, fmt: v => String(Math.round(v)), bars: true, mirrorable: false, fails: false, small: true, stats: false, title: t('Fehler und verworfene Pakete') })
          : h('div', { class: 'muted small' }, t('Keine Fehler und keine verworfenen Pakete im Zeitraum.'))) : null,
        s.limited ? h('div', { class: 'muted small' }, t('Je Interface gibt es Werte nur für die Aufbewahrung der Einzelwerte ({0} Tage).', Math.round(s.hours / 24))) : null);
    }, err => { chartHolder.style.minHeight = ''; put(chartHolder, h('div', { class: 'kv-error' }, err.message)); });
    return box;
  }

  // Zeitachse: Beschriftung passend zum Zeitraum
  // Zeitachse: Abstand der Beschriftung passend zur Breite (mind. ~52 px), dazu feine Hilfslinien dazwischen
  const MIN = 60000;
  // Platz über der obersten Linie für Tage/Monate – so laufen Linien und Balken nie über die Beschriftung
  const TOP_LBL = 12;
  const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080].map(m => m * MIN);
  function timeTicks(t0, t1, iw, padL) {
    const span = t1 - t0;
    // über 24 h: Datum zu den Uhrzeiten – braucht mehr Platz je Beschriftung
    const long = span > 26 * 3600000;
    const step = STEPS.find(st => (iw * st) / span >= (long ? (st < 1440 * MIN ? 86 : 64) : 52)) || STEPS[STEPS.length - 1];
    const pxOf = st => (iw * st) / span;
    let minor = step >= 10080 * MIN ? 1440 * MIN : step >= 1440 * MIN ? (step === 1440 * MIN ? 360 * MIN : 1440 * MIN) : step >= 360 * MIN ? 60 * MIN : step >= 120 * MIN ? 30 * MIN : step >= 60 * MIN ? 15 * MIN : step / 5 >= MIN ? step / 5 : MIN;
    // tief hineingezoomt: feine Linie je Minute, noch tiefer je 30 bzw. 15 Sekunden
    { const fine = [MIN / 4, MIN / 2, MIN].find(st => st < step && st <= minor && pxOf(st) >= 14); if (fine) minor = fine; }
    // Raster in der Wandzeit der Anzeige (Mitternacht, volle 3/6/12 Stunden, Wochen ab Montag) – mit Sommerzeit
    const MON = 4 * 1440 * MIN; // 5. 1. 1970 war ein Montag
    const seq = st => {
      const out = [];
      const base = st === 10080 * MIN ? MON : 0;
      for (let l = Math.ceil((toLocal(t0) - base) / st) * st + base; ; l += st) { const r = fromLocal(l); if (r > t1) break; if (r >= t0) out.push(r); }
      return out;
    };
    const xOf = tt => padL + ((tt - t0) / span) * iw;
    const short = (v, o) => zf(v, o).replace(/\.$/, '');
    // ab gut zwei Monaten: Achse nach Kalendermonaten, oben Monats- oder Jahresnamen über der obersten Linie
    if (span > 60 * 1440 * MIN) {
      const months = [];
      const p0 = zp(t0);
      for (let i = 0; ; i++) { const m = zt(p0.y, p0.mo + i, 1); if (m > t1) break; if (m >= t0) months.push(m); }
      const pxM = pxOf(30.44 * 1440 * MIN);
      const k = [1, 2, 3, 6, 12].find(v => pxM * v >= 70) || 12;
      const mo = months.filter(m => zp(m).mo % k === 0).map(m => ({ x: xOf(m), day: zp(m).mo === 0,
        label: zp(m).mo === 0 || k === 12 ? String(zp(m).y) : short(m, { month: 'short' }) }));
      mo.minor = months.filter(m => zp(m).mo % k).map(m => xOf(m));
      mo.marks = [];
      // oben: Monate (wenn genug Platz), sonst Jahre
      const byMonth = pxM >= 40;
      const bounds = byMonth ? months : months.filter(m => zp(m).mo === 0);
      mo.days = bounds.map(m => xOf(m)).filter(x => x > padL + 0.5);
      mo.dayLabels = [];
      const cuts = [t0, ...bounds.filter(v => v > t0), t1];
      for (let i = 0; i < cuts.length - 1; i++) {
        const a = cuts[i]; const b = cuts[i + 1];
        const wpx = pxOf(b - a);
        if (wpx < 30) continue;
        const label = byMonth ? short(a, wpx >= 110 ? { month: 'long', year: 'numeric' } : { month: 'short' }) : String(zp(a).y);
        mo.dayLabels.push({ x: xOf(a + (b - a) / 2), label });
      }
      return mo;
    }
    const out = [];
    const day = step >= 1440 * MIN;
    for (const tt of seq(step)) {
      const p = zp(tt);
      const midnight = p.h === 0 && p.mi === 0;
      const dateTxt = zf(tt, { day: '2-digit', month: '2-digit' });
      const wd = short(tt, { weekday: 'short' });
      const hm = zf(tt, { hour: '2-digit', minute: '2-digit' });
      const label = day || midnight ? (long ? `${wd} ${dateTxt}` : dateTxt) : long ? `${dateTxt} ${hm}` : hm;
      out.push({ x: xOf(tt), label, day: day || midnight, hm });
    }
    out.minor = [];
    // Striche unten an der Achse: kurz (z. B. 5 min), mittel (z. B. halbe Stunde), lang an jeder Beschriftung
    const small = [0.25, 0.5, 1, 5, 15, 60, 360, 1440].map(m => m * MIN).find(st => st < step && pxOf(st) >= (st < MIN ? 7 : 4));
    const mid = [1, 5, 30, 60, 180, 720, 1440].map(m => m * MIN).find(st => st < step && (!small || st > small) && pxOf(st) >= 12 && step % st === 0);
    out.marks = [];
    const seen = new Set(out.map(tk => Math.round(tk.x * 2)));
    for (const [st, size] of [[mid, 'm'], [small, 's']]) {
      if (!st) continue;
      for (const tt of seq(st)) { const x = xOf(tt); const k = Math.round(x * 2); if (seen.has(k)) continue; seen.add(k); out.marks.push({ x, size }); }
    }
    const majors = new Set(out.map(tk => Math.round(tk.x)));
    for (const tt of seq(minor)) { const x = xOf(tt); if (!majors.has(Math.round(x))) out.minor.push(x); }
    // Tagesgrenzen (Mitternacht in der Zone der Anzeige) und je Tag der Wochentag – sobald der Zeitraum über einen Tageswechsel reicht
    out.days = [];
    out.dayLabels = [];
    const pxDay = pxOf(1440 * MIN);
    if (pxDay >= 6) {
      const p0 = zp(t0);
      const mids = [];
      for (let i = 0; ; i++) { const m = zt(p0.y, p0.mo, p0.d + i); if (m > t1) break; mids.push(m); }
      for (const m of mids) if (m > t0 && m < t1) out.days.push(xOf(m));
      if (out.days.length) {
        mids.forEach((m, i) => {
          const next = mids[i + 1] ?? zt(zp(m).y, zp(m).mo, zp(m).d + 1);
          const a = Math.max(t0, m); const b = Math.min(t1, next);
          const wpx = pxOf(b - a);
          if (wpx < 40) return;
          const dt = zf(m, { day: '2-digit', month: '2-digit' });
          const label = wpx >= 150 ? `${zf(m, { weekday: 'long' })}, ${dt}` : wpx >= 70 ? `${short(m, { weekday: 'short' })} ${dt}` : short(m, { weekday: 'short' });
          out.dayLabels.push({ x: xOf(a + (b - a) / 2), label });
        });
      }
    }
    // stehen die Tage oben, unten nur noch die Uhrzeit (bei Strichen je Tag gar nichts – sonst doppelt)
    if (out.dayLabels.length) for (const tk of out) tk.label = day ? '' : tk.hm;
    out.ctx = { t0, t1, iw, padL };
    return out;
  }
  // senkrechte Hilfslinien (fein und je Beschriftung) unter die Kurven
  // s: Verlauf des Tests – dessen Alarme werden als Bereich hinterlegt (ganz unten, unter Gitter und Kurven)
  function timeGrid(kids, ticks, top, bottom, axis = true, s = null) {
    const al = s?.alarms;
    if (al?.length && ticks.ctx) {
      const { t0, t1, iw, padL } = ticks.ctx;
      const xOf = v => padL + ((Math.min(t1, Math.max(t0, v)) - t0) / (t1 - t0)) * iw;
      const bands = [];
      // Ein Alarm beginnt mit der fehlgeschlagenen Messung und endet erst mit der nächsten guten – um einen halben
      // Messabstand nach vorn gerückt liegt die Fläche mittig auf den betroffenen Messpunkten statt bis zum nächsten
      const half = (s?.test?.interval || 0) * 500;
      for (const a of al) {
        const x1 = xOf(Date.parse(a.started_at) - half); const x2 = xOf(a.ended_at ? Date.parse(a.ended_at) - half : Date.now());
        if (x2 - x1 < 0.5 && (Date.parse(a.started_at) > t1 || (a.ended_at && Date.parse(a.ended_at) < t0))) continue;
        const w = Math.max(2, x2 - x1);
        bands.push(S('rect', { x: x1 - (w - (x2 - x1)) / 2, y: top, width: w, height: bottom - top, class: `probe-alarm-band ${a.level}` }),
          S('line', { x1: x1 - (w - (x2 - x1)) / 2, x2: x1 - (w - (x2 - x1)) / 2 + w, y1: top + 0.5, y2: top + 0.5, class: `probe-alarm-top ${a.level}` }));
      }
      kids.unshift(...bands, S('g', { class: 'probe-alarm-data', 'data-al': JSON.stringify(al.map(a => [Date.parse(a.started_at), a.ended_at ? Date.parse(a.ended_at) : null, a.level, a.message || ''])) }));
    }
    for (const x of ticks.minor || []) kids.push(S('line', { x1: x, x2: x, y1: top, y2: bottom, class: 'grid v fine' }));
    for (const tk of ticks) kids.push(S('line', { x1: tk.x, x2: tk.x, y1: top, y2: bottom, class: `grid v${tk.day ? ' day' : ''}` }));
    for (const x of ticks.days || []) kids.push(S('line', { x1: x, x2: x, y1: top, y2: bottom, class: 'probe-daysep' }));
    // über der obersten Linie (nur wo oben Platz ist – nicht in den schmalen Streifen)
    if (top >= TOP_LBL + 6) for (const dl of ticks.dayLabels || []) kids.push(S('text', { x: dl.x, y: top - 5, class: 'probe-daylbl', 'text-anchor': 'middle' }, dl.label));
    if (!axis) return;
    // Achsenstriche unter dem Diagramm: lang = Beschriftung, mittel = z. B. halbe Stunde, kurz = z. B. 5 Minuten
    for (const m of ticks.marks || []) kids.push(S('line', { x1: m.x, x2: m.x, y1: bottom, y2: bottom + (m.size === 'm' ? 4 : 2), class: `axis-tick ${m.size}` }));
    for (const tk of ticks) kids.push(S('line', { x1: tk.x, x2: tk.x, y1: bottom, y2: bottom + 6, class: 'axis-tick l' }));
  }


  // Verlauf als Linien: je Linie ein Wert (key) der Punkte, optional Fläche min–max, Grenzwert, Fehlschläge unten,
  // dahinter optional die Auslastung einer Leitung (overlay, 0–100 %, rechte Achse) – zum Vergleichen
  // Gemeinsame Zeitlinie über alle Diagramme: Maus zeigt eine gestrichelte Linie zur selben Zeit in allen offenen
  // Diagrammen (mit Werten), Klick hält sie fest, erneuter Klick löst sie.
  const cursor = { t: null, pinned: false };
  // „Tor“ der festgehaltenen Zeitlinie ein/aus (gemerkt)
  // Zeitachse auch unter den unteren Grafiken (Schichten, Zeit bis zum ersten Byte …) – ein/aus, gemerkt
  const AXES_KEY = 'leitstand.ipam.probes.axes';
  let axesAll = (() => { try { return localStorage.getItem(AXES_KEY) !== '0'; } catch { return true; } })();
  // Tooltips der anderen Grafiken mitzeigen (kompakt, nur Werte) – Standard: nur in der Grafik unter der Maus
  const TIPS_KEY = 'leitstand.ipam.probes.tips';
  let tipsAll = (() => { try { return localStorage.getItem(TIPS_KEY) === '1'; } catch { return false; } })();
  const GATE_KEY = 'leitstand.ipam.probes.gate';
  let gateOn = (() => { try { return localStorage.getItem(GATE_KEY) !== '0'; } catch { return true; } })();
  const cursorCharts = new Set();
  function broadcast(tt) {
    cursor.t = tt;
    for (const c of cursorCharts) { if (!c.box.isConnected) cursorCharts.delete(c); else c.show(tt); }
  }
  // kleines Menü an der Maus (schließt bei Klick daneben oder Esc)
  function popMenu(e, items) {
    document.querySelector('.probe-pop')?.remove();
    const m = h('div', { class: 'probe-pop glass', style: { left: `${e.clientX + 4}px`, top: `${e.clientY + 4}px` } },
      items.map(it => it.label ? h('button', { class: 'probe-pop-item', onclick: ev => { ev.stopPropagation(); m.remove(); it.run(); } }, it.label) : h('div', { class: 'muted small probe-pop-note' }, it.note)));
    document.body.append(m);
    const r = m.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) m.style.left = `${Math.max(8, window.innerWidth - 8 - r.width)}px`;
    if (r.bottom > window.innerHeight - 8) m.style.top = `${Math.max(8, e.clientY - r.height - 4)}px`;
    const off = ev => { if (ev.type === 'keydown' && ev.key !== 'Escape') return; if (ev.type === 'mousedown' && m.contains(ev.target)) return; m.remove(); document.removeEventListener('mousedown', off, true); document.removeEventListener('keydown', off, true); };
    setTimeout(() => { document.addEventListener('mousedown', off, true); document.addEventListener('keydown', off, true); }, 0);
  }
  // Karte beim Darüberfahren (gleicher Stil wie die Menüs): bleibt offen, solange die Maus auf dem Auslöser oder der Karte ist
  function hoverCard(anchor, build) {
    let card = null; let timer = null; let watch = null;
    const shut = () => { clearTimeout(timer); clearInterval(watch); card?.remove(); card = null; };
    const later = () => { clearTimeout(timer); timer = setTimeout(shut, 200); };
    anchor.addEventListener('mouseenter', () => {
      clearTimeout(timer);
      if (card) return;
      document.querySelectorAll('.probe-pop').forEach(x => x.remove());
      card = h('div', { class: 'probe-pop probe-hovercard glass' }, build(shut));
      card.addEventListener('mouseenter', () => clearTimeout(timer));
      card.addEventListener('mouseleave', later);
      document.body.append(card);
      const r = anchor.getBoundingClientRect(); const c = card.getBoundingClientRect();
      card.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 8 - c.width))}px`;
      card.style.top = `${r.bottom + c.height + 12 > window.innerHeight ? Math.max(8, r.top - c.height - 4) : r.bottom + 4}px`;
      // Tabelle neu gezeichnet: Karte mit dem Auslöser schließen
      watch = setInterval(() => { if (!anchor.isConnected) shut(); }, 400);
    });
    anchor.addEventListener('mouseleave', later);
    return anchor;
  }
  // Alarm als Zeile: Stufe, Zeit (von–bis), Dauer, Meldung – Klick zeigt den Verlauf um den Alarm
  const alarmItem = (a, pick) => {
    const s0 = Date.parse(a.started_at); const e0 = a.ended_at ? Date.parse(a.ended_at) : Date.now();
    const same = zSameDay(a.started_at, Date.now());
    const from = zf(a.started_at, same ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const to = a.ended_at ? zf(a.ended_at, { hour: '2-digit', minute: '2-digit' }) : t('jetzt');
    return h('button', { class: 'probe-pop-item probe-al-item', onclick: ev => { ev.stopPropagation(); pick(a); } },
      h('span', { class: 'probe-al-line' }, lvDot(a.level), h('span', { class: 'mono' }, `${from}–${to}`), h('span', { class: 'muted small' }, durText(Math.max(0, (e0 - s0) / 1000)))),
      a.message ? h('span', { class: 'muted small probe-al-msg' }, a.message) : null);
  };
  // Ausblenden aus dem Diagramm: der Abschnitt unter der Maus  // Ausblenden aus dem Diagramm: der Abschnitt unter der Maus (bei Einzelwerten genau die Messungen darin)
  function excluder(p, x, s) {
    if (!p || x.kind === 'snmp' || x.kind === 'api' || !data.canTests) return null;
    return (tt, e) => {
      const q = nearest(s.points, tt, s.bucketMs);
      if (!q) return;
      const a = Date.parse(q.t);
      const b = a + s.bucketMs;
      const fmtT = ms => zf(ms, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      popMenu(e, [
        { note: `${fmtT(a)} – ${zSameDay(a, b) ? zf(b, { hour: '2-digit', minute: '2-digit' }) : fmtT(b)} · ${t('{0} Messungen', q.n)}${q.avg !== null && q.avg !== undefined ? ` · Ø ${msText(q.avg)}` : ''}` },
        { label: t('Als Messfehler ausblenden'), run: () => run(() => api('POST', `${API}/probes/${p.id}/outliers/${x.id}`, { from: new Date(a).toISOString(), to: new Date(b).toISOString(), exclude: true }),
          r => t('{0} Messungen ausgeblendet', r.changed), () => { cache.clear(); paint(); }) },
        { label: t('Ausreißer im Zeitraum …'), run: () => outlierDialog(p, x) }]);
    };
  }
  // Ausreißer: Vorschläge (deutlich anders als üblich) zum Ausblenden, bisher ausgeblendete zum Zurückholen
  function outlierDialog(p, x) {
    const body = h('div', { class: 'dns-form' }, h('div', { class: 'muted' }, t('Lade …')));
    const m = modal(t('Messfehler und Ausreißer – {0}', x.name), body, t('Schließen'), mm => mm.close(), { wide: true });
    const fmtT = at => zf(at, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const fmtV = v => (x.kind === 'speed' ? mbpsText(v) : msText(v));
    const load2 = () => api('GET', `${API}/probes/${p.id}/outliers/${x.id}?${rq()}`).then(r => {
      const picks = new Set(r.suggest.map(q => q.at));
      const act = (ats, exclude) => run(() => api('POST', `${API}/probes/${p.id}/outliers/${x.id}`, { ats, exclude }), rr => (exclude ? t('{0} Messungen ausgeblendet', rr.changed) : t('{0} Messungen wieder eingeblendet', rr.changed)), () => { cache.clear(); load2(); paint(); });
      const sugTable = r.suggest.length ? h('div', { class: 'ipam-table-wrap pv-walk' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, t('Zeitpunkt')), h('th', { class: 'num' }, t('Wert')), h('th', { class: 'num' }, t('× üblich')))),
        h('tbody', {}, r.suggest.map(q => { const cb = h('input', { type: 'checkbox', checked: true, onchange: () => (cb.checked ? picks.add(q.at) : picks.delete(q.at)) }); return h('tr', {}, h('td', {}, cb), h('td', { class: 'nowrap' }, fmtT(q.at)), h('td', { class: 'num mono' }, fmtV(q.value)), h('td', { class: 'num mono muted' }, q.x ? `${fmt(q.x, 1)}×` : '–')); })))) : h('div', { class: 'muted small' }, t('Keine auffälligen Werte im Zeitraum.'));
      put(body,
        h('p', { class: 'muted small' }, t('Zeitraum: {0}. Üblich (Median): {1} aus {2} Messungen. Vorgeschlagen werden Werte, die sehr weit vom Üblichen abweichen (mehr als die 8-fache Streuung und mindestens doppelt bzw. ein Drittel so groß). Ausgeblendete Messungen bleiben gespeichert, zählen aber in Verlauf, Stundenwerten, Kennzahlen und Baseline nicht mit. Im Diagramm geht es auch direkt: Rechtsklick auf die Stelle.', rangeLabel(), r.median === null ? '–' : fmtV(r.median), r.n)),
        h('div', { class: 'section-title' }, t('Vorschläge ({0})', r.suggest.length)), sugTable,
        r.suggest.length ? h('div', {}, h('button', { class: 'btn small-btn danger', onclick: () => act([...picks], true) }, t('Ausgewählte ausblenden'))) : null,
        h('div', { class: 'section-title' }, t('Ausgeblendet ({0})', r.hidden.length)),
        r.hidden.length ? h('div', { class: 'ipam-table-wrap pv-walk' }, h('table', { class: 'ipam-table' },
          h('thead', {}, h('tr', {}, h('th', {}, t('Zeitpunkt')), h('th', { class: 'num' }, t('Wert')), h('th', {}))),
          h('tbody', {}, r.hidden.slice().reverse().map(q => h('tr', {}, h('td', { class: 'nowrap' }, fmtT(q.at)), h('td', { class: 'num mono' }, q.ok ? fmtV(q.value) : t('fehlgeschlagen')),
            h('td', {}, h('button', { class: 'link-btn small', onclick: () => act([q.at], false) }, t('wieder einblenden')))))))) : h('div', { class: 'muted small' }, t('Nichts ausgeblendet im Zeitraum.')),
        r.hidden.length > 1 ? h('div', {}, h('button', { class: 'btn small-btn', onclick: () => act(r.hidden.map(q => q.at), false) }, t('Alle wieder einblenden'))) : null);
    }).catch(err => put(body, h('div', { class: 'kv-error' }, err.message)));
    load2();
    return m;
  }
  function attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, describe, tipTop = 24, onExclude = null }) {
    const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
    const line = S('line', { x1: 0, x2: 0, y1: pad.t, y2: H - pad.b, class: `probe-cursor${cursor.pinned ? ' pinned' : ''}`, visibility: 'hidden' });
    const dotsG = S('g', { class: 'probe-cursor-dots' });
    // festgehalten: das „Tor“ – die Linie öffnet sich nach links und rechts bis an die Grenzen des Abschnitts,
    // aus dem die Werte stammen; in der Mitte bleibt eine feine Linie
    const gate = S('g', { class: 'probe-gate', visibility: 'hidden' });
    const gRect = S('rect', { y: pad.t, height: H - pad.t - pad.b, class: 'probe-gate-band' });
    const gA = S('line', { y1: pad.t, y2: H - pad.b, class: 'probe-gate-line' });
    const gB = S('line', { y1: pad.t, y2: H - pad.b, class: 'probe-gate-line' });
    gate.append(gRect, gA, gB);
    svg.append(gate, line, dotsG);
    // Die Linie rastet auf der nächsten echten Messung ein (spec.at), nicht auf der Mausposition – so steht dort, wann gemessen wurde
    const show = tt => {
      dotsG.replaceChildren();
      if (tt === null || tt < t0 || tt > t1) { line.setAttribute('visibility', 'hidden'); tip.hidden = true; return; }
      const spec = describe(tt);
      const x = xs(spec && spec.at !== undefined && spec.at !== null ? Math.min(t1, Math.max(t0, spec.at)) : tt);
      line.setAttribute('x1', x); line.setAttribute('x2', x);
      line.setAttribute('class', `probe-cursor${cursor.pinned ? ' pinned' : ''}`);
      line.setAttribute('visibility', 'visible');
      gate.setAttribute('visibility', 'hidden');
      if (!spec) { tip.hidden = true; return; }
      {
        let al = []; try { al = JSON.parse(svg.querySelector('.probe-alarm-data')?.getAttribute('data-al') || '[]'); } catch { /* egal */ }
        const hit = al.filter(([a, b]) => tt >= a && tt <= (b ?? Date.now()));
        if (hit.length) spec.rows = [...(spec.rows || []), ...hit.map(([a, b, lv, msg]) => ({ sw: `alarm-${lv}`, label: b ? t('Alarm {0}–{1}', zf(a, { hour: '2-digit', minute: '2-digit' }), zf(b, { hour: '2-digit', minute: '2-digit' })) : t('Alarm seit {0}', zf(a, { hour: '2-digit', minute: '2-digit' })), value: msg }))];
      }
      // andere Uhrzeit dazu: bei Standort-Zeit die des Browsers („bei dir“), sonst die vor Ort
      const alt = viewTz() !== browserTz ? [browserTz, t('bei dir')] : siteTz() && siteTz() !== browserTz ? [siteTz(), t('vor Ort')] : null;
      if (alt && spec.at !== undefined && spec.at !== null) {
        const at2 = Math.min(t1, Math.max(t0, spec.at));
        const s2 = `${alt[1]} ${zf(at2, { weekday: 'short', hour: '2-digit', minute: '2-digit' }, alt[0])} ${zAbbr(at2, alt[0])}`;
        spec.foot = spec.foot ? `${spec.foot} · ${s2}` : s2;
      }
      let xa = null; let xb = null;
      if (cursor.pinned && gateOn && spec.span) {
        // gleich weit nach links und rechts um die Mittellinie: so breit wie der Abschnitt, mindestens etwas Luft
        const half = Math.max(((spec.span[1] - spec.span[0]) / (t1 - t0)) * iw / 2, 6) + 8;
        xa = Math.max(pad.l, x - half); xb = Math.min(pad.l + iw, x + half);
        if (xb - xa >= 4) {
          gRect.setAttribute('x', xa); gRect.setAttribute('width', xb - xa);
          gA.setAttribute('x1', xa); gA.setAttribute('x2', xa); gB.setAttribute('x1', xb); gB.setAttribute('x2', xb);
          gate.setAttribute('visibility', 'visible');
          // nur direkt nach dem Festhalten aufgehen lassen, nicht bei jedem Neuzeichnen
          if (Date.now() - (cursor.anim || 0) < 600 && gA.animate) {
            const ease = { duration: 340, easing: 'cubic-bezier(.2,.8,.2,1)' };
            gA.animate([{ transform: `translateX(${x - xa}px)` }, { transform: 'translateX(0)' }], ease);
            gB.animate([{ transform: `translateX(${x - xb}px)` }, { transform: 'translateX(0)' }], ease);
            gRect.style.transformOrigin = `${x}px 0px`;
            gRect.animate([{ transform: 'scaleX(0)', opacity: 0 }, { transform: 'scaleX(1)', opacity: 1 }], ease);
          }
        } else { xa = null; xb = null; }
      }
      // festgehalten ohne Punkte auf den Linien – das Tor zeigt den Abschnitt (ohne Tor wie bisher mit Punkten)
      if (!cursor.pinned || !gateOn) for (const mk of spec.marks || []) if (Number.isFinite(mk.y)) dotsG.append(S('circle', { cx: x, cy: mk.y, r: 3.5, class: `probe-cursor-dot ${mk.cls || ''}` }));
      // Tooltip nur in der Grafik, über der die Maus steht – die anderen zeigen Linie und Punkte (sonst überlappen die Tooltips)
      // Option: die anderen zeigen einen kompakten Tooltip (nur Werte, nicht höher als die eigene Grafik), der Haupt-Tooltip liegt obenauf
      const other = cursor.src && cursor.src !== box;
      if (other && !tipsAll) { tip.hidden = true; return; }
      tip.classList.toggle('ct-compact', !!other);
      tip.classList.toggle('ct-main', !other);
      tip.style.maxHeight = other ? `${Math.max(40, box.clientHeight - 4)}px` : '';
      showTip(h, tip, spec, { x, top: other ? 2 : tipTop, width: W, xa, xb });
    };
    const chart = { box, show };
    for (const c of cursorCharts) if (c.box === box) cursorCharts.delete(c);
    cursorCharts.add(chart);
    const timeAt = e => { const r = svg.getBoundingClientRect(); const mx = (e.clientX - r.left) * (W / r.width); return Math.min(t1, Math.max(t0, t0 + ((mx - pad.l) / iw) * (t1 - t0))); };
    // Bereich mit der Maus aufziehen: hineinzoomen (alle Diagramme bekommen den Zeitraum)
    const sel = S('rect', { y: pad.t, height: H - pad.t - pad.b, class: 'probe-zoom-sel', visibility: 'hidden' });
    svg.append(sel);
    let drag = null;
    let dragged = false;
    // Ziehen verschiebt den Zeitraum (Hand, wie im DHCP-Verlauf), mit Umschalt wird ein Bereich zum Hineinzoomen aufgezogen
    svg.classList.add('probe-pan');
    const pxToMs = px => { const r = svg.getBoundingClientRect(); return ((px * (W / r.width)) / iw) * (t1 - t0); };
    // beim Verschieben gleitet die Grafik mit, die Beschriftung der Werte-Achse (links) bleibt stehen
    const slide = dx => {
      const r = svg.getBoundingClientRect();
      const tx = dx * (W / r.width);
      for (const el of svg.children) {
        if (el === sel) continue;
        if (el.tagName === 'text' && Number(el.getAttribute('x')) <= pad.l + 2) continue;
        if (dx) el.setAttribute('transform', `translate(${tx.toFixed(1)} 0)`); else el.removeAttribute('transform');
      }
    };
    // Live bis 1 Stunde: die Grafik wandert zwischen zwei Aktualisierungen fein mit der Zeit nach links
    // (wie ein laufender Schreiber); Cursor, Auswahl und die Werte-Achse bleiben stehen
    if (t1 - t0 <= 3600000 + 60000 && Math.abs(Date.now() - t1) < 90000 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const born = Date.now();
      const still = new Set([sel, gate, line, dotsG]);
      const parts = () => [...svg.children].filter(el => !still.has(el) && !(el.tagName === 'text' && Number(el.getAttribute('x')) <= pad.l + 2));
      let els = null;
      const step = () => {
        if (!svg.isConnected) return;
        if (!drag) {
          const tx = -((Date.now() - born) / (t1 - t0)) * iw;
          if (-tx > iw * 0.08) return; // ohne neue Werte nicht endlos weiterschieben
          els ||= parts();
          for (const el of els) el.setAttribute('transform', `translate(${tx.toFixed(2)} 0)`);
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    svg.addEventListener('mousedown', e => { if (e.button !== 0) return; e.preventDefault(); drag = { t: timeAt(e), x: e.clientX, select: e.shiftKey }; dragged = false; });
    svg.addEventListener('mousemove', e => {
      if (drag && (e.buttons & 1) && Math.abs(e.clientX - drag.x) > 5) {
        dragged = true;
        if (!drag.select) {
          // nicht über „jetzt“ hinaus in die Zukunft
          const room = (xs(Date.now()) - xs(t1)) * (svg.getBoundingClientRect().width / W);
          drag.dx = Math.max(Math.min(0, room), e.clientX - drag.x);
          svg.classList.add('panning'); tip.hidden = true; broadcast(null); slide(drag.dx);
          return;
        }
        const a = Math.min(drag.t, timeAt(e)); const b = Math.max(drag.t, timeAt(e));
        sel.setAttribute('x', xs(a)); sel.setAttribute('width', Math.max(1, xs(b) - xs(a))); sel.setAttribute('visibility', 'visible');
        return;
      }
      if (!cursor.pinned) { cursor.src = box; broadcast(timeAt(e)); }
    });
    const endDrag = e => {
      if (!drag) return;
      const d = drag; drag = null; sel.setAttribute('visibility', 'hidden'); svg.classList.remove('panning');
      if (!dragged || !e) { slide(0); return; }
      if (!d.select) {
        const dt = pxToMs(d.dx || 0);
        if (Math.abs(dt) < 60000) { slide(0); return; }
        const b = Math.min(Date.now(), t1 - dt);
        cursor.pinned = false; broadcast(null);
        setRange({ key: 'custom', from: new Date(b - (t1 - t0)).toISOString(), to: new Date(b).toISOString() });
        return;
      }
      const a = Math.min(d.t, timeAt(e)); const b = Math.min(Date.now(), Math.max(d.t, timeAt(e)));
      if (b - a >= 60000) { cursor.pinned = false; broadcast(null); setRange({ key: 'custom', from: new Date(a).toISOString(), to: new Date(b).toISOString() }); }
    };
    svg.addEventListener('mouseup', endDrag);
    svg.addEventListener('mouseleave', () => { endDrag(null); if (!cursor.pinned) broadcast(null); });
    svg.addEventListener('click', e => { e.stopPropagation(); if (dragged) { dragged = false; return; } cursor.pinned = !cursor.pinned; if (cursor.pinned) cursor.anim = Date.now(); cursor.src = box; broadcast(timeAt(e)); });
    // Rechtsklick: Messungen an dieser Stelle als Messfehler/Ausreißer ausblenden
    if (onExclude) svg.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); onExclude(timeAt(e), e); });
    if (cursor.t !== null) show(cursor.t);
    return show;
  }
  // Legende: Klick blendet eine Linie aus/ein (bleibt beim Neuzeichnen), Maus auf dem Eintrag hebt sie hervor
  const legendHidden = new Set();
  const isHid = (sc, k) => legendHidden.has(`${sc}|${k}`);
  const legHl = (w, k, on) => {
    if (!w) return;
    w.classList.toggle('leg-focus', on);
    for (const e of w.querySelectorAll('[data-ser]')) e.classList.toggle('hl', on && e.getAttribute('data-ser') === String(k));
  };
  function legItem({ sc, k, sw, label, wrap, redraw, canHide, title = '' }) {
    const el = h('span', { class: `dns-leg probe-leg-i${isHid(sc, k) ? ' off' : ''}`, title: title || t('Klick: Linie aus- oder einblenden'),
      onclick: e => {
        e.stopPropagation();
        const id = `${sc}|${k}`;
        if (!legendHidden.has(id) && !canHide()) return; // die letzte sichtbare Linie bleibt
        if (legendHidden.has(id)) legendHidden.delete(id); else legendHidden.add(id);
        el.classList.toggle('off', legendHidden.has(id));
        redraw();
        legHl(wrap(), k, !legendHidden.has(id));
      },
      onmouseenter: () => { if (!isHid(sc, k)) legHl(wrap(), k, true); }, onmouseleave: () => legHl(wrap(), k, false) }, sw, label);
    return el;
  }
  // Linienform (gemerkt): eckig, rund (monotone Kurve – geht nie über Höchst- oder Tiefstwerte hinaus) oder
  // stufenförmig (jeder Wert gilt bis zur nächsten Messung)
  const SHAPE_KEY = 'leitstand.ipam.probes.lineShape';
  const SHAPES = ['linear', 'smooth', 'step'];
  let lineShape = (() => { try { const v = localStorage.getItem(SHAPE_KEY); return SHAPES.includes(v) ? v : 'linear'; } catch { return 'linear'; } })();
  const SHAPE_INFO = () => ({ linear: [t('eckig'), 'mdi-chart-line-variant'], smooth: [t('rund'), 'mdi-chart-bell-curve-cumulative'], step: [t('stufenförmig'), 'mdi-stairs'] });
  // Ecken einer Stufenlinie (jeder Wert gilt bis zur nächsten Messung)
  const stepVerts = pts => pts.flatMap((p, i) => (i ? [{ x: p.x, y: pts[i - 1].y }, p] : [p]));
  function linePath(pts) {
    const n = pts.length;
    const P = v => v.toFixed(1);
    if (!n) return '';
    if (lineShape === 'step') return stepVerts(pts).map((p, i) => `${i ? 'L' : 'M'}${P(p.x)},${P(p.y)}`).join('');
    if (lineShape !== 'smooth' || n < 3) return pts.map((p, i) => `${i ? 'L' : 'M'}${P(p.x)},${P(p.y)}`).join('');
    const dx = []; const sl = [];
    for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1].x - pts[i].x; sl[i] = dx[i] > 0 ? (pts[i + 1].y - pts[i].y) / dx[i] : 0; }
    const tg = [sl[0]];
    for (let i = 1; i < n - 1; i++) tg[i] = sl[i - 1] * sl[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / sl[i - 1] + (dx[i] + 2 * dx[i - 1]) / sl[i]);
    tg[n - 1] = sl[n - 2];
    let d = `M${P(pts[0].x)},${P(pts[0].y)}`;
    for (let i = 0; i < n - 1; i++) {
      const h3 = dx[i] / 3;
      d += `C${P(pts[i].x + h3)},${P(pts[i].y + tg[i] * h3)},${P(pts[i + 1].x - h3)},${P(pts[i + 1].y - tg[i + 1] * h3)},${P(pts[i + 1].x)},${P(pts[i + 1].y)}`;
    }
    return d;
  }
  // Lage eines Punkts auf der Zeitachse: der (mittlere) Messzeitpunkt im Abschnitt – sonst die Mitte des Abschnitts
  const qAt = (q, bucketMs) => (q.tm ? Date.parse(q.tm) : Date.parse(q.t) + bucketMs / 2);
  const nearest = (points, tt, bucketMs) => {
    let best = null;
    for (const q of points) { const dd = Math.abs(qAt(q, bucketMs) - tt); if (!best || dd < best.d) best = { d: dd, q }; }
    return best && best.d <= bucketMs * 2 ? best.q : null;
  };
  // Zeitangaben in Tooltips tragen ihre Zone (MEZ, UTC, GMT-5 …)
  const tipTime = tt => `${zf(tt, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} ${zAbbr(tt)}`;
  const hhmm = ms => zf(ms, { hour: '2-digit', minute: '2-digit' });
  // Zeit eines Punkts: Abschnitte bis 1 min als Zeitpunkt, größere (mehrere Messungen zusammengefasst) als Zeitraum
  const tipTimeS = tt => `${zf(tt, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })} ${zAbbr(tt)}`;
  const hhmmss = ms => zf(ms, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  // mehrere Messungen im Abschnitt: als Zeitraum (unter einer Minute mit Sekunden), eine einzelne Messung als Zeitpunkt
  const ptTitle = (q, bucketMs) => {
    const a = Date.parse(q.t);
    if (bucketMs >= 28 * 86400000) return zf(a, { month: 'long', year: 'numeric' });
    if (bucketMs >= 7 * 86400000) return t('Woche ab {0}', zf(a, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }));
    if (bucketMs >= 86400000) return zf(a, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    const fine = bucketMs < 60000;
    if ((q.n || 1) <= 1 && q.tm) { const m = Date.parse(q.tm); return zp(m).s ? tipTimeS(m) : tipTime(m); }
    // Zeitraum: Zone einmal am Ende („Mi., 23.12., 20:40–20:45 MEZ“)
    const base = { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', ...(fine ? { second: '2-digit' } : {}) };
    return bucketMs > 60000 || (q.n || 1) > 1 ? `${zf(a, base)}–${fine ? hhmmss(a + bucketMs) : hhmm(a + bucketMs)} ${zAbbr(a)}` : fine ? tipTimeS(a) : tipTime(a);
  };
  const ptAt = (q, bucketMs) => qAt(q, bucketMs);
  // Abschnitt eines Punkts (für das „Tor“ der festgehaltenen Zeitlinie)
  const qSpan = (q, bucketMs) => [Date.parse(q.t), Date.parse(q.t) + bucketMs];
  // Punkte an jeder Messung, wenn sie weit genug auseinanderliegen (sonst bleibt es eine ruhige Linie)
  const sparse = (points, iw, t0, t1) => { if (points.length < 2) return points.length === 1; const dt = (Date.parse(points[points.length - 1].t) - Date.parse(points[0].t)) / (points.length - 1); return (dt / (t1 - t0)) * iw >= 9; };

  function seriesChart(s, { lines, fmt = msText, band = false, mm = false, warn, crit, below = false, fails = true, overlay = null, title = null, forecast = false, warnLine = true, critLine = false, thForce = false, areas = false, dots = false }) {
    // Band Min–Max nur, wenn Abschnitte wirklich mehrere Messungen zusammenfassen
    const mmOn = mm && s.points.some(q => (q.n || 1) > 1 && q.min !== null && q.min !== undefined && q.max !== q.min);
    const box = h('div', { class: 'dhcp-days-box probe-chart' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const anyFail = fails && s.points.some(q => q.ok !== null && q.ok !== undefined && q.ok < 1);
    const sc = `s:${title || ''}:${lines.map(l => l.key).join(',')}`;
    const legend = lines.length > 1 || overlay || anyFail || mmOn ? h('div', { class: 'dns-types-leg small probe-legend' }, lines.map(l => (lines.length > 1
      ? legItem({ sc, k: l.key, sw: h('span', { class: `sw probe-sw ${l.cls}` }), label: l.label, wrap: () => wrap, redraw: () => draw(), canHide: () => lines.filter(z => !isHid(sc, z.key)).length > 1 })
      : h('span', { class: 'dns-leg' }, h('span', { class: `sw probe-sw ${l.cls}` }), l.label))),
      mmOn ? h('span', { class: 'dns-leg' }, h('span', { class: `sw probe-sw mm ${lines[0]?.cls || ''}` }), t('Min bis Max')) : null,
      anyFail ? h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw fail' }), t('fehlgeschlagen')) : null,
      overlay?.mode === 'bps' ? [h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw ov-in' }), t('{0} ein', overlay.label)), h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw ov-out' }), t('{0} aus', overlay.label))]
        : overlay ? h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw util' }), overlay.label) : null) : null;
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, title ? h('div', { class: 'section-title dash-chart-title' }, title) : null, legend, box, tip);
    const H = (170) + TOP_LBL;
    box.style.height = `${H}px`; // Rahmen so hoch wie die Grafik (mit Tagesbeschriftung oben)
    const pad = { l: 64, r: overlay ? (overlay.mode === 'bps' ? 58 : 46) : 14, t: 10 + TOP_LBL, b: 26 };
    const now = Date.now();
    const [t0, tEnd] = spanOf(s);
    // Prognose: Trend der ersten Linie, 30 % des Zeitraums in die Zukunft – nur, wenn der Zeitraum bis jetzt reicht
    const fkey = lines[0]?.key;
    const reg = forecast && forecastOn && !s.fixed ? regression(s.points.filter(q => q[fkey] !== null && q[fkey] !== undefined).map(q => ({ x: (qAt(q, s.bucketMs) - now) / 3600000, y: q[fkey] }))) : null;
    const t1 = reg ? now + (now - t0) * 0.3 : tEnd;
    const eta = reg ? { warn: etaOf(reg, 0, warn, below, 24 * 365), crit: etaOf(reg, 0, crit, below, 24 * 365) } : null;
    const etaText = v => (v === 'now' ? t('schon erreicht') : v === null ? null : t('in etwa {0}', durText(v * 3600)));
    const fcNote = reg ? h('div', { class: 'muted small probe-fc-note' }, [t('Trend {0} je Tag', `${reg.slope >= 0 ? '+' : ''}${fmt(reg.slope * 24)}`), eta.warn !== null && warn !== undefined ? t('Warnung {0}', etaText(eta.warn)) : '', eta.crit !== null && crit !== undefined ? t('Fehler {0}', etaText(eta.crit)) : '',
      eta.warn === null && eta.crit === null && (warn !== undefined || crit !== undefined) ? t('Grenzwerte nicht in Sicht') : '', s.points.length < 12 ? t('wenig Werte – Prognose unsicher') : ''].filter(Boolean).join(' · ')) : null;
    if (fcNote) wrap.append(fcNote);
    if (!s.points.some(q => lines.some(l => q[l.key] !== null && q[l.key] !== undefined)) && !s.points.some(q => q.ok !== null && q.ok !== undefined && q.ok < 1)) {
      put(box, h('div', { class: 'muted probe-empty' }, s.points.length ? t('Keine Werte im Zeitraum.') : t('Keine Messungen im Zeitraum: {0}.', rangeLabel())));
      return wrap;
    }
    const linesAll = lines;
    const draw = () => {
      const lines = linesAll.filter(l => !isHid(sc, l.key));
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const vals = [...s.points.flatMap(q => lines.map(l => q[l.key])), ...(mmOn ? s.points.map(q => q.max) : []), ...(s.baseline?.band || []).map(q => q.m)].filter(v => v !== null && v !== undefined);
      if (reg) vals.push(reg.at((t1 - now) / 3600000) + reg.sd);
      // Grenzwerte nur in die Skala, wenn sie in der Nähe der Werte liegen (sonst wären die Werte nur ein Strich)
      const dataTop = Math.max(fmt === msText ? 0.01 : 1e-6, ...vals);
      // Grenzwerte: ausdrücklich gewählte Linien immer in die Skala, sonst nur, wenn sie in der Nähe der Werte liegen
      const near = x => (x !== undefined && x !== null && (thForce || x <= dataTop * 2.5) ? x : 0);
      const showC = critLine || !!reg;
      const top = Math.max(dataTop, warnLine ? near(warn) : 0, showC ? near(crit) : 0) * 1.15;
      const y = v => pad.t + ih - (Math.min(top, Math.max(0, v)) / top) * ih;
      const kids = [];
      for (let i = 0; i <= 4; i++) {
        const v = (top / 4) * i;
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid' }), S('text', { x: pad.l - 6, y: y(v) + 4, class: 'lbl', 'text-anchor': 'end' }, fmt(v)));
      }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      // Ausfälle als Fläche über die ganze Höhe (alle fehlgeschlagen kräftiger als nur einzelne), hinter den Linien;
      // aufeinanderfolgende Abschnitte werden zu einer Fläche zusammengefasst
      if (fails) {
        let run = null;
        const end = () => { if (run) kids.push(S('rect', { x: run.a, width: Math.max(2, run.b - run.a), y: pad.t, height: ih, class: `probe-fail-band${run.all ? ' all' : ''}` })); run = null; };
        for (const q of s.points) {
          if (q.ok === null || q.ok === undefined || q.ok >= 1) { end(); continue; }
          // um den Zeitpunkt der Messung herum (wie der Punkt der Linie), nicht ab Abschnittsbeginn – sonst wirkt
          // der Ausfall bis zum nächsten Messpunkt verschoben
          const tt = qAt(q, s.bucketMs) - s.bucketMs / 2;
          const a = Math.max(pad.l, xs(tt));
          const b = Math.min(pad.l + iw, xs(tt + s.bucketMs));
          const all = q.ok === 0;
          if (run && run.all === all && a - run.b < 1.5) run.b = b; else { end(); run = { a, b, all }; }
        }
        end();
      }
      // Auslastung dahinter
      if (overlay?.mode === 'bps') {
        // Durchsatz ein/aus als Linien auf der rechten Achse
        const pts = overlay.points.filter(q => Date.parse(q.t) >= t0);
        const topR = Math.max(1000, ...pts.map(q => Math.max(q.in ?? 0, q.out ?? 0))) * 1.15;
        const yb = v => pad.t + ih - (Math.min(topR, Math.max(0, v)) / topR) * ih;
        for (const [k, cls] of [['in', 'in'], ['out', 'out']]) {
          const d = linePath(pts.filter(q => q[k] !== null && q[k] !== undefined).map(q => ({ x: xs(qAt(q, overlay.bucketMs)), y: yb(q[k]) })));
          if (d) kids.push(S('path', { d, class: `probe-ov-line ${cls}` }));
        }
        for (const v of [0, topR / 2.3, topR / 1.15]) kids.push(S('text', { x: W - pad.r + 4, y: yb(v) + 4, class: 'lbl', 'text-anchor': 'start' }, bpsText(v).replace(/ ?bit\/s/, '')));
      } else if (overlay) {
        const yu = v => pad.t + ih - (Math.min(100, Math.max(0, v)) / 100) * ih;
        for (const q of overlay.points) {
          if (q.util === null || q.util === undefined) continue;
          const tt = Date.parse(q.t);
          if (tt < t0) continue;
          const x0 = xs(tt);
          kids.push(S('rect', { x: x0, width: Math.max(1.5, xs(tt + overlay.bucketMs) - x0 - 0.5), y: yu(q.util), height: Math.max(0.5, yu(0) - yu(q.util)), class: 'probe-util' }));
        }
        for (const v of [0, 50, 100]) kids.push(S('text', { x: W - pad.r + 6, y: yu(v) + 4, class: 'lbl', 'text-anchor': 'start' }, `${v} %`));
      }
      kids.push(...baselineShapes(s, xs, y, t0, Math.min(t1, Date.now())));
      if (warnLine && warn !== undefined && warn !== null && warn <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(warn), y2: y(warn), class: 'warn-line' }));
      if (critLine && !reg && crit !== undefined && crit !== null && crit <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(crit), y2: y(crit), class: 'warn-line crit' }));
      if (reg) {
        // Zukunft leicht abgesetzt, Trendlinie über den ganzen Zeitraum, Band ± Streuung in der Zukunft
        kids.push(S('rect', { x: xs(now), y: pad.t, width: xs(t1) - xs(now), height: ih, class: 'probe-future' }));
        const yr = tt => y(reg.at((tt - now) / 3600000));
        const steps = 24;
        let band2 = '';
        for (let i = 0; i <= steps; i++) { const tt = now + ((t1 - now) * i) / steps; band2 += `${i ? 'L' : 'M'}${xs(tt).toFixed(1)},${y(reg.at((tt - now) / 3600000) + reg.sd).toFixed(1)}`; }
        for (let i = steps; i >= 0; i--) { const tt = now + ((t1 - now) * i) / steps; band2 += `L${xs(tt).toFixed(1)},${y(reg.at((tt - now) / 3600000) - reg.sd).toFixed(1)}`; }
        kids.push(S('path', { d: `${band2}Z`, class: 'probe-fc-band' }));
        kids.push(S('line', { x1: xs(t0), y1: yr(t0), x2: xs(t1), y2: yr(t1), class: 'probe-fc-line' }));
        if (crit !== undefined && crit !== null && crit <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(crit), y2: y(crit), class: 'warn-line crit' }));
      }
      // Lücke erst, wenn deutlich mehr Zeit als der Abstand des Tests zwischen zwei Werten liegt
      // Lücke: deutlich länger als der Abstand – auch als der vorige Abstand, damit eine Umstellung (z. B. 5 → 1 min) die Linie nicht bricht
      const gap = Math.max(s.bucketMs, (s.test?.interval || 0) * 1000) * 2.5;
      // Min bis Max je Abschnitt als blasses Band hinter der Linie (Lücken wie bei der Linie)
      if (mmOn) {
        let seg = [];
        let prevT = null;
        const flushB = () => {
          // Stufen: die untere Kante als dieselbe Stufenlinie rückwärts, sonst passen oben und unten nicht zusammen
          const lower = lineShape === 'step' ? stepVerts(seg.map(q => ({ x: q.x, y: y(q.min) }))).reverse().map(p => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('')
            : linePath(seg.slice().reverse().map(q => ({ x: q.x, y: y(q.min) }))).replace(/^M/, 'L');
          if (seg.length > 1) kids.push(S('path', { d: `${linePath(seg.map(q => ({ x: q.x, y: y(q.max) })))}${lower}Z`, class: `probe-mm-band ${lines[0]?.cls || ''}` }));
          else if (seg.length === 1) kids.push(S('line', { x1: seg[0].x, x2: seg[0].x, y1: y(seg[0].max), y2: y(seg[0].min), class: `probe-mm-tick ${lines[0]?.cls || ''}` }));
          seg = [];
        };
        for (const q of s.points) {
          const tt = qAt(q, s.bucketMs);
          if (q.min === null || q.min === undefined || q.max === null || q.max === undefined) { flushB(); prevT = null; continue; }
          if (prevT !== null && tt - prevT > gap) flushB();
          seg.push({ x: xs(tt), min: q.min, max: q.max });
          prevT = tt;
        }
        flushB();
      }
      // Flächen (Schichten): jede Linie bis zur Achse gefüllt, die größte hinten – die Linien darüber sind die feinen Trennungen
      const areaKids = [];
      for (const l of lines) {
        let d = '';
        let seg = [];
        const flush = () => {
          if (!seg.length) return;
          const part = linePath(seg.map(pt => ({ x: pt.x, y: y(pt.v) })));
          if (areas && seg.length > 1) areaKids.push(S('path', { d: `${part}L${seg[seg.length - 1].x.toFixed(1)},${y(0).toFixed(1)}L${seg[0].x.toFixed(1)},${y(0).toFixed(1)}Z`, class: `probe-area ${l.cls}`, 'data-ser': l.key }));
          d += part;
          if (seg.length === 1) kids.push(S('circle', { cx: seg[0].x, cy: y(seg[0].v), r: 2, class: `probe-pt ${l.cls}`, 'data-ser': l.key }));
          seg = [];
        };
        let prevT = null;
        let prevDt = 0;
        for (const q of s.points) {
          const v = q[l.key];
          const tt = qAt(q, s.bucketMs);
          if (v === null || v === undefined) { flush(); prevT = null; continue; }
          if (prevT !== null && tt - prevT > Math.max(gap, prevDt * 2.5)) { flush(); prevDt = 0; } else if (prevT !== null) prevDt = tt - prevT;
          seg.push({ x: xs(tt), v, q });
          prevT = tt;
        }
        flush();

        if (d) kids.push(S('path', { d, class: `probe-line${areas ? ' thin' : ''} ${l.cls}`, 'data-ser': l.key }));
        // Punkte an jeder Messung (z. B. Speedtest), mit Linien verbunden
        if (dots || sparse(s.points, iw, t0, t1)) for (const q of s.points) { const v = q[l.key]; if (v !== null && v !== undefined) kids.push(S('circle', { cx: xs(qAt(q, s.bucketMs)), cy: y(v), r: 2.6, class: `probe-pt ${l.cls}`, 'data-ser': l.key })); }
      }
      // Flächen unter alle Linien legen (Reihenfolge der Linien: größte Schicht zuerst, also hinten)
      if (areaKids.length) { const first = kids.findIndex(k => k.getAttribute?.('class')?.startsWith('probe-line')); kids.splice(first < 0 ? kids.length : first, 0, ...areaKids); }
      if (fails) for (const q of s.points) if (q.ok !== null && q.ok !== undefined && q.ok < 1) {
        const tt = qAt(q, s.bucketMs) - s.bucketMs / 2;
        kids.push(S('rect', { x: Math.max(pad.l, xs(tt)), width: Math.max(2, Math.min(pad.l + iw, xs(tt + s.bucketMs)) - Math.max(pad.l, xs(tt))), y: pad.t + ih - 4, height: 4, class: `probe-fail${q.ok === 0 ? ' all' : ''}` }));
      }
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, onExclude: s._ex, describe: tt => {
        if (reg && tt > now) return { title: tipTime(tt), sub: t('Prognose'), rows: [{ sw: 'fc', shape: 'line', label: title || lines[0]?.label, value: fmt(reg.at((tt - now) / 3600000)), note: `± ${fmt(reg.sd)}` }] };
        const q = nearest(s.points, tt, s.bucketMs);
        const ov = overlay ? nearest(overlay.points, tt, overlay.bucketMs) : null;
        // Reihenfolge wie im Diagramm: der höchste Wert oben
        const rows = q ? lines.map(l => ({ sw: l.cls || 'avg', shape: 'line', label: l.label, value: fmt(q[l.key]), v: q[l.key] ?? -Infinity, note: band && l.key === 'avg' && q.min !== null && q.min !== undefined ? `(${fmt(q.min)}–${fmt(q.max)})` : '' }))
          .sort((a, b) => b.v - a.v) : [];
        if (ov && overlay.mode === 'bps') rows.push({ sw: 'ov-in', shape: 'line', label: t('{0} ein', overlay.label), value: bpsText(ov.in) }, { sw: 'ov-out', shape: 'line', label: t('{0} aus', overlay.label), value: bpsText(ov.out) });
        else if (ov && ov.util !== null && ov.util !== undefined) rows.push({ sw: 'util', label: overlay.label, value: pctText(ov.util) });
        if (q && mm && (q.n || 1) > 1) {
          const shown = new Set(lines.map(l => l.key));
          for (const [k, l] of [['max', t('Höchstwert')], ['p95', t('95 %')], ['avg', t('Durchschnitt')], ['min', t('Tiefstwert')]]) if (!shown.has(k) && q[k] !== null && q[k] !== undefined) rows.push({ sw: 'mm', label: l, value: fmt(q[k]), muted: true });
        }
        if (q && blRow(q, fmt)) rows.push(blRow(q, fmt));
        return { at: q ? ptAt(q, s.bucketMs) : undefined, span: q ? qSpan(q, s.bucketMs) : null, marks: q ? lines.map(l => ({ y: q[l.key] === null || q[l.key] === undefined ? NaN : y(q[l.key]), cls: l.cls })) : [],
          title: title ? `${title} – ${q ? ptTitle(q, s.bucketMs) : tipTime(tt)}` : q ? ptTitle(q, s.bucketMs) : tipTime(tt), rows: q ? rows : [{ label: t('kein Wert'), value: '', muted: true }],
          foot: q && q.ok !== undefined && q.ok !== null && fails ? ((q.n || 1) > 1 ? t('{0} Messungen zusammengefasst · {1} erfolgreich', q.n, Math.round(q.ok * q.n)) : t('{0} von {1} erfolgreich', Math.round(q.ok * q.n), q.n)) : q && (q.n || 1) > 1 ? t('{0} Messungen zusammengefasst', q.n) : '' };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // Smoke-Ping wie bei SmokePing: je Abschnitt die Streuung aller Pings als „Rauch“ (Min–Max, 10–90 %, 25–75 %),
  // darin der Median, eingefärbt nach Verlust. Einzelne Ausreißer würden die Skala sprengen – die Skala richtet sich
  // nach dem 90-%-Wert, darüber wird abgeschnitten (Hinweis unter dem Diagramm).
  const SMOKE_LOSS = [[0, 'l0', () => t('kein Verlust')], [5, 'l1', () => t('bis 5 %')], [20, 'l2', () => t('bis 20 %')], [100, 'l3', () => t('über 20 %')]];
  const smokeCls = loss => (loss === null || loss === undefined ? 'l0' : loss <= 0 ? 'l0' : loss <= 5 ? 'l1' : loss <= 20 ? 'l2' : 'l3');
  function smokeChart(s, x) {
    const box = h('div', { class: 'dhcp-days-box probe-chart' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const note = h('span', { class: 'muted' });
    const legend = h('div', { class: 'dns-types-leg small probe-legend' },
      h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw smoke-sw' }), t('Streuung (Min–Max, 10–90 %, 25–75 %)')),
      SMOKE_LOSS.map(([, cls, l]) => h('span', { class: 'dns-leg' }, h('span', { class: `sw probe-sw smoke-med ${cls}` }), t('Median, {0}', l()))),
      s.points.some(q => q.ok === 0) ? h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw fail' }), t('keine Antwort')) : null, note);
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, legend, box, tip);
    const pts = s.points.filter(q => Array.isArray(q.q) || q.avg !== null);
    if (!pts.length && !s.points.some(q => q.ok === 0)) { put(box, h('div', { class: 'muted probe-empty' }, t('Keine Messungen im Zeitraum: {0}.', rangeLabel()))); return wrap; }
    // ohne Einzelwerte (älter als die Aufbewahrung): Min/Ø/Max der Stundenwerte als einfacher Rauch
    const qOf = q => (Array.isArray(q.q) ? q.q : [q.min, null, null, q.avg, null, null, q.max]);
    const H = (200) + TOP_LBL;
    box.style.height = `${H}px`; // Rahmen so hoch wie die Grafik (mit Tagesbeschriftung oben)
    const pad = { l: 64, r: 14, t: 10 + TOP_LBL, b: 26 };
    const [t0, t1] = spanOf(s);
    const p90 = pts.map(q => qOf(q)[5] ?? qOf(q)[6]).filter(v => v !== null && v !== undefined);
    const meds = pts.map(q => qOf(q)[3]).filter(v => v !== null && v !== undefined);
    const maxAll = Math.max(0.01, ...pts.map(q => qOf(q)[6] ?? 0));
    // Skala: typischer 90-%-Wert (95. Perzentil über die Abschnitte) bzw. höchster Median – Ausreißer schneiden ab
    const p90s = p90.slice().sort((a, b) => a - b);
    const typ = p90s.length ? p90s[Math.min(p90s.length - 1, Math.floor(p90s.length * 0.95))] : 0;
    const top = Math.min(maxAll, Math.max(0.01, typ, ...meds) * 1.35) * 1.05;
    if (maxAll > top) note.textContent = t('Spitzen bis {0} oben abgeschnitten', msText(maxAll));
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const y = v => pad.t + ih - (Math.min(top, Math.max(0, v)) / top) * ih;
      const kids = [];
      for (let i = 0; i <= 4; i++) { const v = (top / 4) * i; kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid' }), S('text', { x: pad.l - 6, y: y(v) + 4, class: 'lbl', 'text-anchor': 'end' }, msText(v))); }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      // Breite: so lange, wie der Abschnitt gilt (q.w – bis zur nächsten Messung), sonst ein Abschnitt
      const colW = (tt, w) => [Math.max(pad.l, xs(tt)), Math.min(pad.l + iw, xs(tt + (w || s.bucketMs)))];
      for (const q of s.points) {
        const tt = Date.parse(q.t);
        const [a, b] = colW(tt, q.w);
        if (q.ok === 0) { kids.push(S('rect', { x: a, width: Math.max(2, b - a), y: pad.t, height: ih, class: 'probe-fail-band all' })); continue; }
        const v = qOf(q);
        const w = Math.max(1.5, b - a - (b - a > 4 ? 1 : 0));
        // Rauch: von außen nach innen dunkler
        for (const [lo, hi, cls] of [[0, 6, 's0'], [1, 5, 's1'], [2, 4, 's2']]) {
          if (v[lo] === null || v[lo] === undefined || v[hi] === null || v[hi] === undefined) continue;
          const y1 = y(v[hi]); const y2 = y(v[lo]);
          kids.push(S('rect', { x: a, width: w, y: y1, height: Math.max(1, y2 - y1), class: `probe-smoke ${cls}` }));
        }
      }
      // Median als Stufenlinie, je Abschnitt nach Verlust gefärbt
      for (const q of pts) {
        const m = qOf(q)[3];
        if (m === null || m === undefined || q.ok === 0) continue;
        const [a, b] = colW(Date.parse(q.t), q.w);
        kids.push(S('line', { x1: a, x2: Math.max(a + 2, b), y1: y(m), y2: y(m), class: `probe-smoke-med ${smokeCls(q.a1)}` }));
      }
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, onExclude: s._ex, describe: tt => {
        const q = nearest(s.points, tt, s.bucketMs);
        if (!q) return { title: tipTime(tt), rows: [{ label: t('kein Wert'), value: '', muted: true }] };
        if (q.ok === 0) return { at: ptAt(q, q.w || s.bucketMs), span: qSpan(q, q.w || s.bucketMs), title: ptTitle(q, q.w || s.bucketMs), rows: [{ sw: 'fail', label: t('keine Antwort'), value: pctText(q.a1 ?? 100) }] };
        const v = qOf(q);
        return { at: ptAt(q, q.w || s.bucketMs), span: qSpan(q, q.w || s.bucketMs), marks: [{ y: v[3] === null || v[3] === undefined ? NaN : y(v[3]), cls: `smoke-med ${smokeCls(q.a1)}` }], title: ptTitle(q, q.w || s.bucketMs), rows: [
          { sw: `smoke-med ${smokeCls(q.a1)}`, shape: 'line', label: t('Median'), value: msText(v[3]) },
          v[1] !== null && v[1] !== undefined ? { sw: 'smoke-sw', label: t('10–90 %'), value: `${msText(v[1])} – ${msText(v[5])}` } : null,
          { sw: 'smoke-sw', label: t('Min – Max'), value: `${msText(v[0])} – ${msText(v[6])}` },
          { label: t('Verlust'), value: pctText(q.a1) }].filter(Boolean),
        foot: q.pings ? t('{0} Pings aus {1} Messungen', q.pings, q.n) : t('{0} Messungen', q.n) };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // Ein/Aus-Diagramm (Interface-Durchsatz, Speedtest): als Linien oder Balken, wahlweise gespiegelt –
  // „oben“ (eingehend/Download) über der Achse, „unten“ (ausgehend/Upload) darunter, die Fläche zur Achse leicht gefüllt.
  // Balken sind so breit wie der Abstand der Messungen (mindestens ein Abschnitt). Grenzwerte je Richtung als gestrichelte Linien.
  // „getrennt oben/unten“ je Art merken: Interfaces standardmäßig zusammen, Speedtest standardmäßig getrennt
  const ioMirrorOf = key => { try { const v = localStorage.getItem(`${IO_KEY}.${key}`); return v === null ? key === 'speed' : v === '1'; } catch { return key === 'speed'; } };
  function ioChart(s, opts) {
    const { up, down = null, fmt, bars = false, intervalMs = 0, upTh = {}, downTh = {}, title = null, fails = true, mirrorable = true, onToggle = null, small = false, stats: showStats = true, mirrorKey = 'iface', upCap, downCap } = opts;
    const hasCap = upCap > 0 || downCap > 0;
    const mirror = mirrorable && !!down && ioMirrorOf(mirrorKey);
    const box = h('div', { class: 'dhcp-days-box probe-chart' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const anyFail = fails && s.points.some(q => q.ok !== null && q.ok !== undefined && q.ok < 1);
    const ioSc = `io:${title || ''}:${up.key}:${down?.key || ''}`;
    const legend = h('div', { class: 'dns-types-leg small probe-legend' },
      [up, down].filter(Boolean).map(l => (down ? legItem({ sc: ioSc, k: l.key, sw: h('span', { class: `sw probe-sw ${l.cls}` }), label: l.label, wrap: () => wrap, redraw: () => draw(), canHide: () => [up, down].filter(z => !isHid(ioSc, z.key)).length > 1 })
        : h('span', { class: 'dns-leg' }, h('span', { class: `sw probe-sw ${l.cls}` }), l.label))),
      anyFail ? h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw fail' }), t('fehlgeschlagen')) : null,
      hasCap ? h('span', { class: 'dns-leg', title: t('eingetragene Bandbreite – die Auslastung rechnet damit') }, h('span', { class: 'sw probe-sw cap' }), t('Bandbreite {0}', [upCap, downCap].filter(v => v > 0).map(v => fmt(v)).join(' / '))) : null);
    const toggle = mirrorable && down ? h('button', { class: `chip tiny${mirror ? ' on' : ''}`, title: t('Eingehend/Download über der Achse, ausgehend/Upload darunter'), onclick: e => {
      e.stopPropagation(); try { localStorage.setItem(`${IO_KEY}.${mirrorKey}`, mirror ? '0' : '1'); } catch { /* egal */ }
      if (onToggle) onToggle(); else wrap.replaceWith(ioChart(s, opts));
    } }, t('getrennt oben/unten')) : null;
    // je Richtung: aktuell (letzter Wert), Durchschnitt, Maximum – wie man es von Cacti/MRTG kennt
    const statsOf = l => {
      const v = s.points.map(q => q[l.key]).filter(z => z !== null && z !== undefined);
      return v.length ? { cur: v[v.length - 1], avg: v.reduce((a, b) => a + b, 0) / v.length, max: Math.max(...v) } : null;
    };
    const stats = showStats ? [up, down].filter(Boolean).map(l => [l, statsOf(l)]).filter(([, st]) => st) : [];
    const statTable = stats.length ? h('div', { class: 'probe-io-stats small' }, stats.map(([l, st]) => h('div', { class: 'probe-io-stat' },
      h('span', { class: 'dns-leg' }, h('span', { class: `sw probe-sw ${l.cls}` }), l.short || l.label),
      h('span', { class: 'muted' }, t('aktuell')), h('span', { class: 'mono' }, fmt(st.cur)),
      h('span', { class: 'muted' }, t('Ø')), h('span', { class: 'mono' }, fmt(st.avg)),
      h('span', { class: 'muted' }, t('max.')), h('span', { class: 'mono' }, fmt(st.max))))) : null;
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, h('div', { class: 'probe-layer-head' }, title ? h('span', { class: 'section-title dash-chart-title' }, title) : null, legend, h('span', { class: 'tb-space' }), toggle), box, tip, statTable);
    const H = (mirror ? 230 : small ? 110 : 170) + TOP_LBL;
    if (mirror || small) box.style.height = `${H}px`;
    const pad = { l: 64, r: 14, t: 10 + TOP_LBL, b: 26 };
    const [t0, t1] = spanOf(s);
    // Breite je Messung: Abstand laut Test, aber nie breiter als der tatsächliche Abstand der Werte (ältere Messungen dichter)
    const gaps = s.points.slice(1).map((q, i) => Date.parse(q.t) - Date.parse(s.points[i].t)).filter(d => d > 0).sort((a, b) => a - b);
    const typical = gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity;
    const slot = Math.max(s.bucketMs, Math.min(intervalMs || s.bucketMs, typical));
    const val = (q, l) => (l && !isHid(ioSc, l.key) && q[l.key] !== null && q[l.key] !== undefined ? q[l.key] : null);
    const thv = th => [th.warn, th.crit].filter(v => v !== undefined && v !== null && v > 0);
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const upMax = Math.max(0, ...s.points.map(q => val(q, up) ?? 0), ...thv(upTh), upCap || 0);
      const dnMax = down ? Math.max(0, ...s.points.map(q => val(q, down) ?? 0), ...thv(downTh), downCap || 0) : 0;
      // gespiegelt: jede Hälfte mit eigener Skala (asymmetrische Leitungen wie 300/50 bleiben lesbar), sonst eine gemeinsame
      const top = Math.max(1e-6, mirror ? upMax : Math.max(upMax, dnMax)) * 1.12;
      const topD = mirror ? Math.max(1e-6, dnMax) * 1.12 : top;
      const zero = mirror ? pad.t + ih / 2 : pad.t + ih;
      const half = mirror ? ih / 2 : ih;
      const yU = v => zero - (Math.min(top, Math.max(0, v)) / top) * half;
      const yD = v => (mirror ? zero + (Math.min(topD, Math.max(0, v)) / topD) * half : yU(v));
      const kids = [];
      // Achse und Hilfslinien
      const steps = mirror ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
      for (const f of steps) {
        const v = top * f;
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yU(v), y2: yU(v), class: 'grid' }), S('text', { x: pad.l - 6, y: yU(v) + 4, class: 'lbl', 'text-anchor': 'end' }, fmt(v)));
        if (mirror && f > 0) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yD(topD * f), y2: yD(topD * f), class: 'grid' }), S('text', { x: pad.l - 6, y: yD(topD * f) + 4, class: 'lbl', 'text-anchor': 'end' }, fmt(topD * f)));
      }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      if (mirror) {
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: zero, y2: zero, class: 'probe-io-axis' }));
      }
      // Ausfälle als Fläche über die ganze Höhe, aufeinanderfolgende zusammengefasst
      if (fails) {
        let run = null;
        const end = () => { if (run) kids.push(S('rect', { x: run.a, width: Math.max(2, run.b - run.a), y: pad.t, height: ih, class: `probe-fail-band${run.all ? ' all' : ''}` })); run = null; };
        s.points.forEach((q, i) => {
          if (q.ok === null || q.ok === undefined || q.ok >= 1) { end(); return; }
          const tt = Date.parse(q.t);
          const next = s.points[i + 1] ? Date.parse(s.points[i + 1].t) : Infinity;
          const a = Math.max(pad.l, xs(tt));
          const b = Math.min(pad.l + iw, xs(Math.min(tt + slot, next)));
          const all = q.ok === 0;
          if (run && run.all === all && a - run.b < 1.5) run.b = b; else { end(); run = { a, b, all }; }
        });
        end();
      }
      if (bars) {
        // je Messung ein Balken (nebeneinander, gespiegelt: oben/unten), so breit wie der Abstand der Messungen
        const full = Math.max(2, xs(t0 + slot) - xs(t0) - 1);
        const bw = barWidth(mirror || !down ? full : full / 2, t1 - t0, 0.55);
        // Verlauf von unten nach oben: an der Achse blass, zur Spitze kräftig (beim gespiegelten Teil nach unten)
        const gid = `iog${Math.random().toString(36).slice(2, 8)}`;
        kids.push(S('defs', {}, ...[up, down].filter(Boolean).flatMap(l => [false, true].map(rev => S('linearGradient', { id: `${gid}-${l.cls}${rev ? '-r' : ''}`, x1: 0, y1: rev ? 1 : 0, x2: 0, y2: rev ? 0 : 1 },
          S('stop', { offset: '0%', class: `io-stop-top ${l.cls}` }), S('stop', { offset: '100%', class: `io-stop-base ${l.cls}` }))))));
        const rx = 0; // eckig
        const bar = (l, x0, yTop, hgt, rev) => S('rect', { x: x0, width: bw, y: yTop, height: hgt, rx, class: `probe-io-bar ${l.cls}`, 'data-ser': l.key, fill: `url(#${gid}-${l.cls}${rev ? '-r' : ''})` });
        for (const q of s.points) {
          const cx = xs(barTime(q, slot, s.bucketMs));
          const vu = val(q, up);
          const vd = val(q, down);
          if (mirror || !down) {
            if (vu !== null) kids.push(bar(up, cx - bw / 2, yU(vu), Math.max(1, zero - yU(vu)), false));
            if (vd !== null && down) kids.push(bar(down, cx - bw / 2, zero, Math.max(1, yD(vd) - zero), true));
          } else {
            if (vu !== null) kids.push(bar(up, cx - bw - 0.5, yU(vu), Math.max(1, zero - yU(vu)), false));
            if (vd !== null) kids.push(bar(down, cx + 0.5, yD(vd), Math.max(1, zero - yD(vd)), false));
          }
        }
      } else {
        // Linien mit Lücken bei fehlenden Werten; gespiegelt mit leicht gefüllter Fläche bis zur Achse
        const gap = slot * 2.5;
        for (const [l, yf] of [[up, yU], [down, yD]]) {
          if (!l) continue;
          let seg = [];
          let prevT = null;
          const flush = () => {
            if (seg.length) {
              const d = linePath(seg);
              if (mirror) kids.push(S('path', { d: `${d}L${seg[seg.length - 1].x.toFixed(1)},${zero}L${seg[0].x.toFixed(1)},${zero}Z`, class: `probe-io-area ${l.cls}` }));
              kids.push(S('path', { d, class: `probe-line ${l.cls}`, 'data-ser': l.key }));
            }
            seg = [];
          };
          for (const q of s.points) {
            const v = val(q, l);
            const tt = qAt(q, s.bucketMs);
            if (v === null) { flush(); prevT = null; continue; }
            if (prevT !== null && tt - prevT > gap) flush();
            seg.push({ x: xs(tt), y: yf(v) });
            prevT = tt;
          }
          flush();
        }
      }
      // Grenzwerte je Richtung
      for (const [th, yf] of [[upTh, yU], [down ? downTh : {}, yD]]) {
        if (th.warn) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yf(th.warn), y2: yf(th.warn), class: 'warn-line' }));
        if (th.crit) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yf(th.crit), y2: yf(th.crit), class: 'warn-line crit' }));
      }
      // eingetragene Bandbreite je Richtung als eigene Linie mit Beschriftung
      for (const [cap, yf, l, below] of [[upCap, yU, up, false], [down ? downCap : 0, yD, down, mirror]]) {
        if (!(cap > 0)) continue;
        const yy = yf(cap);
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy, class: `probe-cap-line ${l?.cls || ''}` }),
          S('text', { x: W - pad.r - 4, y: below ? yy + 12 : yy - 4, class: 'lbl probe-cap-lbl', 'text-anchor': 'end' }, `${l?.label || ''} ${fmt(cap)}`));
      }
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, onExclude: s._ex, describe: tt => {
        const q = nearest(s.points, tt, slot);
        if (!q) return { title: tipTime(tt), rows: [{ label: t('kein Wert'), value: '', muted: true }] };
        const rows = [up, down].filter(l => l && !isHid(ioSc, l.key)).map(l => ({ sw: l.cls, shape: bars ? 'box' : 'line', label: l.label, value: val(q, l) === null ? '–' : fmt(val(q, l)), note: l.note ? l.note(q) : '' }));
        return { at: bars ? barTime(q, slot, s.bucketMs) : ptAt(q, s.bucketMs), span: qSpan(q, s.bucketMs), marks: bars ? [] : [[up, yU], [down, yD]].filter(([l]) => l).map(([l, yf]) => ({ y: val(q, l) === null ? NaN : yf(val(q, l)), cls: l.cls })),
          title: ptTitle(q, s.bucketMs), rows, foot: q.ok !== undefined && q.ok !== null && q.ok < 1 ? t('{0} von {1} erfolgreich', Math.round(q.ok * q.n), q.n) : q.n > 1 ? t('{0} Messungen', q.n) : '' };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // Traceroute: je Messung ein gestapelter Balken, unten der erste Hop. Gesamthöhe = Laufzeit zum letzten Hop,
  // jedes Segment = Zuwachs an diesem Hop (mind. 2 px, damit jeder Hop sichtbar bleibt). Farbe nach Verlust:
  // grün (0 %) bis rot (100 %); Hops ohne Antwort („*“) grau – viele Router beantworten Traceroute grundsätzlich nicht.
  const lossColor = l => {
    if (l === null || l === undefined) return '#6b7178';
    const f = Math.max(0, Math.min(1, l / 50)); // ab 50 % ganz rot
    const a = [134, 173, 132]; const b = [196, 143, 134]; const mid = [201, 176, 126];
    const mix = (x, y, k) => x.map((v, i) => Math.round(v + (y[i] - v) * k));
    const c = f < 0.5 ? mix(a, mid, f * 2) : mix(mid, b, (f - 0.5) * 2);
    return `rgb(${c.join(',')})`;
  };
  // Grün nach Hop-Position: erster Hop dunkel, jeder weitere heller bis fast weiß – die Stufen gleichmäßig über die
  // Zahl der Hops verteilt, damit sie so groß wie möglich sind. Gilt auch für die Farbmarken in Tabelle und Wegwechseln.
  function hopShades(s) {
    const n = Math.max(1, ...(s.points || []).map(q => (q.hp || []).length), (s.last?.data?.hops || []).length, ...(s.paths || []).map(pa => pa.hops.length));
    const dark = [46, 90, 55]; const light = [230, 242, 225];
    return Array.from({ length: n }, (_, i) => { const k = n === 1 ? 0 : i / (n - 1); return `rgb(${dark.map((v, c) => Math.round(v + (light[c] - v) * k)).join(',')})`; });
  }
  // Farbe eines Hop-Segments: Verlust ab 5 % färbt gelb bis rot, sonst das Grün seiner Position, ohne Antwort grau
  const hopFill = (sh, i, hp) => (!hp.ip ? lossColor(null) : hp.loss >= 5 ? lossColor(hp.loss) : sh[Math.min(i, sh.length - 1)]);
  const hopSw = (sh, i, ip) => h('span', { class: 'probe-hop-sw', style: { background: ip && ip !== '*' ? sh[Math.min(i, sh.length - 1)] : lossColor(null) } });
  // Zeitpunkt eines Balkens: misst der Test seltener als ein Abschnitt, auf dem Raster seines Abstands
  // (alle 5 Minuten also genau bei :00, :05 …), sonst die Mitte des Abschnitts
  // Balkenbreite: Anteil am Platz je Messung, gedeckelt nach Zeitraum (je länger, desto dünner), immer mit Abstand
  const barWidth = (full, spanMs, share = 0.5) => {
    const h = spanMs / 3600000;
    const cap = h <= 6 ? 14 : h <= 24 ? 10 : h <= 24 * 7 ? 6 : 4;
    return Math.max(1.5, Math.min(cap, full * share, full - 1));
  };
  const barTime = (q, slot, bucketMs) => {
    const tt = Date.parse(q.t);
    return slot > bucketMs ? Math.round((tt + bucketMs / 2) / slot) * slot : qAt(q, bucketMs);
  };
  function traceChart(s, x, sh = hopShades(s)) {
    const pts = s.points.filter(q => (q.hp || []).length);
    if (!pts.length) return s.hours > 48 ? h('div', { class: 'muted small' }, t('Hops je Messung gibt es bis 48 Stunden (aus den Einzelwerten).')) : null;
    const box = h('div', { class: 'dhcp-days-box probe-chart tall' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const legend = h('div', { class: 'dns-types-leg small probe-legend' },
      h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw probe-sw-wide', style: { background: `linear-gradient(90deg, ${sh[0]}, ${sh[sh.length - 1]})` } }), t('erster bis letzter Hop')),
      h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw', style: { background: lossColor(25) } }), t('etwas Verlust')),
      h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw', style: { background: lossColor(100) } }), t('viel Verlust')),
      h('span', { class: 'dns-leg' }, h('span', { class: 'sw probe-sw', style: { background: lossColor(null) } }), t('antwortet nicht')));
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, h('div', { class: 'probe-layer-head' }, h('span', { class: 'section-title dash-chart-title' }, t('Hops je Messung')), legend), box, tip,
      h('div', { class: 'muted small probe-chart-note' }, t('Unten der erste Hop. Höhe = Laufzeit bis zum letzten Hop, jedes Segment = was an diesem Hop dazukommt. Verlust an einem Zwischen-Hop ist oft nur gedrosselte Antwort des Routers – echt ist er, wenn er bis zum Ziel bleibt.')));
    const H = (220) + TOP_LBL;
    box.style.height = `${H}px`; // Rahmen so hoch wie die Grafik – sonst ragt die Zeitachse in den Text darunter
    const pad = { l: 64, r: 14, t: 10 + TOP_LBL, b: 26 };
    const [t0, t1] = spanOf(s);
    const gaps = pts.slice(1).map((q, i) => Date.parse(q.t) - Date.parse(pts[i].t)).filter(d => d > 0).sort((a, b) => a - b);
    const slot = Math.max(s.bucketMs, Math.min((x.interval || 0) * 1000 || s.bucketMs, gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity));
    let hit = [];
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const tops = pts.map(q => q.hp.reduce((m, hp) => Math.max(m, hp.rtt ?? 0), 0));
      const maxHops = Math.max(1, ...pts.map(q => q.hp.length));
      // Platz für die Mindesthöhe je Hop abziehen, damit hohe Balken nicht oben anstoßen
      const room = Math.max(20, ih - maxHops * 2);
      const top = Math.max(0.01, ...tops) * 1.08;
      const k = room / top;
      const kids = [];
      for (let i = 0; i <= 4; i++) { const v = (top / 4) * i; const yy = pad.t + ih - v * k; kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy, class: 'grid' }), S('text', { x: pad.l - 6, y: yy + 4, class: 'lbl', 'text-anchor': 'end' }, msText(v))); }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      const full = Math.max(3, xs(t0 + slot) - xs(t0) - 1);
      const bw = barWidth(full, t1 - t0, 0.45);
      // bis 6 Stunden Balken je Messung, darüber gestapelte Flächen in denselben Farben
      const areaMode = t1 - t0 > 7 * 3600000;
      hit = [];
      for (const q of pts) {
        const cx = xs(barTime(q, slot, s.bucketMs));
        let y = pad.t + ih;
        let prev = 0;
        const segs = [];
        q.hp.forEach((hp, i) => {
          const r = hp.rtt === null || hp.rtt === undefined ? prev : Math.max(prev, hp.rtt);
          const hgt = Math.max(2, (r - prev) * k);
          segs.push({ i, hp, y0: y - hgt, y1: y, add: r - prev });
          if (!areaMode) kids.push(S('rect', { x: cx - bw / 2, width: bw, y: y - hgt, height: hgt, class: 'probe-hop', 'data-hop': i, style: `fill:${!hp.ip ? lossColor(null) : hopFill(sh, i, hp)}` }));
          y -= hgt;
          prev = r;
        });
        hit.push({ x0: cx - bw / 2 - 1, x1: cx + bw / 2 + 1, cx, q, segs });
      }
      if (areaMode) {
        // je Hop-Position eine Fläche zwischen ihrer Unter- und Oberkante; Lücken, wo Messungen fehlen
        const gap = slot * 2.5;
        const runs = [];
        let run = [];
        hit.forEach((b, n) => {
          const prevB = hit[n - 1];
          if (prevB && Date.parse(b.q.t) - Date.parse(prevB.q.t) > gap) { runs.push(run); run = []; }
          run.push(b);
        });
        if (run.length) runs.push(run);
        for (const r of runs) {
          for (let i = 0; i < maxHops; i++) {
            const pts2 = r.filter(b => b.segs[i]);
            if (!pts2.length) continue;
            const w = pts2.length === 1 ? 2 : 0;
            const up = pts2.map((b, j) => `${j ? 'L' : 'M'}${(b.cx - w).toFixed(1)},${b.segs[i].y0.toFixed(1)}${w ? `L${(b.cx + w).toFixed(1)},${b.segs[i].y0.toFixed(1)}` : ''}`).join('');
            const dn = pts2.slice().reverse().map(b => `${w ? `L${(b.cx + w).toFixed(1)},${b.segs[i].y1.toFixed(1)}` : ''}L${(b.cx - w).toFixed(1)},${b.segs[i].y1.toFixed(1)}`).join('');
            const noAns = pts2.every(b => !b.segs[i].hp.ip);
            kids.push(S('path', { d: `${up}${dn}Z`, class: 'probe-hop-area', 'data-hop': i, style: `fill:${noAns ? lossColor(null) : sh[Math.min(i, sh.length - 1)]}` }));
          }
          // Verlust: an den betroffenen Messungen das Stück dieses Hops gelb bis rot darüber
          for (const b of r) for (const g of b.segs) if (g.hp.ip && g.hp.loss >= 5) {
            const half = Math.max(1, Math.min(full / 2, 6));
            kids.push(S('rect', { x: b.cx - half, width: half * 2, y: g.y0, height: g.y1 - g.y0, class: 'probe-hop', 'data-hop': g.i, style: `fill:${lossColor(g.hp.loss)}` }));
          }
        }
      }
      const svg = S('svg', { class: 'dhcp-days-svg probe-hops-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      const at = e => { const r = svg.getBoundingClientRect(); return { mx: (e.clientX - r.left) * (W / r.width), my: (e.clientY - r.top) * (H / r.height) }; };
      svg.addEventListener('mousemove', e => {
        const { mx, my } = at(e);
        // Balken: der getroffene; Flächen: die nächste Messung
        const b = hit.find(z => mx >= z.x0 && mx <= z.x1) || hit.reduce((best, z) => { const d = Math.abs(z.cx - mx); return d < (areaMode ? Math.max(8, full * 1.5) : 8) && (!best || d < best.d) ? { ...z, d } : best; }, null);
        if (!b) { tip.hidden = true; focusHop(null); return; }
        const seg = b.segs.find(g => my >= g.y0 - 0.5 && my <= g.y1 + 0.5);
        focusHop(seg ? seg.i : null);
        const hops = b.q.hp;
        const rowOf = (hp, i, strong) => ({ sw: { color: hopFill(sh, i, hp) }, label: `${i + 1}. ${hp.ip || '*'}`, value: hp.rtt === null || hp.rtt === undefined ? '–' : msText(hp.rtt), note: hp.ip && hp.loss ? t('Verlust {0}', pctText(hp.loss)) : '', strong });
        const spec = seg
          ? { title: t('Hop {0} von {1}', seg.i + 1, hops.length), sub: tipTime(Date.parse(b.q.t)),
            rows: [{ sw: { color: hopFill(sh, seg.i, seg.hp) }, label: seg.hp.ip || t('antwortet nicht'), value: seg.hp.rtt === null || seg.hp.rtt === undefined ? '–' : msText(seg.hp.rtt), strong: true },
              { label: t('dazu an diesem Hop'), value: msText(seg.add), muted: true }, { label: t('Verlust'), value: seg.hp.loss === null || seg.hp.loss === undefined ? '–' : pctText(seg.hp.loss), muted: true }] }
          // ober- oder neben dem Balken: alle Hops, oben der letzte (wie im Balken)
          : { title: tipTime(Date.parse(b.q.t)), sub: t('{0} Hops', hops.length), rows: hops.map((hp, i) => rowOf(hp, i, i === hops.length - 1)).reverse().slice(0, 18) };
        const r = box.getBoundingClientRect();
        showTip(h, tip, spec, { x: e.clientX - r.left, top: 24, width: r.width });
      });
      svg.addEventListener('mouseleave', () => { tip.hidden = true; focusHop(null); });
      if (s._ex) svg.addEventListener('contextmenu', e => { e.preventDefault(); const { mx } = at(e); s._ex(t0 + ((mx - pad.l) / iw) * (t1 - t0), e); });
    };
    // einen Hop hervorheben: im Diagramm alle seine Stücke über die Zeit, dazu die Zeilen in Hop-Tabelle und Wegwechseln
    // (alles mit data-hop im selben Test-Kasten); null = alles normal
    let focused = null;
    const focusHop = i => {
      if (i === focused) return;
      focused = i;
      const scope = wrap.closest('.probe-series') || wrap;
      scope.classList.toggle('hop-focus', i !== null);
      for (const el of scope.querySelectorAll('[data-hop]')) el.classList.toggle('hop-on', i !== null && Number(el.getAttribute('data-hop')) === i);
    };
    wrap.focusHop = focusHop;
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // Grenzwert-Linien je Richtung: SNMP rechnet die Prozent-Grenzwerte in bit/s um (Bandbreite laut Eintrag, sonst Port)
  function ioTh(x, cap, explicitCap) {
    const o = thOpts(x);
    const m = x.effective?.lines || 'none';
    // „auto“: nur mit eingetragener Bandbreite – gegen 1-Gbit-Ports wären die Linien weit über den Werten
    if (m === 'none' || (m === 'auto' && !explicitCap) || !cap) return {};
    const w = (o.warn ?? 80) / 100 * cap;
    const c = (o.crit ?? 95) / 100 * cap;
    return { warn: o.warnLine ? w : undefined, crit: o.critLine ? c : undefined };
  }
  // Grenzwert-Linien eines Tests: Standard keine; „auto“ = Warnung, wenn sie in der Nähe der Werte liegt; sonst wie gewählt
  function thOpts(x) {
    const e = x.effective || {};
    const m = e.lines || 'none';
    return { warn: e.warn ?? x.thresholds?.warn, crit: e.crit, below: e.dir === 'below', warnLine: m === 'auto' || m === 'warn' || m === 'both', critLine: m === 'crit' || m === 'both', thForce: m !== 'auto' };
  }
  const lineChart = (s, x, overlay = null) => {
    if (x.kind === 'smoke') return smokeChart(s, x);
    // Ping und Probe zu Probe: Min, Ø und Max je Abschnitt – Min/Max der einzelnen Pakete (bis 48 h), darüber der Stundenwerte
    if ((x.kind === 'ping' || x.kind === 'p2p') && s.points.some(q => q.avg !== null && q.avg !== undefined)) {
      for (const q of s.points) { if (q.pmin === undefined) q.pmin = q.min ?? null; if (q.pmax === undefined) q.pmax = q.max ?? null; }
      const k = statKey(s);
      return seriesChart(s, { lines: [{ key: k, cls: layCls(x.kind), label: STAT_LABEL()[k] }, { key: 'pmax', cls: `${layCls(x.kind)} ext-max`, label: t('langsamstes Paket') }, { key: 'pmin', cls: `${layCls(x.kind)} ext-min`, label: t('schnellstes Paket') }],
        ...thOpts(x), overlay, forecast: true });
    }
    const k = statKey(s);
    return seriesChart(s, { lines: [{ key: k, cls: layCls(x.kind), label: STAT_LABEL()[k] }], mm: true, ...thOpts(x), overlay, forecast: true });
  };

  // ---------- Schichten (DNS, HTTP): Gateway · L3 Ping · L4 TCP · L7 Dienst ----------
  const hasLayers = s => s.points.some(q => q.l3 !== undefined || q.l4 !== undefined || q.gw !== undefined);
  // wie im OSI-Modell von unten nach oben: unten Gateway, darüber L3, L4, oben L7
  const layerRows = x => [
    ...(x.kind === 'tcp' ? [] : [{ k: 'ok', label: 'L7', sub: t('Antwort des Dienstes'), lay: 'lay-l7' }]),
    { k: x.kind === 'tcp' ? 'ok' : 'l4', label: 'L4', sub: x.kind === 'dns' ? t('Port 53 (UDP/TCP)') : t('Port'), lay: 'lay-l4' },
    { k: 'l3', label: 'L3', sub: t('Ziel per IP (Ping)'), lay: 'lay-l3' },
    { k: 'gw', label: t('Gateway'), sub: t('lokaler Router (Ping)'), lay: 'lay-gw' }];
  const layerMs = { gw: 'gw_ms', l3: 'l3_ms', l4: 'l4_ms', ok: 'avg' };
  const rateCls = v => (v === null || v === undefined ? null : v >= 0.999 ? 'ok' : v <= 0.001 ? 'bad' : 'warn');
  function layerStrip(s, x) {
    const rows = layerRows(x).filter(r => r.k === 'ok' || s.points.some(q => q[r.k] !== null && q[r.k] !== undefined));
    const box = h('div', { class: 'dhcp-days-box probe-chart probe-layers' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const sum = k => { let n = 0, okn = 0; for (const q of s.points) if (q[k] !== null && q[k] !== undefined) { n += q.n; okn += q[k] * q.n; } return n ? okn / n : null; };
    const head = h('div', { class: 'probe-layer-sum small' }, rows.map(r => { const v = sum(r.k); return h('span', { class: `probe-layer-chip ${rateCls(v) || ''}` }, h('b', {}, r.label), ` ${pctText(v === null ? null : v * 100)}`); }));
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, h('div', { class: 'probe-layer-head' }, h('span', { class: 'section-title dash-chart-title' }, t('Schichten')), head), box, tip);
    const RH = 16;
    // unten die Zeitachse wie im Verlauf darüber
    const AX = axesAll ? 18 : 0;
    const H = rows.length * (RH + 4) + 6 + AX;
    box.style.height = `${H}px`;
    const pad = { l: 64, r: 14, t: 4, b: 2 + AX };
    const [t0, t1] = spanOf(s);
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const kids = [];
      rows.forEach((r, i) => {
        const y0 = pad.t + i * (RH + 4);
        kids.push(S('rect', { x: pad.l, y: y0, width: iw, height: RH, class: 'probe-layer-bg' }), S('text', { x: pad.l - 12, y: y0 + RH - 4, class: 'lbl', 'text-anchor': 'end' }, r.label),
          S('rect', { x: pad.l - 7, y: y0 + 3, width: 3, height: RH - 6, rx: 1, class: `probe-ph ${r.lay}` }));
        // durchgehende Bänder: aufeinanderfolgende Abschnitte mit gleicher Stufe zu einer Fläche zusammengefasst,
        // Lücken erst ab dem 2,5-fachen Abstand des Tests; feine Linie, wo die Stufe wechselt
        const slot = Math.max(s.bucketMs, (s.test?.interval || x.interval || 0) * 1000);
        let run = null;
        const end = () => { if (run) kids.push(S('rect', { x: run.a, y: y0, width: Math.max(1.5, run.b - run.a), height: RH, class: `probe-layer ${run.c}` })); run = null; };
        let prevT = null;
        // ein Ausfall bleibt rot, egal wie groß der Abschnitt ist (sonst wird er bei 24 h im 5-Minuten-Abschnitt gelb)
        const stripCls = v => (v === null || v === undefined ? null : v >= 0.999 ? 'ok' : 'bad');
        const ticks = [];
        for (const q of s.points) {
          const c = stripCls(q[r.k]);
          const tt = Date.parse(q.t);
          if (!c) { end(); prevT = null; continue; }
          ticks.push(xs(tt));
          const a = Math.max(pad.l, xs(prevT !== null && tt - prevT <= slot * 2.5 ? prevT + s.bucketMs : tt));
          const b = Math.min(pad.l + iw, xs(tt + Math.min(slot, s.bucketMs * Math.max(1, Math.round(slot / s.bucketMs)))));
          if (run && run.c === c && a - run.b < 1) run.b = Math.max(run.b, b);
          else { if (run) { end(); kids.push(S('line', { x1: a, x2: a, y1: y0, y2: y0 + RH, class: 'probe-layer-sep' })); } run = { a, b, c }; }
          prevT = tt;
        }
        end();
        // feine dunkle Linien zwischen den Messabschnitten (nur, wenn genug Platz ist)
        if (ticks.length > 1 && (ticks[ticks.length - 1] - ticks[0]) / ticks.length >= 3) for (const tx of ticks.slice(1)) kids.push(S('line', { x1: tx, x2: tx, y1: y0, y2: y0 + RH, class: 'probe-layer-tick' }));
      });
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, H - pad.b, axesAll, s); if (axesAll) for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 5, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, onExclude: s._ex, tipTop: 2, describe: tt => {
        const q = nearest(s.points, tt, s.bucketMs);
        if (!q) return { title: tipTime(tt), rows: [{ label: t('kein Wert'), value: '', muted: true }] };
        // wie die Streifen: oben L7, unten Gateway
        return { at: ptAt(q, s.bucketMs), span: qSpan(q, s.bucketMs), title: ptTitle(q, s.bucketMs), sub: t('erreicht im Abschnitt'), rows: rows.map(r => {
          const v = q[r.k];
          const ms = q[layerMs[r.k]];
          return { sw: v === null || v === undefined ? null : `lv-${rateCls(v)}`, label: `${r.label} · ${r.sub}`, value: v === null || v === undefined ? '–' : pctText(v * 100), note: ms !== null && ms !== undefined ? `· ${msText(ms)}` : '' };
        }) };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // Zeitanteile gestapelt (Säulen je Abschnitt) – zusammen die Gesamtzeit; Umschalter zu den Linien je Schicht
  let phaseMode = true;
  // Zeitanteile als Linien statt gestapelter Flächen
  const PHASE_LINES = new Set(['dns']);
  const hasPhases = s => s.points.some(q => q.ph);
  // Farben je Schicht – überall gleich: Gateway grau, L3 blau, L4 ocker, L7 grün (in Abstufungen)
  const PHASES = () => ({
    http: [['dns', t('DNS-Auflösung'), 'lay-l7d'], ['connect', t('L4 TCP-Aufbau'), 'lay-l4'], ['tls', 'TLS', 'lay-l7c'], ['ttfb', t('Warten auf erstes Byte'), 'lay-l7'], ['download', t('Übertragung'), 'lay-l7b']],
    dns: [['net', t('Netz (L3-Laufzeit)'), 'lay-l3'], ['server', t('Bearbeitung im Server'), 'lay-l7'], ['whole', t('gesamt – Ziel antwortet nicht auf Ping'), 'lay-unk']],
    radius: [['net', t('Netz (L3-Laufzeit)'), 'lay-l3'], ['server', t('Bearbeitung im Server'), 'lay-l7'], ['whole', t('gesamt – Ziel antwortet nicht auf Ping'), 'lay-unk']],
    ntp: [['net', t('Netz (L3-Laufzeit)'), 'lay-l3'], ['server', t('Bearbeitung im Server'), 'lay-l7'], ['whole', t('gesamt – Ziel antwortet nicht auf Ping'), 'lay-unk']],
    ldap: [['connect', t('L4 TCP-Aufbau'), 'lay-l4'], ['bind', t('Anmeldung'), 'lay-l7'], ['search', t('Suche'), 'lay-l7b'], ['rest', t('Rest (TLS u. a.)'), 'lay-l7c']],
    smtp: [['connect', t('L4 TCP-Aufbau'), 'lay-l4'], ['banner', t('Begrüßung'), 'lay-l7'], ['dialog', t('EHLO, TLS, Anmeldung'), 'lay-l7b']],
    ssh: [['connect', t('L4 TCP-Aufbau'), 'lay-l4'], ['login', t('Anmeldung bis Eingabeaufforderung'), 'lay-l7'], ['command', t('Befehl'), 'lay-l7b']] });
  // Linienfarbe eines Tests nach seiner Schicht
  const layCls = kind => `lay-${osiOf(kind)}`;
  function phaseChart(s, x) {
    const parts = (PHASES()[x.kind] || []).filter(([k]) => k !== 'whole' || s.points.some(q => q.ph?.whole));
    const box = h('div', { class: 'dhcp-days-box probe-chart' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const legend = h('div', { class: 'dns-types-leg small probe-legend' }, parts.map(([k, label, cls]) => h('span', { class: 'dns-leg' }, h('span', { class: `sw probe-sw ${cls}` }), label)));
    const toggle = h('button', { class: 'link-btn small', onclick: e => { e.stopPropagation(); phaseMode = false; wrap.replaceWith(layerChart(s, x)); } }, t('als Linien je Schicht'));
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, h('div', { class: 'probe-layer-head' }, h('span', { class: 'section-title dash-chart-title' }, t('Zeitanteile')), legend, h('span', { class: 'tb-space' }), toggle), box, tip);
    const H = (170) + TOP_LBL;
    box.style.height = `${H}px`; // Rahmen so hoch wie die Grafik (mit Tagesbeschriftung oben)
    const pad = { l: 64, r: 14, t: 10 + TOP_LBL, b: 26 };
    const [t0, t1] = spanOf(s);
    const tho = thOpts(x);
    const warn = tho.warnLine ? tho.warn : undefined;
    const crit = tho.critLine ? tho.crit : undefined;
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const tot = q => parts.reduce((a, [k]) => a + (q.ph?.[k] || 0), 0);
      const peak = Math.max(0.01, ...s.points.filter(q => q.ph).map(q => (PHASE_LINES.has(x.kind) ? Math.max(...parts.map(([k]) => q.ph[k] || 0)) : tot(q))), ...(s.baseline?.band || []).map(q => q.m), ...(tho.thForce ? [warn ?? 0, crit ?? 0] : []));
      const raw = peak / 3;
      const p10 = 10 ** Math.floor(Math.log10(raw));
      const step = [1, 2, 2.5, 5, 10].map(f => f * p10).find(v => v >= raw);
      const top = Math.ceil(peak / step) * step;
      const y = v => pad.t + ih - (Math.min(top, v) / top) * ih;
      const kids = [];
      for (let v = 0; v <= top + step * 1e-6; v += step) {
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? 'grid' : 'grid base' }), S('text', { x: pad.l - 6, y: y(v) + 4, class: 'lbl', 'text-anchor': 'end' }, msText(v)));
        if (v + step <= top + step * 1e-6) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v + step / 2), y2: y(v + step / 2), class: 'grid h-fine' }));
      }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      // gestapelte Flächen je Anteil (unten der erste), Lücken bei fehlenden Messungen; feine Linie als Trennung
      const gap = Math.max(s.bucketMs, (s.test?.interval || x.interval || 0) * 1000) * 2.5;
      const runs = [];
      let run = [];
      let prevT = null;
      let prevDt = 0;
      for (const q of s.points) {
        const tt = qAt(q, s.bucketMs);
        const broken = !q.ph || (prevT !== null && tt - prevT > Math.max(gap, prevDt * 2.5));
        if (broken) { if (run.length) runs.push(run); run = []; prevDt = 0; } else if (prevT !== null) prevDt = tt - prevT;
        if (q.ph) { run.push({ x: xs(tt), ph: q.ph }); prevT = tt; } else prevT = null;
      }
      if (run.length) runs.push(run);
      // DNS: je Anteil eine eigene Linie (nicht gestapelt) – Netz und Bearbeitung im Server lassen sich so direkt vergleichen
      const asLines = PHASE_LINES.has(x.kind);
      if (asLines) for (const r of runs) {
        parts.forEach(([k, , cls]) => {
          const pts = r.filter(pt => Number.isFinite(pt.ph[k]));
          if (!pts.length) return;
          if (pts.length === 1) { kids.push(S('circle', { cx: pts[0].x, cy: y(Math.max(0, pts[0].ph[k])), r: 2, class: `probe-pt ${cls}` })); return; }
          kids.push(S('path', { d: pts.map((pt, n) => `${n ? 'L' : 'M'}${pt.x.toFixed(1)},${y(Math.max(0, pt.ph[k])).toFixed(1)}`).join(''), class: `probe-line ${cls}` }));
        });
      }
      // bis 6 Stunden gestapelte Balken je Messung (auf dem Raster des Abstands), darüber gestapelte Flächen
      const asBars = !asLines && t1 - t0 <= 7 * 3600000;
      if (asBars) {
        const slot = Math.max(s.bucketMs, (s.test?.interval || x.interval || 0) * 1000);
        const bw = barWidth(Math.max(2, xs(t0 + slot) - xs(t0) - 1), t1 - t0, 0.5);
        for (const q of s.points) {
          if (!q.ph) continue;
          const cx = xs(barTime(q, slot, s.bucketMs));
          let acc = 0;
          parts.forEach(([k, , cls]) => {
            const v = Math.max(0, q.ph[k] || 0);
            if (v <= 0) return;
            kids.push(S('rect', { x: cx - bw / 2, width: bw, y: y(acc + v), height: Math.max(0.5, y(acc) - y(acc + v)), class: `probe-ph ${cls}` }));
            acc += v;
          });
        }
      }
      if (!asLines && !asBars) for (const r of runs) {
        const cum = r.map(pt => { let a = 0; return parts.map(([k]) => (a += Math.max(0, pt.ph[k] || 0))); });
        parts.forEach(([, , cls], i) => {
          const upper = r.map((pt, j) => [pt.x, y(cum[j][i])]);
          const lower = r.map((pt, j) => [pt.x, y(i ? cum[j][i - 1] : 0)]).reverse();
          // einzelne Messung: als schmaler Streifen, damit sie sichtbar bleibt
          if (r.length === 1) { const w = 3; upper.unshift([upper[0][0] - w, upper[0][1]]); upper[1][0] += w; lower.unshift([lower[0][0] + w, lower[0][1]]); lower[1][0] -= w; }
          const pts = [...upper, ...lower].map(([px, py], n) => `${n ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
          kids.push(S('path', { d: `${pts}Z`, class: `probe-ph-area ${cls}` }));
          kids.push(S('path', { d: upper.map(([px, py], n) => `${n ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(''), class: 'probe-ph-edge' }));
        });
      }
      kids.push(...baselineShapes(s, xs, y, t0, Math.min(t1, Date.now())));
      if (warn !== undefined && warn !== null && warn <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(warn), y2: y(warn), class: 'warn-line' }));
      if (crit !== undefined && crit !== null && crit <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(crit), y2: y(crit), class: 'warn-line crit' }));
      for (const q of s.points) if (q.ok !== null && q.ok !== undefined && q.ok < 1) {
        const tt = Date.parse(q.t);
        kids.push(S('rect', { x: xs(tt), width: Math.max(2, xs(tt + s.bucketMs) - xs(tt)), y: pad.t + ih - 4, height: 4, class: `probe-fail${q.ok === 0 ? ' all' : ''}` }));
      }
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, onExclude: s._ex, describe: tt => {
        const q = nearest(s.points, tt, s.bucketMs);
        if (!q?.ph) return { title: tipTime(tt), rows: [{ label: t('kein Wert'), value: '', muted: true }] };
        // wie gestapelt: oberster Anteil zuerst
        return { at: ptAt(q, s.bucketMs), span: qSpan(q, s.bucketMs), marks: [{ y: y(tot(q)), cls: 'total' }], title: ptTitle(q, s.bucketMs), rows: parts.filter(([k]) => !((k === 'tls' || k === 'whole' || ((k === 'net' || k === 'server') && q.ph.whole && !q.ph.net)) && !q.ph[k])).map(([k, label, cls]) => ({ sw: cls, label, value: msText(q.ph[k]) })).reverse(),
          total: { label: t('zusammen'), value: msText(tot(q)) }, foot: q.bl !== undefined && q.bl !== null ? t('Baseline (normal) {0} · 95 % {1}', msText(q.bl), msText(q.bl95)) : '' };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // DHCP: Angebote der letzten Messung
  function dhcpOffers(d) {
    const offers = d?.offers || [];
    if (!offers.length) return null;
    return h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-hops' },
      h('thead', {}, h('tr', {}, h('th', {}, t('DHCP-Server')), h('th', {}, t('bietet an')), h('th', {}, t('Gateway')), h('th', {}, t('DNS-Server')), h('th', {}, t('Lease')), h('th', { class: 'num' }, t('Antwort')))),
      h('tbody', {}, offers.map(o => h('tr', { class: (d.foreign || []).includes(o.server) ? 'warn-text' : '' }, h('td', { class: 'mono' }, o.server), h('td', { class: 'mono' }, `${o.ip}${o.mask ? ` / ${o.mask}` : ''}`),
        h('td', { class: 'mono' }, (o.router || []).join(', ') || '–'), h('td', { class: 'mono' }, (o.dns || []).join(', ') || '–'), h('td', {}, o.lease ? durText(o.lease) : '–'), h('td', { class: 'num mono' }, msText(o.ms)))))));
  }
  // Zeiten je Schicht in einem Diagramm: L7 (Gesamt), L4 (Verbindungsaufbau), L3 (Ping), Gateway (Ping)
  const layerChart = (s, x, overlay = null) => {
    const el = seriesChart(s, {
    lines: [{ key: statKey(s), cls: layCls(x.kind), label: `${x.kind === 'tcp' ? (x.params?.proto === 'udp' ? t('L4 UDP-Antwort') : t('L4 TCP-Aufbau')) : t('L7 {0} gesamt', KIND()[x.kind])}${statKey(s) === 'avg' ? '' : ` (${STAT_LABEL()[statKey(s)]})`}` },
      ...(x.kind === 'tcp' ? [] : [{ key: 'l4_ms', cls: 'lay-l4', label: t('L4 TCP-Aufbau') }]),
      { key: 'l3_ms', cls: 'lay-l3', label: t('L3 Ping Ziel') },
      { key: 'gw_ms', cls: 'lay-gw', label: t('Ping Gateway') }].filter((l, i) => i === 0 || s.points.some(q => q[l.key] !== null && q[l.key] !== undefined)),
    ...thOpts(x), overlay, forecast: true, areas: true });
    if (hasPhases(s)) {
      const b = h('button', { class: 'link-btn small probe-ph-toggle', onclick: e => { e.stopPropagation(); phaseMode = true; el.replaceWith(phaseChart(s, x)); } }, t('als Zeitanteile (gestapelt)'));
      el.prepend(b);
    }
    return el;
  };

  // tone 'bad': Verlust/Fehler – gedämpftes Rot statt der normalen Balkenfarbe
  function barChart(s, key, title, fmtV, tone = '', x = null) {
    if (!s.points.some(q => q[key] !== null && q[key] !== undefined)) return null;
    // alles 0 (z. B. kein Paketverlust): nur eine Zeile statt einer leeren Achse
    if (!s.points.some(q => q[key])) return h('div', { class: 'dhcp-chart-wrap dhcp-days probe-zero' }, h('span', { class: 'section-title dash-chart-title' }, title), h('span', { class: 'muted small' }, ` ${t('– im ganzen Zeitraum 0')}`));
    const box = h('div', { class: 'dhcp-days-box probe-chart small' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, h('div', { class: 'section-title dash-chart-title' }, title), box, tip);
    const H = axesAll ? 128 : 110;
    box.style.height = `${H}px`;
    const pad = { l: 64, r: 14, t: 8, b: axesAll ? 24 : 6 }; // gleicher linker Rand wie der Verlauf darüber – Zeiten liegen übereinander; unten die Zeitachse
    const [t0, t1] = spanOf(s);
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      // runde Skala (1/2/2,5/5 × 10^n) mit 3–4 beschrifteten Stufen und feinen waagrechten Linien dazwischen
      const peak = Math.max(key === 'a1' && title.includes('%') ? 5 : 1e-6, ...s.points.map(q => q[key] ?? 0));
      const raw = peak / 3;
      const p10 = 10 ** Math.floor(Math.log10(raw));
      const step = [1, 2, 2.5, 5, 10].map(f => f * p10).find(v => v >= raw);
      const top = Math.ceil(peak / step) * step || step;
      const y = v => Math.round(pad.t + ih - (Math.min(top, v) / top) * ih) + 0.5;
      const kids = [];
      for (let v = 0; v <= top + step * 1e-6; v += step) {
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? 'grid' : 'grid base' }), S('text', { x: pad.l - 6, y: y(v) + 4, class: 'lbl', 'text-anchor': 'end' }, fmtV(v)));
        if (v + step <= top + step * 1e-6) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v + step / 2), y2: y(v + step / 2), class: 'grid h-fine' }));
      }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, axesAll, s); if (axesAll) for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 7, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      // wie die Zeitanteile darüber: bis 7 Stunden schmale Säulen je Messung (gleiche Breite, mittig auf dem Messzeitpunkt),
      // bei längeren Zeiträumen Balken über das ganze Zeitfenster
      const narrow = t1 - t0 <= 7 * 3600000;
      const slot = Math.max(s.bucketMs, (s.test?.interval || x?.interval || 0) * 1000);
      const nbw = barWidth(Math.max(2, xs(t0 + slot) - xs(t0) - 1), t1 - t0, 0.5);
      for (const q of s.points) {
        const v = q[key];
        if (v === null || v <= 0) continue;
        const tt = Date.parse(q.t);
        const x0 = narrow ? xs(barTime(q, slot, s.bucketMs)) - nbw / 2 : xs(tt);
        const bw = narrow ? nbw : Math.max(1.5, xs(tt + s.bucketMs) - x0 - 1);
        kids.push(S('rect', { x: x0, width: bw, y: y(v), height: Math.max(1, y(0) - y(v)), class: `b ${tone === 'bad' ? 'loss' : key === 'a1' && fmtV === pctText ? 'warn' : 'ok'}` }));
      }
      // ganze Fläche nimmt die Maus an (auch zwischen den Balken)
      kids.unshift(S('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' }));
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, onExclude: s._ex, tipTop: 4, describe: tt => { const q = nearest(s.points, tt, s.bucketMs); return { at: q ? ptAt(q, s.bucketMs) : undefined, span: q ? qSpan(q, s.bucketMs) : null, title: q ? ptTitle(q, s.bucketMs) : tipTime(tt), rows: [{ sw: tone === 'bad' ? 'bar-loss' : key === 'a1' && fmtV === pctText ? 'bar-warn' : 'bar', label: title, value: q && q[key] !== null && q[key] !== undefined ? fmtV(q[key]) : '–' }] }; } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }

  // Auslastung einer Richtung: flaches Diagramm, immer 0–100 %, je Abschnitt ein Balken – ab Warnung gelb, ab Fehler rot
  function utilChart(s, { key, cls, title, warn = 80, crit = 95, lines = false }) {
    const pts = s.points.filter(q => q[key] !== null && q[key] !== undefined);
    if (!pts.length) return null;
    const box = h('div', { class: 'dhcp-days-box probe-chart small' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const n = pts.reduce((a, q) => a + (q.n || 1), 0);
    const avg = pts.reduce((a, q) => a + q[key] * (q.n || 1), 0) / Math.max(1, n);
    const max = Math.max(...pts.map(q => q[key]));
    const cur = pts[pts.length - 1][key];
    const lv = v => (v >= crit ? 'crit' : v >= warn ? 'warn' : cls);
    const stat = (l, v) => h('span', { class: 'probe-util-stat' }, h('span', { class: 'muted' }, l), ' ', h('b', { class: `mono ${lv(v) === cls ? '' : `${lv(v)}-text`}` }, pctText(v)));
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days probe-util' },
      h('div', { class: 'probe-util-head' }, h('span', { class: `sw probe-sw ${cls}` }), h('span', { class: 'section-title dash-chart-title' }, title), h('span', { class: 'tb-space' }),
        stat(t('aktuell'), cur), stat('Ø', avg), stat(t('max.'), max)), box, tip);
    // unten die Zeitachse (Schalter „Zeitachse unter jeder Grafik“)
    const AX = axesAll ? 18 : 0;
    const H = 66 + TOP_LBL + AX;
    box.style.height = `${H}px`;
    const pad = { l: 64, r: 14, t: 6 + TOP_LBL, b: 4 + AX };
    const [t0, t1] = spanOf(s);
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const y = v => pad.t + ih - (Math.min(100, Math.max(0, v)) / 100) * ih;
      // Hintergrund bis 100 % – man sieht immer, wie viel Luft noch ist
      const kids = [S('rect', { x: pad.l, y: pad.t, width: iw, height: ih, class: 'probe-util-track' })];
      for (const v of [0, 50, 100]) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? 'grid' : 'grid base' }), S('text', { x: pad.l - 6, y: y(v) + 4, class: 'lbl', 'text-anchor': 'end' }, `${v} %`));
      for (const v of [25, 75]) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid h-fine' }));
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, axesAll, s); if (axesAll) for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 5, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      if (lines) for (const [v, c] of [[warn, 'warn-line'], [crit, 'warn-line crit']]) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: c }));
      for (const q of pts) {
        const tt = Date.parse(q.t);
        const x0 = xs(tt);
        const bw = Math.max(1.5, xs(tt + s.bucketMs) - x0 - 1);
        const v = q[key];
        if (v <= 0) continue;
        kids.push(S('rect', { x: x0, width: bw, y: y(v), height: Math.max(1, y(0) - y(v)), rx: Math.min(1.5, bw / 3), class: `probe-util-bar ${lv(v)}` }));
      }
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, tipTop: 4, describe: tt => {
        const q = nearest(pts, tt, s.bucketMs);
        if (!q) return { title: tipTime(tt), rows: [{ label: t('kein Wert'), value: '', muted: true }] };
        return { at: ptAt(q, s.bucketMs), span: qSpan(q, s.bucketMs), title: ptTitle(q, s.bucketMs), rows: [{ sw: lv(q[key]) === cls ? cls : `util-${lv(q[key])}`, label: title, value: pctText(q[key]) }],
          foot: (q.n || 1) > 1 ? t('{0} Messungen zusammengefasst', q.n) : '' };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }

  // ---------- Tests ----------

  // Tests: Auswahl (Kästchen) → als Testpaket speichern; Tests eines Pakets mit Kennzeichen
  const testPick = new Set();
  // Liste „Tests“: Suche, Art- und Zustands-Filter (gemerkt), sortierbare Spalten
  const TF_KEY = 'leitstand.ipam.probes.testFilter';
  const testFilter = (() => { try { const v = JSON.parse(localStorage.getItem(TF_KEY) || '{}'); return { kinds: Array.isArray(v.kinds) ? v.kinds : [], state: v.state || 'all', sort: v.sort || 'kind', dir: v.dir === -1 ? -1 : 1, scope: ['svc', 'dev'].includes(v.scope) ? v.scope : 'all' }; } catch { return { q: '', kinds: [], state: 'all', sort: 'kind', dir: 1, scope: 'all' }; } })();
  const saveTestFilter = () => { try { localStorage.setItem(TF_KEY, JSON.stringify({ kinds: testFilter.kinds, state: testFilter.state, sort: testFilter.sort, dir: testFilter.dir, scope: testFilter.scope })); } catch { /* egal */ } };
  // Geräte-Tests: Gerätename aus der CMDB und Health je Gerät (nachgeladen)
  const devName = id => (ctx.model().devices || []).find(d => d.id === id)?.name || `#${id}`;
  let devHealth = {};
  let devHealthJson = '';
  const devOpen = new Set();
  const loadDevHealth = async redraw => {
    let hl; try { hl = await api('GET', `${API}/devmon/health`); } catch { return; }
    const j = JSON.stringify(hl); if (j === devHealthJson) return;
    devHealth = hl; devHealthJson = j; redraw?.();
  };
  const devChip = x => (x.device_id ? h('span', { class: 'chip tiny probe-dev-chip', title: t('Geräte-Test – gehört zu „{0}“ in der CMDB', devName(x.device_id)) }, icon('mdi-devices', '', 'xs'), ` ${devName(x.device_id)}`) : null);
  // Probes, auf denen ein Test wirklich läuft: direkt, über ihren Standort oder eine Standortgruppe, oder „alle“ (des Mandanten)
  const pkgsOfTest = x => (x.packages || []).map(id => (data.packages || []).find(q => q.id === id)).filter(Boolean);
  function runsOnTarget(tg, tenantId) {
    const locs = new Set(tg.locations || []);
    for (const gid of tg.groups || []) for (const l of data.groups.find(g => g.id === gid)?.location_ids || []) locs.add(l);
    return data.probes.filter(p => (tg.all && (!tenantId || (p.tenant_id ?? null) === tenantId)) || (tg.probes || []).includes(p.id) || (p.location_id && locs.has(p.location_id)));
  }
  // eigene Zuweisung plus die seiner Pakete – eine Probe zählt nur einmal
  function runsOn(x) {
    const ids = new Set();
    for (const tg of [x.target || {}, ...pkgsOfTest(x).map(q => q.target || {})]) for (const p of runsOnTarget(tg, x.tenant_id)) ids.add(p.id);
    return data.probes.filter(p => ids.has(p.id));
  }
  // Wo wird der Test noch verwendet? Probes (direkt oder über Pakete), Pakete, Diagramme, Dashboards
  function usageOf(x) {
    return {
      probes: runsOn(x),
      packages: pkgsOfTest(x),
      charts: (data.charts || []).filter(c => (c.series || []).some(sv => sv.test_id === x.id)),
      boards: (data.boards || []).filter(b => (b.tiles || []).some(q => q.test_id === x.id))
    };
  }
  const inUse = u => u.probes.length || u.packages.length || u.charts.length || u.boards.length;
  // gemeinsamer Lösch-Dialog für einen oder mehrere Tests – mit Warnung, wenn sie noch verwendet werden
  async function deleteTestsDialog(list, done) {
    const rows = list.map(x => ({ x, u: usageOf(x) }));
    const used = rows.filter(r => inUse(r.u));
    const names = (arr, max = 4) => arr.length <= max ? arr.map(q => q.name).join(', ') : `${arr.slice(0, max).map(q => q.name).join(', ')} ${t('+{0} weitere', arr.length - max)}`;
    const useText = u => [
      u.probes.length ? t('läuft auf {0} Probes: {1}', u.probes.length, names(u.probes)) : t('läuft auf keiner Probe'),
      u.packages.length ? t('in Testpaketen: {0}', names(u.packages)) : '',
      u.charts.length ? t('in Diagrammen: {0}', names(u.charts)) : '',
      u.boards.length ? t('in Dashboards: {0}', names(u.boards)) : ''
    ].filter(Boolean).join(' · ');
    const msg = [
      h('p', {}, list.length === 1 ? t('„{0}“ mit allen Messwerten löschen?', list[0].name) : t('{0} Tests mit allen Messwerten löschen?', list.length)),
      used.length ? h('p', { class: 'warn-text' }, list.length === 1 ? t('Der Test wird noch verwendet:') : t('{0} davon werden noch verwendet:', used.length)) : h('p', { class: 'muted small' }, list.length === 1 ? t('Der Test läuft nirgends und steckt in keinem Paket, Diagramm oder Dashboard.') : t('Keiner davon läuft noch oder steckt in einem Paket, Diagramm oder Dashboard.')),
      h('div', { class: 'probe-del-list' }, rows.map(r => h('div', { class: `probe-del-row${inUse(r.u) ? ' used' : ''}` },
        h('span', { class: 'probe-del-name' }, h('i', { class: `mdi ${inUse(r.u) ? 'mdi-alert-outline' : 'mdi-check'}` }), ` ${r.x.name}`, h('span', { class: 'muted small' }, ` · ${KIND()[r.x.kind] || r.x.kind}`)),
        h('span', { class: 'muted small' }, useText(r.u))))),
      used.length ? h('p', { class: 'small' }, t('Die Probes hören damit auf zu messen; aus Paketen verschwindet der Test, in Diagrammen und Dashboards bleibt die Kachel bzw. Linie leer, bis du sie anpasst.')) : null
    ];
    const ok = await confirmDialog({ title: list.length === 1 ? t('Test löschen') : t('Tests löschen'), message: msg, confirmText: used.length ? t('Trotzdem löschen') : t('Löschen') });
    if (!ok) return;
    await run(async () => { for (const r of rows) await api('DELETE', `${API}/probe-tests/${r.x.id}`); }, list.length === 1 ? t('Gelöscht') : t('{0} Tests gelöscht', list.length), async () => { if (done) done(); await refresh(); });
  }
  // Zuweisungen als Einträge: Probe, Standort, Standortgruppe
  function assignItems(x) {
    const tg = x.target || {};
    if (tg.all) return [{ icon: 'mdi-select-all', label: t('alle Probes') }];
    return [...(tg.probes || []).map(id => ({ icon: 'mdi-access-point', label: data.probes.find(p => p.id === id)?.name || '?' })),
      ...(tg.locations || []).map(id => ({ icon: 'mdi-map-marker-outline', label: locName(id) })),
      ...(tg.groups || []).map(id => ({ icon: 'mdi-folder-outline', label: data.groups.find(g => g.id === id)?.name || '?' }))];
  }
  function assignDialog(x) {
    const tg = x.target || {};
    const pkgs = pkgsOfTest(x);
    const runs = runsOn(x);
    const sec = (title, items) => (items.length ? h('div', {}, h('div', { class: 'section-title' }, title), h('div', { class: 'probe-assign-list' }, items)) : null);
    const item = (ic, label, extra) => h('div', { class: 'probe-assign-item' }, icon(ic, '', 'sm'), h('span', {}, label), extra || null);
    const body = h('div', { class: 'dns-form' },
      h('div', { class: 'section-title' }, t('Direkt zugewiesen')),
      !assignItems(x).length ? h('div', { class: 'muted small' }, t('keine eigene Zuweisung')) : null,
      tg.all ? h('div', {}, t('Allen Probes (des Mandanten) zugewiesen.')) : null,
      sec(t('Probes'), (tg.probes || []).map(id => item('mdi-access-point', data.probes.find(p => p.id === id)?.name || '?'))),
      sec(t('Standorte'), (tg.locations || []).map(id => item('mdi-map-marker-outline', locName(id), h('span', { class: 'muted small' }, t('{0} Probes', data.probes.filter(p => p.location_id === id).length))))),
      sec(t('Standortgruppen'), (tg.groups || []).map(id => { const g = data.groups.find(q => q.id === id); return item('mdi-folder-outline', g?.name || '?', h('span', { class: 'muted small' }, g ? g.location_ids.map(locName).join(', ') : '')); })),
      pkgs.length ? h('div', {}, h('div', { class: 'section-title' }, t('Über Testpakete')), h('div', { class: 'probe-assign-list' }, pkgs.map(q => item('mdi-package-variant-closed', q.name, h('span', { class: 'muted small' }, assignText(q) || t('nicht zugewiesen')))))) : null,
      h('div', { class: 'section-title' }, t('Läuft damit auf {0} Probes', runs.length)),
      runs.length ? h('div', { class: 'probe-assign-list' }, runs.map(p => h('div', { class: 'probe-assign-item' }, dot(p), h('span', {}, p.name), locName(p.location_id) ? h('span', { class: 'muted small' }, locName(p.location_id)) : null))) : h('div', { class: 'muted small' }, t('auf keiner Probe')));
    modal(t('Läuft auf – {0}', x.name), body, t('Bearbeiten …'), mm => { mm.close(); testDialog(x); });
  }
  const originText = x => {
    const o = x.origin || {};
    if (o.type === 'tpl') return h('span', { class: 'probe-origin', title: t('aus der Vorlage „{0}“ angelegt', o.name) }, icon('mdi-content-duplicate', '', 'xs'), o.name);
    if (o.type === 'copy') { const src = tests().find(q => q.id === o.id); return h('span', { class: 'probe-origin', title: t('Kopie von „{0}“', src?.name || o.name) }, icon('mdi-content-copy', '', 'xs'), t('Kopie von {0}', src?.name || o.name)); }
    return h('span', { class: 'muted' }, '–');
  };
  const copyTest = x => testDialog(null, null, { ...x, id: undefined, name: t('{0} (Kopie)', x.name), copy_from: x.id, origin: undefined, packages: [] });
  function testsView() {
    const list = tests();
    for (const id of [...testPick]) if (!list.some(x => x.id === id)) testPick.delete(id);
    const bar = h('div', { class: 'probe-pick-bar' });
    const picked = () => list.filter(x => testPick.has(x.id));
    const paintBar = () => {
      const ps = picked();
      const sameKind = ps.length >= 2 && ps.every(x => x.kind === ps[0].kind);
      put(bar, testPick.size ? [h('span', { class: 'small' }, t('{0} ausgewählt', testPick.size)),
        h('button', { class: 'btn small-btn', disabled: !sameKind, title: sameKind ? t('Einstellungen nebeneinander, Unterschiede hervorgehoben – angleichen ohne Ziel und Zugangsdaten') : t('mindestens zwei Tests derselben Art ankreuzen'), onclick: () => compareDialog(ps) }, t('Vergleichen …')),
        h('button', { class: 'btn small-btn', title: t('Ergebnisse der gewählten Tests auf allen Probes nebeneinander'), onclick: () => setSection(`t:${ps.map(x => x.id).join(',')}`) }, t('Ergebnisse')),
        h('button', { class: 'btn small-btn', disabled: ps.length < 2, title: ps.length < 2 ? t('mindestens zwei Tests ankreuzen') : t('Einstellungen bei allen gewählten Tests auf einmal ändern – unterschiedliche Werte werden markiert'), onclick: () => bulkEditDialog(ps) }, t('Bearbeiten …')),
        h('button', { class: 'btn small-btn', onclick: () => packageDialog(null, [...testPick]) }, t('Als Testpaket speichern …')),
        (data.packages || []).length ? h('button', { class: 'btn small-btn', onclick: () => addToPackageDialog([...testPick]) }, t('Zu Paket hinzufügen …')) : null,
        h('button', { class: 'btn small-btn danger', onclick: () => deleteTestsDialog(picked(), () => testPick.clear()) }, t('Löschen …')),
        h('button', { class: 'link-btn small', onclick: () => { testPick.clear(); paint(); } }, t('Auswahl aufheben'))]
        : h('span', { class: 'muted small' }, t('Tests ankreuzen, um sie zu vergleichen und anzugleichen, als Testpaket zu speichern oder zu löschen.')));
    };
    paintBar();
    const cb = x => h('input', { type: 'checkbox', checked: testPick.has(x.id), onclick: e => e.stopPropagation(), onchange: e => { if (e.target.checked) testPick.add(x.id); else testPick.delete(x.id); paintBar(); } });
    const chips = h('div', { class: 'filter-chips probe-kind-chips' });
    const searchSlot = h('span', { class: 'colf-slot' });
    const stateSeg = h('div', { class: 'seg small-seg' });
    const count = h('span', { class: 'muted small' });
    const holder = h('div', {});
    // Suche wie bei IPAM › Adressen: Freitext über alle Spalten, darunter je Spalte ein Feld
    const runsHay = x => [assignText(x), pkgsOfTest(x).map(q => q.name).join(' '), runsOn(x).map(p => p.name).join(' ')].join(' ');
    const cf = createColFilter(h, 'tests', { onChange: () => renderTable(), hay: x => [x.description, tenantNameOf(x.tenant_id)].join(' ') });
    const filterCols = anyExtra => [
      { key: 'name', get: x => [x.name, x.device_id ? devName(x.device_id) : ''].join(' ') },
      { key: 'kind', get: x => KIND()[x.kind] },
      { key: 'target', get: x => targetText(x) },
      { key: 'interval', get: x => everyText(x.interval) },
      { key: 'runs', get: runsHay },
      null, null, null, null, ...(anyExtra ? [null] : []),
      { key: 'origin', get: x => (x.origin?.type === 'copy' ? t('Kopie von {0}', x.origin.name) : x.origin?.name || '') },
      { key: 'on', get: x => (x.enabled ? '1' : '0'), options: [['1', t('an')], ['0', t('aus')]] },
      null
    ];
    const SORTS = {
      name: x => x.name.toLowerCase(), kind: x => `${KIND()[x.kind]} ${x.name.toLowerCase()}`, target: x => targetText(x).toLowerCase(), interval: x => x.interval,
      thw: x => thVals(x).wn ?? Infinity, thc: x => thVals(x).cn ?? Infinity, thlw: x => thVals(x).lwn ?? Infinity, thlc: x => thVals(x).lcn ?? Infinity, thx: x => thVals(x).extraKey || '~',
      runs: x => runsOn(x).length, origin: x => `${x.origin?.type || 'z'} ${(x.origin?.name || '').toLowerCase()}`, enabled: x => (x.enabled ? 0 : 1)
    };
    const th = (key, label, cls = '', attrs = {}) => h('th', { ...attrs, class: `${cls} sortable${testFilter.sort === key ? ' on' : ''}`, onclick: () => { if (testFilter.sort === key) testFilter.dir = -testFilter.dir; else { testFilter.sort = key; testFilter.dir = 1; } saveTestFilter(); renderTable(); } },
      label, testFilter.sort === key ? h('span', { class: 'sort-mark' }, testFilter.dir > 0 ? ' ▴' : ' ▾') : null);
    const runsCell = x => {
      const items = assignItems(x);
      const pkgs = pkgsOfTest(x);
      const runs = runsOn(x).length;
      if (!items.length && !pkgs.length) return h('span', { class: 'muted' }, t('keiner Probe zugewiesen'));
      const shown = items.length > 3 ? items.slice(0, 3) : items;
      return h('div', { class: 'probe-runs' },
        shown.map(it => h('span', { class: 'probe-run-item' }, icon(it.icon, '', 'xs'), it.label)),
        pkgs.map(q => h('span', { class: 'chip tiny probe-pkg-chip', title: t('über das Testpaket „{0}“: {1}', q.name, assignText(q) || t('nicht zugewiesen')) }, icon('mdi-package-variant-closed', '', 'xs'), q.name)),
        // Link nur, wenn er etwas verrät: weitere Einträge, Standort/Gruppe/alle oder Pakete (dann die Zahl der Probes)
        items.length > 3 || pkgs.length || items.some(it => it.icon !== 'mdi-access-point') ? h('button', { class: 'link-btn small', title: t('Zuweisung und Probes anzeigen'), onclick: e => { e.stopPropagation(); assignDialog(x); } },
          items.length > 3 ? t('+{0} weitere', items.length - 3) : runs === 1 ? t('1 Probe') : t('{0} Probes', runs)) : null);
    };
    const toggle = x => h('button', { class: `probe-onoff${x.enabled ? ' on' : ''}`, title: x.enabled ? t('eingeschaltet – klicken zum Ausschalten') : t('ausgeschaltet – klicken zum Einschalten'),
      onclick: e => { e.stopPropagation(); run(() => api('PUT', `${API}/probe-tests/${x.id}`, { enabled: !x.enabled }), x.enabled ? t('Ausgeschaltet') : t('Eingeschaltet'), refresh); } },
    h('span', { class: 'probe-onoff-knob' }), h('span', {}, x.enabled ? t('an') : t('aus')));
    const renderTable = () => {
      const unassigned = x => !(x.packages || []).length && !assignItems(x).length;
      const stateOk = x => testFilter.state === 'all' || (testFilter.state === 'none' ? unassigned(x) : (testFilter.state === 'on') === !!x.enabled);
      const scopeOk = x => testFilter.scope === 'all' || (testFilter.scope === 'dev') === !!x.device_id;
      cf.setCols(filterCols(list.some(x => thVals(x).extra.length)));
      const byKind = cf.filter(list.filter(x => scopeOk(x) && stateOk(x)));
      const rows = byKind.filter(x => !testFilter.kinds.length || testFilter.kinds.includes(x.kind));
      const key = SORTS[testFilter.sort] || SORTS.kind;
      rows.sort((a, b) => { const va = key(a); const vb = key(b); return (va < vb ? -1 : va > vb ? 1 : 0) * testFilter.dir; });
      // Art-Filter: nur Arten, die es gibt, mit Anzahl passend zu Suche und Zustand
      const kinds = Object.keys(KIND()).filter(k => list.some(x => x.kind === k));
      put(chips, kinds.map(k => {
        const n = byKind.filter(x => x.kind === k).length;
        const on = testFilter.kinds.includes(k);
        return h('button', { class: `chip${on ? ' on' : ''}${n ? '' : ' muted'}`, onclick: () => { testFilter.kinds = on ? testFilter.kinds.filter(v => v !== k) : [...testFilter.kinds, k]; saveTestFilter(); renderTable(); } },
          icon(KIND_ICON[k], '', 'xs'), ` ${KIND()[k]} `, h('span', { class: 'muted' }, String(n)));
      }), testFilter.kinds.length ? h('button', { class: 'link-btn small', onclick: () => { testFilter.kinds = []; saveTestFilter(); renderTable(); } }, t('alle Arten')) : null);
      put(stateSeg, [['all', t('alle')], ['on', t('eingeschaltet')], ['off', t('ausgeschaltet')], ['none', t('ohne Zuweisung')]].map(([v, l]) => h('button', { class: testFilter.state === v ? 'on' : '', onclick: () => { testFilter.state = v; saveTestFilter(); renderTable(); } }, l)));
      const anyExtra = list.some(x => thVals(x).extra.length);
      put(searchSlot, cf.search(), resetButton(h, cf, renderTable));
      count.textContent = rows.length === list.length ? t('{0} Tests', list.length) : t('{0} von {1} Tests', rows.length, list.length);
      // fester Spaltenaufbau: alle Schicht-Tabellen stehen genau untereinander
      const colsT = () => h('colgroup', {}, ['c-pick', 'c-name', 'c-kind', 'c-target', 'c-iv', 'c-runs', 'c-thv', 'c-thv', 'c-thv', 'c-thv', ...(anyExtra ? ['c-thx'] : []), 'c-origin', 'c-on', 'c-act'].map(c => h('col', { class: c })));
      // Filterzeile in jeder Tabelle (gemeinsame Suche), bei Geräten im Kopf über den Blöcken
      let blockNo = 0;
      const tableOf = (rows, { headOnly = false, noFilter = false } = {}) => { const f = noFilter ? '' : `b${blockNo++}`; return h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-test-list probe-tl-fixed', 'data-cols': 'tests' }, colsT(),
        h('thead', {}, h('tr', {}, h('th', { class: 'pick', rowspan: 2 }, h('input', { type: 'checkbox', title: t('alle angezeigten auswählen'), checked: rows.length > 0 && rows.every(x => testPick.has(x.id)), onchange: e => { for (const x of rows) { if (e.target.checked) testPick.add(x.id); else testPick.delete(x.id); } renderTable(); paintBar(); } })), th('name', t('Test'), '', { rowspan: 2 }), th('kind', t('Art'), '', { rowspan: 2 }), th('target', t('Ziel'), '', { rowspan: 2 }), th('interval', t('Abstand'), '', { rowspan: 2 }), th('runs', t('Läuft auf'), '', { rowspan: 2 }), h('th', { colspan: anyExtra ? 5 : 4, class: 'probe-thg' }, t('Grenzwerte')), th('origin', t('Herkunft'), '', { rowspan: 2 }), th('enabled', t('Eingeschaltet'), '', { rowspan: 2 }), h('th', { class: 'num', rowspan: 2 })),
          h('tr', { class: 'probe-thsub' }, th('thw', h('span', {}, lvDot('warn'), ` ${t('Warnung')}`), 'num probe-thg-first'), th('thc', h('span', {}, lvDot('bad'), ` ${t('Fehler')}`), 'num'), th('thlw', h('span', {}, lvDot('warn'), ` ${t('Verlust')}`), 'num'), th('thlc', h('span', {}, lvDot('bad'), ` ${t('Verlust')}`), `num${anyExtra ? '' : ' probe-thg-last'}`), anyExtra ? th('thx', t('Profil'), 'probe-thg-last') : null), f ? cf.row({ lead: 1, tag: f }) : null),
        h('tbody', {}, headOnly ? null : !rows.length ? h('tr', {}, h('td', { colspan: anyExtra ? 15 : 14, class: 'ipam-empty muted' }, t('Kein Test passt zum Filter.'))) : rows.map(x => h('tr', { class: `row${x.enabled ? '' : ' probe-off'}`, title: t('Bearbeiten'), onclick: () => testDialog(x) },
          h('td', { class: 'pick' }, cb(x)),
          h('td', {}, h('span', { class: 'probe-tl-name' }, x.name), tenantChip(x.tenant_id), testFilter.scope === 'dev' ? null : devChip(x)),
          h('td', { class: 'nowrap' }, h('span', { class: 'probe-tname' }, icon(KIND_ICON[x.kind], '', 'sm'), h('span', {}, KIND()[x.kind]))),
          h('td', { class: 'mono small probe-tl-target' }, clipCell(targetText(x), x)),
          h('td', { class: 'nowrap' }, everyText(x.interval)),
          h('td', { class: 'small' }, runsCell(x)),
          ...(() => { const v = thVals(x); const cell = (val, cls = '') => h('td', { class: `num nowrap small probe-thv${cls}` }, val ?? h('span', { class: 'muted' }, '–'));
            return [cell(v.w, ' probe-thg-first'), cell(v.c), cell(v.lw), cell(v.lc, anyExtra ? '' : ' probe-thg-last'), anyExtra ? h('td', { class: 'small nowrap probe-thg-last' }, v.extra.length ? h('span', { class: 'probe-thc-line' }, v.extra) : h('span', { class: 'muted' }, '–')) : null]; })(),
          h('td', { class: 'small probe-tl-origin' }, originText(x)),
          h('td', {}, toggle(x)),
          h('td', { class: 'num nowrap' }, h('div', { class: 'probe-row-acts' }, h('button', { class: 'icon-btn', title: t('Ergebnisse auf allen Probes'), onclick: e => { e.stopPropagation(); setSection(`t:${x.id}`); } }, icon('mdi-chart-box-outline', '', 'sm')),
            h('button', { class: 'icon-btn', title: t('Kopieren …'), onclick: e => { e.stopPropagation(); copyTest(x); } }, icon('mdi-content-copy', '', 'sm'))))))))) };
      // nach Schicht (wie bei den Probes, gleiche Einstellung) oder eine Liste
      const osiHead = (g, items) => h('div', { class: 'probe-osi-head' }, h('span', { class: 'probe-osi-title' }, g.title), h('span', { class: 'muted small' }, g.sub),
        h('span', { class: 'probe-osi-count small' }, items.some(x => !x.enabled) ? h('span', { class: 'muted' }, t('{0} aus', items.filter(x => !x.enabled).length)) : null, h('span', { class: 'muted' }, t('{0} Tests', items.length))));
      // Geräte-Tests: eine Zeile je Gerät (Health, Anzahl), aufklappbar
      if (testFilter.scope === 'dev') {
        const groups = new Map();
        for (const x of rows) { if (!groups.has(x.device_id)) groups.set(x.device_id, []); groups.get(x.device_id).push(x); }
        const headTbl = tableOf([], { headOnly: true });
        put(holder, headTbl, rows.length ? h('div', { class: 'probe-dev-blocks' }, [...groups].sort((a, b) => devName(a[0]).localeCompare(devName(b[0]))).map(([id, items]) => {
          const hl = devHealth[id] || null;
          const isOpen = devOpen.has(id);
          return h('div', { class: 'probe-dev-block' }, h('button', { type: 'button', class: 'probe-dev-head', onclick: () => { if (isOpen) devOpen.delete(id); else devOpen.add(id); renderTable(); } },
            h('span', { class: 'probe-caret' }, isOpen ? '▾' : '▸'), healthDot(h, hl, ago), icon('mdi-devices', '', 'sm'), h('strong', {}, devName(id)),
            hl ? h('span', { class: 'muted small' }, reasonText(hl.reason, ago)) : null, h('span', { class: 'tb-space' }),
            items.some(x => !x.enabled) ? h('span', { class: 'muted small' }, t('{0} aus', items.filter(x => !x.enabled).length)) : null,
            h('span', { class: 'muted small' }, t('{0} Tests', items.length)),
            h('span', { class: 'link-btn small', onclick: e => { e.stopPropagation(); ctx.openDevmon?.(); } }, t('Monitoring › Geräte'))),
          isOpen ? tableOf(items, { noFilter: true }) : null);
        })) : h('div', { class: 'ipam-empty muted' }, list.some(x => x.device_id) ? t('Kein Test passt zum Filter.') : t('Noch keine Geräte-Tests. In der CMDB beim Gerät „Überwachung einrichten …“ wählen oder hier im Test „Gehört zu Gerät“ setzen.')));
        fitLater(holder, 'tests', 'c-name');
        loadDevHealth(renderTable);
        return;
      }
      const gb = rows.length ? groupBlocks(rows) : null;
      put(holder, gb
        ? h('div', { class: 'probe-osi-blocks' }, gb.filter(b => b.items.length).map(({ g, items }) => h('div', { class: `probe-osi-block ${g.key}` }, osiHead(g, items), tableOf(items))))
        : tableOf(rows));
      fitLater(holder, 'tests', 'c-name');
    };
    renderTable();
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-clipboard-pulse-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Tests')), h('span', { class: 'dt-name' }, t('was die Probes messen'))),
        h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn', onclick: () => templatePicker() }, t('Aus Vorlage …')), h('button', { class: 'btn small-btn', onclick: () => testDialog() }, t('Test anlegen …')))),
      helpBox(h('p', {}, t('Ein Test läuft auf allen Probes, denen er zugewiesen ist – direkt, über ihren Standort oder über eine Standortgruppe. Die Probe misst selbst und hält die Ergebnisse vor, bis der Leitstand sie hat.'))),
      list.length ? [h('div', { class: 'probe-tl-tools' }, searchSlot,
        h('div', { class: 'seg small-seg', title: t('Dienst-Tests messen einen Dienst (Internet, DNS, Webseite). Geräte-Tests gehören zu einem Gerät der CMDB und bestimmen seinen Gesundheitszustand.') },
          [['svc', t('Dienste')], ['dev', t('Geräte')], ['all', t('Alle')]].map(([v, l]) => h('button', { class: testFilter.scope === v ? 'on' : '', onclick: () => { testFilter.scope = v; saveTestFilter(); paint(); } }, l))),
        stateSeg,
        groupSeg(paint),
        h('span', { class: 'tb-space' }), count), chips, bar, holder] : h('div', { class: 'ipam-empty muted' }, t('Noch kein Test.')));
  }

  // ---------- Tests vergleichen und angleichen ----------
  // individuelle Werte (Ziel, Server, Adresse, Benutzer, Interfaces …) werden gezeigt, aber nie übertragen; Zugangsdaten gar nicht
  const CMP_OWN = new Set(['p.target', 'p.host', 'p.server', 'p.url', 'p.name', 'p.peer_id', 'p.address', 'p.user', 'p.bind_dn', 'p.interfaces', 'p.if_labels', 'p.if_bw']);
  const CMP_SKIP = /^p\.(has_|secret|password|community|auth_pass|priv_pass|hostkey_reset)/;
  const CMP_LABEL = () => ({
    interval: t('Abstand'), store: t('Aufbewahrung'),
    'p.target': t('Ziel'), 'p.host': t('Host'), 'p.server': t('Server'), 'p.url': t('Adresse'), 'p.name': t('Name (Abfrage)'), 'p.peer_id': t('Gegenstelle'), 'p.address': t('eigene Adresse'), 'p.user': t('Benutzer'), 'p.bind_dn': t('Anmelden als (Bind-DN)'),
    'p.interfaces': t('Interfaces'), 'p.if_labels': t('Interface-Namen'), 'p.if_bw': t('Bandbreite je Interface'),
    'p.count': t('Pakete / Versuche je Messung'), 'p.interval': t('Abstand der Pakete (s)'), 'p.size': t('Paketgröße (Byte)'), 'p.family': t('Adressfamilie'), 'p.type': t('Typ'), 'p.uncached': t('Ohne Cache messen'),
    'p.tcp': t('Über TCP statt UDP'), 'p.expect': t('Erwartete Antwort'), 'p.layers': t('Schichten mitmessen'), 'p.expect_status': t('Erwarteter Status'), 'p.contains': t('Muss enthalten'), 'p.verify_tls': t('Zertifikat prüfen'),
    'p.follow': t('Weiterleitungen folgen'), 'p.max_hops': t('Höchstens Hops'), 'p.port': t('Port'), 'p.version': t('SNMP-Version'), 'p.auth_proto': t('Authentifizierung'), 'p.priv_proto': t('Verschlüsselung'),
    'p.profile_id': t('Messprofil / Vorlage'), 'p.no_interfaces': t('Ohne Interfaces'), 'p.values': t('Eigene Werte'), 'p.via': t('Weg zur Gegenstelle'), 'p.down_mb': t('Download (MB)'), 'p.up_mb': t('Upload (MB)'),
    'p.down_url': t('Download-Adresse'), 'p.up_url': t('Upload-Adresse'), 'p.method': t('Methode'), 'p.format': t('Format'), 'p.auth': t('Anmeldung'), 'p.auth_name': t('Name des Schlüssels'), 'p.auth_prefix': t('Vor den Schlüssel setzen'),
    'p.headers': t('Kopfzeilen'), 'p.body': t('Inhalt der Anfrage'), 'p.timeout': t('Zeitlimit (s)'), 'p.max_offset': t('Höchste Abweichung (ms)'), 'p.interface': t('Netzwerkkarte'), 'p.expect_server': t('Erwarteter DHCP-Server'),
    'p.random_mac': t('Zufällige MAC-Adresse'), 'p.tls': t('Verschlüsselung'), 'p.base': t('Suchbasis'), 'p.scope': t('Bereich'), 'p.filter': t('Filter'), 'p.min_entries': t('Mindestens Treffer'), 'p.proto': t('Protokoll'),
    'p.payload': t('Inhalt des UDP-Pakets'), 'p.expect_reply': t('Antwort verlangen'), 'p.prompt': t('Eingabeaufforderung (Muster)'), 'p.command': t('Befehl nach der Anmeldung'),
    'th.warn': t('Warnung ab'), 'th.crit': t('Fehler ab'), 'th.loss_warn': t('Verlust: Warnung ab (%)'), 'th.loss_crit': t('Verlust: Fehler ab (%)'), 'th.profile_id': t('Grenzwert-Profil'), 'th.dir': t('Richtung'),
    'th.lines': t('Linien im Diagramm'), 'th.breach_s': t('Alarm nach'), 'th.clear_s': t('Entwarnung nach'), 'th.bl.on': t('Baseline prüfen'), 'th.bl.source': t('Baseline: Normalwert von'), 'th.bl.period': t('Baseline: Zeitraum'),
    'th.bl.method': t('Baseline: Abweichung messen als'), 'th.bl.weekdays': t('Baseline: Wochentage getrennt'), 'th.bl.warn': t('Baseline: Warnung ab'), 'th.bl.crit': t('Baseline: Fehler ab')
  });
  const cmpFlat = x => {
    const out = { interval: x.interval, store: x.store || 'all' };
    for (const [k, v] of Object.entries(x.params || {})) if (!CMP_SKIP.test(`p.${k}`)) out[`p.${k}`] = v;
    for (const [k, v] of Object.entries(x.thresholds || {})) {
      // ausgeschaltete Baseline zählt wie keine – ihre übrigen Einstellungen wirken ja nicht
      if (k === 'bl') { if (v && typeof v === 'object' && v.on) for (const [bk, bv] of Object.entries(v)) out[`th.bl.${bk}`] = bv; } else out[`th.${k}`] = v;
    }
    return out;
  };
  const cmpEmpty = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  const cmpSame = (a, b) => (cmpEmpty(a) && cmpEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);
  const cmpText = (key, v) => {
    if (cmpEmpty(v)) return '–';
    if (typeof v === 'boolean') return v ? t('ja') : t('nein');
    if (key === 'interval') return everyText(v);
    if (key === 'p.profile_id') return profName(Number(v));
    if (key === 'store') return v === 'hourly' ? t('nur Stundenwerte') : t('Einzelwerte');
    if (key === 'th.breach_s' || key === 'th.clear_s') return t('{0} min', fmt(v / 60, 1));
    if (key === 'p.peer_id') return data.probes.find(q => q.id === Number(v))?.name || String(v);
    if (key === 'th.profile_id') return (data.thresholdProfiles || []).find(q => q.id === Number(v))?.name || String(v);
    if (key === 'p.profile_id') return kit.profilesNow().find(q => q.id === Number(v))?.name || String(v);
    if (key === 'th.bl.source') return v === 'self' ? t('diese Probe selbst') : data.probes.find(q => q.id === Number(v))?.name || String(v);
    if (key === 'th.bl.period') return v === 'snapshot' ? t('fester Schnappschuss') : t('mitlaufend (14 Tage)');
    if (key === 'th.bl.method') return v === 'pct' ? t('Prozent') : t('Streuung');
    if (key === 'th.dir') return v === 'below' ? t('Alarm, wenn Wert darunter') : t('Alarm, wenn Wert darüber');
    if (key === 'th.lines') return { auto: t('automatisch'), warn: t('Warnung'), crit: t('Fehler'), both: t('Warnung und Fehler'), none: t('keine') }[v] || String(v);
    if (key === 'p.values') return t('{0} Werte', v.length);
    if (key === 'p.headers') return v.map(q => q.name).join(', ');
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  };
  // ---------- Ergebnisse eines oder mehrerer Tests über alle Probes ----------
  const LOSS_KINDS = new Set(['ping', 'smoke', 'p2p', 'tcp']);
  let resSort = { key: 'level', dir: 1 };
  function resultsView(ids) {
    const sel = ids.map(id => tests().find(x => x.id === id)).filter(Boolean);
    const back = h('button', { class: 'btn small-btn', onclick: () => setSection('tests') }, `← ${t('Tests')}`);
    if (!sel.length) return h('div', { class: 'ipam-detail' }, h('div', { class: 'ipam-dhead' }, back), h('div', { class: 'ipam-empty muted' }, t('Test nicht gefunden.')));
    const one = sel.length === 1;
    const title = one ? sel[0].name : t('{0} Tests', sel.length);
    const chartBox = h('div', {}, h('div', { class: 'muted small' }, t('Lade …')));
    const tableBox = h('div', {});
    const withLoss = sel.some(x => LOSS_KINDS.has(x.kind));
    const fmtV = (v, unit) => (v === null || v === undefined ? '–' : unitFmt(unit)(v));
    const LV_ORDER = { bad: 0, warn: 1, ok: 2, none: 3 };
    const testOf = id => sel.find(x => x.id === id);
    const openAt = r => { section = `p:${r.probe_id}`; openTests.load(); openTests.add(r.test_id); resetColFilter('probe'); try { localStorage.setItem(SECTION_KEY, section); } catch { /* egal */ } paint(); };
    const renderRows = d => {
      const SORT = {
        level: r => `${LV_ORDER[r.level] ?? 9} ${r.probe.toLowerCase()}`, probe: r => r.probe.toLowerCase(), test: r => (testOf(r.test_id)?.name || '').toLowerCase(),
        loc: r => locName(r.location_id).toLowerCase(), last: r => r.last?.value ?? -Infinity, avg: r => r.stats?.avg ?? -Infinity, min: r => r.stats?.min ?? -Infinity,
        max: r => r.stats?.max ?? -Infinity, loss: r => r.stats?.a1 ?? -Infinity, ok: r => r.stats?.ok ?? -Infinity, at: r => r.last?.at || ''
      };
      const f = SORT[resSort.key] || SORT.level;
      const rows = [...d.rows].sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * resSort.dir; });
      const th = (key, label, cls = '') => h('th', { class: `${cls} sortable${resSort.key === key ? ' on' : ''}`, onclick: () => { resSort = { key, dir: resSort.key === key ? -resSort.dir : 1 }; renderRows(d); } }, label, resSort.key === key ? h('span', { class: 'sort-mark' }, resSort.dir > 0 ? ' ▴' : ' ▾') : null);
      const cnt = { bad: 0, warn: 0, ok: 0, none: 0 };
      for (const r of d.rows) cnt[r.level] = (cnt[r.level] || 0) + 1;
      put(tableBox, d.rows.length ? [
        h('div', { class: 'probe-res-sum small' }, [['ok', 'OK'], ['warn', t('Warnung')], ['bad', t('Fehler')], ['none', t('noch kein Wert')]].filter(([k]) => cnt[k]).map(([k, l]) => h('span', { class: 'probe-res-cnt' }, lvDot(k), ` ${cnt[k]} ${l}`))),
        h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-res-tbl' },
          h('thead', {}, h('tr', {}, th('level', ''), th('probe', t('Probe')), one ? null : th('test', t('Test')), th('loc', t('Standort')), th('last', t('Letzter Wert'), 'num'),
            th('avg', t('Ø im Zeitraum'), 'num'), th('min', t('Min'), 'num'), th('max', t('Max'), 'num'), withLoss ? th('loss', t('Verlust'), 'num') : null, th('ok', t('Erfolgreich'), 'num'), th('at', t('Letzte Messung')))),
          h('tbody', {}, rows.map(r => h('tr', { class: 'row', title: t('Test auf dieser Probe öffnen'), onclick: () => openAt(r) },
            h('td', {}, lvDot(r.level)),
            h('td', { class: 'nowrap' }, h('span', { class: `dns-dot ${r.online ? 'ok' : 'err'}`, title: r.online ? t('meldet sich') : t('meldet sich nicht') }), ` ${r.probe}`),
            one ? null : h('td', {}, h('span', { class: 'probe-tname' }, icon(KIND_ICON[testOf(r.test_id)?.kind], '', 'xs'), h('span', {}, testOf(r.test_id)?.name || '?'))),
            h('td', { class: 'small muted' }, r.location_id ? locName(r.location_id) : '–'),
            h('td', { class: 'num nowrap', title: r.last?.error || '' }, !r.last ? '–' : r.last.ok ? fmtV(r.last.value, r.unit) : h('span', { class: 'kv-error' }, t('Fehler'))),
            h('td', { class: 'num nowrap' }, fmtV(r.stats?.avg, r.unit)),
            h('td', { class: 'num nowrap muted' }, fmtV(r.stats?.min, r.unit)),
            h('td', { class: 'num nowrap muted' }, fmtV(r.stats?.max, r.unit)),
            withLoss ? h('td', { class: 'num nowrap' }, LOSS_KINDS.has(testOf(r.test_id)?.kind) ? pctText(r.stats?.a1) : '–') : null,
            h('td', { class: 'num nowrap' }, r.stats ? pctText(r.stats.ok * 100) : '–'),
            h('td', { class: 'small muted nowrap' }, r.last ? ago(r.last.at) : '–'))))))
      ] : h('div', { class: 'ipam-empty muted' }, one ? t('Der Test läuft auf keiner Probe.') : t('Die Tests laufen auf keiner Probe.')));
    };
    loadInto(tableBox, `${API}/probe-results?tests=${sel.map(x => x.id).join(',')}&${rq()}`, d => {
      renderRows(d);
      put(chartBox, d.chart && d.chart.series.length ? [multiChart(d.chart), d.truncated ? h('div', { class: 'muted small' }, t('Im Diagramm die ersten 24 Reihen – die Tabelle zeigt alle.')) : null] : h('div', { class: 'muted small' }, t('Noch keine Werte im Zeitraum.')));
    }, err => { put(tableBox, h('div', { class: 'kv-error' }, err.message)); put(chartBox, null); });
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon(one ? KIND_ICON[sel[0].kind] : 'mdi-chart-box-outline', '', 'sm'), h('span', { class: 'dt-net' }, title), h('span', { class: 'dt-name' }, t('Ergebnisse auf allen Probes'))),
        h('div', { class: 'net-chips' }, rangeSeg(), back, one ? h('button', { class: 'btn small-btn', onclick: () => testDialog(sel[0]) }, t('Test bearbeiten …')) : null)),
      one ? null : h('div', { class: 'probe-bulk-names small' }, sel.map(x => h('span', { class: 'chip tiny' }, icon(KIND_ICON[x.kind], '', 'xs'), ` ${x.name}`))),
      h('div', { class: 'probe-series probe-mchart' }, chartBox),
      tableBox);
  }
  // ---------- Mehrere Tests gemeinsam bearbeiten ----------
  // nur Einstellungen, die alle gewählten Tests haben; unterschiedliche Werte rot mit „mehrere Werte“, jede Änderung mit Zurücksetzen
  const BULK_MIXED_TH = new Set(['th.breach_s', 'th.clear_s', 'th.lines']); // ohne Einheit – auch bei verschiedenen Arten sinnvoll
  const BULK_ENUM = () => ({
    store: [['all', t('Einzelwerte')], ['hourly', t('nur Stundenwerte')]],
    'th.lines': [['auto', t('automatisch')], ['none', t('keine')], ['warn', t('Warnung')], ['crit', t('Fehler')], ['both', t('Warnung und Fehler')]],
    'th.dir': [['above', t('Alarm, wenn Wert darüber')], ['below', t('Alarm, wenn Wert darunter')]],
    'th.bl.period': [['rolling', t('mitlaufend (14 Tage)')], ['snapshot', t('fester Schnappschuss')]],
    'th.bl.method': [['sigma', t('Streuung')], ['pct', t('Prozent')]],
    'p.family': [['', t('automatisch')], ['4', 'IPv4'], ['6', 'IPv6']]
  });
  // Grenzwerte, die eine Art immer anbietet – auch wenn noch kein Test sie gesetzt hat
  const BULK_TH = k => [...(k === 'api' || k === 'snmp' ? [] : ['th.warn', 'th.crit']), ...(['ping', 'smoke', 'p2p', 'tcp'].includes(k) ? ['th.loss_warn', 'th.loss_crit'] : []), 'th.breach_s', 'th.clear_s', 'th.lines'];
  const bulkFlat = x => {
    const f = cmpFlat(x);
    f.enabled = !!x.enabled;
    f.alarms = x.alarms !== false;
    f['th.bl.on'] = !!x.thresholds?.bl?.on;
    if (x.description !== undefined) f.description = x.description || '';
    f.origin = x.origin?.name ? `${x.origin.type === 'tpl' ? t('Vorlage') : t('Kopie')} „${x.origin.name}“` : '';
    return f;
  };
  function bulkEditDialog(list) {
    const L = { ...CMP_LABEL(), enabled: t('Eingeschaltet'), alarms: t('Alarmiert'), description: t('Beschreibung'), origin: t('Herkunft'), interval: t('Abstand (s)'), 'th.breach_s': t('Alarm nach (min)'), 'th.clear_s': t('Entwarnung nach (min)') };
    const EN = BULK_ENUM();
    const flats = new Map(list.map(x => [x.id, bulkFlat(x)]));
    const kinds = [...new Set(list.map(x => x.kind))];
    const mixed = kinds.length > 1;
    // Messprofil als Auswahl (Name statt Nummer): passende Art, mitgeliefert oder vom Mandanten der Tests
    if (!mixed && ['snmp', 'api'].includes(kinds[0])) {
      const tids = new Set(list.map(x => x.tenant_id ?? null));
      EN['p.profile_id'] = kit.profilesNow().filter(q => q.kind === kinds[0] && (q.builtin || !q.tenant_id || tids.has(q.tenant_id)))
        .map(q => [String(q.id), q.tenant_id ? `${q.name} · ${tenantNameOf(q.tenant_id)}` : q.builtin ? `${q.name} · ${t('mitgeliefert')}` : q.name]);
    }
    // Schlüssel je Art aus allen Tests dieser Art (auch nicht gewählten) – so fehlen keine optionalen Einstellungen
    const perKind = kinds.map(k => new Set(['interval', 'store', 'enabled', 'alarms', 'description', 'origin', 'th.bl.on', ...BULK_TH(k), ...tests().filter(x => x.kind === k).flatMap(x => Object.keys(bulkFlat(x)))]));
    let keys = [...perKind[0]].filter(k => perKind.every(ks => ks.has(k)) && !CMP_OWN.has(k) && !CMP_SKIP.test(k));
    if (mixed) keys = keys.filter(k => !k.startsWith('th.') || BULK_MIXED_TH.has(k));
    // Baseline-Feinheiten nur, wenn sie bei allen eingeschaltet ist
    if (!list.every(x => x.thresholds?.bl?.on)) keys = keys.filter(k => !k.startsWith('th.bl.') || k === 'th.bl.on');
    const sample = k => { for (const x of tests()) { const v = bulkFlat(x)[k]; if (x.kind === list[0].kind || mixed) if (!cmpEmpty(v)) return v; } return undefined; };
    const typeOf = k => (k === 'enabled' || k === 'alarms' || k === 'th.bl.on' ? 'bool' : k === 'origin' ? 'origin' : EN[k] ? 'enum' : k === 'interval' || k === 'th.breach_s' || k === 'th.clear_s' ? 'num' : (() => { const v = sample(k); return typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'num' : v && typeof v === 'object' ? 'complex' : 'text'; })());
    const complex = keys.filter(k => typeOf(k) === 'complex');
    keys = keys.filter(k => typeOf(k) !== 'complex');
    const order = k => (['enabled', 'alarms', 'interval', 'store', 'description', 'origin'].includes(k) ? 0 : k.startsWith('p.') ? 1 : k.startsWith('th.bl.') ? 3 : 2);
    const LK = Object.keys(L);
    keys.sort((a, b) => order(a) - order(b) || LK.indexOf(a) - LK.indexOf(b));
    const vals = k => list.map(x => flats.get(x.id)[k]);
    const differs = k => vals(k).some(v => !cmpSame(v, vals(k)[0]));
    const edits = new Map(); // key → neuer Wert (undefined = leeren)
    // Anzeige/Eingabe: Minuten für Alarm/Entwarnung, sonst Rohwert
    const toUi = (k, v) => (cmpEmpty(v) ? '' : (k === 'th.breach_s' || k === 'th.clear_s') ? String(fmt(v / 60, 1)).replace(',', '.') : String(v));
    const fromUi = (k, s) => {
      const ty = typeOf(k);
      if (ty === 'bool') return s === 'true';
      if (s === '') return undefined;
      if (ty === 'num') { const n = Number(String(s).replace(',', '.')); return (k === 'th.breach_s' || k === 'th.clear_s') ? Math.round(n * 60) : n; }
      if (k === 'p.profile_id') return Number(s);
      return s;
    };
    const valText = (k, v) => (k === 'origin' ? (v === 'clear' ? t('entfernen') : v || '–') : cmpText(k, v));
    const rows = new Map();
    const countEl = h('span', { class: 'small' });
    const paintCount = () => {
      const n = [...edits.keys()].length;
      countEl.textContent = n ? t('{0} Einstellungen geändert – gilt für alle {1} Tests', n, list.length) : t('Noch nichts geändert');
      saveBtn.disabled = !n;
    };
    const row = k => {
      const ty = typeOf(k);
      const multi = differs(k);
      const first = vals(k)[0];
      const wrap = h('div', { class: 'probe-bulk-ctl' });
      const revert = h('button', { class: 'btn small-btn probe-bulk-revert', title: multi ? t('zurücksetzen – jeder Test behält seinen eigenen Wert') : t('zurücksetzen auf den bisherigen Wert'), onclick: () => { edits.delete(k); paintRow(); paintCount(); } }, icon('mdi-undo-variant', '', 'xs'), ` ${t('Zurücksetzen')}`);
      let ctl;
      const changed = () => { edits.set(k, fromUi(k, ctl.value)); paintRow(); paintCount(); };
      if (ty === 'origin') ctl = selectEl([['', multi ? t('mehrere Werte – behalten') : first ? t('behalten') : t('keine')], ...(vals(k).some(Boolean) ? [['clear', t('entfernen')]] : [])], '');
      else if (ty === 'bool') ctl = selectEl([...(multi ? [['', t('mehrere Werte')]] : []), ['true', t('ja')], ['false', t('nein')]], multi ? '' : String(!!first));
      else if (ty === 'enum') ctl = selectEl([...(multi ? [['', t('mehrere Werte')]] : []), ...EN[k]], multi ? '' : String(first ?? EN[k][0][0]));
      else ctl = input(multi ? '' : toUi(k, first), { type: ty === 'num' ? 'number' : 'text', step: 'any', placeholder: multi ? t('mehrere Werte') : '' });
      ctl.addEventListener(ty === 'bool' || ty === 'enum' || ty === 'origin' ? 'change' : 'input', () => { if ((ty === 'bool' || ty === 'enum' || ty === 'origin') && ctl.value === '') { edits.delete(k); paintRow(); paintCount(); return; } changed(); });
      const info = h('div', { class: 'probe-bulk-info small' });
      const tr = h('div', { class: 'probe-bulk-row' }, h('label', { class: 'probe-bulk-label' }, L[k] || k.replace(/^(p|th)\./, '')), h('div', {}, h('div', { class: 'probe-bulk-line' }, ctl, revert), info));
      const paintRow = () => {
        const ed = edits.has(k);
        tr.classList.toggle('multi', multi && !ed);
        tr.classList.toggle('edited', ed);
        revert.hidden = !ed;
        if (!ed) {
          if (ty === 'origin') ctl.value = '';
          else if (ty === 'bool' || ty === 'enum') ctl.value = multi ? '' : String(ty === 'bool' ? !!first : first ?? EN[k][0][0]);
          else ctl.value = multi ? '' : toUi(k, first);
        }
        // unterschiedliche Werte je Test aufzählen
        const groups = new Map();
        list.forEach(x => { const v = flats.get(x.id)[k]; const key = cmpEmpty(v) ? '–' : JSON.stringify(v); (groups.get(key) || groups.set(key, { v, names: [] }).get(key)).names.push(x.name); });
        put(info, multi ? [h('span', { class: ed ? 'muted' : 'probe-bulk-multi' }, ed ? t('vorher mehrere Werte: ') : t('mehrere Werte: ')),
          ...[...groups.values()].map((g, i) => h('span', { class: 'probe-bulk-val', title: g.names.join(', ') }, i ? ' · ' : '', valText(k, g.v), h('span', { class: 'muted' }, ` (${g.names.length})`)))]
          : ed ? h('span', { class: 'muted' }, t('vorher: {0}', valText(k, first))) : null);
      };
      paintRow();
      rows.set(k, tr);
      return tr;
    };
    const section = (title, ks) => (ks.length ? [h('div', { class: 'probe-bulk-sec' }, title), ...ks.map(row)] : []);
    const g0 = keys.filter(k => order(k) === 0), g1 = keys.filter(k => order(k) === 1), g2 = keys.filter(k => order(k) === 2), g3 = keys.filter(k => order(k) === 3);
    const nMulti = keys.filter(differs).length;
    const body = h('div', { class: 'dns-form probe-bulk' },
      h('div', { class: 'muted small' }, mixed ? t('{0} Tests verschiedener Arten ({1}) – angeboten werden nur Einstellungen, die alle gemeinsam haben.', list.length, kinds.map(k => KIND()[k]).join(', ')) : t('{0} Tests der Art {1}.', list.length, KIND()[kinds[0]]),
        ' ', nMulti ? t('{0} Einstellungen haben unterschiedliche Werte (rot) – leer lassen, dann behält jeder Test seinen Wert.', nMulti) : t('Alle angebotenen Einstellungen sind gleich.')),
      h('div', { class: 'probe-bulk-names small' }, list.map(x => h('span', { class: 'chip tiny' }, x.name))),
      ...section(t('Allgemein'), g0), ...section(t('Test'), g1), ...section(t('Grenzwerte'), g2), ...section(t('Baseline'), g3),
      h('div', { class: 'muted small probe-bulk-foot' }, [t('Nicht gemeinsam bearbeitbar: Name, Ziel und andere individuelle Werte, Zuweisung, Testpakete und Zugangsdaten.'),
        complex.length ? ` ${t('Nur einzeln: {0}.', complex.map(k => L[k] || k.replace(/^(p|th)\./, '')).join(', '))}` : ''].join('')));
    const save = async mm => {
      const ch = [...edits.entries()];
      const ok = await confirmDialog({ title: t('Tests gemeinsam ändern'), confirmText: t('Übernehmen'), danger: false, message: t('{0} Einstellungen bei {1} Tests ändern: {2}?', ch.length, list.length, ch.map(([k, v]) => `${L[k] || k} → ${valText(k, v)}`).join(', ')) });
      if (!ok) return;
      await run(async () => {
        for (const x of list) {
          const params = Object.fromEntries(Object.entries(x.params || {}).filter(([k]) => !/^has_/.test(k)));
          const thresholds = JSON.parse(JSON.stringify(x.thresholds || {}));
          const b = {};
          for (const [k, v] of ch) {
            if (k === 'origin') { if (v === 'clear') b.origin = null; } else if (['interval', 'store', 'enabled', 'alarms', 'description'].includes(k)) b[k] = k === 'description' ? (v ?? '') : v;
            else if (k === 'th.bl.on') thresholds.bl = { ...(thresholds.bl || {}), on: v };
            else if (k.startsWith('p.')) { if (v === undefined) delete params[k.slice(2)]; else params[k.slice(2)] = v; }
            else if (k.startsWith('th.bl.')) { thresholds.bl = { ...(thresholds.bl || {}) }; if (v === undefined) delete thresholds.bl[k.slice(6)]; else thresholds.bl[k.slice(6)] = v; }
            else if (v === undefined) delete thresholds[k.slice(3)]; else thresholds[k.slice(3)] = v;
          }
          await api('PUT', `${API}/probe-tests/${x.id}`, { ...b, params, thresholds });
        }
      }, t('{0} Tests geändert – die Probes übernehmen sie mit der nächsten Meldung', list.length), async () => { mm.close(); await refresh(); });
    };
    const m = modal(t('{0} Tests gemeinsam bearbeiten', list.length), body, t('Übernehmen …'), save, { wide: 'xl', extra: [countEl] });
    const saveBtn = [...m.overlay.querySelectorAll('.modal-foot .btn.primary')].pop();
    paintCount();
  }
  function compareDialog(list) {
    let refId = list[0].id;
    let onlyDiff = true;
    const sync = new Set();
    const box = h('div', {});
    const L = CMP_LABEL();
    const flats = new Map(list.map(x => [x.id, cmpFlat(x)]));
    const keys = [...new Set(list.flatMap(x => Object.keys(flats.get(x.id))))];
    const order = k => (k === 'interval' || k === 'store' ? 0 : k.startsWith('p.') ? 1 : k.startsWith('th.bl.') ? 3 : 2);
    keys.sort((a, b) => order(a) - order(b) || Object.keys(L).indexOf(a) - Object.keys(L).indexOf(b));
    const differs = k => list.some(x => !cmpSame(flats.get(x.id)[k], flats.get(list[0].id)[k]));
    for (const k of keys) if (!CMP_OWN.has(k) && differs(k)) sync.add(k);
    const paintCmp = () => {
      const ref = flats.get(refId);
      const shared = keys.filter(k => !CMP_OWN.has(k) && (!onlyDiff || differs(k)));
      const own = keys.filter(k => CMP_OWN.has(k));
      const nDiff = keys.filter(k => !CMP_OWN.has(k) && differs(k)).length;
      const head = h('tr', {}, h('th', { class: 'pick' }), h('th', {}, t('Einstellung')), list.map(x => h('th', { class: `probe-cmp-col${x.id === refId ? ' ref' : ''}` },
        h('label', { class: 'probe-cmp-ref', title: t('als Vorlage zum Angleichen verwenden') }, h('input', { type: 'radio', name: 'cmp-ref', checked: x.id === refId, onchange: () => { refId = x.id; paintCmp(); } }), h('span', {}, x.name)),
        x.id === refId ? h('div', { class: 'muted small' }, t('Vorlage')) : null)));
      const row = (k, ownRow) => h('tr', { class: `${differs(k) ? 'is-diff' : ''}${ownRow ? ' own' : ''}` },
        h('td', { class: 'pick' }, ownRow ? null : h('input', { type: 'checkbox', checked: sync.has(k), disabled: !differs(k), onchange: e => { if (e.target.checked) sync.add(k); else sync.delete(k); paintCmp(); } })),
        h('td', {}, L[k] || k.replace(/^(p|th)\./, '')),
        list.map(x => { const v = flats.get(x.id)[k]; return h('td', { class: `mono small${x.id === refId ? ' ref' : ''}${!ownRow && !cmpSame(v, ref[k]) ? ' probe-cmp-diff' : ''}`, title: typeof v === 'object' && v ? JSON.stringify(v) : '' }, cmpText(k, v)); }));
      const picked = [...sync].filter(k => differs(k));
      const others = list.filter(x => x.id !== refId);
      put(box,
        h('div', { class: 'probe-tl-tools' }, h('span', { class: 'small' }, nDiff ? t('{0} Einstellungen unterscheiden sich', nDiff) : t('Alle gemeinsamen Einstellungen sind gleich.')), h('span', { class: 'tb-space' }),
          h('label', { class: 'check-row small' }, h('input', { type: 'checkbox', checked: onlyDiff, onchange: e => { onlyDiff = e.target.checked; paintCmp(); } }), h('span', {}, t('nur Unterschiede')))),
        h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-cmpt' }, h('thead', {}, head),
          h('tbody', {}, shared.length ? shared.map(k => row(k, false)) : h('tr', {}, h('td', { colspan: list.length + 2, class: 'muted small' }, t('keine Unterschiede'))),
            h('tr', { class: 'probe-cmp-sep' }, h('td', { colspan: list.length + 2 }, t('Individuell – wird nie angeglichen'))),
            own.map(k => row(k, true))))),
        h('div', { class: 'muted small' }, t('Zugangsdaten (Kennwörter, Schlüssel, Community) werden weder angezeigt noch übertragen. Zuweisung, Name und Eingeschaltet bleiben bei jedem Test, wie sie sind.')),
        h('div', { class: 'probe-cmp-apply' },
          h('span', { class: 'small' }, picked.length ? t('{0} Einstellungen von „{1}“ auf {2} Tests übertragen', picked.length, list.find(x => x.id === refId).name, others.length) : t('Zeilen ankreuzen, die angeglichen werden sollen')),
          h('button', { class: 'btn primary', disabled: !picked.length, onclick: () => applySync(picked) }, t('Angleichen …'))));
    };
    const applySync = async picked => {
      const ref = list.find(x => x.id === refId);
      const rf = flats.get(refId);
      const others = list.filter(x => x.id !== refId);
      const ok = await confirmDialog({ title: t('Tests angleichen'), confirmText: t('Angleichen'), danger: false, message: t('{0} Einstellungen von „{1}“ auf {2} Tests übertragen: {3}?', picked.length, ref.name, others.length, picked.map(k => L[k] || k).join(', ')) });
      if (!ok) return;
      await run(async () => {
        for (const x of others) {
          const params = Object.fromEntries(Object.entries(x.params || {}).filter(([k]) => !/^has_/.test(k)));
          const thresholds = JSON.parse(JSON.stringify(x.thresholds || {}));
          const b = {};
          for (const k of picked) {
            const v = rf[k];
            if (k === 'interval' || k === 'store') b[k] = v;
            else if (k.startsWith('p.')) { if (v === undefined) delete params[k.slice(2)]; else params[k.slice(2)] = v; }
            else if (k.startsWith('th.bl.')) { thresholds.bl = { ...(thresholds.bl || {}) }; if (v === undefined) delete thresholds.bl[k.slice(6)]; else thresholds.bl[k.slice(6)] = v; }
            else if (v === undefined) delete thresholds[k.slice(3)]; else thresholds[k.slice(3)] = v;
          }
          await api('PUT', `${API}/probe-tests/${x.id}`, { ...b, params, thresholds });
        }
      }, t('Angeglichen'), async () => {
        await refresh();
        m.close();
        const fresh = list.map(x => tests().find(q => q.id === x.id)).filter(Boolean);
        if (fresh.length >= 2) compareDialog(fresh);
      });
    };
    paintCmp();
    const m = openModal({ title: t('Tests vergleichen – {0}', KIND()[list[0].kind]), body: h('div', { class: 'dns-form' }, box), wide: 'xl' });
  }

  // ---------- Testpakete ----------
  // Tests eines Pakets: ankreuzen (oben alle) und gemeinsam ein-/ausschalten, herauslösen oder löschen
  const pkgPick = new Map();
  const PKG_SORT_KEY = 'leitstand.ipam.probes.pkgSort';
  let pkgSort = null;
  function pkgTestTable(pk, ts) {
    pkgSort = pkgSort || lsGet(PKG_SORT_KEY, { key: 'name', dir: 1 });
    const set = pkgPick.get(pk.id) || new Set();
    pkgPick.set(pk.id, set);
    for (const id of [...set]) if (!ts.some(x => x.id === id)) set.delete(id);
    const box = h('div', {});
    const bulk = async (fn, confirmTitle, confirmMsg) => {
      const ids = [...set];
      if (confirmMsg && !(await confirmDialog({ title: confirmTitle, message: confirmMsg }))) return;
      await run(async () => { for (const id of ids) await fn(id); }, t('Erledigt'), async () => { set.clear(); await refresh(); });
    };
    const onoff = x => h('button', { class: `probe-onoff${x.enabled ? ' on' : ''}`, title: x.enabled ? t('eingeschaltet – klicken zum Ausschalten') : t('ausgeschaltet – klicken zum Einschalten'),
      onclick: e => { e.stopPropagation(); run(() => api('PUT', `${API}/probe-tests/${x.id}`, { enabled: !x.enabled }), x.enabled ? t('Ausgeschaltet') : t('Eingeschaltet'), refresh); } },
    h('span', { class: 'probe-onoff-knob' }), h('span', {}, x.enabled ? t('an') : t('aus')));
    const PSORT = {
      name: x => x.name.toLowerCase(), kind: x => `${KIND()[x.kind]} ${x.name.toLowerCase()}`, target: x => String(targetText(x)).toLowerCase(), interval: x => x.interval,
      thw: x => thVals(x).wn ?? Infinity, thc: x => thVals(x).cn ?? Infinity, thlw: x => thVals(x).lwn ?? Infinity, thlc: x => thVals(x).lcn ?? Infinity, thx: x => thVals(x).extraKey || '~', enabled: x => (x.enabled ? 0 : 1)
    };
    // Spaltensuche je Paket (wie bei IPAM › Adressen)
    const cf = createColFilter(h, `pkg:${pk.id}`, { onChange: () => paintP() }).setCols([
      { key: 'name', get: x => x.name }, { key: 'kind', get: x => KIND()[x.kind] }, { key: 'target', get: x => targetText(x) }, { key: 'interval', get: x => everyText(x.interval) },
      null, null, null, null, { key: 'thx', get: x => thVals(x).extra.map(e => e.textContent ?? String(e)).join(' ') },
      { key: 'on', get: x => (x.enabled ? '1' : '0'), options: [['1', t('an')], ['0', t('aus')]] }, null
    ]);
    const sorted = () => { const f = PSORT[pkgSort.key] || PSORT.name; return [...cf.filter(ts)].sort((a, b) => { const p = f(a), q = f(b); return (p < q ? -1 : p > q ? 1 : 0) * pkgSort.dir || a.name.localeCompare(b.name, locale()); }); };
    const pth = (key, label, cls = '', top = true) => h('th', { ...(top ? { rowspan: 2 } : {}), class: `${cls} sortable${pkgSort.key === key ? ' on' : ''}`, onclick: () => { pkgSort = pkgSort.key === key ? { key, dir: -pkgSort.dir } : { key, dir: 1 }; lsSet(PKG_SORT_KEY, pkgSort); paintP(); } },
      label, pkgSort.key === key ? h('span', { class: 'sort-mark' }, pkgSort.dir > 0 ? ' ▴' : ' ▾') : null);
    const paintP = () => {
      const names = ts.filter(x => set.has(x.id)).map(x => x.name).join(', ');
      put(box,
        h('div', { class: 'probe-pick-bar' }, set.size ? [h('span', { class: 'small' }, t('{0} ausgewählt', set.size)),
          h('button', { class: 'btn small-btn', onclick: () => bulk(id => api('PUT', `${API}/probe-tests/${id}`, { enabled: true })) }, t('Einschalten')),
          h('button', { class: 'btn small-btn', onclick: () => bulk(id => api('PUT', `${API}/probe-tests/${id}`, { enabled: false })) }, t('Ausschalten')),
          h('button', { class: 'btn small-btn', title: t('nimmt nur den Verweis heraus – der Test läuft weiter, wo er selbst oder über andere Pakete zugewiesen ist'), onclick: () => bulk(id => api('POST', `${API}/probe-tests/${id}/detach`, { package_id: pk.id }), t('Aus dem Paket nehmen'), t('{0} Tests aus „{1}“ nehmen? Sie bleiben erhalten und laufen weiter, wo sie selbst oder über andere Pakete zugewiesen sind: {2}', set.size, pk.name, names)) }, t('Herausnehmen …')),
          h('button', { class: 'btn small-btn danger', onclick: () => deleteTestsDialog(ts.filter(x => set.has(x.id)), () => set.clear()) }, t('Löschen …')),
          h('button', { class: 'link-btn small', onclick: () => { set.clear(); paintP(); } }, t('Auswahl aufheben'))]
          : h('span', { class: 'muted small' }, t('Tests ankreuzen, um sie gemeinsam ein- oder auszuschalten, aus dem Paket zu nehmen oder zu löschen.'))),
        h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table probe-test-list probe-pkg-tbl', 'data-cols': 'pkg' },
          // feste Spaltenbreiten: alle Paket-Tabellen stehen exakt untereinander; Spalten wie unter „Tests“
          h('colgroup', {}, ['c-pick', 'c-name', 'c-kind', 'c-target', 'c-iv', 'c-thv', 'c-thv', 'c-thv', 'c-thv', 'c-thx', 'c-on', 'c-act'].map(c => h('col', { class: c }))),
          h('thead', {},
            h('tr', {}, h('th', { class: 'pick', rowspan: 2 }, h('input', { type: 'checkbox', title: t('alle wählen'), checked: ts.length > 0 && ts.every(x => set.has(x.id)), onchange: e => { for (const x of ts) { if (e.target.checked) set.add(x.id); else set.delete(x.id); } paintP(); } })),
              pth('name', t('Test')), pth('kind', t('Art')), pth('target', t('Ziel')), pth('interval', t('Abstand')),
              h('th', { colspan: 5, class: 'probe-thg' }, t('Grenzwerte')), pth('enabled', t('Eingeschaltet')), h('th', { class: 'num', rowspan: 2 })),
            h('tr', { class: 'probe-thsub' }, pth('thw', h('span', {}, lvDot('warn'), ` ${t('Warnung')}`), 'num probe-thg-first', false), pth('thc', h('span', {}, lvDot('bad'), ` ${t('Fehler')}`), 'num', false),
              pth('thlw', h('span', {}, lvDot('warn'), ` ${t('Verlust')}`), 'num', false), pth('thlc', h('span', {}, lvDot('bad'), ` ${t('Verlust')}`), 'num', false), pth('thx', t('Profil'), 'probe-thg-last', false)), cf.row({ lead: 1 })),
          h('tbody', {}, (rows => (rows.length ? rows : [h('tr', {}, h('td', { colspan: 12, class: 'ipam-empty muted' }, t('Kein Test passt zum Filter.')))]))(sorted().map(x => h('tr', { class: `row${x.enabled ? '' : ' probe-off'}`, title: t('Bearbeiten'), onclick: () => testDialog(x) },
            h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: set.has(x.id), onclick: e => e.stopPropagation(), onchange: e => { if (e.target.checked) set.add(x.id); else set.delete(x.id); paintP(); } })),
            h('td', {}, h('span', { class: 'probe-tl-name' }, x.name)),
            h('td', { class: 'nowrap' }, h('span', { class: 'probe-tname' }, icon(KIND_ICON[x.kind], '', 'sm'), h('span', {}, KIND()[x.kind]))),
            h('td', { class: 'mono small probe-tl-target' }, clipCell(targetText(x), x)), h('td', { class: 'nowrap' }, everyText(x.interval)),
            ...(() => { const v = thVals(x); const cell = (val, cls = '') => h('td', { class: `num nowrap small probe-thv${cls}` }, val ?? h('span', { class: 'muted' }, '–'));
              return [cell(v.w, ' probe-thg-first'), cell(v.c), cell(v.lw), cell(v.lc), h('td', { class: 'small nowrap probe-thg-last' }, v.extra.length ? h('span', { class: 'probe-thc-line' }, v.extra) : h('span', { class: 'muted' }, '–'))]; })(),
            h('td', {}, onoff(x)),
            h('td', { class: 'num nowrap' }, h('button', { class: 'link-btn small', title: t('nimmt nur den Verweis heraus – der Test läuft weiter, wo er selbst oder über andere Pakete zugewiesen ist'), onclick: e => { e.stopPropagation(); run(() => api('POST', `${API}/probe-tests/${x.id}/detach`, { package_id: pk.id }), t('Aus dem Paket genommen'), refresh); } }, t('herausnehmen'))))))))));
      fitLater(container, 'pkg', 'c-name');
    };
    paintP();
    return box;
  }
  function packagesView() {
    const list = data.packages || [];
    const byId = new Map(tests().map(x => [x.id, x]));
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-package-variant-closed', '', 'sm'), h('span', { class: 'dt-net' }, t('Testpakete')), h('span', { class: 'dt-name' }, t('mehrere Tests gemeinsam zuweisen'))),
        h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn', onclick: () => packageDialog(null, []) }, t('Paket anlegen …')))),
      helpBox(h('p', {}, t('Ein Testpaket fasst mehrere Tests zusammen, z. B. „Standard-Standort“ mit Ping zum Gateway, DNS ns1/ns2, NTP und DHCP. Weist du das Paket Probes, Standorten oder Standortgruppen zu, laufen alle seine Tests dort. Das Paket verweist auf die Tests: Sie bleiben, wie sie sind, mit ihrer eigenen Zuweisung, und laufen zusätzlich dort, wohin das Paket zugewiesen ist. Ein Test kann in mehreren Paketen stecken – unter „Tests“ ankreuzen und „Als Testpaket speichern“, oder hier „Tests hinzufügen“.')),
        h('p', {}, t('Platzhalter für Tests, die an jedem Standort anders sind: {gateway} (Gateway der Probe), {dns1} und {dns2} (DNS-Server der Probe) – z. B. Ping auf {gateway}. Jede Probe setzt ihre eigenen Werte ein.'))),
      list.length ? h('div', { class: 'probe-pkgs' }, list.map(pk => {
        const ts = pk.tests.map(id => byId.get(id)).filter(Boolean);
        return h('div', { class: 'dns-rank probe-pkg' },
          h('div', { class: 'dns-rank-head' }, icon('mdi-package-variant-closed', '', 'sm'), h('span', { class: 'dns-rank-title' }, pk.name), tenantChip(pk.tenant_id),
            h('span', { class: 'muted small' }, t('{0} Tests', ts.length)), h('span', { class: 'tb-space' }),
            h('button', { class: 'btn small-btn', onclick: () => packageDialog(pk) }, t('Zuweisen und bearbeiten …')),
            h('button', { class: 'btn small-btn', onclick: () => addTestsDialog(pk) }, t('Tests hinzufügen …')),
            h('button', { class: 'btn small-btn', onclick: () => testDialog(null, null, { kind: 'ping', params: { target: '{gateway}' }, name: t('Ping Gateway'), package_id: pk.id }) }, t('Neuer Test im Paket …'))),
          pk.description ? h('div', { class: 'muted small' }, pk.description) : null,
          h('div', { class: 'small' }, h('span', { class: 'muted' }, t('Läuft auf: ')), assignText(pk)),
          ts.length ? pkgTestTable(pk, ts) : h('div', { class: 'muted small' }, t('Noch keine Tests im Paket.')));
      })) : h('div', { class: 'ipam-empty muted' }, t('Noch kein Testpaket.')));
  }
  function packageDialog(pk = null, copyIds = []) {
    const name = input(pk?.name || '', { placeholder: t('z. B. Standard-Standort') });
    const desc = input(pk?.description || '', { placeholder: t('optional') });
    const tenant = selectEl(tenantOptions(), String(pk?.tenant_id ?? (ctx.viewTenant?.() || '')));
    if (pk) tenant.disabled = true;
    const tp = targetPicker(pk?.target || {}, tenant);
    const copies = copyIds.map(id => tests().find(x => x.id === id)).filter(Boolean);
    const body = h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)),
      field(t('Beschreibung'), desc),
      copies.length ? h('div', { class: 'small' }, h('span', { class: 'muted' }, t('Tests für das Paket: ')), copies.map(x => x.name).join(', ')) : null,
      copies.length ? h('div', { class: 'muted small' }, t('Die Tests bleiben, wie sie sind, und laufen zusätzlich dort, wohin das Paket zugewiesen ist.')) : null,
      h('div', { class: 'section-title' }, t('Paket zuweisen – alle Tests des Pakets laufen auf')), tp.el,
      pk ? h('div', { class: 'muted small' }, t('Gilt sofort für alle {0} Tests des Pakets.', pk.tests.length)) : null,
      pk ? h('div', { class: 'section-title' }, t('Tests im Paket ({0})', pk.tests.length)) : null,
      pk ? (() => {
        const ts = pk.tests.map(id => tests().find(q => q.id === id)).filter(Boolean);
        return ts.length ? h('div', { class: 'probe-assign-list' }, ts.map(x => h('div', { class: `probe-assign-item${x.enabled ? '' : ' muted'}` }, icon(KIND_ICON[x.kind], '', 'sm'), h('span', {}, x.name), h('span', { class: 'muted small mono' }, targetText(x)), x.enabled ? null : h('span', { class: 'chip tiny' }, t('aus')))))
          : h('div', { class: 'muted small' }, t('Noch keine Tests im Paket.'));
      })() : null);
    const extra = pk ? [h('button', { class: 'btn danger', onclick: async () => {
      // Tests, die nur über dieses Paket laufen, laufen danach nirgends mehr – das sagen wir dazu
      const lone = pk.tests.map(id => tests().find(q => q.id === id)).filter(q => q && !assignItems(q).length && (q.packages || []).length === 1);
      const choice = await confirmDialog({ title: t('Testpaket löschen'), message: [t('„{0}“ löschen? Die Tests bleiben erhalten.', pk.name), lone.length ? t('{0} davon laufen nur über dieses Paket und messen danach nirgends mehr: {1}', lone.length, lone.map(q => q.name).join(', ')) : ''].filter(Boolean).join(' ') });
      if (!choice) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-packages/${pk.id}`), t('Gelöscht'), refresh);
    } }, t('Löschen …')), h('button', { class: 'btn danger', onclick: async () => {
      const lone = pk.tests.map(id => tests().find(q => q.id === id)).filter(q => q && !assignItems(q).length && (q.packages || []).length === 1);
      if (!(await confirmDialog({ title: t('Testpaket mit Tests löschen'), message: t('„{0}“ löschen und dazu die {1} Tests, die nur über dieses Paket laufen, mit allen Messwerten: {2}? Tests mit eigener Zuweisung oder in anderen Paketen bleiben.', pk.name, lone.length, lone.map(q => q.name).join(', ') || '–') }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-packages/${pk.id}?tests=1`), t('Gelöscht'), refresh);
    } }, t('Mit Tests löschen …'))] : [];
    const m = modal(pk ? t('Testpaket bearbeiten') : t('Testpaket anlegen'), body, t('Speichern'), mm => run(
      () => api(pk ? 'PUT' : 'POST', pk ? `${API}/probe-packages/${pk.id}` : `${API}/probe-packages`, { name: name.value, description: desc.value, tenant_id: tenant.value || null, target: tp.get(), add_tests: copyIds }),
      t('Gespeichert'), async () => { mm.close(); testPick.clear(); await refresh(); if (!pk) setSection('packages'); }), { extra, wide: true });
  }
  // Tests ins Paket kopieren (Auswahl aus allen Tests, die nicht schon im Paket sind) – Suche und Art-Filter werden gemerkt
  const AF_KEY = 'leitstand.ipam.probes.addFilter';
  const addFilter = (() => { try { const v = JSON.parse(localStorage.getItem(AF_KEY) || '{}'); return { q: String(v.q || ''), kinds: Array.isArray(v.kinds) ? v.kinds : [] }; } catch { return { q: '', kinds: [] }; } })();
  const saveAddFilter = () => { try { localStorage.setItem(AF_KEY, JSON.stringify(addFilter)); } catch { /* egal */ } };
  function addTestsDialog(pk) {
    const cands = tests().filter(x => !(x.packages || []).includes(pk.id) && (!pk.tenant_id || x.tenant_id === pk.tenant_id || !x.tenant_id));
    const set = new Set();
    const search = input(addFilter.q, { type: 'search', class: 'dhcp-search', placeholder: t('Suchen: Name, Ziel, Art …') });
    const chips = h('div', { class: 'filter-chips probe-kind-chips' });
    const listBox = h('div', {});
    const info = h('span', { class: 'muted small' });
    const hit = x => { const q = addFilter.q.trim().toLowerCase(); return !q || `${x.name} ${targetText(x)} ${KIND()[x.kind]}`.toLowerCase().includes(q); };
    const toggleId = (id, on) => { if (on) set.add(id); else set.delete(id); paintA(); };
    const paintA = () => {
      const kinds = Object.keys(KIND()).filter(k => cands.some(x => x.kind === k));
      put(chips, kinds.map(k => {
        const on = addFilter.kinds.includes(k);
        const n = cands.filter(x => x.kind === k && hit(x)).length;
        return h('button', { class: `chip${on ? ' on' : ''}${n ? '' : ' muted'}`, onclick: () => { addFilter.kinds = on ? addFilter.kinds.filter(v => v !== k) : [...addFilter.kinds, k]; saveAddFilter(); paintA(); } }, icon(KIND_ICON[k], '', 'xs'), ` ${KIND()[k]} `, h('span', { class: 'muted' }, String(n)));
      }), addFilter.kinds.length ? h('button', { class: 'link-btn small', onclick: () => { addFilter.kinds = []; saveAddFilter(); paintA(); } }, t('alle Arten')) : null);
      const vis = cands.filter(x => (!addFilter.kinds.length || addFilter.kinds.includes(x.kind)) && hit(x));
      info.textContent = t('{0} von {1} Tests · {2} gewählt', vis.length, cands.length, set.size);
      put(listBox, vis.length ? h('div', { class: 'ipam-table-wrap probe-add-list' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, h('input', { type: 'checkbox', title: t('alle sichtbaren wählen'), checked: vis.every(x => set.has(x.id)), onchange: e => { for (const x of vis) { if (e.target.checked) set.add(x.id); else set.delete(x.id); } paintA(); } })),
          h('th', {}, t('Test')), h('th', {}, t('Art')), h('th', {}, t('Ziel')), h('th', {}, t('Abstand')))),
        h('tbody', {}, vis.map(x => h('tr', { class: 'row', onclick: () => toggleId(x.id, !set.has(x.id)) },
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: set.has(x.id), onclick: e => e.stopPropagation(), onchange: e => toggleId(x.id, e.target.checked) })),
          h('td', {}, x.name, pkgsOfTest(x).map(q => h('span', { class: 'chip tiny probe-pkg-chip', title: t('steckt schon in „{0}“', q.name) }, icon('mdi-package-variant-closed', '', 'xs'), q.name))),
          h('td', { class: 'nowrap' }, h('span', { class: 'probe-tname' }, icon(KIND_ICON[x.kind], '', 'sm'), h('span', {}, KIND()[x.kind]))),
          h('td', { class: 'mono small' }, targetText(x)), h('td', { class: 'nowrap small' }, everyText(x.interval)))))))
        : h('div', { class: 'ipam-empty muted' }, cands.length ? t('Kein Test passt zum Filter.') : t('Keine weiteren Tests.')));
    };
    search.addEventListener('input', () => { addFilter.q = search.value; saveAddFilter(); paintA(); });
    paintA();
    const body = h('div', { class: 'dns-form' },
      h('div', { class: 'muted small' }, t('Die Tests kommen als Verweis ins Paket: Sie bleiben, wie sie sind, mit ihrer eigenen Zuweisung, und laufen zusätzlich dort, wohin das Paket zugewiesen ist. Ein Test kann in mehreren Paketen stecken.')),
      h('div', { class: 'probe-tl-tools' }, search, h('span', { class: 'tb-space' }), info), chips, listBox);
    modal(t('Tests zu „{0}“ hinzufügen', pk.name), body, t('Hinzufügen'), mm => run(() => api('PUT', `${API}/probe-packages/${pk.id}`, { add_tests: [...set] }), t('Hinzugefügt'), () => { mm.close(); refresh(); }), { wide: true });
  }
  function addToPackageDialog(ids) {
    const sel = selectEl((data.packages || []).map(q => [String(q.id), q.name]), '');
    modal(t('Zu Testpaket hinzufügen'), h('div', { class: 'dns-form' }, field(t('Paket'), sel), h('div', { class: 'muted small' }, t('{0} Tests kommen als Verweis ins Paket – sie bleiben, wie sie sind, und laufen zusätzlich dort, wohin das Paket zugewiesen ist.', ids.length))), t('Hinzufügen'),
      mm => run(() => api('PUT', `${API}/probe-packages/${sel.value}`, { add_tests: ids }), t('Hinzugefügt'), () => { mm.close(); testPick.clear(); refresh(); }));
  }

  // Vorlagen: nach Gruppen, Klick öffnet den Test-Dialog vorbefüllt (Adressen und Zugangsdaten anpassen)
  // Vorlagen nach OSI-Schicht wie im Modell: oben L7, unten L3 – ein Test steht in der höchsten Schicht, die er prüft
  // Reiter nach OSI-Schicht (L3 → L4 → L7), L7 unterteilt in Infrastruktur und alle anderen; Gliederung darunter nach Kategorie
  const INFRA_KINDS = new Set(['dns', 'ntp', 'dhcp', 'ldap', 'radius', 'ssh', 'smtp']);
  const CLOUD_GROUPS = () => new Set([t('Internet und Cloud'), t('Internet')]);
  const tplLayer = x => (x.kind === 'api' || x.kind === 'snmp' ? 'api' : CLOUD_GROUPS().has(x.group) ? 'cloud' : osiOf(x.kind) === 'l7' ? (INFRA_KINDS.has(x.kind) ? 'l7i' : 'l7o') : osiOf(x.kind));
  const TPL_TABS = () => [
    { key: 'l3', title: t('L3 Netzwerk'), sub: t('Erreichbarkeit per IP, Laufzeit, Verlust, Weg') },
    { key: 'l4', title: t('L4 Transport'), sub: t('Port-Check TCP oder UDP, dazu Ping (L3)') },
    { key: 'l7', title: t('L7 Anwendung'), sub: t('prüft den Dienst selbst – und die Schichten darunter mit') },
    { key: 'cloud', title: t('Internet und Cloud'), sub: t('öffentliche Dienste, Cloud-Regionen, Speedtest') },
    { key: 'api', title: t('Schnittstellen'), sub: t('Werte über SNMP oder die API eines Systems abfragen') }];
  const TPL_SUBS = () => [{ key: 'l7i', title: t('Infrastruktur'), sub: t('DNS, Zeit, DHCP, Anmeldung, Mail') }, { key: 'l7o', title: t('Web und Dienste'), sub: t('Webseiten und eigene Dienste') }];
  let tplTab = 'all';
  let tplSub = 'all';
  function templatePicker() {
    const list = TEST_TEMPLATES();
    let m = null;
    let q = '';
    if (!['all', 'l3', 'l4', 'l7', 'cloud', 'api'].includes(tplTab)) tplTab = 'all';
    const tabs = h('div', { class: 'probe-tpl-tabs' });
    const subs = h('div', { class: 'probe-tpl-tabs sub' });
    const grid = h('div', {});
    const search = input('', { type: 'search', class: 'dhcp-search', placeholder: t('Vorlage suchen …') });
    const card = x => h('button', { class: 'probe-tpl', onclick: () => { m.close(); testDialog(null, null, x); } },
      h('span', { class: 'probe-tname' }, icon(KIND_ICON[x.kind], '', 'sm'), h('strong', {}, x.name)),
      h('span', { class: 'muted small' }, x.desc),
      x.use ? h('span', { class: 'small probe-tpl-use' }, h('strong', {}, `${t('Wofür')}: `), x.use) : null,
      h('span', { class: 'probe-tpl-meta small' }, h('span', { class: `chip tiny probe-osi-chip ${osiOf(x.kind)}` }, osiOf(x.kind).toUpperCase()), h('span', {}, KIND()[x.kind]), h('span', { class: 'muted' }, everyText(x.interval || 60))));
    const inTab = (x, tab, sub) => tab === 'all' || (tab === 'l7' ? tplLayer(x).startsWith('l7') && (sub === 'all' || tplLayer(x) === sub) : tplLayer(x) === tab);
    // Abschnitte: L3, L4, L7 Infrastruktur, L7 alle anderen – darin nach Kategorie
    const SECTIONS = () => [['l3', t('L3 Netzwerk')], ['l4', t('L4 Transport')], ['l7i', `${t('L7 Anwendung')} · ${t('Infrastruktur')}`], ['l7o', `${t('L7 Anwendung')} · ${t('Web und Dienste')}`], ['cloud', t('Internet und Cloud')], ['api', t('Schnittstellen')]];
    const paintT = () => {
      const needle = q.trim().toLowerCase();
      const hit = x => !needle || `${x.name} ${x.desc} ${x.use || ''} ${x.group} ${KIND()[x.kind]}`.toLowerCase().includes(needle);
      put(tabs, [{ key: 'all', title: t('Alle') }, ...TPL_TABS()].map(T0 => {
        const n = list.filter(x => inTab(x, T0.key, 'all') && hit(x)).length;
        return h('button', { class: `probe-tpl-tab${tplTab === T0.key ? ' on' : ''}${n ? '' : ' empty'}`, title: T0.sub || '', onclick: () => { tplTab = T0.key; paintT(); } }, T0.title, h('span', { class: 'muted small' }, ` ${n}`));
      }));
      subs.hidden = tplTab !== 'l7';
      if (tplTab === 'l7') put(subs, [{ key: 'all', title: t('Alle') }, ...TPL_SUBS()].map(S => {
        const n = list.filter(x => inTab(x, 'l7', S.key) && hit(x)).length;
        return h('button', { class: `probe-tpl-tab${tplSub === S.key ? ' on' : ''}${n ? '' : ' empty'}`, title: S.sub || '', onclick: () => { tplSub = S.key; paintT(); } }, S.title, h('span', { class: 'muted small' }, ` ${n}`));
      }));
      const items = list.filter(x => inTab(x, tplTab, tplSub) && hit(x));
      const byGroup = arr => [...new Set(arr.map(x => x.group))].map((g, i, all) => h('div', { class: 'probe-tpl-group' }, all.length > 1 ? h('div', { class: 'probe-tpl-gtitle small' }, g) : null, h('div', { class: 'probe-tpls' }, arr.filter(x => x.group === g).map(card))));
      put(grid, items.length ? SECTIONS().filter(([k]) => items.some(x => tplLayer(x) === k)).map(([k, title]) => h('div', { class: 'probe-tpl-section' },
        h('div', { class: 'section-title' }, k.startsWith('l') ? h('span', { class: `chip tiny probe-osi-chip ${k.slice(0, 2)}` }, k.slice(0, 2).toUpperCase()) : null, ` ${title}`),
        byGroup(items.filter(x => tplLayer(x) === k))))
        : h('div', { class: 'ipam-empty muted' }, t('Keine Vorlage passt zur Suche.')));
    };
    search.addEventListener('input', () => { q = search.value; paintT(); });
    paintT();
    const body = h('div', { class: 'dns-form probe-tpl-picker' },
      // Kopf (Hinweis, Suche, Reiter, Unterreiter) bleibt beim Scrollen stehen, mit eigenem Hintergrund
      h('div', { class: 'probe-tpl-head' },
        h('div', { class: 'probe-tl-tools' }, h('span', { class: 'muted small' }, t('Vorlage wählen, Adressen und Zugangsdaten anpassen, speichern. Eigene Tests kopierst du in der Liste mit dem Kopier-Symbol.')), h('span', { class: 'tb-space' }), search),
        tabs, subs),
      grid);
    m = openModal({ title: t('Test aus Vorlage'), body, wide: 'xl' });
    requestAnimationFrame(() => search.focus());
  }
  // Grenzwerte als Einzelwerte für die Unterspalten der Testliste (gleiche Werte stehen untereinander)
  function thVals(x) {
    const th = x.thresholds || {};
    const main = x.kind === 'speed' ? mbpsText : x.kind === 'snmp' ? pctText : msText;
    let w; let c;
    if (x.kind === 'snmp') { if (!x.params?.no_interfaces) { w = th.warn ?? 80; c = th.crit ?? 95; } } else if (x.kind !== 'api') { w = th.warn; c = th.crit; }
    const pre = x.kind === 'speed' || th.dir === 'below' ? '< ' : '';
    const loss = LOSS_KINDS.has(x.kind);
    const prof = th.profile_id ? (data.thresholdProfiles || []).find(q => q.id === Number(th.profile_id)) : null;
    const nv = (x.params?.values || []).filter(v => v.warn !== undefined || v.crit !== undefined || v.ok).length + (kit.profilesNow().find(q => q.id === x.params?.profile_id)?.values || []).filter(v => v.warn !== undefined || v.crit !== undefined || v.ok).length;
    return {
      w: w === undefined ? null : `${pre}${main(w)}`, c: c === undefined ? null : `${pre}${main(c)}`, wn: w, cn: c,
      lw: loss ? pctText(th.loss_warn ?? 1) : null, lc: loss ? pctText(th.loss_crit ?? 20) : null, lwn: loss ? th.loss_warn ?? 1 : undefined, lcn: loss ? th.loss_crit ?? 20 : undefined,
      extra: [prof ? h('span', { class: 'chip tiny', title: t('Grenzwert-Profil') }, prof.name) : null, th.bl?.on ? h('span', { class: 'chip tiny', title: t('Baseline prüfen') }, t('Baseline')) : null,
        (x.kind === 'api' || x.kind === 'snmp') && nv ? h('span', { class: 'muted' }, t('{0} Werte', nv)) : null].filter(Boolean),
      extraKey: `${prof?.name || ''}${th.bl?.on ? ' bl' : ''}${nv ? ` ${nv}` : ''}`
    };
  }


  // Baseline-Einstellungen (Test und Grenzwert-Profil): Empfehlung = eigene Probe, mitlaufend 14 Tage, Streuung 3/5
  function baselineFields(bl, { inherit = false } = {}) {
    const b = bl || {};
    const on = selectEl(inherit ? [['', t('wie im Grenzwert-Profil')], ['1', t('ja')], ['0', t('nein')]] : [['0', t('nein')], ['1', t('ja')]], bl ? (b.on ? '1' : '0') : inherit ? '' : '0');
    const source = selectEl([['self', t('diese Probe selbst (empfohlen)')], ...data.probes.map(q => [String(q.id), t('Referenz-Probe: {0}', q.name)])], String(b.source || 'self'));
    const period = selectEl([['rolling', t('mitlaufend – die letzten 14 Tage (empfohlen)')], ['snapshot', t('fester Schnappschuss (Tag, 7 Tage oder Zeitraum – je Probe setzen)')]], b.period || 'rolling');
    const method = selectEl([['sigma', t('Streuung – Vielfaches der normalen Schwankung (empfohlen)')], ['pct', t('Prozent – Abweichung vom Normalwert')]], b.method || 'sigma');
    const weekdays = h('input', { type: 'checkbox', checked: !!b.weekdays });
    const warn = input(b.warn ?? '', { type: 'number', min: 0, step: 'any', class: 'dns-num' });
    const crit = input(b.crit ?? '', { type: 'number', min: 0, step: 'any', class: 'dns-num' });
    const box = h('div', {});
    const paint = () => {
      const pct = method.value === 'pct';
      warn.placeholder = pct ? '50' : '3'; crit.placeholder = pct ? '100' : '5';
      const active = on.value === '1';
      put(box, h('div', { class: 'ipam-two' }, field(t('Gegen Baseline prüfen'), on, t('vergleicht jeden Wert mit dem Normalwert derselben Stunde – zusätzlich zu den festen Grenzwerten')), active ? field(t('Normalwert von'), source) : h('div', {})),
        active ? [h('div', { class: 'ipam-two' }, field(t('Zeitraum der Baseline'), period), field(t('Abweichung messen als'), method)),
          h('div', { class: 'ipam-three dns-three' }, field(pct ? t('Warnung ab (% über normal)') : t('Warnung ab (× Streuung)'), warn), field(pct ? t('Fehler ab (% über normal)') : t('Fehler ab (× Streuung)'), crit),
            h('label', { class: 'check-row' }, weekdays, h('span', {}, t('Wochentage getrennt'), h('div', { class: 'muted small' }, t('Montag 9 Uhr gegen Montag 9 Uhr – braucht mindestens 7 Tage')))))] : null);
    };
    for (const el of [on, method]) el.addEventListener('change', paint);
    paint();
    return { el: box, get: () => (on.value === '' ? undefined : { on: on.value === '1', source: source.value, period: period.value, method: method.value, weekdays: weekdays.checked, warn: warn.value, crit: crit.value }) };
  }
  // Eingabe mit Schnellwahl: Gateway bzw. DNS-Server der jeweiligen Probe – oder eigene Adresse eintippen
  const PH_LABEL = () => ({ gateway: t('Gateway der Probe'), dns1: t('DNS-Server der Probe'), dns2: t('2. DNS-Server der Probe') });
  function withPh(el, keys) {
    const chips = h('div', { class: 'probe-ph-chips' });
    const paint = () => put(chips, keys.map(k => h('button', { type: 'button', class: `chip tiny${el.value.trim() === `{${k}}` ? ' on' : ''}`, title: t('setzt {0} – jede Probe nimmt ihren eigenen Wert', `{${k}}`), onclick: () => { el.value = `{${k}}`; paint(); el.dispatchEvent(new Event('input')); } }, PH_LABEL()[k])),
      h('span', { class: 'muted small' }, t('oder eigene Adresse eintragen')));
    el.addEventListener('input', paint);
    paint();
    return h('div', { class: 'probe-ph-field' }, el, chips);
  }
  // Auswahlliste mit Suchfeld, gefiltert nach Mandant: global (ohne Mandant) sieht alles, ein Mandant seine eigenen und globale Einträge
  const tenantFits = (itemTid, tid) => !tid || !itemTid || Number(itemTid) === Number(tid);
  function pickList(all, sel, { tall = false } = {}) {
    const set = new Set(sel || []);
    let tid = null;
    let q = '';
    const search = input('', { type: 'search', class: 'probe-pick-search', placeholder: t('filtern …') });
    const list = h('div', { class: `cfg-list probe-pick${tall ? ' tall' : ''}` });
    const foot = h('div', { class: 'muted small probe-pick-foot' });
    const visible = () => all.filter(([, , itTid]) => tenantFits(itTid, tid));
    const paint = () => {
      const needle = q.trim().toLowerCase();
      const vis = visible();
      const shown = vis.filter(([, label]) => !needle || label.toLowerCase().includes(needle));
      put(list, shown.length ? shown.map(([id, label]) => h('label', { class: 'cfg-row' }, h('input', { type: 'checkbox', checked: set.has(id), onchange: e => { if (e.target.checked) set.add(id); else set.delete(id); paintFoot(); } }), h('span', {}, label)))
        : h('span', { class: 'muted small' }, vis.length ? t('keine Treffer') : t('keine')));
      paintFoot();
    };
    const paintFoot = () => { const n = [...set].length; foot.textContent = n ? t('{0} gewählt', n) : ''; };
    search.addEventListener('input', () => { q = search.value; paint(); });
    paint();
    return {
      el: h('div', { class: 'probe-pick-wrap' }, search, list, foot),
      set,
      // Mandant gewechselt: Einträge anderer Mandanten verschwinden – auch aus der Auswahl
      setTenant: v => { tid = v ? Number(v) : null; const ok = new Set(visible().map(([id]) => id)); for (const id of [...set]) if (!ok.has(id)) set.delete(id); paint(); }
    };
  }
  // Zuweisung: alle Probes, einzelne Probes, Standorte, Standortgruppen – nur die des gewählten Mandanten
  function targetPicker(tg, tenantEl = null) {
    const all = h('input', { type: 'checkbox', checked: !!tg.all });
    const pProbes = pickList(data.probes.map(p => [p.id, p.name, p.tenant_id]), tg.probes);
    const usedLocs = [...new Set(data.probes.map(p => p.location_id).filter(Boolean))];
    const pLocs = pickList([...model().locations.values()].filter(l => usedLocs.includes(l.id) || (tg.locations || []).includes(l.id)).map(l => [l.id, locName(l.id), l.tenant_id]), tg.locations);
    const pGroups = pickList(data.groups.map(g => [g.id, g.name, g.tenant_id]), tg.groups);
    const applyTenant = () => { for (const pl of [pProbes, pLocs, pGroups]) pl.setTenant(tenantEl?.value || null); };
    if (tenantEl) { tenantEl.addEventListener('change', applyTenant); applyTenant(); }
    const el = h('div', {}, h('label', { class: 'check-row' }, all, h('span', {}, t('Allen Probes (des Mandanten)'))),
      h('div', { class: 'probe-target-grid' }, field(t('Probes'), pProbes.el), field(t('Standorte'), pLocs.el), field(t('Standortgruppen'), pGroups.el)));
    return { el, get: () => ({ all: all.checked, probes: [...pProbes.set], locations: [...pLocs.set], groups: [...pGroups.set] }) };
  }

  function testDialog(x = null, preset = null, tpl = null) {
    const isNew = !x;
    // Vorlage oder Kopie: Felder vorbefüllen, gespeichert wird ein neuer Test
    const src = x || (tpl ? { ...tpl, params: { ...(tpl.params || {}) } } : null);
    if (src?.params?.profile_key) { src.params.profile_id = kit.profilesNow().find(q => q.key === src.params.profile_key)?.id ?? null; delete src.params.profile_key; }
    const kind = selectEl([['ping', t('Ping – Laufzeit, Verlust, Jitter')], ['smoke', t('Smoke-Ping – viele Pings je Messung, Streuung wie bei SmokePing')], ['dns', t('DNS – Antwortzeit eines DNS-Servers')], ['http', t('HTTP – Webseite/Dienst mit Zeiten')], ['trace', t('Traceroute – Weg ins Ziel')],
      ['snmp', t('SNMP – Interface-Statistik von Router/Firewall/Switch')], ['p2p', t('Probe zu Probe – Laufzeit, Verlust, Jitter zwischen zwei Probes')], ['speed', t('Speedtest – Download, Upload, Latenz')], ['api', t('API – Werte aus JSON/XML eines Geräts (z. B. Portainer, Proxmox)')],
      ['ntp', t('NTP – Zeitserver: Antwortzeit, Abweichung, Stratum')], ['dhcp', t('DHCP – Angebot im Netz der Probe, fremde DHCP-Server')], ['ldap', t('LDAP – Anmeldung und Suche (auch Active Directory)')],
      ['radius', t('RADIUS – Anmeldung mit Testbenutzer')], ['smtp', t('SMTP – Mailserver: Begrüßung, STARTTLS, Anmeldung')], ['tcp', t('Port-Check – TCP oder UDP: Ping (L3) und Port (L4)')], ['ssh', t('SSH – anmelden, Eingabeaufforderung, optional Befehl')]], src?.kind || 'ping');
    if (!isNew) kind.disabled = true;
    const name = input(src?.name || '', { placeholder: t('z. B. Ping Gateway') });
    const tenant = selectEl(tenantOptions(), String(src?.tenant_id ?? (ctx.viewTenant?.() || '')));
    const interval = input(String(src?.interval ?? 60), { type: 'number', min: 30, class: 'dns-num' });
    const enabled = h('input', { type: 'checkbox', checked: x ? x.enabled : true });
    const alarmsOn = h('input', { type: 'checkbox', checked: src ? src.alarms !== false : true });
    const desc = input(src?.description || '', { placeholder: t('optional') });
    // Sicht für die Gliederung „Internet / intern“: automatisch aus dem Ziel oder fest
    const reachSel = selectEl([['', t('automatisch (aus dem Ziel)')], ['internet', t('Internet')], ['internal', t('intern')]], src?.reach || '');
    const pv = src?.params || {};
    const thr = src?.thresholds || {};
    // Gehört zu Gerät (CMDB): Geräte-Test zählt zum Gesundheitszustand des Geräts; leer = Dienst-Test
    let devOpts = [];
    const devSel = selectEl([['', t('– keinem Gerät (Dienst-Test) –')]], '');
    const devSug = h('div', { class: 'small probe-dev-sug' });
    const wantDev = src?.device_id ?? preset?.device_id ?? null;
    const fillDevs = async keep => {
      try { devOpts = await api('GET', `${API}/probe-device-options?tenant_id=${encodeURIComponent(tenant.value || '')}`); } catch { devOpts = []; }
      devSel.replaceChildren(...[['', t('– keinem Gerät (Dienst-Test) –')], ...devOpts.map(d => [String(d.id), `${d.name}${d.lifecycle !== 'active' ? ` (${d.lifecycle === 'stock' ? t('Lager') : t('ausgemustert')})` : ''}`])].map(([v, l]) => h('option', { value: v }, l)));
      devSel.value = devOpts.some(d => String(d.id) === String(keep ?? '')) ? String(keep) : '';
      suggestDev();
    };
    // Vorschlag: Ziel des Tests ist eine Adresse eines CMDB-Geräts → verknüpfen? (nur auf Zustimmung)
    const hostNow = () => { try { const pr = collect().params || {}; return String(pr.host || pr.target || pr.server || (pr.url ? String(pr.url).replace(/^https?:\/\//i, '').split(/[/:]/)[0] : '') || '').trim().toLowerCase(); } catch { return ''; } };
    let sugT = null;
    const suggestDev = () => {
      clearTimeout(sugT);
      sugT = setTimeout(() => {
        const hv = hostNow();
        const hit = !devSel.value && hv ? devOpts.find(d => d.ips.includes(hv) || d.name.toLowerCase() === hv) : null;
        put(devSug, hit ? [icon('mdi-lightbulb-on-outline', '', 'xs'), ` ${t('{0} gehört zum Gerät „{1}“ in der CMDB.', hv, hit.name)} `,
          h('button', { type: 'button', class: 'link-btn small', onclick: () => { devSel.value = String(hit.id); put(devSug); } }, t('Mit Gerät verknüpfen'))] : '');
      }, 250);
    };
    devSel.addEventListener('change', suggestDev);
    const warn = input(thr.warn ?? '', { type: 'number', min: 0, class: 'dns-num', placeholder: 'ms' });
    const crit = input(thr.crit ?? '', { type: 'number', min: 0, class: 'dns-num', placeholder: 'ms' });
    const lossW = input(thr.loss_warn ?? '', { type: 'number', min: 0, max: 100, class: 'dns-num', placeholder: '1' });
    const lossC = input(thr.loss_crit ?? '', { type: 'number', min: 0, max: 100, class: 'dns-num', placeholder: '20' });
    // Grenzwert-Profil, Richtung, Alarm- und Entwarn-Dauer (Minuten), Aufbewahrung
    const thProf = selectEl([['', t('ohne Profil – nur die Werte hier')], ...(data.thresholdProfiles || []).map(q => [String(q.id), q.name])], String(thr.profile_id ?? ''));
    const dir = selectEl([['', t('wie im Profil bzw. üblich')], ['above', t('Alarm, wenn Wert darüber')], ['below', t('Alarm, wenn Wert darunter (z. B. Speedtest)')]], thr.dir || '');
    const breach = input(thr.breach_s !== undefined ? String(thr.breach_s / 60) : '', { type: 'number', min: 0, step: 0.5, class: 'dns-num' });
    const thLinesSel = selectEl([['', t('Standard: keine (bzw. wie im Grenzwert-Profil)')], ['auto', t('automatisch (Warnung, wenn in der Nähe der Werte)')], ['warn', t('Warnung')], ['crit', t('Fehler')], ['both', t('Warnung und Fehler')], ['none', t('keine')]], thr.lines || '');
    const clear = input(thr.clear_s !== undefined ? String(thr.clear_s / 60) : '', { type: 'number', min: 0, step: 0.5, class: 'dns-num' });
    const hourlyOnly = h('input', { type: 'checkbox', checked: src?.store === 'hourly' });
    const blf = baselineFields(thr.bl, { inherit: true });
    const profHint = h('div', { class: 'muted small' });
    const paintProf = () => {
      const pr = (data.thresholdProfiles || []).find(q => String(q.id) === thProf.value);
      const ph = (el, v, d) => { el.placeholder = v !== undefined && v !== null ? String(v) : d; };
      const k = kind.value;
      ph(warn, pr?.warn, k === 'snmp' ? '80' : k === 'speed' ? '50' : 'ms'); ph(crit, pr?.crit, k === 'snmp' ? '95' : k === 'speed' ? '20' : 'ms');
      ph(lossW, pr?.loss_warn, '1'); ph(lossC, pr?.loss_crit, '20');
      ph(breach, pr?.breach_s !== undefined ? pr.breach_s / 60 : undefined, '0'); ph(clear, pr?.clear_s !== undefined ? pr.clear_s / 60 : undefined, '0');
      put(profHint, pr ? [pr.description || '', t('Leere Felder nehmen die Werte des Profils, ausgefüllte überschreiben sie.')].filter(Boolean).join(' ') : '');
    };
    thProf.addEventListener('change', paintProf);
    // Felder je Testart
    const f = {
      target: input(pv.target || '', { class: 'mono', placeholder: '8.8.8.8' }),
      count: input(String(pv.count ?? (src?.kind === 'smoke' ? 20 : 10)), { type: 'number', min: 1, max: 100, class: 'dns-num' }),
      pint: input(String(pv.interval ?? (src?.kind === 'smoke' ? 1 : 0.5)), { type: 'number', min: 0.2, max: 5, step: 0.1, class: 'dns-num' }),
      size: input(String(pv.size ?? 56), { type: 'number', min: 16, max: 1472, class: 'dns-num' }),
      family: selectEl([['', t('automatisch')], ['4', 'IPv4'], ['6', 'IPv6']], pv.family || ''),
      dname: input(pv.name || '', { class: 'mono', placeholder: 'example.com' }),
      server: input(pv.server || '', { class: 'mono', placeholder: t('leer = DNS-Server der Probe') }),
      dtype: selectEl(['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'SRV', 'TXT', 'CAA'].map(v => [v, v]), pv.type || 'A'),
      uncached: h('input', { type: 'checkbox', checked: !!pv.uncached }),
      layers: h('input', { type: 'checkbox', checked: pv.layers !== false }),
      tcp: h('input', { type: 'checkbox', checked: !!pv.tcp }),
      expect: input(pv.expect || '', { class: 'mono', placeholder: t('optional, z. B. 93.184.') }),
      url: input(pv.url || '', { class: 'mono', placeholder: 'https://example.com/' }),
      status: input(pv.expect_status || '', { class: 'mono', placeholder: t('leer = 200–399') }),
      contains: input(pv.contains || '', { placeholder: t('optional: Text, der vorkommen muss') }),
      verify: h('input', { type: 'checkbox', checked: pv.verify_tls !== false }),
      follow: h('input', { type: 'checkbox', checked: pv.follow !== false }),
      hops: input(String(pv.max_hops ?? 30), { type: 'number', min: 1, max: 64, class: 'dns-num' }),
      tcount: input(String(pv.count ?? 3), { type: 'number', min: 1, max: 10, class: 'dns-num' }),
      // SNMP – Zugangsdaten werden nie angezeigt; leer lassen = bisherigen Wert behalten
      shost: input(pv.host || '', { class: 'mono', placeholder: '192.168.5.1' }),
      sport: input(String(pv.port ?? 161), { type: 'number', min: 1, max: 65535, class: 'dns-num' }),
      sver: selectEl([['2c', 'v2c'], ['3', 'v3']], pv.version || '2c'),
      community: input('', { type: 'password', autocomplete: 'new-password', placeholder: pv.has_community ? t('gespeichert – leer lassen = behalten') : 'public' }),
      suser: input(pv.user || '', { class: 'mono', autocomplete: 'off' }),
      aproto: selectEl(['SHA', 'SHA-256', 'SHA-512', 'MD5'].map(v => [v, v]), pv.auth_proto || 'SHA'),
      apass: input('', { type: 'password', autocomplete: 'new-password', placeholder: pv.has_auth ? t('gespeichert – leer lassen = behalten') : t('mindestens 8 Zeichen') }),
      pproto: selectEl(['AES', 'DES'].map(v => [v, v]), pv.priv_proto || 'AES'),
      ppass: input('', { type: 'password', autocomplete: 'new-password', placeholder: pv.has_priv ? t('gespeichert – leer lassen = behalten') : t('leer = ohne Verschlüsselung') }),
      sifs: input(pv.interfaces || '', { class: 'mono', placeholder: t('leer = alle verbundenen, z. B. igb0, igb1 oder Gi1/0/1') }),
      siflab: input(pv.if_labels || '', { class: 'mono', placeholder: t('z. B. 1 = Internet, igb1 = LAN, Gi1/0/48 = Uplink') }),
      sifbw: input(pv.if_bw || '', { class: 'mono', placeholder: t('z. B. vtnet5 = 300/50') }),
      // Probe zu Probe
      peer: selectEl([['', t('Gegenstelle wählen …')], ...data.probes.map(q => [String(q.id), q.name])], String(pv.peer_id ?? '')),
      via: selectEl([['internal', t('interne Adresse der Gegenstelle')], ['public', t('öffentliche Adresse der Gegenstelle (Portweiterleitung nötig)')], ['address', t('eigene Adresse …')]], pv.via || 'internal'),
      paddr: input(pv.address || '', { class: 'mono', placeholder: 'probe2.example.com' }),
      pport: input(pv.port ?? '', { type: 'number', min: 1024, max: 65535, class: 'dns-num', placeholder: '8862' }),
      pcount: input(String(pv.count ?? 20), { type: 'number', min: 1, max: 100, class: 'dns-num' }),
      ppint: input(String(pv.interval ?? 0.2), { type: 'number', min: 0.05, max: 2, step: 0.05, class: 'dns-num' }),
      // Speedtest
      dmb: input(String(pv.down_mb ?? 25), { type: 'number', min: 1, max: 200, class: 'dns-num' }),
      umb: input(String(pv.up_mb ?? 10), { type: 'number', min: 0, max: 100, class: 'dns-num' }),
      durl: input(pv.down_url || '', { class: 'mono', placeholder: 'https://speed.cloudflare.com/__down?bytes={bytes}' }),
      uurl: input(pv.up_url || '', { class: 'mono', placeholder: 'https://speed.cloudflare.com/__up' }),
      // SNMP: Geräteprofil und eigene Werte
      sprof: selectEl([['', t('ohne Profil – nur Interfaces und eigene Werte')], ...kit.profilesNow().filter(q => q.kind === 'snmp').map(q => [String(q.id), q.name])], String(pv.profile_id ?? '')),
      snoif: h('input', { type: 'checkbox', checked: !!pv.no_interfaces }),
      // API
      aprof: selectEl([['', t('ohne Vorlage – selbst festlegen')], ...kit.profilesNow().filter(q => q.kind === 'api').map(q => [String(q.id), q.name])], String(pv.profile_id ?? '')),
      aurl: input(pv.url || '', { class: 'mono', placeholder: 'https://portainer:9443' }),
      amethod: selectEl(['GET', 'POST', 'PUT'].map(v => [v, v]), pv.method || 'GET'),
      aformat: selectEl([['auto', t('automatisch')], ['json', 'JSON'], ['xml', 'XML'], ['text', t('Text')]], pv.format || 'auto'),
      aauth: selectEl([['none', t('ohne Anmeldung')], ['header', t('Schlüssel in Kopfzeile (z. B. X-API-Key)')], ['bearer', t('Bearer-Token')], ['basic', t('Benutzer und Kennwort (Basic)')], ['query', t('Schlüssel in der Adresse (?key=…)')]], pv.auth || 'none'),
      aname: input(pv.auth_name || '', { class: 'mono', placeholder: 'X-API-Key' }),
      aprefix: input(pv.auth_prefix || '', { class: 'mono', placeholder: t('optional, z. B. PVEAPIToken=') }),
      auser: input(pv.user || '', { class: 'mono', autocomplete: 'off' }),
      asecret: input('', { type: 'password', autocomplete: 'new-password', placeholder: pv.has_secret ? t('gespeichert – leer lassen = behalten') : '' }),
      aheaders: h('textarea', { class: 'mono', rows: 2, placeholder: 'Accept: application/json' }, (pv.headers || []).map(x => `${x.name}: ${x.value}`).join('\n')),
      abody: h('textarea', { class: 'mono', rows: 3, placeholder: '{"query": "…"}' }, pv.body || ''),
      astatus: input(pv.expect_status || '', { class: 'mono', placeholder: t('leer = 200–299') }),
      averify: h('input', { type: 'checkbox', checked: pv.verify_tls !== false }),
      atimeout: input(String(pv.timeout ?? 10), { type: 'number', min: 1, max: 60, class: 'dns-num' }),
      // NTP, DHCP, LDAP, RADIUS, SMTP – Kennwörter nie angezeigt; leer lassen = behalten
      nhost: input(pv.server || pv.host || '', { class: 'mono', placeholder: 'ntp1.my.home' }),
      nport: input(pv.port ?? '', { type: 'number', min: 1, max: 65535, class: 'dns-num' }),
      tcnt: input(String(pv.count ?? 3), { type: 'number', min: 1, max: 10, class: 'dns-num' }),
      tproto: selectEl([['tcp', 'TCP'], ['udp', 'UDP']], pv.proto || 'tcp'),
      sauth: selectEl([['password', t('Kennwort')], ['key', t('privater Schlüssel')]], pv.auth || 'password'),
      skey: h('textarea', { class: 'mono', rows: 4, placeholder: pv.has_secret && pv.auth === 'key' ? t('gespeichert – leer lassen = behalten') : '-----BEGIN OPENSSH PRIVATE KEY-----' }),
      sprompt: input(pv.prompt || '', { class: 'mono', placeholder: t('leer = automatisch ($, #, > oder % am Zeilenende)') }),
      scmd: input(pv.command || '', { class: 'mono', placeholder: t('optional, z. B. show version oder uptime') }),
      sexp: input(pv.expect || '', { class: 'mono', placeholder: t('optional: Text in der Ausgabe') }),
      sreset: h('input', { type: 'checkbox' }),
      tpay: input(pv.payload || '', { class: 'mono', placeholder: t('optional, Text oder hex:…') }),
      treply: h('input', { type: 'checkbox', checked: !!pv.expect_reply }),
      noff: input(pv.max_offset ?? '', { type: 'number', min: 0, class: 'dns-num', placeholder: t('leer = egal') }),
      diface: input(pv.interface || '', { class: 'mono', placeholder: t('leer = Standard (eth0 …)') }),
      dexp: input(pv.expect_server || '', { class: 'mono', placeholder: t('optional, z. B. 192.168.5.1') }),
      drand: h('input', { type: 'checkbox', checked: !!pv.random_mac }),
      ltls: selectEl([['none', t('ohne TLS (389)')], ['ldaps', 'LDAPS (636)'], ['starttls', t('StartTLS (389)')]], pv.tls || 'none'),
      ldn: input(pv.bind_dn || '', { class: 'mono', autocomplete: 'off', placeholder: t('leer = anonym, z. B. CN=probe,OU=Dienste,DC=my,DC=home') }),
      lbase: input(pv.base || '', { class: 'mono', placeholder: t('leer = Root-DSE, z. B. DC=my,DC=home') }),
      lscope: selectEl([['base', t('nur dieser Eintrag')], ['one', t('eine Ebene darunter')], ['sub', t('ganzer Teilbaum')]], pv.scope || 'base'),
      lfilter: input(pv.filter || '', { class: 'mono', placeholder: '(objectClass=*)' }),
      lmin: input(pv.min_entries ?? '', { type: 'number', min: 0, class: 'dns-num', placeholder: '0' }),
      ruser: input(pv.user || '', { class: 'mono', autocomplete: 'off' }),
      rsecret: input('', { type: 'password', autocomplete: 'new-password', placeholder: pv.has_secret ? t('gespeichert – leer lassen = behalten') : '' }),
      rpass: input('', { type: 'password', autocomplete: 'new-password', placeholder: pv.has_password ? t('gespeichert – leer lassen = behalten') : '' }),
      rexp: selectEl([['accept', t('Annahme (Access-Accept)')], ['reject', t('Ablehnung (Access-Reject) – Server antwortet, ohne echtes Kennwort')]], pv.expect || 'accept'),
      mtls: selectEl([['starttls', 'STARTTLS (25/587)'], ['ssl', 'SSL/TLS (465)'], ['none', t('ohne TLS')]], pv.tls || 'starttls'),
      sverify: h('input', { type: 'checkbox', checked: pv.verify_tls !== false })
    };
    // Werte, Antwort-Ansicht und SNMP-Werkzeuge bleiben beim Umschalten erhalten
    let apiFetch = null;
    const targetIds = () => [...((x?.target || preset || {}).probes || [])];
    const apiVals = kit.valuesEditor({ kind: 'api', values: src?.kind === 'api' ? pv.values || [] : [], preview: () => apiFetch });
    const snmpVals = kit.valuesEditor({ kind: 'snmp', values: src?.kind === 'snmp' ? pv.values || [] : [] });
    const headersOf = () => f.aheaders.value.split('\n').map(l => { const i = l.indexOf(':'); return i > 0 ? { name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() } : null; }).filter(Boolean);
    const apiParams = () => ({ url: f.aurl.value.trim(), profile_id: f.aprof.value || null, method: f.amethod.value, format: f.aformat.value, auth: f.aauth.value, auth_name: f.aname.value.trim(), auth_prefix: f.aprefix.value,
      user: f.auser.value, secret: f.asecret.value, headers: headersOf(), body: f.abody.value, expect_status: f.astatus.value, verify_tls: f.averify.checked, timeout: f.atimeout.value, values: apiVals.get() });
    const snmpParams = () => ({ host: f.shost.value, port: f.sport.value, version: f.sver.value, community: f.community.value, user: f.suser.value, auth_proto: f.aproto.value, auth_pass: f.apass.value, priv_proto: f.pproto.value, priv_pass: f.ppass.value,
      interfaces: f.sifs.value, if_labels: f.siflab.value, if_bw: f.sifbw.value, profile_id: f.sprof.value || null, no_interfaces: f.snoif.checked, values: snmpVals.get() });
    const apiPanel = kit.responsePanel({ probes: data.probes, preferIds: targetIds, format: () => f.aformat.value,
      jobBody: () => ({ kind: 'api_sample', test_id: x?.kind === 'api' ? x.id : src?.copy_from, params: { ...apiParams(), values: [] } }),
      onPick: c => apiVals.add(c), onDoc: fetch => { apiFetch = fetch; apiVals.refreshPreview(); } });
    // SSH: Eingabeaufforderung prüfen – an einer Beispielzeile sofort, an der echten Anmeldung über eine Probe
    const sshPromptTools = () => {
      const DEF = '[\\w.@:~/()\\[\\] -]*[$#>%]\\s*$';
      const sample = input('', { class: 'mono', placeholder: t('letzte Zeile, z. B. admin@switch01:~$ oder switch01#') });
      const verdict = h('div', { class: 'small' });
      const rx = () => { try { return new RegExp(f.sprompt.value.trim() || DEF, 'm'); } catch (err) { return err; } };
      const local = () => {
        const r = rx();
        if (r instanceof Error) { put(verdict, h('span', { class: 'kv-error' }, t('Muster ungültig: {0}', r.message))); return; }
        if (!sample.value) { put(verdict, h('span', { class: 'muted' }, f.sprompt.value.trim() ? t('Muster: {0}', f.sprompt.value.trim()) : t('leer = automatisch: $, #, > oder % am Zeilenende'))); return; }
        put(verdict, r.test(sample.value) ? h('span', { class: 'ok-text' }, '✓ ', t('passt – so würde die Messung die Eingabeaufforderung erkennen')) : h('span', { class: 'warn-text' }, '✗ ', t('passt nicht – die Messung würde hier bis zur Zeitgrenze warten')));
      };
      sample.addEventListener('input', local);
      f.sprompt.addEventListener('input', local);
      local();
      const probeSel = kit.probePicker(data.probes, targetIds());
      const status = h('div', {});
      const out = h('div', {});
      const esc = v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const btn = h('button', { class: 'btn small-btn' }, t('An der Probe prüfen'));
      btn.addEventListener('click', async () => {
        if (!probeSel.value) { toast(t('Erst eine Probe einrichten'), 'error'); return; }
        btn.disabled = true; put(out);
        try {
          const params = { host: f.nhost.value, port: f.nport.value, user: f.ruser.value, auth: f.sauth.value, secret: f.sauth.value === 'key' ? f.skey.value : f.rsecret.value, prompt: f.sprompt.value, command: f.scmd.value, expect: f.sexp.value, layers: false };
          const r = await kit.runJob(Number(probeSel.value), { kind: 'ssh_check', test_id: x?.kind === 'ssh' ? x.id : src?.copy_from || null, params }, status);
          const d = r.data || {};
          const last = (d.tail || []).filter(l => l.trim()).slice(-1)[0] || '';
          put(out, h('div', { class: `dhcp-msg ${r.ok ? '' : 'warn'}` }, r.ok ? [t('Anmeldung und Eingabeaufforderung erkannt'), d.login_ms ? ` · ${msText(d.login_ms)}` : '', d.command_ms ? ` · ${t('Befehl')} ${msText(d.command_ms)}` : ''].join('') : d.error || t('fehlgeschlagen')),
            d.prompt ? h('div', { class: 'small' }, t('Erkannte Eingabeaufforderung: '), h('code', {}, d.prompt)) : null,
            (d.tail || []).length ? [h('div', { class: 'muted small' }, t('Letzte Zeilen der Sitzung')), h('pre', { class: 'dns-code' }, d.tail.join('\n'))] : null,
            d.output ? [h('div', { class: 'muted small' }, t('Ausgabe des Befehls')), h('pre', { class: 'dns-code' }, d.output)] : null,
            !r.ok && last ? h('div', { class: 'dns-row' }, h('span', { class: 'small muted' }, t('Vorschlag aus der letzten Zeile:')), h('code', {}, `^${esc(last.trim())}`),
              h('button', { class: 'btn small-btn', onclick: () => { f.sprompt.value = `^${esc(last.trim())}`; sample.value = last; local(); } }, t('übernehmen'))) : null);
          if (last && !sample.value) { sample.value = last; local(); }
        } catch (err) { put(status, h('div', { class: 'kv-error' }, err.message)); } finally { btn.disabled = false; }
      });
      return h('div', { class: 'probe-ssh-check', 'data-noguard': '' },
        h('div', { class: 'section-title' }, t('Eingabeaufforderung prüfen')),
        field(t('Beispielzeile'), sample, t('prüft das Muster sofort, ohne Verbindung')), verdict,
        h('div', { class: 'pv-fetch' }, h('label', { class: 'small muted' }, t('echte Anmeldung über Probe')), probeSel, btn),
        h('div', { class: 'muted small' }, t('Meldet sich mit den Werten oben an (leeres Kennwort/leerer Schlüssel = der gespeicherte), wartet auf die Eingabeaufforderung, schickt den Befehl und meldet sich ab – genau wie die Messung. Braucht Agent 1.5.10.')),
        status, out);
    };
    // SSH: Kurzanleitung – eigener Benutzer ohne Admin-Rechte anlegen und wieder entfernen (zum Kopieren)
    const SSH_OS_KEY = 'leitstand.ipam.probes.sshOs';
    const sshGuide = () => {
      let os = (() => { try { return localStorage.getItem(SSH_OS_KEY) || 'debian'; } catch { return 'debian'; } })();
      const body = h('div', {});
      const paintG = () => {
        const u = /^[a-z_][a-z0-9_-]{0,31}$/.test(f.ruser.value.trim()) ? f.ruser.value.trim() : 'probe';
        const fed = os === 'fedora';
        const svc = fed ? 'sshd' : 'ssh';
        const create = fed ? `sudo useradd -m -c "Leitstand Probe" ${u}` : `sudo adduser --disabled-password --gecos "Leitstand Probe" ${u}`;
        const del = fed ? `sudo userdel -r ${u}` : `sudo deluser --remove-home ${u}`;
        put(body,
          h('div', { class: 'seg' }, [['debian', 'Debian / Ubuntu'], ['fedora', 'Fedora / RHEL']].map(([v, l]) => h('button', { class: os === v ? 'on' : '', onclick: e => { e.preventDefault(); os = v; try { localStorage.setItem(SSH_OS_KEY, v); } catch { /* egal */ } paintG(); } }, l))),
          h('p', { class: 'small' }, t('1. Benutzer anlegen – ohne Admin-Rechte (nicht in der Gruppe {0}), er kann nur lesen, was jeder Benutzer lesen darf:', fed ? 'wheel' : 'sudo')),
          code(create),
          h('p', { class: 'small' }, t('2a. Anmeldung mit Kennwort – Kennwort setzen und oben eintragen:')),
          code(`sudo passwd ${u}`),
          h('p', { class: 'small' }, t('2b. Oder mit Schlüssel – auf deinem Rechner ein Schlüsselpaar ohne Passphrase erzeugen; den Inhalt von leitstand-probe (privat) oben eintragen, leitstand-probe.pub kommt auf den Server:')),
          code('ssh-keygen -t ed25519 -N "" -C leitstand-probe -f leitstand-probe'),
          code([`sudo install -d -m 700 -o ${u} -g ${u} /home/${u}/.ssh`, `echo '${t('INHALT-VON-leitstand-probe.pub')}' | sudo tee /home/${u}/.ssh/authorized_keys >/dev/null`, `sudo chown ${u}:${u} /home/${u}/.ssh/authorized_keys`, `sudo chmod 600 /home/${u}/.ssh/authorized_keys`, ...(fed ? [`sudo restorecon -R /home/${u}/.ssh`] : [])].join('\n')),
          h('p', { class: 'small' }, t('3. Optional: für diesen Benutzer Weiterleitungen und Tunnel sperren (am Ende der sshd_config, mit Prüfung vor dem Neuladen):')),
          code([`sudo tee -a /etc/ssh/sshd_config >/dev/null <<'EOF'`, '# leitstand-probe begin', `Match User ${u}`, '    AllowTcpForwarding no', '    AllowAgentForwarding no', '    AllowStreamLocalForwarding no', '    X11Forwarding no', '    PermitTunnel no', '# leitstand-probe end', 'EOF', `sudo sshd -t && sudo systemctl reload ${svc}`].join('\n')),
          h('p', { class: 'small' }, t('Prüfen – darf kein sudo:')),
          code(`sudo -l -U ${u}`),
          h('p', { class: 'small' }, t('Wieder entfernen – Sperre aus der sshd_config nehmen, offene Sitzungen beenden, Benutzer samt Home löschen:')),
          code([`sudo sed -i '/# leitstand-probe begin/,/# leitstand-probe end/d' /etc/ssh/sshd_config`, `sudo sshd -t && sudo systemctl reload ${svc}`, `sudo pkill -u ${u} || true`, del].join('\n')));
      };
      f.ruser.addEventListener('input', paintG);
      paintG();
      return h('details', { class: 'dhcp-howto probe-ssh-guide' }, h('summary', {}, t('Benutzer für die Probe anlegen und entfernen (Debian, Ubuntu, Fedora)')), body);
    };
    const snmpPanel = kit.snmpTools({ probes: data.probes, preferIds: targetIds, ifField: f.sifs,
      jobBody: () => ({ test_id: x?.kind === 'snmp' ? x.id : src?.copy_from, params: { ...snmpParams(), values: [] } }), onPick: c => snmpVals.add(c) });
    // Vorlage gewählt: Anmeldung und Pfad aus der Vorlage vorschlagen
    const profOf = sel => kit.profilesNow().find(q => String(q.id) === sel.value) || null;
    f.aprof.addEventListener('change', () => {
      const pr = profOf(f.aprof);
      if (pr) {
        f.aauth.value = pr.auth || 'none'; f.aname.value = pr.auth_name || ''; f.aprefix.value = pr.auth_prefix || ''; f.aformat.value = pr.format || 'auto';
        if (isNew && !name.value) name.value = pr.name;
      }
      paintKind();
    });
    f.sprof.addEventListener('change', () => { const pr = profOf(f.sprof); if (pr && isNew && !name.value) name.value = pr.name; if (pr?.no_interfaces) f.snoif.checked = true; paintKind(); });
    f.aauth.addEventListener('change', () => paintKind());
    // Werte einer Vorlage zum Anpassen in den Test holen (der Test hängt danach nicht mehr an der Vorlage)
    const profValues = (sel, editor) => {
      const pr = profOf(sel);
      if (!pr) return null;
      return h('div', { class: 'pv-prof' },
        pr.hint ? h('div', { class: 'muted small' }, pr.hint) : null,
        h('div', { class: 'small' }, h('span', { class: 'muted' }, t('Aus dem Profil: ')), pr.values.map(v => v.label).join(' · ')),
        h('button', { class: 'link-btn small', onclick: () => { for (const v of pr.values) editor.add(v); if (sel === f.aprof && pr.path) { try { const u = new URL(f.aurl.value); if (u.pathname === '/' || !u.pathname) f.aurl.value = `${u.origin}${pr.path}`; } catch { /* Adresse noch leer */ } } sel.value = ''; paintKind(); } }, t('Werte übernehmen und selbst anpassen')));
    };
    const volume = h('div', { class: 'muted small' });
    const paintVolume = () => {
      const per = (Number(f.dmb.value) || 0) + (Number(f.umb.value) || 0);
      const runs = 86400 / Math.max(900, Number(interval.value) || 3600);
      volume.textContent = t('Datenmenge: {0} MB je Messung, etwa {1} GB am Tag über die Leitung', fmt(per), fmt((per * runs) / 1000, 2));
    };
    for (const el of [f.dmb, f.umb, interval]) el.addEventListener('input', paintVolume);
    const chk = (i, label, help) => h('label', { class: 'check-row' }, i, h('span', {}, label, help ? h('div', { class: 'muted small' }, help) : null));
    const kindBox = h('div', {});
    const thBox = h('div', {});
    const blBox = h('div', {});
    const blTitle = h('span', {}, t('Baseline und Aufbewahrung'));
    const layersChk = () => chk(f.layers, t('Schichten mitmessen'), t('zusätzlich Gateway und Ziel per Ping (L3) und den TCP-Verbindungsaufbau (L4) – zeigt, an welcher Schicht es hängt'));
    const paintKind = () => {
      const k = kind.value;
      interval.min = MIN_IV[k] || 30;
      const au = f.aauth.value;
      if (isNew && !(src && src.kind === k && src.interval)) interval.value = k === 'trace' ? '900' : k === 'speed' ? '3600' : k === 'dhcp' || k === 'smtp' || k === 'smoke' ? '300' : '60';
      // Smoke-Ping: eigene Vorgaben für Pakete und Abstand (20 × 1 s), solange noch nichts geändert wurde
      if (isNew && !(src && src.kind === k)) { if (k === 'smoke' && f.count.value === '10' && f.pint.value === '0.5') { f.count.value = '20'; f.pint.value = '1'; } else if (k === 'ping' && f.count.value === '20' && f.pint.value === '1') { f.count.value = '10'; f.pint.value = '0.5'; } }
      const unit = k === 'speed' ? 'Mbit/s' : k === 'snmp' ? '%' : 'ms';
      warn.placeholder = k === 'snmp' ? '80' : k === 'speed' ? '50' : unit;
      crit.placeholder = k === 'snmp' ? '95' : k === 'speed' ? '20' : unit;
      paintVolume();
      f.nhost.placeholder = { ssh: '192.168.5.1', tcp: '192.168.5.2', ntp: 'ntp1.my.home', ldap: 'dc1.my.home', radius: '192.168.5.20', smtp: 'mail.my.home' }[k] || '';
      f.nport.placeholder = { ssh: '22', ntp: '123', ldap: f.ltls.value === 'ldaps' ? '636' : '389', radius: '1812', smtp: f.mtls.value === 'ssl' ? '465' : '25' }[k] || '';
      const v3 = f.sver.value === '3';
      put(kindBox,
        k === 'ping' || k === 'smoke' ? [field(t('Ziel'), withPh(f.target, ['gateway', 'dns1', 'dns2']), t('IP-Adresse oder Name')), h('div', { class: 'ipam-two' }, field(t('Pakete je Messung'), f.count, k === 'smoke' ? t('5 bis 100 – Standard 20 wie bei SmokePing') : ''), field(t('Abstand der Pakete (s)'), f.pint, k === 'smoke' ? t('Pakete × Abstand höchstens 240 s') : '')), h('div', { class: 'ipam-two' }, field(t('Paketgröße (Byte)'), f.size), field(t('Adressfamilie'), f.family)),
          k === 'smoke' ? helpBox(h('p', {}, t('Wie SmokePing: Je Messung gehen viele Pings an das Ziel (Standard 20 alle 5 Minuten). Das Diagramm zeigt ihre Streuung als „Rauch“ – je breiter, desto unruhiger die Leitung – und den Median als Linie, eingefärbt nach Verlust. So sieht man Schwankungen und Überlast, die ein einfacher Durchschnitt glättet.'))) : null] : null,
        k === 'dns' ? [field(t('Name'), f.dname), h('div', { class: 'ipam-two' }, field(t('DNS-Server'), withPh(f.server, ['dns1', 'dns2', 'gateway']), t('IP des Servers, den die Probe direkt fragt (ohne ihren eigenen Cache) – leer = erster DNS-Server der Probe')), field(t('Typ'), f.dtype)),
          chk(f.layers, t('Schichten mitmessen'), t('zusätzlich Gateway und Ziel per Ping (L3) und den TCP-Verbindungsaufbau (L4) – zeigt, an welcher Schicht es hängt')),
          chk(f.uncached, t('Ohne Cache messen'), t('fragt einen zufälligen Namen unter dieser Domain – der Server muss dafür wirklich auflösen (zeigt die echte Auflösezeit)')),
          chk(f.tcp, t('Über TCP statt UDP')), field(t('Erwartete Antwort'), f.expect, t('optional: Teil der Antwort (z. B. eine IP) oder ein Antwortcode: NXDOMAIN, REFUSED, SERVFAIL, NOERROR')),
          h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Hilfe: was messe ich womit?')),
            h('p', { class: 'small' }, t('Die Probe stellt die Frage selbst an den Server (eigener DNS-Client, ohne Cache des Betriebssystems und ohne Suchdomain) und misst die Zeit bis zur Antwort. Ohne DNS-Server fragt sie den ersten Server aus ihrer /etc/resolv.conf.')),
            h('table', { class: 'ipam-table probe-dnshelp small' },
              h('thead', {}, h('tr', {}, h('th', {}, t('Ziel')), h('th', {}, t('Name')), h('th', {}, t('Typ')), h('th', {}, t('DNS-Server')), h('th', {}, t('Einstellung')))),
              h('tbody', {}, [
                [t('Antwortzeit des eigenen Resolvers (Cache)'), 'example.com', 'A', '192.168.5.53', '–'],
                [t('echte Auflösezeit bis ins Internet'), 'example.com', 'A', '192.168.5.53', t('Ohne Cache messen')],
                [t('eigene Zone wird ausgeliefert'), 'my.home', 'SOA', '192.168.5.53', '–'],
                [t('ns2 hat die Zone auch'), 'my.home', 'SOA', '192.168.5.54', '–'],
                [t('ein bestimmter Eintrag stimmt'), 'nas.my.home', 'A', '192.168.5.53', t('Erwartet: 192.168.5.')],
                [t('Filter sperrt eine Domain'), t('gesperrte Domain'), 'A', '192.168.5.53', t('Erwartet: NXDOMAIN')],
                [t('Vergleich mit öffentlichem DNS'), 'example.com', 'A', '1.1.1.1 / 9.9.9.9', '–']
              ].map(r => h('tr', {}, r.map((c, i) => h('td', { class: i && i < 4 ? 'mono' : '' }, c)))))),
            h('p', { class: 'small muted' }, t('Wichtig: Ist ein Name im Filter gesperrt, antwortet der eigene Resolver mit NXDOMAIN – ein Test auf diesen Namen schlägt dann fehl, obwohl DNS funktioniert. Für die reine Antwortzeit deshalb einen Namen nehmen, der sicher nicht gesperrt ist. Der DNS-Server muss die Probe fragen lassen (bei ns1/ns2: DNS › Server › Einstellungen › „Abfragen erlaubt von“ und „Rekursion erlaubt von“).')))] : null,
        k === 'http' ? [field(t('Adresse'), f.url), h('div', { class: 'ipam-two' }, field(t('Erwarteter Status'), f.status), field(t('Muss enthalten'), f.contains)),
          chk(f.layers, t('Schichten mitmessen'), t('zusätzlich Gateway und Ziel per Ping (L3) und den TCP-Verbindungsaufbau (L4) – zeigt, an welcher Schicht es hängt')),
          chk(f.follow, t('Weiterleitungen folgen')), chk(f.verify, t('Zertifikat prüfen'), t('aus nur für eigene Geräte mit selbst signiertem Zertifikat'))] : null,
        k === 'tcp' ? [h('div', { class: 'ipam-two' }, field(t('Ziel'), withPh(f.nhost, ['gateway', 'dns1']), t('IP-Adresse oder Name')), h('div', { class: 'ipam-three dns-three' }, field(t('Protokoll'), f.tproto), field(t('Port'), f.nport), field(t('Versuche je Messung'), f.tcnt))),
          f.tproto.value === 'udp' ? h('div', { class: 'ipam-two' }, field(t('Inhalt des UDP-Pakets'), f.tpay, t('manche Dienste antworten nur auf eine passende Anfrage')), chk(f.treply, t('Antwort verlangen'), t('ohne Haken gilt „keine Antwort“ als offen oder gefiltert – nur eine Absage (ICMP „Port nicht erreichbar“) ist ein Fehler'))) : null,
          helpBox(h('p', {}, t('Prüft bis Schicht 4: Gateway und Ziel per Ping (L3), dann den Port (L4) – bei TCP mehrere Verbindungsaufbauten mit Zeit bis zur Annahme, bei UDP ein Paket an den Port. Ob der Dienst dahinter richtig antwortet (L7), prüft der Test nicht – dafür HTTP, DNS, LDAP usw. nehmen.')))] : null,
        k === 'ssh' ? [h('div', { class: 'ipam-two' }, field(t('Server'), withPh(f.nhost, ['gateway']), t('Switch, Firewall, Server – IP oder Name')), h('div', { class: 'ipam-two' }, field(t('Port'), f.nport, t('leer = 22')), field(t('Anmeldung'), f.sauth))),
          h('div', { class: 'ipam-two' }, field(t('Benutzer'), f.ruser, t('eigener Benutzer nur für die Probe, nur Leserechte')), f.sauth.value === 'key' ? field(t('Privater Schlüssel'), f.skey, t('verschlüsselt gespeichert, nie im Browser angezeigt; ohne Passphrase')) : field(t('Kennwort'), f.rsecret, t('verschlüsselt gespeichert, nie im Browser angezeigt'))),
          field(t('Eingabeaufforderung (Muster)'), f.sprompt, t('regulärer Ausdruck für die letzte Zeile, z. B. ^switch01# oder [>#]\\s*$ – leer erkennt die üblichen Zeichen')),
          sshPromptTools(),
          h('div', { class: 'ipam-two' }, field(t('Befehl nach der Anmeldung'), f.scmd), field(t('Ausgabe muss enthalten'), f.sexp)),
          (() => {
            const box = h('div', {});
            const upd = () => { const tp = tplFor({ kind: 'ssh', origin: x?.origin || (tpl?.group ? { type: 'tpl', name: tpl.name } : null), params: { command: f.scmd.value } }); put(box, tp?.explain && tp.params.command === f.scmd.value ? h('div', { class: 'dns-help' }, icon('mdi-information-outline', '', 'sm'), h('div', {}, h('strong', { class: 'small' }, t('Was der Befehl prüft')), tplExplain({ explain: tp.explain }))) : null); };
            f.scmd.addEventListener('input', upd);
            upd();
            return box;
          })(),
          h('div', { class: 'ipam-two' }, layersChk(), !isNew ? chk(f.sreset, t('Hostschlüssel vergessen'), t('beim nächsten Mal den Schlüssel des Servers neu lernen – nur, wenn das Gerät wirklich ersetzt oder neu installiert wurde')) : h('div', {})),
          helpBox(h('p', {}, t('Die Probe meldet sich mit dem SSH-Programm an (Paket openssh-client), wartet, bis die Eingabeaufforderung kommt, schickt optional einen Befehl und meldet sich ab. Den Schlüssel des Servers lernt sie beim ersten Mal; ändert er sich später, schlägt der Test fehl (Schutz vor einem vertauschten Gerät). Gemessen werden TCP-Aufbau (L4), Kennung des Servers und die Zeit bis zur Eingabeaufforderung.'))), sshGuide()] : null,
        k === 'ntp' ? [h('div', { class: 'ipam-two' }, field(t('Zeitserver'), f.nhost, t('IP oder Name')), h('div', { class: 'ipam-two' }, field(t('Port'), f.nport), field(t('Höchste Abweichung (ms)'), f.noff, t('darüber gilt der Test als fehlgeschlagen')))),
          layersChk(),
          helpBox(h('p', {}, t('Die Probe fragt den Server direkt (SNTP) und rechnet Laufzeit und Zeitabweichung zu ihrer eigenen Uhr aus. Stratum 16 heißt: der Server ist selbst nicht synchron. Die Abweichung ist nur so gut wie die Uhr der Probe – sie sollte selbst per NTP gestellt sein.')))] : null,
        k === 'dhcp' ? [h('div', { class: 'ipam-two' }, field(t('Netzwerkkarte'), f.diface), field(t('Erwarteter DHCP-Server'), f.dexp, t('mit Komma mehrere; jeder andere gilt als fremder DHCP-Server'))),
          chk(f.drand, t('Zufällige MAC-Adresse'), t('fragt als unbekanntes Gerät – zeigt, was ein neues Gerät bekommt; sonst mit der MAC der Probe')),
          helpBox(h('p', {}, t('Die Probe schickt ein DHCPDISCOVER als Broadcast in ihr eigenes Netz und sammelt die Angebote ein. Sie fordert keine Adresse an – der Server hält das Angebot höchstens kurz zurück. Gemessen wird nur das Netz, in dem die Probe steht (für andere VLANs eine Probe dort oder ein DHCP-Relay). Die Probe braucht dafür kein root – das Recht CAP_NET_RAW, das sie für Ping ohnehin hat, reicht.')))] : null,
        k === 'ldap' ? [h('div', { class: 'ipam-two' }, field(t('Server'), f.nhost, t('z. B. Domänencontroller')), h('div', { class: 'ipam-two' }, field(t('Verschlüsselung'), f.ltls), field(t('Port'), f.nport, t('leer = Standard')))),
          h('div', { class: 'ipam-two' }, field(t('Anmelden als (Bind-DN)'), f.ldn), field(t('Kennwort'), f.rsecret, t('verschlüsselt gespeichert, nie im Browser angezeigt'))),
          h('div', { class: 'ipam-two' }, field(t('Suchbasis'), f.lbase), h('div', { class: 'ipam-two' }, field(t('Bereich'), f.lscope), field(t('Mindestens Treffer'), f.lmin))),
          field(t('Filter'), f.lfilter, t('einfache Form: (attr=wert) oder (attr=*), z. B. (sAMAccountName=probe)')),
          h('div', { class: 'ipam-two' }, layersChk(), chk(f.sverify, t('Zertifikat prüfen'), t('aus für eigene Zertifizierungsstellen, die die Probe nicht kennt')))] : null,
        k === 'radius' ? [h('div', { class: 'ipam-two' }, field(t('Server'), f.nhost), field(t('Port'), f.nport, t('leer = 1812'))),
          h('div', { class: 'ipam-two' }, field(t('Shared Secret'), f.rsecret, t('wie für diesen Client am RADIUS-Server eingetragen – verschlüsselt gespeichert')), field(t('Erwartet'), f.rexp)),
          h('div', { class: 'ipam-two' }, field(t('Testbenutzer'), f.ruser), field(t('Kennwort des Testbenutzers'), f.rpass, t('eigener Benutzer nur für die Probe, ohne Rechte'))),
          layersChk(),
          helpBox(h('p', {}, t('Die Probe schickt einen Access-Request (PAP, mit Message-Authenticator) und prüft die Signatur der Antwort. Am RADIUS-Server muss die IP der Probe als Client mit diesem Shared Secret eingetragen sein – sonst verwirft er die Anfrage still (Zeitüberschreitung).')))] : null,
        k === 'smtp' ? [h('div', { class: 'ipam-two' }, field(t('Mailserver'), f.nhost), h('div', { class: 'ipam-two' }, field(t('Verschlüsselung'), f.mtls), field(t('Port'), f.nport, t('leer = 25 bzw. 465')))),
          h('div', { class: 'ipam-two' }, field(t('Benutzer'), f.ruser, t('optional – leer = ohne Anmeldung')), field(t('Kennwort'), f.rsecret, t('verschlüsselt gespeichert, nie im Browser angezeigt'))),
          h('div', { class: 'ipam-two' }, layersChk(), chk(f.sverify, t('Zertifikat prüfen'))),
          helpBox(h('p', {}, t('Die Probe baut eine Verbindung auf, wartet auf die Begrüßung (220), schickt EHLO, schaltet bei Bedarf TLS ein und meldet sich optional an. Es wird keine Mail verschickt.')))] : null,
        k === 'trace' ? [field(t('Ziel'), withPh(f.target, ['gateway', 'dns1']), t('IP-Adresse oder Name')), h('div', { class: 'ipam-two' }, field(t('Höchstens Hops'), f.hops), field(t('Pakete je Hop'), f.tcount))] : null,
        k === 'snmp' ? [h('div', { class: 'ipam-two' }, field(t('Gerät'), f.shost, t('Router, Firewall oder Switch – IP oder Name, von der Probe aus erreichbar')), h('div', { class: 'ipam-two' }, field(t('Port'), f.sport), field(t('Version'), f.sver))),
          !v3 ? field(t('Community'), f.community, t('nur lesend (read-only) einrichten')) : null,
          v3 ? h('div', { class: 'ipam-two' }, field(t('Benutzer'), f.suser), h('div', { class: 'ipam-two' }, field(t('Anmeldung'), f.aproto), field(t('Verschlüsselung'), f.pproto))) : null,
          v3 ? h('div', { class: 'ipam-two' }, field(t('Anmelde-Kennwort'), f.apass), field(t('Verschlüsselungs-Kennwort'), f.ppass)) : null,
          h('div', { class: 'ipam-two' }, field(t('Messprofil'), f.sprof, t('fertige Werte für CPU, Speicher, Sitzungen – unter „Messprofile“ erweiterbar')), chk(f.snoif, t('Keine Interfaces abfragen'), t('nur die Werte aus Profil und unten'))),
          profValues(f.sprof, snmpVals),
          f.snoif.checked ? null : field(t('Interfaces'), f.sifs, t('Name oder Index, mit Komma getrennt. Am Gerät nur Lesezugriff (z. B. eigener SNMP-Benutzer) freigeben – und nur für die IP der Probe.')),
          f.snoif.checked ? null : field(t('Eigene Namen'), f.siflab, t('Index oder Name = Bezeichnung, mit Komma getrennt. Nur für die Anzeige – gemessen und gespeichert wird weiter je Index.')),
          f.snoif.checked ? null : field(t('Bandbreite je Interface'), f.sifbw, t('Interface = eingehend/ausgehend in Mbit/s, mehrere mit Komma. Beispiel: vtnet5 = 300/50 heißt 300 Mbit/s eingehend und 50 Mbit/s ausgehend – beim Internet-Interface also Download/Upload laut Vertrag. Eine Zahl allein (vtnet5 = 1000) gilt für beide Richtungen. Die Auslastung rechnet dann je Richtung gegen diese Werte statt gegen die Port-Geschwindigkeit.')),
          h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Interfaces holen und OIDs erkunden')), snmpPanel),
          h('div', { class: 'section-title' }, t('Eigene Werte (OIDs)')), snmpVals.el,
          helpBox(h('p', {}, t('Die Zugangsdaten werden verschlüsselt gespeichert, nie im Browser angezeigt und nur über die verschlüsselte Verbindung an die Probe gegeben. Die Probe braucht das Paket „snmp“ (bei neuen Probes schon dabei).')))] : null,
        k === 'p2p' ? [h('div', { class: 'ipam-two' }, field(t('Gegenstelle'), f.peer), field(t('Weg'), f.via)),
          f.via.value === 'address' ? field(t('Adresse der Gegenstelle'), f.paddr) : null,
          h('div', { class: 'ipam-three dns-three' }, field(t('UDP-Port'), f.pport, t('leer = wie unter Einrichtung')), field(t('Pakete je Messung'), f.pcount), field(t('Abstand der Pakete (s)'), f.ppint)),
          helpBox(h('p', {}, t('Jede Probe beantwortet signierte Pakete anderer Probes auf einem UDP-Port (Einrichtung, Standard 8862). Zwischen Standorten muss dieser Port bei der Gegenstelle erreichbar sein (VPN oder Portweiterleitung auf die Probe).')))] : null,
        k === 'speed' ? [h('div', { class: 'ipam-two' }, field(t('Download (MB)'), f.dmb), field(t('Upload (MB)'), f.umb, t('0 = ohne Upload'))), volume,
          h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Eigener Speedtest-Server')), field(t('Download-Adresse'), f.durl, t('{bytes} wird durch die Größe ersetzt')), field(t('Upload-Adresse'), f.uurl)),
          helpBox(h('p', {}, t('Misst gegen speed.cloudflare.com. Belastet die Leitung während der Messung voll – deshalb selten (Standard: stündlich) und mit kleinen Mengen messen.')))] : null,
        k === 'api' ? [h('div', { class: 'ipam-two' }, field(t('Vorlage'), f.aprof, t('fertige Abfragen – unter „Messprofile“ eigene anlegen')), field(t('Adresse'), f.aurl, f.aprof.value ? t('Ohne Pfad: der Pfad der Vorlage wird angehängt') : t('mit Pfad, z. B. https://gerät/api/status'))),
          profValues(f.aprof, apiVals),
          h('div', { class: 'ipam-two' }, field(t('Anmeldung'), f.aauth), au === 'header' || au === 'query' ? field(t('Name des Schlüssels'), f.aname) : au === 'basic' ? field(t('Benutzer'), f.auser) : h('div', {})),
          au !== 'none' ? h('div', { class: 'ipam-two' }, field(au === 'basic' ? t('Kennwort') : t('Schlüssel / Token'), f.asecret, t('verschlüsselt gespeichert, nie im Browser angezeigt')), au === 'header' ? field(t('Vor den Schlüssel setzen'), f.aprefix) : h('div', {})) : null,
          h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Weitere Einstellungen')),
            h('div', { class: 'ipam-three dns-three' }, field(t('Methode'), f.amethod), field(t('Format'), f.aformat), field(t('Zeitlimit (s)'), f.atimeout)),
            h('div', { class: 'ipam-two' }, field(t('Erwarteter Status'), f.astatus), chk(f.averify, t('Zertifikat prüfen'), t('aus für Geräte mit selbst signiertem Zertifikat (Proxmox, OPNsense)'))),
            field(t('Kopfzeilen'), f.aheaders, t('eine je Zeile: Name: Wert – Schlüssel bitte oben eintragen, Kopfzeilen werden nicht verschlüsselt')),
            f.amethod.value !== 'GET' ? field(t('Inhalt der Anfrage'), f.abody) : null),
          h('div', { class: 'section-title' }, t('Antwort ansehen')), apiPanel,
          h('div', { class: 'section-title' }, t('Werte')), apiVals.el,
          helpBox(h('p', {}, t('Pfade: Punkt für Unterobjekte (data.cpu), [0] für einen Eintrag, [*] für alle, [?status=online] bzw. [?status!=online] zum Filtern. XML wie JSON: Attribute mit @, Text mit #text. „Zusammenfassen“ macht aus mehreren Treffern einen Wert.')))] : null,
        null);
      put(thBox,
        h('div', { class: 'ipam-two' }, field(t('Grenzwert-Profil'), thProf, t('unter „Grenzwert-Profile“ anlegen und für viele Tests verwenden')), k === 'api' ? h('div', {}) : field(t('Richtung'), dir)),
        profHint,
        k === 'api' ? null : field(t('Linien im Diagramm'), thLinesSel, k === 'snmp' ? t('gestrichelt im Durchsatz je Richtung: Prozent der eingetragenen Bandbreite (sonst der Port-Geschwindigkeit). Automatisch nur mit eingetragener Bandbreite.') : t('gestrichelt im Verlauf; ausdrücklich gewählte Linien stehen immer im Bild, auch wenn sie weit über den Werten liegen')),
        k === 'api' ? null : k === 'speed' ? h('div', { class: 'ipam-two' }, field(t('Warnung unter (Mbit/s Download)'), warn), field(t('Fehler unter (Mbit/s Download)'), crit))
          : k === 'snmp' ? h('div', { class: 'ipam-two' }, field(t('Warnung ab Auslastung (%)'), warn), field(t('Fehler ab Auslastung (%)'), crit))
            : h('div', { class: 'ipam-two' }, field(t('Warnung ab (ms)'), warn), field(t('Fehler ab (ms)'), crit)),
        k === 'ping' || k === 'smoke' || k === 'p2p' || k === 'tcp' ? h('div', { class: 'ipam-two' }, field(k === 'tcp' ? t('Fehlgeschlagene Verbindungen: Warnung ab (%)') : t('Verlust: Warnung ab (%)'), lossW), field(k === 'tcp' ? t('Fehlgeschlagene Verbindungen: Fehler ab (%)') : t('Verlust: Fehler ab (%)'), lossC)) : null,
        k === 'api' ? h('div', { class: 'muted small' }, t('Warnung und Fehler legst du bei API-Tests je Wert fest (oben); hier gelten Alarm- und Entwarn-Dauer.')) : null,
        h('div', { class: 'ipam-two' }, field(t('Alarm nach (Minuten)'), breach, t('so lange muss der Grenzwert durchgehend verletzt sein, bevor ein Alarm entsteht – 0 = sofort')),
          field(t('Entwarnung nach (Minuten)'), clear, t('so lange muss alles wieder in Ordnung sein, bevor der Alarm endet – 0 = sofort'))),
        null);
      blTitle.textContent = k === 'api' || k === 'snmp' ? t('Aufbewahrung') : t('Baseline und Aufbewahrung');
      put(blBox,
        k === 'api' || k === 'snmp' ? null : blf.el,
        chk(hourlyOnly, t('Nur Stundenwerte aufbewahren'), t('spart Platz: Einzelwerte nur 2 Stunden, danach Stundenwerte (Min, Ø, Max) für Kennzahlen und Prognose – bis 400 Tage')));
      paintProf();
    };
    kind.addEventListener('change', paintKind);
    f.sver.addEventListener('change', paintKind);
    f.via.addEventListener('change', paintKind);
    f.amethod.addEventListener('change', paintKind);
    f.snoif.addEventListener('change', paintKind);
    for (const el of [f.ltls, f.mtls, f.tproto, f.sauth]) el.addEventListener('change', paintKind);
    paintKind();
    // Zuweisung
    const tp = targetPicker(src?.target || preset || {}, tenant);
    // Testpakete, in denen der Test steckt (neuer Test im Paket: dieses vorgewählt; Kopie: keine)
    const pkgPick = pickList((data.packages || []).map(q => [q.id, q.name, q.tenant_id]), x ? x.packages || [] : src?.package_id ? [src.package_id] : []);
    tenant.addEventListener('change', () => pkgPick.setTenant(tenant.value || null));
    pkgPick.setTenant(tenant.value || null);
    // Bereiche mit Sprungleiste oben: Allgemein · Messung · Grenzwerte · Baseline/Aufbewahrung · Läuft auf
    const org = x?.origin || (tpl?.group ? { type: 'tpl', name: tpl.name } : src?.copy_from ? { type: 'copy', name: tests().find(q => q.id === src.copy_from)?.name } : null);
    // Herkunft: nur ein Hinweis, woher der Test stammt (Vorlage oder Kopie) – bei bestehenden Tests entfernbar
    let dropOrigin = false;
    const originBox = h('div', {});
    const paintOrigin = () => put(originBox, org?.name && !dropOrigin ? h('div', { class: 'small probe-tsec-origin' },
      h('span', { class: 'muted' }, t('Herkunft: ')), org.type === 'tpl' ? t('Vorlage „{0}“', org.name) : t('Kopie von „{0}“', org.name),
      isNew ? null : h('button', { class: 'link-btn small', title: t('nur der Hinweis wird entfernt – am Test ändert sich nichts'), onclick: () => { dropOrigin = true; paintOrigin(); } }, ` · ${t('entfernen')}`))
      : dropOrigin ? h('div', { class: 'small muted' }, t('Herkunft wird beim Speichern entfernt.'), ' ', h('button', { class: 'link-btn small', onclick: () => { dropOrigin = false; paintOrigin(); } }, t('rückgängig'))) : null);
    paintOrigin();
    const secs = [];
    const sec = (id, ic, title, ...kids) => {
      const el = h('section', { class: 'probe-tsec', 'data-sec': id }, h('div', { class: 'probe-tsec-head' }, icon(ic, '', 'sm'), typeof title === 'string' ? h('span', {}, title) : title), h('div', { class: 'probe-tsec-body' }, ...kids));
      secs.push([id, ic, el]);
      return el;
    };
    const kindTitle = h('span', {});
    const paintKindTitle = () => { kindTitle.textContent = t('Messung – {0}', KIND()[kind.value]); };
    kind.addEventListener('change', paintKindTitle);
    paintKindTitle();
    const sections = [
      sec('general', 'mdi-card-text-outline', t('Allgemein'),
        h('div', { class: 'probe-tgrid' }, h('div', { class: 'span2' }, field(t('Art'), kind)), h('div', { class: 'span2' }, field(t('Name'), name)),
          field(t('Mandant'), tenant), field(t('Abstand (Sekunden)'), interval), h('div', { class: 'span2 probe-tsec-check' }, chk(enabled, t('Eingeschaltet'), t('ausgeschaltet bleibt der Test mit allen Messwerten erhalten, die Probes messen ihn aber nicht')), chk(alarmsOn, t('Alarmiert'), t('aus: misst und zeichnet auf (Verlauf, Alarmliste stumm), macht das Gerät aber nicht gelb oder rot – z. B. für Geräte, die sich nur zeitweise melden')))),
        h('div', { class: 'muted small' }, t('Ping/DNS/HTTP/API/NTP/Port-Check/Probe zu Probe ab 15 s (ab Agent 1.5.9, ältere Agents messen höchstens alle 30 s), LDAP/RADIUS ab 30 s, SNMP/DHCP/SMTP/SSH ab 60 s, Traceroute ab 300 s, Speedtest ab 600 s (10 min)')),
        h('div', { class: 'ipam-two' }, field(t('Beschreibung'), desc), field(t('Sicht'), reachSel, t('für die Gliederung „Internet / intern“ bei den Probes'))),
        field(t('Gehört zu Gerät'), devSel, t('Geräte-Test: zählt zum Gesundheitszustand des Geräts (Monitoring › Geräte). Ohne Gerät ist es ein Dienst-Test. Nur Geräte desselben Mandanten.')), devSug,
        originBox),
      sec('measure', KIND_ICON[kind.value] || 'mdi-tune', kindTitle, kindBox),
      sec('thresholds', 'mdi-alert-outline', t('Grenzwerte und Alarm'), thBox),
      sec('baseline', 'mdi-chart-bell-curve', blTitle, blBox),
      sec('runs', 'mdi-access-point-network', t('Läuft auf'),
        tp.el,
        (data.packages || []).length ? h('div', { class: 'probe-target-grid' }, field(t('Testpakete'), pkgPick.el, t('läuft zusätzlich überall, wohin diese Pakete zugewiesen sind'))) : null)];
    const SEC_LABEL = { general: t('Allgemein'), measure: t('Messung'), thresholds: t('Grenzwerte'), baseline: t('Baseline'), runs: t('Läuft auf') };
    const nav = h('div', { class: 'probe-tsec-nav' }, secs.map(([id, ic, el]) => h('button', { type: 'button', class: 'chip', onclick: () => {
      const bodyEl = el.closest('.modal-body');
      if (bodyEl) bodyEl.scrollTo({ top: el.offsetTop - nav.offsetHeight - 8, behavior: 'smooth' });
    } }, icon(ic, '', 'xs'), ` ${SEC_LABEL[id]}`)));
    const body = h('div', { class: 'dns-form probe-tdlg' }, nav, ...sections);
    tenant.addEventListener('change', () => fillDevs(null));
    body.addEventListener('input', suggestDev);
    setTimeout(() => fillDevs(wantDev), 0);
    const collect = () => {
      const k = kind.value;
      const params = k === 'ping' || k === 'smoke' ? { target: f.target.value, count: f.count.value, interval: f.pint.value, size: f.size.value, family: f.family.value }
        : k === 'dns' ? { name: f.dname.value, server: f.server.value, type: f.dtype.value, uncached: f.uncached.checked, tcp: f.tcp.checked, expect: f.expect.value, layers: f.layers.checked }
          : k === 'http' ? { url: f.url.value, expect_status: f.status.value, contains: f.contains.value, follow: f.follow.checked, verify_tls: f.verify.checked, layers: f.layers.checked }
            : k === 'ssh' ? { host: f.nhost.value, port: f.nport.value, user: f.ruser.value, auth: f.sauth.value, secret: f.sauth.value === 'key' ? f.skey.value : f.rsecret.value, prompt: f.sprompt.value, command: f.scmd.value, expect: f.sexp.value, hostkey_reset: f.sreset.checked, layers: f.layers.checked }
            : k === 'tcp' ? { host: f.nhost.value, port: f.nport.value, count: f.tcnt.value, proto: f.tproto.value, payload: f.tpay.value, expect_reply: f.treply.checked }
            : k === 'ntp' ? { server: f.nhost.value, port: f.nport.value, max_offset: f.noff.value, layers: f.layers.checked }
            : k === 'dhcp' ? { interface: f.diface.value, expect_server: f.dexp.value, random_mac: f.drand.checked }
            : k === 'ldap' ? { host: f.nhost.value, port: f.nport.value, tls: f.ltls.value, bind_dn: f.ldn.value, secret: f.rsecret.value, base: f.lbase.value, scope: f.lscope.value, filter: f.lfilter.value, min_entries: f.lmin.value, verify_tls: f.sverify.checked, layers: f.layers.checked }
            : k === 'radius' ? { server: f.nhost.value, port: f.nport.value, secret: f.rsecret.value, user: f.ruser.value, password: f.rpass.value, expect: f.rexp.value, layers: f.layers.checked }
            : k === 'smtp' ? { host: f.nhost.value, port: f.nport.value, tls: f.mtls.value, user: f.ruser.value, secret: f.rsecret.value, verify_tls: f.sverify.checked, layers: f.layers.checked }
            : k === 'snmp' ? snmpParams()
              : k === 'api' ? apiParams()
              : k === 'p2p' ? { peer_id: f.peer.value, via: f.via.value, address: f.paddr.value, port: f.pport.value, count: f.pcount.value, interval: f.ppint.value }
                : k === 'speed' ? { down_mb: f.dmb.value, up_mb: f.umb.value, down_url: f.durl.value, up_url: f.uurl.value }
                  : { target: f.target.value, max_hops: f.hops.value, count: f.tcount.value };
      return {
        kind: k, name: name.value, tenant_id: tenant.value || null, copy_from: isNew && src?.copy_from && src.kind === k ? src.copy_from : undefined, interval: Number(interval.value), params, enabled: enabled.checked, alarms: alarmsOn.checked, description: desc.value, reach: reachSel.value,
        device_id: devSel.value ? Number(devSel.value) : null,
        target: tp.get(), packages: (data.packages || []).length ? [...pkgPick.set] : undefined,
        thresholds: { warn: warn.value, crit: crit.value, loss_warn: lossW.value, loss_crit: lossC.value, profile_id: thProf.value || null, dir: dir.value || undefined, lines: thLinesSel.value || undefined,
          breach_s: breach.value === '' ? undefined : Math.round(Number(breach.value) * 60), clear_s: clear.value === '' ? undefined : Math.round(Number(clear.value) * 60), bl: k === 'api' || k === 'snmp' ? undefined : blf.get() },
        store: hourlyOnly.checked ? 'hourly' : 'all',
        origin: isNew && tpl?.group ? { type: 'tpl', name: tpl.name } : !isNew && dropOrigin ? null : undefined
      };
    };
    // aus „Aus Vorlage …“ gekommen: zurück zur Auswahl
    const extra = isNew ? (tpl?.group ? [h('button', { class: 'btn', onclick: async () => {
      if (m.isDirty?.() && !(await confirmDialog({ title: t('Änderungen verwerfen?'), message: t('Die Eingaben in diesem Fenster sind noch nicht gespeichert.'), confirmText: t('Verwerfen'), cancelText: t('Weiter bearbeiten') }))) return;
      m.close(); templatePicker();
    } }, `← ${t('Zurück zu den Vorlagen')}`)] : []) : [h('button', { class: 'btn', onclick: () => { m.close(); testDialog(null, null, { ...x, id: undefined, name: t('{0} (Kopie)', x.name), copy_from: x.id }); } }, t('Kopieren …')), h('button', { class: 'btn danger', onclick: async () => {
      await deleteTestsDialog([x], () => m.close());
    } }, t('Löschen …'))];
    const m = modal(isNew ? (src?.copy_from ? t('Test kopieren') : tpl ? t('Test aus Vorlage') : t('Test anlegen')) : t('Test bearbeiten'), body, t('Speichern'), mm => run(() => api(isNew ? 'POST' : 'PUT', isNew ? `${API}/probe-tests` : `${API}/probe-tests/${x.id}`, collect()), t('Gespeichert – die Probes übernehmen ihn mit der nächsten Meldung'), async () => { mm.close(); await refresh(); }), { wide: 'xl', extra });
  }

  // ---------- Eigene Diagramme: mehrere Messreihen, zwei Achsen, Summen ----------
  const unitFmt = u => (u === 'bit/s' ? bpsText : u === 'ms' ? msText : u === '%' ? pctText : u === 'Mbit/s' ? mbpsText : v => valText(v, u));
  function multiChart(cd) {
    const series = cd.series.filter(x => !x.error);
    const errs = cd.series.filter(x => x.error);
    const units = [...new Set(series.map(x => x.unit))];
    const left = units[0];
    const right = units[1];
    const box = h('div', { class: 'dhcp-days-box probe-chart tall' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const mSc = `m:${cd.name || ''}:${series.map(x => x.label).join('|')}`;
    const legend = h('div', { class: 'dns-types-leg small probe-legend' }, series.map((x, i) => legItem({ sc: mSc, k: i, wrap: () => wrap, redraw: () => draw(), canHide: () => series.filter((z, j) => !isHid(mSc, j)).length > 1, title: x.members ? x.members.join(' + ') : '', sw: h('span', { class: `sw probe-sw c${i % 8}${x.sum ? ' sum' : ''}` }), label: [x.label, units.length > 1 ? h('span', { class: 'muted' }, ` (${x.unit === left ? t('links') : x.unit === right ? t('rechts') : x.unit})`) : null] })));
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, legend, box, tip,
      units.length > 2 ? h('div', { class: 'muted small' }, t('Mehr als zwei Einheiten – weitere Reihen teilen sich die linke Achse.')) : null,
      ...errs.map(x => h('div', { class: 'kv-error small' }, `${x.label}: ${x.error}`)),
      series.some(x => x.limited) ? h('div', { class: 'muted small' }, t('Interface- und Einzelwerte gibt es nur für die Aufbewahrung der Einzelwerte.')) : null);
    if (!series.length) { put(box, h('div', { class: 'muted' }, t('Noch keine Werte.'))); return wrap; }
    const H = (220) + TOP_LBL;
    box.style.height = `${H}px`; // Rahmen so hoch wie die Grafik (mit Tagesbeschriftung oben)
    const pad = { l: 70, r: right ? 70 : 14, t: 10 + TOP_LBL, b: 26 };
    const [t0, t1] = spanOf(cd);
    const draw = () => {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const xs = tt => pad.l + ((tt - t0) / (t1 - t0)) * iw;
      const topOf = u => Math.max(1e-6, ...series.filter((x, j) => !isHid(mSc, j) && (u === right ? x.unit === right : x.unit !== right)).flatMap(x => x.points.map(q => q.v))) * 1.15;
      const topL = topOf(left);
      const topR = right ? topOf(right) : 1;
      const yOf = top => v => pad.t + ih - (Math.min(top, Math.max(0, v)) / top) * ih;
      const yl = yOf(topL); const yr = yOf(topR);
      const kids = [S('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' })];
      const fl = unitFmt(left); const fr = unitFmt(right);
      for (let i = 0; i <= 4; i++) {
        const v = (topL / 4) * i;
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: yl(v), y2: yl(v), class: 'grid' }), S('text', { x: pad.l - 6, y: yl(v) + 4, class: 'lbl', 'text-anchor': 'end' }, fl(v)));
        if (right) kids.push(S('text', { x: W - pad.r + 6, y: yr((topR / 4) * i) + 4, class: 'lbl', 'text-anchor': 'start' }, fr((topR / 4) * i)));
      }
      { const tks = timeTicks(t0, t1, iw, pad.l); timeGrid(kids, tks, pad.t, pad.t + ih, true, typeof s === 'object' ? s : null); for (const tk of tks) kids.push(S('text', { x: tk.x, y: H - 8, class: `lbl${tk.day ? '' : ' hr'}`, 'text-anchor': 'middle' }, tk.label)); }
      const gap = cd.bucketMs * 2.5;
      series.forEach((x, i) => {
        if (isHid(mSc, i)) return;
        const y = x.unit === right ? yr : yl;
        let d = ''; let prev = null; let seg = [];
        for (const q of x.points) {
          const tt = Date.parse(q.t) + cd.bucketMs / 2;
          if (prev !== null && tt - prev > gap) { d += linePath(seg); seg = []; }
          seg.push({ x: xs(tt), y: y(q.v) });
          prev = tt;
        }
        d += linePath(seg);
        if (d) kids.push(S('path', { d, class: `probe-mline c${i % 8}${x.sum ? ' sum' : ''}`, 'data-ser': i }));
        if (sparse(x.points, iw, t0, t1)) for (const q of x.points) kids.push(S('circle', { cx: xs(ptAt(q, cd.bucketMs)), cy: y(q.v), r: 2.2, class: `probe-mpt c${i % 8}` }));
      });
      const svg = S('svg', { class: 'dhcp-days-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      box.replaceChildren(svg);
      attachCursor({ box, tip, svg, W, H, pad, iw, t0, t1, describe: tt => {
        // je Reihe die nächste Messung; die Linie rastet auf der insgesamt nächsten ein
        const hits = series.map((x, i) => ({ x, i, q: nearest(x.points, tt, cd.bucketMs) })).filter(r => !isHid(mSc, r.i));
        const best = hits.filter(r => r.q).sort((a, b) => Math.abs(ptAt(a.q, cd.bucketMs) - tt) - Math.abs(ptAt(b.q, cd.bucketMs) - tt))[0];
        const at = best ? ptAt(best.q, cd.bucketMs) : undefined;
        return { at, span: best ? qSpan(best.q, cd.bucketMs) : null, title: best ? ptTitle(best.q, cd.bucketMs) : tipTime(tt),
          marks: hits.filter(r => r.q && ptAt(r.q, cd.bucketMs) === at).map(r => ({ y: (r.x.unit === right ? yr : yl)(r.q.v), cls: `c${r.i % 8}` })),
          rows: hits.map(({ x, i, q }) => ({ sw: `c${i % 8}`, shape: 'line', label: x.label, value: q ? unitFmt(x.unit)(q.v) : '–', v: q ? q.v : -Infinity, strong: !!x.sum })).sort((a, b) => b.v - a.v) };
      } });
    };
    requestAnimationFrame(draw);
    new ResizeObserver(() => { if (box.isConnected) draw(); }).observe(box);
    return wrap;
  }
  // ---------- Dashboards ----------
  // Ein Dashboard wird einmal angelegt; den Bereich (global, Standortgruppe, Standort) wählt man beim Ansehen.
  // Kacheln: Test auf allen Probes im Bereich (je Probe, Summe, Ø), festes Diagramm, Kennzahl, Zustand der Tests.
  const BOARD_KEY = 'leitstand.ipam.probes.board';
  const BOARD_SCOPE_KEY = 'leitstand.ipam.probes.boardScope';
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* egal */ } };
  // ---------- Spaltenbreiten der Probe-Tabellen (wie im IPAM) ----------
  // Automatisch: jede Spalte einmal so breit gemessen wie ihr Inhalt (höchstens COL_MAX) und dann festgehalten – für alle
  // Probes und Tests gleich, damit nichts springt, wenn sich Werte ändern oder ein Diagramm neu gezeichnet wird.
  // Übriger Platz an die Spalte „flex“. Manuell: am rechten Rand des Spaltenkopfs ziehen (gemerkt), Doppelklick = neu messen.
  const COLW_KEY = 'leitstand.ipam.probes.colw';
  const COLW_AUTO_KEY = 'leitstand.ipam.probes.colw.auto';
  const COL_MAX = 460;
  const colKeys = table => [...(table.querySelector('colgroup')?.children || [])].map((c, i) => `${i}:${[...c.classList].join('.')}`);
  // Spaltenanfang jedes Kopf-Felds (rowspan/colspan berücksichtigt)
  function headCols(table) {
    const occ = []; const out = [];
    [...(table.tHead?.rows || [])].forEach((row, r) => {
      let ci = 0;
      for (const cell of row.cells) {
        while (occ[r]?.[ci]) ci++;
        for (let dr = 0; dr < cell.rowSpan; dr++) for (let dc = 0; dc < cell.colSpan; dc++) { (occ[r + dr] = occ[r + dr] || [])[ci + dc] = true; }
        out.push({ cell, ci, span: cell.colSpan });
        ci += cell.colSpan;
      }
    });
    return out;
  }
  function fitCols(root, key, flexCls) {
    const tables = [...(root || document).querySelectorAll(`table[data-cols="${key}"]`)].filter(tb => tb.isConnected && tb.offsetParent !== null);
    if (!tables.length) return;
    const keys = colKeys(tables[0]);
    const manual = lsGet(COLW_KEY, {})[key] || {};
    const autoAll = lsGet(COLW_AUTO_KEY, {});
    const auto = autoAll[key] || {};
    // nur Spalten ohne gemerkte Breite messen (erstes Mal oder nach Doppelklick): über alle Zeilen aller Tabellen dieser Art
    const todo = keys.map((k, i) => i).filter(i => !manual[keys[i]] && !auto[keys[i]]);
    if (todo.length) {
      const nat = keys.map(() => 0);
      let rows = 0;
      for (const tb of tables) {
        const cols = [...tb.querySelector('colgroup').children];
        cols.forEach(c => { c.style.width = ''; });
        tb.style.tableLayout = 'auto'; tb.style.width = 'max-content'; tb.style.minWidth = '0';
        for (const row of [...tb.tBodies[0]?.rows || []].filter(r => r.cells.length === keys.length)) { rows++; for (const i of todo) nat[i] = Math.max(nat[i], row.cells[i].offsetWidth); }
        for (const { cell, ci, span } of headCols(tb)) if (span === 1 && !cell.parentElement.classList.contains('col-filter-row')) nat[ci] = Math.max(nat[ci], cell.offsetWidth);
      }
      for (const i of todo) auto[keys[i]] = Math.max(36, Math.min(COL_MAX, Math.ceil(nat[i])));
      // ohne Zeilen (leere Tabelle) nicht festhalten – sonst wären die Spalten später zu schmal
      if (rows) { autoAll[key] = auto; lsSet(COLW_AUTO_KEY, autoAll); }
    }
    // Mindestbreite je Spalte (ohne Handeinstellung): Status braucht Platz für Zustand, Alarm-Hinweis und Quittieren
    const MIN_W = { 'c-st': 240 };
    const w = keys.map(k => manual[k] || Math.max(auto[k] || 80, MIN_W[k.split(':')[1]] || 0));
    // übriger Platz an die Flex-Spalte (wenn sie nicht manuell gesetzt ist), sonst an die letzte Spalte
    const wrap = tables[0].closest('.ipam-table-wrap');
    const room = (wrap?.clientWidth || 0) - 2;
    let sum = w.reduce((a, b) => a + b, 0);
    // zu wenig Platz: breite, nicht manuell gesetzte Spalten (Text) anteilig schmaler, höchstens bis 90 px – erst dann seitlich scrollen
    if (room > 0 && sum > room) {
      const minOf = i => Math.max(90, MIN_W[keys[i].split(':')[1]] || 0);
      const idx = keys.map((k, i) => i).filter(i => !manual[keys[i]] && w[i] > minOf(i));
      const slack = idx.reduce((a, i) => a + (w[i] - minOf(i)), 0);
      const cut = Math.min(slack, sum - room);
      if (slack > 0) for (const i of idx) w[i] = Math.floor(w[i] - (w[i] - minOf(i)) * cut / slack);
      sum = w.reduce((a, b) => a + b, 0);
    }
    if (room > sum) {
      let fi = keys.findIndex(k => flexCls && k.split(':')[1].split('.').includes(flexCls) && !manual[k]);
      if (fi < 0) fi = keys.length - 1;
      w[fi] += room - sum;
    }
    const total = w.reduce((a, b) => a + b, 0);
    for (const tb of tables) {
      [...tb.querySelector('colgroup').children].forEach((c, i) => { c.style.width = `${w[i]}px`; });
      tb.style.tableLayout = 'fixed'; tb.style.width = `${total}px`;
      for (const { cell, ci, span } of headCols(tb)) {
        if (span !== 1 || cell.querySelector(':scope > .col-rs')) continue;
        cell.classList.toggle('manual-w', !!manual[keys[ci]]);
        cell.append(h('span', { class: 'col-rs', title: t('Ziehen: Breite ändern · Doppelklick: Breite neu am Inhalt messen'), onclick: e => e.stopPropagation(),
          ondblclick: e => { e.stopPropagation(); for (const lk of [COLW_KEY, COLW_AUTO_KEY]) { const all = lsGet(lk, {}); if (all[key]) delete all[key][keys[ci]]; lsSet(lk, all); } fitCols(root, key, flexCls); },
          onpointerdown: e => {
            if (e.button !== 0) return;
            e.preventDefault(); e.stopPropagation();
            const ratio = (cell.getBoundingClientRect().width / (cell.offsetWidth || 1)) || 1;
            const startX = e.clientX; const start = w[ci];
            document.body.classList.add('col-resizing');
            let nw = start;
            const apply = () => { const tot = total - start + nw; for (const t2 of tables) { t2.querySelector('colgroup').children[ci].style.width = `${nw}px`; t2.style.width = `${tot}px`; } };
            const move = ev => { nw = Math.max(36, Math.round(start + (ev.clientX - startX) / ratio)); apply(); };
            const up = () => {
              window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
              document.body.classList.remove('col-resizing');
              const all = lsGet(COLW_KEY, {}); all[key] = { ...(all[key] || {}), [keys[ci]]: nw }; lsSet(COLW_KEY, all);
              fitCols(root, key, flexCls);
            };
            window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
          } }));
      }
    }
  }
  // nach dem Zeichnen und bei Größenänderung anpassen
  const fitLater = (root, key, flexCls) => {
    requestAnimationFrame(() => fitCols(root, key, flexCls));
    if (!root) return;
    root._fitRo = root._fitRo || {};
    if (!root._fitRo[key]) { root._fitRo[key] = new ResizeObserver(() => { if (!document.body.classList.contains('col-resizing')) requestAnimationFrame(() => fitCols(root, key, flexCls)); }); root._fitRo[key].observe(root); }
  };
  const TILE_TYPE = () => ({ series: t('Diagramm aus Test'), chart: t('festes Diagramm'), kpi: t('Kennzahl'), status: t('Zustand der Tests') });
  const COMBINE_SERIES = () => [['each', t('je Probe eine Linie')], ['sum', t('Summe über die Probes')], ['avg', t('Durchschnitt über die Probes')]];
  const COMBINE_KPI = () => [['avg', t('Durchschnitt über die Probes')], ['sum', t('Summe über die Probes')], ['min', t('kleinster Wert einer Probe')], ['max', t('größter Wert einer Probe')]];
  const STAT_KPI = () => [['last', t('letzter Wert')], ['avg', t('Durchschnitt im Zeitraum')], ['min', t('Minimum im Zeitraum')], ['max', t('Maximum im Zeitraum')]];
  const WIDTHS = () => [['1', t('¼ Breite')], ['2', t('½ Breite')], ['3', t('¾ Breite')], ['4', t('ganze Breite')]];
  // Bereiche für ein Dashboard: global, Standortgruppen und Standorte mit Probes – nur des Mandanten (und globale)
  function boardScopes(b) {
    const fits = tid => !b.tenant_id || !tid || Number(tid) === Number(b.tenant_id);
    const locs = [...new Set(data.probes.filter(p => p.location_id && fits(p.tenant_id)).map(p => p.location_id))].map(id => [`loc:${id}`, locName(id)]).sort((a, c) => a[1].localeCompare(c[1]));
    const grps = data.groups.filter(g => fits(g.tenant_id)).map(g => [`grp:${g.id}`, g.name]);
    return { all: ['', t('Global – alle Probes')], grps, locs };
  }
  const scopeKey = sc => (sc && sc.kind && sc.kind !== 'all' ? `${sc.kind}:${sc.id}` : '');
  const tileTitle = x => {
    if (x.title) return x.title;
    if (x.type === 'status') return t('Zustand der Tests');
    if (x.type === 'chart') return (data.charts || []).find(c => c.id === x.chart_id)?.name || t('Diagramm');
    const ts = tests().find(q => q.id === x.test_id);
    const ml = (METRIC_OPTS(ts).find(([v]) => v === x.metric) || [])[1];
    const comb = x.type === 'series' && x.combine === 'sum' ? t('Summe') : x.type === 'series' && x.combine === 'avg' ? t('Durchschnitt') : '';
    return [ts?.name || '?', ml && x.metric !== 'avg' ? ml : '', comb].filter(Boolean).join(' · ');
  };
  function boardsView() {
    const list = (data.boards || []).filter(b => !b.tenant_id || visibleTenant(b.tenant_id));
    let selId = lsGet(BOARD_KEY, null);
    if (!list.some(b => b.id === selId)) selId = list[0]?.id ?? null;
    const b = list.find(q => q.id === selId) || null;
    const scopes = lsGet(BOARD_SCOPE_KEY, {});
    const head = h('div', { class: 'ipam-dhead' },
      h('div', { class: 'ipam-dtitle' }, icon('mdi-view-dashboard-variant-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Dashboards')), h('span', { class: 'dt-name' }, t('Diagramme und Kennzahlen je Standort oder global'))),
      h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn', onclick: () => boardDialog() }, t('Dashboard anlegen …'))));
    if (!b) return h('div', { class: 'ipam-detail' }, head,
      helpBox(h('p', {}, t('Ein Dashboard legst du einmal an und siehst es dann für jeden Standort, jede Standortgruppe oder global. Kacheln: ein Test auf allen Probes im Bereich (je Probe eine Linie, Summe oder Durchschnitt), ein festes Diagramm, eine Kennzahl oder der Zustand der Tests.'))),
      h('div', { class: 'ipam-empty muted' }, t('Noch kein Dashboard.'), ' ', h('button', { class: 'link-btn', onclick: () => boardDialog() }, t('Dashboard anlegen …'))));
    const sc = boardScopes(b);
    const cur = scopes[b.id] ?? scopeKey(b.scope);
    const scopeSel = h('select', { class: 'probe-board-scope', onchange: e => { scopes[b.id] = e.target.value; lsSet(BOARD_SCOPE_KEY, scopes); paint(); } },
      h('option', { value: '' }, sc.all[1]),
      sc.grps.length ? h('optgroup', { label: t('Standortgruppen') }, sc.grps.map(([v, l]) => h('option', { value: v }, l))) : null,
      sc.locs.length ? h('optgroup', { label: t('Standorte') }, sc.locs.map(([v, l]) => h('option', { value: v }, l))) : null);
    scopeSel.value = cur;
    if (scopeSel.value !== cur) scopeSel.value = '';
    const boardSel = list.length > 1 ? h('select', { class: 'probe-board-sel', onchange: e => { lsSet(BOARD_KEY, Number(e.target.value)); paint(); } }, list.map(q => h('option', { value: String(q.id), selected: q.id === b.id }, q.name))) : h('strong', { class: 'probe-board-name' }, b.name);
    const grid = h('div', { class: 'probe-board-grid' });
    const tilesEls = (b.tiles || []).map((x, i) => {
      const body = h('div', { class: 'probe-tile-body' }, h('div', { class: 'muted small' }, t('Lade …')));
      const el = h('div', { class: `probe-tile w${x.width || 2} ${x.type}` }, h('div', { class: 'probe-tile-head' }, icon(x.type === 'kpi' ? 'mdi-numeric' : x.type === 'status' ? 'mdi-list-status' : 'mdi-chart-line', '', 'sm'), h('span', {}, tileTitle(x))), body);
      return { el, body, x, i };
    });
    put(grid, tilesEls.length ? tilesEls.map(q => q.el) : h('div', { class: 'ipam-empty muted' }, t('Noch keine Kachel.'), ' ', h('button', { class: 'link-btn', onclick: () => boardDialog(b) }, t('Kacheln hinzufügen …'))));
    if (tilesEls.length) {
      loadInto(grid, `${API}/probe-boards/${b.id}/data?${rq()}&scope=${encodeURIComponent(scopeSel.value)}`, d => {
        for (const q of tilesEls) put(q.body, renderTile(q.x, d.tiles.find(r => r.i === q.i) || {}, d));
        put(grid, tilesEls.map(q => q.el));
      }, err => put(grid, h('div', { class: 'kv-error' }, err.message)));
    }
    return h('div', { class: 'ipam-detail' }, head,
      h('div', { class: 'probe-board-bar' }, boardSel, h('span', { class: 'muted small' }, t('Bereich')), scopeSel, h('span', { class: 'tb-space' }), rangeSeg(),
        h('button', { class: 'btn small-btn', onclick: () => boardDialog(b) }, t('Bearbeiten …'))),
      b.description ? h('div', { class: 'muted small' }, b.description) : null,
      grid);
  }
  function renderTile(x, r, d) {
    if (r.error) return h('div', { class: 'kv-error small' }, r.error);
    if (r.empty) return h('div', { class: 'muted small probe-tile-empty' }, r.empty);
    if (r.smoke) return smokeChart(r.smoke, r.smoke.test || {});
    if (x.type === 'series' || x.type === 'chart') {
      if (!r.chart) return h('div', { class: 'muted small' }, '–');
      return h('div', {}, multiChart(r.chart),
        r.nodata?.length ? h('div', { class: 'muted small' }, t('Ohne Werte im Zeitraum: {0}', r.nodata.join(', '))) : null,
        r.truncated ? h('div', { class: 'muted small' }, t('Nur die ersten 24 Probes – Bereich enger wählen.')) : null);
    }
    if (x.type === 'kpi') {
      const f = unitFmt(r.unit);
      const stat = (STAT_KPI().find(([v]) => v === x.stat) || [])[1];
      const comb = (COMBINE_KPI().find(([v]) => v === x.combine) || [])[1];
      const per = (r.per || []).slice().sort((a, c) => c.v - a.v);
      return h('div', { class: 'probe-kpi-tile' },
        h('div', { class: `probe-kpi-big${r.level ? ` lv-${r.level}` : ''}` }, r.value === null || r.value === undefined ? '–' : f(r.value)),
        h('div', { class: 'muted small' }, [stat, r.probes > 1 ? comb : '', t('{0} von {1} Probes mit Werten', per.length, r.probes)].filter(Boolean).join(' · ')),
        per.length > 1 ? h('div', { class: 'probe-kpi-per small' }, per.slice(0, 5).map(q => h('div', {}, h('span', { class: 'muted' }, q.probe), h('span', { class: 'mono' }, f(q.v)))),
          per.length > 5 ? h('div', { class: 'muted' }, t('+{0} weitere', per.length - 5)) : null) : null);
    }
    if (x.type === 'status') {
      const lv = r.levels || {};
      const chip = (k, label) => h('span', { class: `probe-st-chip ${k}` }, h('strong', {}, String(lv[k] || 0)), ` ${label}`);
      return h('div', { class: 'probe-status-tile' },
        h('div', { class: 'probe-st-chips' }, chip('ok', 'OK'), chip('warn', t('Warnung')), chip('bad', t('Fehler')), chip('none', t('ohne Wert'))),
        (r.problems || []).length ? h('div', { class: 'probe-st-probs' }, r.problems.map(q => h('div', { class: `probe-st-prob ${q.level}`, title: q.error || '', onclick: () => { section = `p:${q.probe_id}`; openTests.load(); openTests.add(q.test_id); try { localStorage.setItem(SECTION_KEY, section); } catch { /* egal */ } paint(); } },
          h('span', { class: `dns-dot ${q.level === 'bad' ? 'err' : 'warn'}` }), h('span', {}, q.probe), h('span', { class: 'muted' }, '·'), h('span', {}, q.test), q.error ? h('span', { class: 'muted small probe-st-err' }, q.error) : null)))
          : h('div', { class: 'muted small' }, t('Keine Probleme im Bereich.')),
        h('div', { class: 'probe-st-probes small' }, (r.probes || []).map(p => h('span', { class: 'probe-st-probe' }, h('span', { class: `dns-dot ${p.online ? 'ok' : 'err'}` }), p.name))));
    }
    return h('div', {}, '–');
  }
  function boardDialog(b = null) {
    const isNew = !b?.id;
    const name = input(b?.name || '', { placeholder: t('z. B. Standort-Übersicht') });
    const tenant = selectEl(tenantOptions(), String(b?.tenant_id ?? (ctx.viewTenant?.() || '')));
    const desc = input(b?.description || '', { placeholder: t('optional') });
    const scopeSel = h('select', {});
    const paintScope = () => {
      const sc = boardScopes({ tenant_id: tenant.value ? Number(tenant.value) : null });
      const keep = scopeSel.value || scopeKey(b?.scope);
      scopeSel.replaceChildren(h('option', { value: '' }, sc.all[1]),
        sc.grps.length ? h('optgroup', { label: t('Standortgruppen') }, sc.grps.map(([v, l]) => h('option', { value: v }, l))) : null,
        sc.locs.length ? h('optgroup', { label: t('Standorte') }, sc.locs.map(([v, l]) => h('option', { value: v }, l))) : null);
      scopeSel.value = keep;
      if (scopeSel.value !== keep) scopeSel.value = '';
    };
    const tiles = [];
    const list = h('div', { class: 'pv-list probe-tile-list' });
    const testOpts = () => tests().filter(q => !tenant.value || !q.tenant_id || String(q.tenant_id) === tenant.value).map(q => [String(q.id), `${q.name} (${KIND()[q.kind]})`]);
    function addTile(x = { type: 'series', width: 2 }) {
      const r = { x };
      r.type = selectEl(Object.entries(TILE_TYPE()), x.type || 'series');
      r.width = selectEl(WIDTHS(), String(x.width || 2));
      r.title = input(x.title || '', { placeholder: t('leer = automatisch') });
      r.test = selectEl([['', t('Test wählen …')], ...testOpts()], String(x.test_id ?? ''));
      r.metric = selectEl([[x.metric || 'avg', '–']], x.metric || 'avg');
      r.iface = selectEl([['', '–']], '');
      r.value = selectEl([['', '–']], '');
      r.combineS = selectEl(COMBINE_SERIES(), x.type === 'series' ? x.combine || 'each' : 'each');
      r.combineK = selectEl(COMBINE_KPI(), x.type === 'kpi' ? x.combine || 'avg' : 'avg');
      r.stat = selectEl(STAT_KPI(), x.stat || 'last');
      r.chart = selectEl([['', t('Diagramm wählen …')], ...(data.charts || []).map(c => [String(c.id), c.name])], String(x.chart_id ?? ''));
      const spec = h('div', { class: 'probe-tile-spec' });
      // Interfaces und eigene Werte: aus der letzten Messung einer Probe, die den Test ausführt
      const fillDeps = async () => {
        const ts = tests().find(q => String(q.id) === r.test.value);
        const m = METRIC_OPTS(ts);
        const keep = m.some(([v]) => v === r.metric.value) ? r.metric.value : m[0]?.[0] || 'avg';
        r.metric.replaceChildren(...m.map(([v, l]) => h('option', { value: v }, l))); r.metric.value = keep;
        const needIf = ['in', 'out', 'inout', 'util'].includes(r.metric.value);
        if (ts && (needIf || r.metric.value === 'value')) {
          const pr = runsOn(ts)[0];
          const full = pr ? (await probeTests(pr.id).catch(() => [])).find(q => q.id === ts.id) : null;
          const ifs = full?.last?.data?.interfaces || [];
          r.iface.replaceChildren(...(ifs.length ? ifs.map(i => h('option', { value: String(i.idx) }, `${i.label ? `${i.label} · ${i.name}` : i.name}${i.alias && !i.label ? ` (${i.alias})` : ''}`)) : [h('option', { value: '' }, t('noch keine Interfaces'))]));
          if (x.iface !== undefined && ifs.some(i => String(i.idx) === String(x.iface))) r.iface.value = String(x.iface);
          const vals = full?.value_cfg || [];
          r.value.replaceChildren(...(vals.length ? vals.map((v, i) => h('option', { value: String(i) }, v.label)) : [h('option', { value: '' }, '–')]));
          if (x.value !== undefined) r.value.value = String(x.value);
        }
        paintSpec();
      };
      const paintSpec = () => {
        const k = r.type.value;
        const needIf = ['in', 'out', 'inout', 'util'].includes(r.metric.value);
        put(spec,
          k === 'series' || k === 'kpi' ? h('div', { class: 'probe-tile-fields' }, field(t('Test'), r.test), field(t('Wert'), r.metric), needIf ? field(t('Interface'), r.iface) : null, r.metric.value === 'value' ? field(t('Eigener Wert'), r.value) : null,
            k === 'series' ? field(t('Probes im Bereich'), r.combineS) : [field(t('Wert je Probe'), r.stat), field(t('Probes im Bereich'), r.combineK)]) : null,
          k === 'chart' ? h('div', { class: 'probe-tile-fields' }, field(t('Diagramm'), r.chart, t('zeigt immer seine eigenen Reihen – unabhängig vom Bereich'))) : null,
          k === 'status' ? h('div', { class: 'muted small' }, t('Zählt die Tests im Bereich nach Zustand und listet die Probleme – Klick führt zur Probe.')) : null);
      };
      r.type.addEventListener('change', () => { if (r.type.value === 'kpi' && r.width.value === '2' && !x.width) r.width.value = '1'; paintSpec(); });
      r.test.addEventListener('change', () => { x = {}; r.x = x; fillDeps(); });
      r.metric.addEventListener('change', fillDeps);
      const move = d => { const i = tiles.indexOf(r); const j = i + d; if (j < 0 || j >= tiles.length) return; tiles.splice(i, 1); tiles.splice(j, 0, r); list.replaceChildren(...tiles.map(q => q.el)); };
      r.el = h('div', { class: 'pv-row probe-tile-row' },
        h('div', { class: 'probe-tile-line' }, field(t('Kachel'), r.type), field(t('Breite'), r.width), h('div', { class: 'probe-tile-title' }, field(t('Überschrift'), r.title)),
          h('div', { class: 'probe-tile-btns' }, h('button', { class: 'icon-btn', title: t('nach oben'), onclick: () => move(-1) }, icon('mdi-arrow-up', '', 'sm')), h('button', { class: 'icon-btn', title: t('nach unten'), onclick: () => move(1) }, icon('mdi-arrow-down', '', 'sm')),
            h('button', { class: 'icon-btn', title: t('Entfernen'), onclick: () => { tiles.splice(tiles.indexOf(r), 1); r.el.remove(); } }, icon('mdi-close', '', 'sm')))),
        spec);
      r.get = () => {
        const k = r.type.value;
        const o = { type: k, width: Number(r.width.value), title: r.title.value };
        if (k === 'series' || k === 'kpi') Object.assign(o, { test_id: Number(r.test.value) || null, metric: r.metric.value, iface: r.iface.value, value: r.value.value === '' ? undefined : Number(r.value.value) }, k === 'series' ? { combine: r.combineS.value } : { combine: r.combineK.value, stat: r.stat.value });
        if (k === 'chart') o.chart_id = Number(r.chart.value) || null;
        return o;
      };
      tiles.push(r);
      list.append(r.el);
      fillDeps();
    }
    for (const x of b?.tiles || []) addTile(x);
    if (!tiles.length) { addTile({ type: 'status', width: 2 }); addTile({ type: 'series', width: 2 }); }
    tenant.addEventListener('change', () => { paintScope(); for (const r of tiles) { const v = r.test.value; r.test.replaceChildren(h('option', { value: '' }, t('Test wählen …')), ...testOpts().map(([id, l]) => h('option', { value: id }, l))); r.test.value = v; } });
    paintScope();
    const body = h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)),
      h('div', { class: 'ipam-two' }, field(t('Beschreibung'), desc), field(t('Bereich beim Öffnen'), scopeSel, t('beim Ansehen jederzeit umschaltbar – gemerkt je Dashboard'))),
      h('div', { class: 'section-title' }, t('Kacheln')), list,
      h('div', { class: 'dns-row' }, h('button', { class: 'btn small-btn', onclick: () => addTile({ type: 'series', width: 2 }) }, t('Kachel hinzufügen'))),
      helpBox(h('p', {}, t('„Diagramm aus Test“ zeigt einen Test auf allen Probes im gewählten Bereich – je Probe eine Linie, als Summe (z. B. Verkehr aller Leitungen) oder als Durchschnitt (z. B. Ping aller Standorte). So passt ein Dashboard für jeden Standort und für die ganze Firma. Ein festes Diagramm zeigt immer seine eigenen Reihen.'))));
    const extra = isNew ? [] : [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Dashboard löschen'), message: t('„{0}“ löschen? Tests und Diagramme bleiben.', b.name) }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-boards/${b.id}`), t('Gelöscht'), refresh);
    } }, t('Löschen …'))];
    const m = modal(isNew ? t('Dashboard anlegen') : t('Dashboard bearbeiten'), body, t('Speichern'), mm => run(
      () => api(isNew ? 'POST' : 'PUT', isNew ? `${API}/probe-boards` : `${API}/probe-boards/${b.id}`, { name: name.value, tenant_id: tenant.value || null, description: desc.value, scope: (() => { const mm2 = /^(loc|grp):(\d+)$/.exec(scopeSel.value); return mm2 ? { kind: mm2[1], id: Number(mm2[2]) } : { kind: 'all' }; })(), tiles: tiles.map(q => q.get()) }),
      t('Gespeichert'), async saved => { mm.close(); if (saved?.id) lsSet(BOARD_KEY, saved.id); await refresh(); if (section !== 'boards') setSection('boards'); }), { extra, wide: 'xl' });
  }
  function chartsView() {
    const list = (data.charts || []).filter(c => !c.tenant_id || visibleTenant(c.tenant_id));
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-chart-multiple', '', 'sm'), h('span', { class: 'dt-net' }, t('Diagramme')), h('span', { class: 'dt-name' }, t('mehrere Messreihen in einem Diagramm'))),
        h('div', { class: 'net-chips' }, rangeSeg(), h('button', { class: 'btn small-btn', onclick: () => chartDialog() }, t('Diagramm anlegen …')))),
      helpBox(h('p', {}, t('Beliebige Messreihen zusammen zeigen – z. B. Durchsatz der Leitung und Ping in einem Diagramm (zwei Achsen) oder die Interfaces zweier Geräte addiert („Summe“, z. B. beide ISP-Leitungen). Reihen mit gleichem Summen-Namen und gleicher Einheit werden zusammengezählt.'))),
      list.length ? list.map(c => {
        const holder = h('div', {}, h('div', { class: 'muted small' }, t('Lade …')));
        loadInto(holder, `${API}/probe-charts/${c.id}/data?${rq()}`, cd => put(holder, multiChart(cd)), err => put(holder, h('div', { class: 'kv-error' }, err.message)));
        return h('div', { class: 'probe-series probe-mchart' },
          h('div', { class: 'probe-series-head' }, h('span', { class: 'section-title' }, c.name), tenantChip(c.tenant_id), c.description ? h('span', { class: 'muted small' }, c.description) : null, h('span', { class: 'tb-space' }),
            h('button', { class: 'btn small-btn', onclick: () => chartDialog(c) }, t('Bearbeiten …'))), holder);
      }) : h('div', { class: 'ipam-empty muted' }, t('Noch kein Diagramm.'), ' ', h('button', { class: 'link-btn', onclick: () => chartDialog() }, t('Diagramm anlegen …'))));
  }
  // Werte je Testart für Diagramme, Dashboards und Kennzahlen
  const METRIC_OPTS = x => {
    if (!x) return [];
    if (x.kind === 'snmp') return [['in', t('Interface: eingehend')], ['out', t('Interface: ausgehend')], ['inout', t('Interface: ein + aus')], ['util', t('Interface: Auslastung')], ...((x.value_cfg || []).length ? [['value', t('eigener Wert')]] : [])];
    if (x.kind === 'api') return [['value', t('Wert')], ['avg', t('Antwortzeit')]];
    if (x.kind === 'ping' || x.kind === 'p2p') return [['avg', t('Laufzeit')], ['a1', t('Verlust')]];
    if (x.kind === 'smoke') return [['avg', t('Laufzeit (Median)')], ['a1', t('Verlust')]];
    if (x.kind === 'speed') return [['avg', t('Download')], ['a1', t('Upload')], ['a2', t('Latenz')]];
    if (x.kind === 'http') return [['avg', t('Gesamtzeit')], ['a1', t('erstes Byte')]];
    return [['avg', t('Hauptwert')]];
  };
  // Messreihen wählen: Probe → Test → (Interface und Richtung | Wert | Hauptwert/Verlust) → Summe, Bezeichnung
  const probeTestsCache = new Map();
  const probeTests = async id => { if (!probeTestsCache.has(id)) probeTestsCache.set(id, api('GET', `${API}/probes/${id}`).then(d => d.tests)); return probeTestsCache.get(id); };
  function chartDialog(c = null) {
    const isNew = !c?.id;
    const name = input(c?.name || '', { placeholder: t('z. B. Internet gesamt') });
    const tenant = selectEl(tenantOptions(), String(c?.tenant_id ?? (ctx.viewTenant?.() || '')));
    const desc = input(c?.description || '', { placeholder: t('optional') });
    const onlySums = h('input', { type: 'checkbox', checked: !!c?.only_sums });
    const rows = [];
    const list = h('div', { class: 'pv-list' });
    const preview = h('div', {});
    const metricOpts = METRIC_OPTS;
    function addRow(sv = {}) {
      const r = { sv };
      r.probe = selectEl([['', t('Probe wählen …')], ...data.probes.map(p => [String(p.id), p.name])], String(sv.probe_id ?? ''));
      r.test = selectEl([['', '–']], '');
      r.metric = selectEl([['avg', '–']], sv.metric || 'avg');
      r.iface = selectEl([['', '–']], '');
      r.value = selectEl([['', '–']], '');
      r.group = input(sv.group || '', { placeholder: t('z. B. ISP ein') });
      r.badge = h('span', { class: 'chip tiny probe-ch-no' });
      r.sumChip = h('span', {});
      r.label = input(sv.label || '', { placeholder: t('leer = automatisch') });
      let tests = [];
      const fillDeps = () => {
        const x = tests.find(q => String(q.id) === r.test.value);
        const m = metricOpts(x);
        const keep = m.some(([v]) => v === r.metric.value) ? r.metric.value : (sv.metric && m.some(([v]) => v === sv.metric) ? sv.metric : m[0]?.[0] || 'avg');
        r.metric.replaceChildren(...m.map(([v, l]) => h('option', { value: v }, l))); r.metric.value = keep;
        const ifs = x?.last?.data?.interfaces || [];
        r.iface.replaceChildren(...(ifs.length ? ifs.map(i => h('option', { value: String(i.idx) }, `${i.label ? `${i.label} · ${i.name}` : i.name}${i.alias && !i.label ? ` (${i.alias})` : ''}`)) : [h('option', { value: '' }, t('noch keine Interfaces'))]));
        if (sv.iface !== undefined && ifs.some(i => String(i.idx) === String(sv.iface))) r.iface.value = String(sv.iface);
        const vals = x?.value_cfg || [];
        r.value.replaceChildren(...(vals.length ? vals.map((v, i) => h('option', { value: String(i) }, v.label)) : [h('option', { value: '' }, '–')]));
        if (sv.value !== undefined) r.value.value = String(sv.value);
        r.iface.hidden = !['in', 'out', 'inout', 'util'].includes(r.metric.value);
        r.value.hidden = r.metric.value !== 'value';
      };
      const loadTests = async () => {
        tests = r.probe.value ? await probeTests(Number(r.probe.value)).catch(() => []) : [];
        r.test.replaceChildren(h('option', { value: '' }, t('Test wählen …')), ...tests.map(q => h('option', { value: String(q.id) }, `${q.name} (${KIND()[q.kind]})`)));
        if (sv.test_id && tests.some(q => q.id === sv.test_id)) r.test.value = String(sv.test_id);
        fillDeps();
      };
      r.probe.addEventListener('change', () => { sv = {}; r.sv = sv; loadTests().then(paintSums); });
      r.test.addEventListener('change', () => { fillDeps(); paintSums(); });
      r.metric.addEventListener('change', () => { fillDeps(); paintSums(); });
      for (const el of [r.iface, r.value]) el.addEventListener('change', paintSums);
      r.label.addEventListener('input', paintSums);
      r.get = () => ({ probe_id: Number(r.probe.value) || null, test_id: Number(r.test.value) || null, metric: r.metric.value, iface: r.iface.value, value: r.value.value === '' ? undefined : Number(r.value.value), group: r.group.value, label: r.label.value });
      const del = h('button', { class: 'icon-btn', title: t('Entfernen'), onclick: () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); paintSums(); } }, icon('mdi-close', '', 'sm'));
      r.el = h('div', { class: 'pv-row' }, h('div', { class: 'probe-ch-line' }, r.badge, r.probe, r.test, r.metric, r.iface, r.value, del),
        h('div', { class: 'probe-ch-sub' }, field(t('Bezeichnung'), r.label), r.sumChip));
      rows.push(r);
      list.append(r.el);
      loadTests().then(paintSums);
      paintSums();
    }
    // Name einer Reihe für die Summen: eigene Bezeichnung oder Probe · Test · Wert
    const selText = sel => (sel.hidden || !sel.value ? '' : sel.selectedOptions[0]?.textContent || '');
    const rowName = r => r.label.value.trim() || [selText(r.probe), (selText(r.test) || '').replace(/ \([^)]*\)$/, ''), selText(r.metric), selText(r.iface), selText(r.value)].filter(Boolean).join(' · ') || t('Reihe {0}', rows.indexOf(r) + 1);
    // Bereich „Summen“: Reihen ankreuzen und Namen vergeben – intern tragen die Reihen den Namen ihrer Summe
    const sumsBox = h('div', {});
    let sumForm = null;
    function paintSums() {
      rows.forEach((r, i) => {
        r.badge.textContent = String(i + 1);
        const g = r.group.value.trim();
        put(r.sumChip, g ? h('span', { class: 'chip tiny probe-ch-sum', title: t('gehört zur Summe „{0}“', g) }, 'Σ ', g) : null);
      });
      const groups = [...new Set(rows.map(r => r.group.value.trim()).filter(Boolean))];
      const line = g => {
        const members = rows.filter(r => r.group.value.trim() === g);
        return h('div', { class: 'probe-sum-line' }, h('span', { class: 'probe-sum-name' }, 'Σ ', g), h('span', { class: 'muted' }, '='),
          h('span', { class: 'probe-sum-terms' }, members.map((r, i) => [i ? h('span', { class: 'muted' }, ' + ') : null, h('span', { class: 'chip tiny probe-ch-no' }, String(rows.indexOf(r) + 1)), ` ${rowName(r)}`])),
          members.length < 2 ? h('span', { class: 'warn-text small' }, t('braucht mindestens zwei Reihen')) : null,
          h('span', { class: 'tb-space' }),
          h('button', { class: 'link-btn small', onclick: () => openSumForm(g) }, t('Bearbeiten')),
          h('button', { class: 'link-btn small', onclick: () => { for (const r of members) r.group.value = ''; paintSums(); } }, t('Auflösen')));
      };
      put(sumsBox, groups.length ? groups.map(line) : h('div', { class: 'muted small' }, t('Noch keine Summe. Mit „Summe bilden …“ addierst du zwei oder mehr Reihen gleicher Einheit, z. B. den Verkehr mehrerer Leitungen.')), sumForm);
    }
    function openSumForm(edit = null) {
      const nameIn = input(edit || '', { placeholder: t('z. B. Internet gesamt') });
      const pick = new Set(rows.filter(r => edit && r.group.value.trim() === edit));
      const save = () => {
        const n = nameIn.value.trim();
        if (!n) { toast(t('Name der Summe fehlt'), 'error'); return; }
        if (pick.size < 2) { toast(t('Mindestens zwei Reihen ankreuzen'), 'error'); return; }
        for (const r of rows) { if (pick.has(r)) r.group.value = n; else if (edit && r.group.value.trim() === edit) r.group.value = ''; }
        sumForm = null; paintSums();
      };
      sumForm = h('div', { class: 'probe-sum-form' },
        h('div', { class: 'ipam-two' }, field(t('Name der Summe'), nameIn), h('div', {})),
        h('div', { class: 'small muted' }, t('Diese Reihen addieren:')),
        h('div', { class: 'probe-sum-pick' }, rows.map((r, i) => h('label', { class: 'check-row' }, h('input', { type: 'checkbox', checked: pick.has(r), onchange: e => (e.target.checked ? pick.add(r) : pick.delete(r)) }),
          h('span', {}, h('span', { class: 'chip tiny probe-ch-no' }, String(i + 1)), ` ${rowName(r)}`, r.group.value.trim() && r.group.value.trim() !== edit ? h('span', { class: 'muted small' }, ` · ${t('bisher in „{0}“', r.group.value.trim())}`) : null)))),
        h('div', { class: 'dns-row' }, h('button', { class: 'btn small-btn primary', onclick: save }, edit ? t('Übernehmen') : t('Summe anlegen')), h('button', { class: 'btn small-btn', onclick: () => { sumForm = null; paintSums(); } }, t('Abbrechen'))));
      paintSums();
      nameIn.focus();
    }
    for (const sv of c?.series || []) addRow(sv);
    if (!rows.length) addRow({});
    const collect = () => ({ name: name.value, tenant_id: tenant.value || null, description: desc.value, only_sums: onlySums.checked, series: rows.map(r => r.get()).filter(x => x.probe_id && x.test_id) });
    const previewBtn = h('button', { class: 'btn small-btn', onclick: async () => {
      try { const cd = await api('POST', `${API}/probe-charts/preview`, { ...collect(), hours: typeof range === 'number' ? range : 24 }); put(preview, multiChart(cd)); } catch (err) { put(preview, h('div', { class: 'kv-error' }, err.message)); }
    } }, t('Vorschau'));
    const body = h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)),
      field(t('Beschreibung'), desc),
      h('div', { class: 'section-title' }, t('Messreihen')), list,
      h('div', { class: 'dns-row' }, h('button', { class: 'btn small-btn', onclick: () => addRow({}) }, t('Messreihe hinzufügen'))),
      h('div', { class: 'section-title' }, t('Summen')), sumsBox,
      h('div', { class: 'dns-row' }, h('button', { class: 'btn small-btn', onclick: () => (rows.length < 2 ? toast(t('Für eine Summe braucht es mindestens zwei Messreihen'), 'error') : openSumForm()) }, t('Summe bilden …'))),
      h('label', { class: 'check-row' }, onlySums, h('span', {}, t('Bei Summen nur die Summe zeigen'), h('div', { class: 'muted small' }, t('die einzelnen Reihen einer Summe ausblenden')))),
      h('div', { class: 'dns-row' }, previewBtn), preview);
    const extra = isNew ? [] : [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Diagramm löschen'), message: t('„{0}“ löschen?', c.name) }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-charts/${c.id}`), t('Gelöscht'), refresh);
    } }, t('Löschen …'))];
    const m = modal(isNew ? t('Diagramm anlegen') : t('Diagramm bearbeiten'), body, t('Speichern'), mm => run(() => api(isNew ? 'POST' : 'PUT', isNew ? `${API}/probe-charts` : `${API}/probe-charts/${c.id}`, collect()), t('Gespeichert'), async () => { mm.close(); probeTestsCache.clear(); await refresh(); }), { wide: true, extra });
  }

  // ---------- Stummschalten: Warnungen bzw. Alarme eines Tests für eine Zeit ----------
  const MUTE_DUR = () => [['1h', '1 h'], ['8h', '8 h'], ['1d', t('1 Tag')], ['3d', t('3 Tage')], ['7d', t('7 Tage')], ['10d', t('10 Tage')], ['30d', t('30 Tage')], ['ok', t('bis wieder in Ordnung')], ['date', t('bis Datum …')]];
  const muteUntil = (k, dateVal) => {
    if (k === 'ok') return { until_ok: true };
    if (k === 'date') { const ms = dateVal ? fromLocal(Date.parse(`${dateVal}:00Z`)) : NaN; return { until: Number.isFinite(ms) ? new Date(ms).toISOString() : '' }; }
    const n = parseInt(k, 10); return { until: new Date(Date.now() + n * (k.endsWith('h') ? 3600000 : 86400000)).toISOString() };
  };
  // Felder für Dauer und Stufe – auch im Quittier-Dialog verwendet
  function muteFields(def = '10d') {
    const st = { dur: def, levels: 'all' };
    const date = h('input', { type: 'datetime-local', hidden: def !== 'date' });
    const durSel = selectEl(MUTE_DUR(), def);
    durSel.addEventListener('change', () => { st.dur = durSel.value; date.hidden = st.dur !== 'date'; });
    const lvSel = selectEl([['all', t('Warnungen und Fehler')], ['warn', t('nur Warnungen')]], 'all');
    lvSel.addEventListener('change', () => { st.levels = lvSel.value; });
    return { el: h('div', { class: 'ipam-two' }, field(t('Dauer'), h('div', { class: 'mute-dur' }, durSel, date)), field(t('Stumm für'), lvSel)), value: () => ({ levels: st.levels, ...muteUntil(st.dur, date.value) }) };
  }
  const muteText = m => (!m ? '' : m.until_ok ? t('stumm bis wieder in Ordnung') : t('stumm bis {0}', zf(m.until, zSameDay(m.until, Date.now()) ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })));
  function muteDialog(targets, label) {
    const f = muteFields('10d');
    const note = input('', { placeholder: t('z. B. Leitung wird erst am 10. getauscht') });
    const one = targets.length === 1 && targets[0].probe_id;
    const scope = one ? selectEl([['probe', t('nur auf dieser Probe')], ['all', t('auf allen Probes mit diesem Test')]], 'probe') : null;
    const m = openModal({ title: t('Stummschalten'), body: h('div', {},
      h('p', {}, label), f.el, scope ? field(t('Bereich'), scope) : null, field(t('Notiz (optional)'), note, t('Sehen alle – steht bei der Stummschaltung und im Protokoll')),
      h('p', { class: 'muted small' }, t('Stumm heißt: Alarme werden weiter aufgezeichnet, zählen aber nicht als offen und erscheinen nicht als Hinweis in der Testzeile. Die Ampel zeigt weiter den echten Zustand.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Stummschalten'), async () => {
      const v = f.value();
      if (!v.until_ok && !v.until) return toast(t('Bitte ein Datum wählen'), 'error');
      const list = scope?.value === 'all' ? [{ test_id: targets[0].test_id }] : targets;
      await run(async () => { for (const x of list) await api('POST', `${API}/probe-mutes`, { ...x, ...v, note: note.value.trim() }); return list.length; },
        n => (n === 1 ? t('Stummgeschaltet') : t('{0} Tests stummgeschaltet', n)), () => { m.close(); cache.clear(); refresh(); });
    })));
  }
  async function unmute(mu, label) {
    if (!(await confirmDialog({ title: t('Stummschaltung aufheben'), message: t('Stummschaltung für „{0}“ aufheben? Neue Alarme zählen dann wieder als offen.', label) }))) return;
    run(() => api('DELETE', `${API}/probe-mutes/${mu.id}`), t('Stummschaltung aufgehoben'), () => { cache.clear(); refresh(); });
  }
  // Quittieren: gilt für alle Benutzer; optional mit Notiz. ids = Alarme, label = was quittiert wird
  function ackDialog(ids, label, targets = []) {
    const note = input('', { placeholder: t('z. B. Provider-Störung, Ticket offen') });
    const mf = targets.length ? muteFields('10d') : null;
    const muteOn = h('input', { type: 'checkbox' });
    const muteBox = mf ? h('div', { class: 'mute-in-ack', hidden: true }, mf.el) : null;
    muteOn.addEventListener('change', () => { if (muteBox) muteBox.hidden = !muteOn.checked; });
    const m = openModal({ title: t('Alarme quittieren'), body: h('div', {},
      h('p', {}, label),
      field(t('Notiz (optional)'), note, t('Sehen alle – steht beim Alarm und im Protokoll')),
      mf ? h('label', { class: 'check-line' }, muteOn, ` ${targets.length === 1 ? t('Danach stummschalten – das Problem kommt wieder, bis es gelöst ist') : t('Danach die {0} Tests stummschalten', targets.length)}`) : null,
      muteBox,
      h('p', { class: 'muted small' }, t('Quittieren heißt „gesehen“: Der Alarm verschwindet aus der Testzeile und aus der Zahl bei „Alarme“, bleibt in der Liste aber erhalten. Für alle Benutzer.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Quittieren'), async () => {
      const mv = mf && muteOn.checked ? mf.value() : null;
      if (mv && !mv.until_ok && !mv.until) return toast(t('Bitte ein Datum wählen'), 'error');
      await run(async () => {
        const r = await api('POST', `${API}/probe-alerts/ack`, { ids, note: note.value.trim() });
        if (mv) for (const x of targets) await api('POST', `${API}/probe-mutes`, { ...x, ...mv, note: note.value.trim() });
        return r;
      }, r => (mv ? t('{0} quittiert und stummgeschaltet', r.changed) : r.changed === 1 ? t('1 Alarm quittiert') : t('{0} Alarme quittiert', r.changed)), () => { m.close(); cache.clear(); refresh(); });
    })));
    setTimeout(() => note.focus(), 50);
  }
  async function unack(a) {
    if (!(await confirmDialog({ title: t('Quittierung aufheben'), message: t('Quittierung von „{0}“ ({1}) aufheben? Der Alarm zählt dann wieder als offen.', a.test, a.ack_by || '–') }))) return;
    run(() => api('POST', `${API}/probe-alerts/ack`, { ids: [a.id], undo: true }), t('Quittierung aufgehoben'), () => { cache.clear(); refresh(); });
  }
  // Hilfe zur Testart: was er macht, Werte, Beispiel gut/schlecht, Auswirkung
  function testHelp(kind) {
    const c = testHelpBody(h, kind, lang(), KIND()[kind] || kind);
    if (c) openModal({ title: c.title, body: c.body, wide: true });
  }
  // ---------- Alarme: aktive und vergangene ----------
  let alertDays = 7;
  let alertOnlyActive = false;
  let alertBundle = true;
  let alertOnlyOpen = false;
  let alertHideMuted = false;
  const alertF = { q: '', probe: '', kind: '', level: '' };
  const alertOpen = new Set(); // aufgeklappte Gruppen
  // Zahlen in Meldungen in der Schreibweise der Sprache; ältere Meldungen ohne Einheit bekommen sie dazu
  const fmtNum = n => { const v = Number(n); return v.toLocaleString(locale(), { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2 }); };
  const UNIT = { ping: 'ms', smoke: 'ms', dns: 'ms', http: 'ms', trace: 'ms', p2p: 'ms', speed: 'Mbit/s', snmp: '%', ntp: 'ms', dhcp: 'ms', ldap: 'ms', radius: 'ms', smtp: 'ms', tcp: 'ms', ssh: 'ms' };
  function alertMsg(a) {
    let m = String(a.message || '');
    if (!m) return '–';
    const u = UNIT[a.kind];
    if (u) m = m.replace(/^(Wert|Value) ([\d.]+) (≥|≤) (Grenze|limit) ([\d.]+)$/, (x, w, v, op, g, l) => `${w} ${v} ${u} ${op} ${g} ${l} ${u}`);
    // nur Messwerte: Zahl mit Einheit dahinter oder Kommazahl – keine Ports, Adressen oder Versionen
    return m.replace(/(?<![\d.:/\w])(\d+(?:\.\d+)?)(?=\s?(?:ms|%|Mbit\/s|s)(?![\w]))/g, x => fmtNum(x))
      .replace(/(?<![\d.:/\w])(\d+\.\d+)(?![\d.:/\w])/g, x => fmtNum(x));
  }
  const peakText = a => (a.peak === null || a.peak === undefined ? '–' : `${fmtNum(a.peak)}${a.unit ? ` ${a.unit}` : ''}`);
  // Alarme, die fast gleichzeitig beginnen (3 Minuten), als Gruppe – vermutlich gemeinsame Ursache
  function bundleAlerts(rows) {
    const asc = [...rows].sort((x, y) => Date.parse(x.started_at) - Date.parse(y.started_at));
    const groups = [];
    for (const a of asc) {
      const g = groups[groups.length - 1];
      if (g && Date.parse(a.started_at) - Date.parse(g.items[0].started_at) <= 3 * 60000) g.items.push(a); else groups.push({ items: [a] });
    }
    return groups.reverse().map(g => ({ ...g, key: `${g.items[0].id}`, start: g.items[0].started_at }));
  }
  function groupHint(items) {
    if (items.every(a => a.src === 'dev')) return t('{0} Geräte gleichzeitig – Ursache vermutlich beim gemeinsamen Uplink, Strom oder Standort', items.length);
    const probes = [...new Set(items.map(a => a.probe))];
    const tests = [...new Set(items.map(a => a.test))];
    const msgs = items.map(a => a.message || '');
    const dns = msgs.some(m => /nicht auflösbar|SERVFAIL|not resolv|name resolution/i.test(m));
    if (probes.length > 1 && tests.length < items.length) return t('Gleiche Ziele auf {0} Probes – Ursache vermutlich in der gemeinsamen Strecke oder beim Ziel', probes.length);
    if (probes.length > 1) return t('Auf {0} Probes gleichzeitig – Ursache vermutlich in der gemeinsamen Strecke', probes.length);
    if (dns) return t('Auf {0} – mehrere Tests betroffen, Namensauflösung schlägt fehl (DNS-Server prüfen)', probes[0]);
    return t('Auf {0} – mehrere Tests gleichzeitig, Ursache vermutlich bei der Probe oder im lokalen Netz', probes[0]);
  }
  const tgOf = list => [...new Map(list.filter(a => a.src !== 'dev').map(a => [`${a.probe_id}:${a.test_id}`, { probe_id: a.probe_id, test_id: a.test_id }])).values()];
  function alertsView() {
    const body = h('div', { class: 'alert-body' }, h('div', { class: 'muted small' }, t('Lade …')));
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-bell-alert-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Alarme')), h('span', { class: 'dt-name' }, t('bestätigte Grenzwert-Verletzungen'))),
        h('div', { class: 'net-chips' },
          h('button', { class: `chip${alertBundle ? ' on' : ''}`, title: t('Alarme, die innerhalb von 3 Minuten beginnen, zusammenfassen'), onclick: () => { alertBundle = !alertBundle; paint(); } }, t('Zusammenhänge bündeln')),
          h('button', { class: `chip${alertOnlyOpen ? ' on' : ''}`, title: t('nur Alarme, die noch niemand quittiert hat'), onclick: () => { alertOnlyOpen = !alertOnlyOpen; paint(); } }, t('nur nicht quittierte')),
          h('button', { class: `chip${alertOnlyActive ? ' on' : ''}`, onclick: () => { alertOnlyActive = !alertOnlyActive; paint(); } }, t('nur aktive')),
          h('button', { class: `chip${alertHideMuted ? ' on' : ''}`, onclick: () => { alertHideMuted = !alertHideMuted; paint(); } }, t('stumme ausblenden')),
          h('div', { class: 'seg' }, [[1, '24 h'], [7, t('7 Tage')], [30, t('30 Tage')], [90, t('90 Tage')]].map(([v, l]) => h('button', { class: alertDays === v ? 'on' : '', onclick: () => { alertDays = v; paint(); } }, l))))),
      helpBox(h('p', {}, t('Ein Alarm entsteht, wenn ein Grenzwert länger als die Alarm-Dauer des Tests verletzt ist, und endet, wenn alles länger als die Entwarn-Dauer wieder in Ordnung ist. Beides legst du im Test oder im Grenzwert-Profil fest.'))),
      body);
    loadInto(body, `${API}/probe-alerts?days=${alertDays}`, list => {
      // Geräte-Alarme (Monitoring › Geräte) stehen mit in der Liste: Spalte „Test“ = Gerät, „Probe“ = Standort bzw. Quelle
      const pKey = a => (a.src === 'dev' ? `dev:${a.probe}` : String(a.probe_id));
      const all = list.filter(a => visibleTenant(a.src === 'dev' ? a.tenant_id ?? null : data.probes.find(p => p.id === a.probe_id)?.tenant_id ?? null));
      // Filter
      const q = input(alertF.q, { placeholder: t('Test, Probe oder Meldung …'), class: 'alert-q' });
      const opt = (vals, cur, none) => { const s0 = selectEl([['', none], ...vals], cur); return s0; };
      const pSel = opt([...new Map(all.map(a => [pKey(a), a.probe])).entries()].sort((x, y) => x[1].localeCompare(y[1])), alertF.probe, t('alle Probes'));
      const kSel = opt([...new Set(all.map(a => a.kind))].map(k => [k, KIND()[k] || k]).sort((x, y) => x[1].localeCompare(y[1])), alertF.kind, t('alle Arten'));
      const lSel = opt([['bad', LEVEL().bad], ['warn', LEVEL().warn]], alertF.level, t('alle Stufen'));
      const out = h('div', {});
      const reset = h('button', { class: 'btn small-btn', onclick: () => { Object.assign(alertF, { q: '', probe: '', kind: '', level: '' }); paint(); } }, t('Filter zurücksetzen'));
      const draw = () => {
        const qq = alertF.q.trim().toLowerCase();
        const rows = all.filter(a => (!alertOnlyActive || !a.ended_at) && (!alertOnlyOpen || !a.ack_at) && (!alertHideMuted || !a.muted) && (!alertF.probe || pKey(a) === alertF.probe) && (!alertF.kind || a.kind === alertF.kind) && (!alertF.level || a.level === alertF.level)
          && (!qq || `${a.test} ${a.probe} ${a.message}`.toLowerCase().includes(qq)));
        reset.hidden = !(alertF.q || alertF.probe || alertF.kind || alertF.level);
        const active = rows.filter(a => !a.ended_at);
        const fmtAt = v => zf(v, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        const localTitle = (v, a) => (a.tz && a.tz !== viewTz() ? `${t('vor Ort')} (${a.probe}): ${zf(v, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }, a.tz)} ${zAbbr(v, a.tz)}` : '');
        const open = a => { if (a.src === 'dev') { ctx.openDevmon?.(); return; } section = `p:${a.probe_id}`; openTests.load(); openTests.add(a.test_id); resetColFilter('probe'); try { localStorage.setItem(SECTION_KEY, section); } catch { /* egal */ } alarmRange(a); };
        const dur = a => (a.duration_s < 60 ? t('< 1 min') : durText(a.duration_s));
        const ackCell = a => h('td', { class: 'nowrap small', onclick: e => e.stopPropagation() }, a.ack_at
          ? h('button', { class: 'probe-acked', title: `${t('Quittiert {0} von {1}', zf(a.ack_at, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }), a.ack_by || '–')}${a.ack_note ? `\n${a.ack_note}` : ''}${data.canTests ? `\n${t('Klick hebt die Quittierung auf')}` : ''}`, disabled: !data.canTests, onclick: () => unack(a) },
            icon('mdi-check', '', 'sm'), ` ${a.ack_by || t('quittiert')}`, a.ack_note ? h('span', { class: 'muted' }, ' · ✎') : '')
          : data.canTests ? h('button', { class: 'btn small-btn', onclick: () => ackDialog([a.id], t('{0} auf {1}, {2}', a.test, a.probe, fmtAt(a.started_at)), a.src === 'dev' ? [] : [{ probe_id: a.probe_id, test_id: a.test_id }]) }, t('Quittieren')) : h('span', { class: 'muted' }, '–'));
        const row = (a, cls = '') => h('tr', { class: `row ${cls}`, title: a.src === 'dev' ? t('Gerät im Geräte-Monitoring öffnen') : t('Verlauf um den Alarm öffnen'), onclick: () => open(a) },
          h('td', { class: 'nowrap' }, h('span', { class: `probe-st-badge ${a.level}` }, LEVEL()[a.level]), a.muted ? h('span', { class: 'probe-muted-ic', title: t('stumm – während einer Stummschaltung entstanden') }, icon('mdi-bell-off-outline', '', 'sm')) : null),
          h('td', {}, h('span', { class: 'probe-tname' }, icon(KIND_ICON[a.kind], '', 'sm'), h('span', {}, a.test), a.device ? h('span', { class: 'chip tiny probe-dev-chip', title: t('Geräte-Test – gehört zu „{0}“ in der CMDB', a.device) }, icon('mdi-devices', '', 'xs'), ` ${a.device}`) : null)),
          h('td', {}, a.probe),
          h('td', { class: 'nowrap small', title: localTitle(a.started_at, a) }, fmtAt(a.started_at)),
          h('td', { class: 'nowrap small', title: a.ended_at ? localTitle(a.ended_at, a) : '' }, a.ended_at ? fmtAt(a.ended_at) : h('span', { class: 'chip tiny warn' }, t('läuft'))),
          h('td', { class: 'num nowrap' }, dur(a)),
          h('td', { class: 'num mono small nowrap', title: a.metric === 'loss' ? t('höchster Paketverlust') : a.metric === 'value' ? t('höchster Messwert') : '' }, peakText(a)),
          ackCell(a),
          h('td', { class: 'small muted alert-msg' }, alertMsg(a)));
        const head = h('thead', {}, h('tr', {}, h('th', {}, t('Stufe')), h('th', {}, t('Test / Gerät')), h('th', {}, t('Probe / Standort')),
          h('th', {}, `${t('Beginn')} (${zAbbr()})`), h('th', {}, `${t('Ende')} (${zAbbr()})`), h('th', { class: 'num' }, t('Dauer')), h('th', { class: 'num' }, t('Spitze')), h('th', {}, t('Quittiert')), h('th', {}, t('Meldung'))));
        let trs;
        if (alertBundle) {
          trs = bundleAlerts(rows).flatMap(g => {
            if (g.items.length === 1) return [row(g.items[0])];
            const isOpen = alertOpen.has(g.key);
            const worst = g.items.some(a => a.level === 'bad') ? 'bad' : 'warn';
            const first = g.items[0];
            const names = [...new Set(g.items.map(a => a.test))];
            const toggle = () => { if (isOpen) alertOpen.delete(g.key); else alertOpen.add(g.key); draw(); };
            return [h('tr', { class: `row alert-group ${isOpen ? 'open' : ''}`, onclick: toggle, title: isOpen ? t('Gruppe zuklappen') : t('Gruppe aufklappen') },
              h('td', { class: 'nowrap' }, h('span', { class: `probe-st-badge ${worst}` }, LEVEL()[worst])),
              h('td', { colspan: 2 }, h('span', { class: 'alert-g-t' }, h('span', { class: 'probe-caret' }, isOpen ? '▾' : '▸'), ' ', t('{0} Alarme gleichzeitig', g.items.length)),
                h('div', { class: 'small muted' }, names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : ''))),
              h('td', { class: 'nowrap small' }, fmtAt(g.start)),
              h('td', { class: 'nowrap small' }, g.items.some(a => !a.ended_at) ? h('span', { class: 'chip tiny warn' }, t('läuft')) : fmtAt(g.items.map(a => a.ended_at).sort().pop())),
              h('td', {}), h('td', {}),
              h('td', { class: 'nowrap small', onclick: e => e.stopPropagation() }, (() => {
                const openIds = g.items.filter(a => !a.ack_at).map(a => a.id);
                if (!openIds.length) return h('span', { class: 'probe-acked static' }, icon('mdi-check-all', '', 'sm'), ` ${t('alle quittiert')}`);
                return data.canTests ? h('button', { class: 'btn small-btn', onclick: () => ackDialog(openIds, t('{0} Alarme der Gruppe ab {1}', openIds.length, fmtAt(g.start)), tgOf(g.items.filter(a => !a.ack_at))) }, openIds.length === g.items.length ? t('Gruppe quittieren') : t('{0} quittieren', openIds.length)) : h('span', { class: 'muted' }, t('{0} offen', openIds.length));
              })()),
              h('td', { class: 'small' }, h('div', { class: 'alert-g-hint' }, groupHint(g.items)), h('div', { class: 'small muted' }, t('Zuerst: {0} – {1}', first.test, alertMsg(first))))),
              ...(isOpen ? g.items.map(a => row(a, 'alert-child')) : [])];
          });
        } else trs = rows.map(a => row(a));
        put(out,
          h('div', { class: 'dhcp-kpis' },
            kpi(t('Nicht quittiert'), String(rows.filter(a => !a.ack_at).length), rows.some(a => !a.ack_at) ? t('noch nicht gesehen') : t('alles gesehen'), () => { alertOnlyOpen = !alertOnlyOpen; paint(); }, rows.some(a => !a.ack_at && a.level === 'bad') ? ' warn' : rows.some(a => !a.ack_at) ? ' pend' : ''),
            kpi(t('Aktiv'), String(active.length), active.length ? t('{0} Fehler · {1} Warnung', active.filter(a => a.level === 'bad').length, active.filter(a => a.level === 'warn').length) : t('kein aktiver Alarm'), null, active.some(a => a.level === 'bad') ? ' warn' : active.length ? ' pend' : ''),
            kpi(t('Im Zeitraum'), String(rows.length), rows.length === all.length ? t('Alarme gesamt') : t('von {0} (gefiltert)', all.length)),
            kpi(t('Häufigster Test'), (() => { const m = new Map(); for (const a of rows) m.set(`${a.test} · ${a.probe}`, (m.get(`${a.test} · ${a.probe}`) || 0) + 1); const top = [...m].sort((x, y) => y[1] - x[1])[0]; return top ? top[0] : '–'; })(), t('mit den meisten Alarmen'))),
          (() => { const openIds = rows.filter(a => !a.ack_at).map(a => a.id); return data.canTests && openIds.length > 1 ? h('div', { class: 'alert-bulk' }, h('button', { class: 'btn small-btn', onclick: () => ackDialog(openIds, t('Alle {0} angezeigten, noch nicht quittierten Alarme', openIds.length)) }, icon('mdi-check-all', '', 'sm'), ` ${t('Alle angezeigten quittieren ({0})', openIds.length)}`)) : null; })(),
          rows.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table alert-table' }, head, h('tbody', {}, trs)))
            : h('div', { class: 'ipam-empty muted' }, all.length ? t('Kein Alarm passt zum Filter.') : t('Keine Alarme im Zeitraum.')));
      };
      let qt = null;
      q.addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { alertF.q = q.value; draw(); }, 200); });
      pSel.addEventListener('change', () => { alertF.probe = pSel.value; draw(); });
      kSel.addEventListener('change', () => { alertF.kind = kSel.value; draw(); });
      lSel.addEventListener('change', () => { alertF.level = lSel.value; draw(); });
      const mus = (data.mutes || []).filter(mu => visibleTenant(mu.probe_id ? data.probes.find(p => p.id === mu.probe_id)?.tenant_id ?? null : null) || !mu.probe_id);
      const muteBox = mus.length ? h('details', { class: 'mute-list', open: mus.length <= 4 },
        h('summary', {}, icon('mdi-bell-off-outline', '', 'sm'), ` ${t('Stummschaltungen ({0})', mus.length)}`),
        h('div', { class: 'mute-rows' }, mus.map(mu => h('div', { class: 'mute-row' },
          icon(KIND_ICON[mu.kind], '', 'sm'), h('span', { class: 'mute-n' }, mu.test), h('span', { class: 'muted' }, mu.probe || t('alle Probes')),
          h('span', { class: 'small' }, mu.levels === 'warn' ? t('nur Warnungen') : t('Warnungen und Fehler')),
          h('span', { class: 'small warn-text' }, muteText(mu)),
          h('span', { class: 'small muted mute-note', title: mu.note || '' }, [mu.created_by, mu.note].filter(Boolean).join(' · ')),
          data.canTests ? h('button', { class: 'btn small-btn', onclick: () => unmute(mu, `${mu.test} · ${mu.probe || t('alle Probes')}`) }, t('Aufheben')) : null)))) : null;
      put(body, muteBox, h('div', { class: 'alert-filter' }, q, pSel, kSel, lSel, reset), out);
      draw();
    }, err => put(body, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // ---------- Grenzwert-Profile ----------
  // Profile getrennt nach „Global“ (mitgeliefert bzw. ohne Mandant – für alle, nur lesbar) und „Eigene“ (Mandant).
  // Globale lassen sich ankreuzen und in einen Mandanten kopieren; beide Tabellen haben dieselben Spalten und Breiten.
  // kind: device | measure | threshold · idOf: Schlüssel für das Kopieren · columns/row wie columnTable (ohne Auswahlspalte)
  const copyPick = new Map(); // key → Set
  function scopedProfiles({ key, kind, list, columns, row, idOf = q => q.id, title = '' }) {
    const view = ctx.viewTenant?.() || '';
    const pick = copyPick.get(key) || copyPick.set(key, new Set()).get(key);
    const glob = list.filter(q => q.builtin || !q.tenant_id);
    const own = list.filter(q => !q.builtin && q.tenant_id);
    for (const id of [...pick]) if (!glob.some(q => String(idOf(q)) === String(id))) pick.delete(id);
    const bar = h('div', { class: 'probe-pick-bar' });
    let globTbl = null;
    const paintBar = () => {
      if (!pick.size) { put(bar); return; }
      const tsel = view ? null : selectEl([['', t('Mandant wählen …')], ...tenantOptions().filter(([v]) => v)], '');
      const go = () => {
        const tid = view || tsel?.value;
        if (!tid) return toast(t('Mandant wählen'), 'error');
        run(() => api('POST', `${API}/probe-profiles-copy`, { kind, ids: [...pick], tenant_id: Number(tid) }), t('{0} kopiert', pick.size), async () => { pick.clear(); if (kind === 'device') await loadDevProfiles(); await load(); paint(); });
      };
      put(bar, h('span', { class: 'small' }, t('{0} ausgewählt', pick.size)), tsel,
        h('button', { class: 'btn small-btn primary', onclick: go }, view ? t('In „{0}“ kopieren', tenantNameOf(Number(view))) : t('Kopieren')),
        h('button', { class: 'link-btn small', onclick: () => { pick.clear(); paintBar(); globTbl?.paint(); } }, t('Auswahl aufheben')));
    };
    const pickCol = selectable => ({ key: 'pick', cls: 'pick', w: '40px', filter: false, sortable: false,
      label: selectable ? rows => h('input', { type: 'checkbox', title: t('alle angezeigten wählen'), checked: rows.length > 0 && rows.every(q => pick.has(String(idOf(q)))),
        onchange: e => { for (const q of rows) { if (e.target.checked) pick.add(String(idOf(q))); else pick.delete(String(idOf(q))); } paintBar(); globTbl?.paint(); } }) : '' });
    const withPick = (q, tr, selectable) => {
      const td = h('td', { class: 'pick' }, selectable ? h('input', { type: 'checkbox', checked: pick.has(String(idOf(q))), onclick: e => e.stopPropagation(),
        onchange: e => { if (e.target.checked) pick.add(String(idOf(q))); else pick.delete(String(idOf(q))); paintBar(); } }) : null);
      tr.prepend(td);
      return tr;
    };
    const canCopy = !!(data.canTests || data.canAdmin);
    globTbl = glob.length ? columnTable(h, `${key}:g`, { items: glob, columns: [pickCol(canCopy), ...columns], row: q => withPick(q, row(q), canCopy) }) : null;
    const ownTbl = own.length ? columnTable(h, `${key}:o`, { items: own, columns: [pickCol(false), ...columns], row: q => withPick(q, row(q), false) }) : null;
    paintBar();
    return [
      h('div', { class: 'dash-sec' }, title ? `${title} · ` : '', t('Global'), h('span', { class: 'muted small' }, ` – ${t('mitgeliefert bzw. ohne Mandant, für alle; zum Anpassen ankreuzen und in einen Mandanten kopieren')}`)),
      globTbl ? [globTbl.el, canCopy ? bar : null] : h('div', { class: 'ipam-empty muted small' }, t('Keine globalen Profile.')),
      h('div', { class: 'dash-sec' }, title ? `${title} · ` : '', view ? t('Eigene · {0}', tenantNameOf(Number(view))) : t('Mandanten')),
      ownTbl ? ownTbl.el : h('div', { class: 'ipam-empty muted small' }, view ? t('Noch keine eigenen Profile – oben globale ankreuzen und kopieren oder ein neues anlegen.') : t('Noch keine Profile bei Mandanten.'))
    ].flat();
  }
  function thresholdsView() {
    const list = (data.thresholdProfiles || []).filter(q => !q.tenant_id || visibleTenant(q.tenant_id));
    const v = x => (x === undefined || x === null ? '–' : fmt(x, 2));
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-tune-variant', '', 'sm'), h('span', { class: 'dt-net' }, t('Grenzwert-Profile')), h('span', { class: 'dt-name' }, t('Grenzwerte und Alarm-Dauer für viele Tests'))),
        h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn', onclick: () => thresholdDialog() }, t('Profil anlegen …')))),
      helpBox(h('p', {}, t('Ein Profil legt Warnung und Fehler, die Richtung, den Verlust (Ping), die Alarm-Dauer und die Entwarn-Dauer fest. Im Test wählst du es aus; was im Test selbst eingetragen ist, gilt vorrangig. Änderungen am Profil wirken sofort auf alle Tests damit.'))),
      list.length ? scopedProfiles({
        key: 'thresholds', kind: 'threshold', list,
        columns: [
          { key: 'name', label: t('Profil'), w: '30%', get: q => [q.name, q.description, tenantNameOf(q.tenant_id)].filter(Boolean).join(' '), sort: q => q.name.toLowerCase() },
          { key: 'warn', label: t('Warnung'), cls: 'num', get: q => v(q.warn), sort: q => q.warn ?? Infinity },
          { key: 'crit', label: t('Fehler'), cls: 'num', get: q => v(q.crit), sort: q => q.crit ?? Infinity },
          { key: 'dir', label: t('Richtung'), get: q => q.dir || 'std', options: [['std', t('üblich')], ['above', t('darüber')], ['below', t('darunter')]] },
          { key: 'loss', label: t('Verlust'), cls: 'num', get: q => (q.loss_warn !== undefined || q.loss_crit !== undefined ? `${v(q.loss_warn)} / ${v(q.loss_crit)} %` : '') },
          { key: 'breach', label: t('Alarm nach'), cls: 'num', get: q => (q.breach_s ? durText(q.breach_s) : t('sofort')), sort: q => q.breach_s || 0 },
          { key: 'clear', label: t('Entwarnung nach'), cls: 'num', get: q => (q.clear_s ? durText(q.clear_s) : t('sofort')), sort: q => q.clear_s || 0 },
          { key: 'used', label: t('Im Einsatz'), cls: 'num', w: '90px', get: q => String(q.used || 0), sort: q => q.used || 0 },
          { key: 'act', filter: false, w: '90px' }
        ],
        // mitgelieferte öffnen als Kopie (sie selbst bleiben unverändert)
        row: q => h('tr', { class: 'row', title: q.builtin ? t('Als Kopie bearbeiten') : t('Bearbeiten'), onclick: () => thresholdDialog(q.builtin ? { ...q, id: null, builtin: false, name: t('{0} (Kopie)', q.name), tenant_id: Number(ctx.viewTenant?.()) || null } : q) },
          h('td', {}, h('div', {}, q.name, tenantChip(q.tenant_id), q.builtin ? h('span', { class: 'chip tiny', title: t('mitgeliefert – zum Anpassen kopieren') }, t('mitgeliefert')) : null), q.description ? h('div', { class: 'muted small' }, q.description) : null),
          h('td', { class: 'num mono' }, v(q.warn)), h('td', { class: 'num mono' }, v(q.crit)),
          h('td', { class: 'small' }, q.dir === 'below' ? t('darunter') : q.dir === 'above' ? t('darüber') : t('üblich')),
          h('td', { class: 'num mono small' }, q.loss_warn !== undefined || q.loss_crit !== undefined ? `${v(q.loss_warn)} / ${v(q.loss_crit)} %` : '–'),
          h('td', { class: 'num nowrap' }, q.breach_s ? durText(q.breach_s) : t('sofort')),
          h('td', { class: 'num nowrap' }, q.clear_s ? durText(q.clear_s) : t('sofort')),
          h('td', { class: 'num' }, String(q.used || 0)),
          h('td', { class: 'nowrap' }, h('button', { class: 'link-btn', onclick: e => { e.stopPropagation(); thresholdDialog({ ...q, id: null, name: t('{0} (Kopie)', q.name) }); } }, t('Kopieren'))))
      }) : h('div', { class: 'ipam-empty muted' }, t('Noch kein Profil.')));
  }
  function thresholdDialog(q = null) {
    const isNew = !q?.id;
    const num = (val, ph) => input(val ?? '', { type: 'number', min: 0, step: 'any', class: 'dns-num', placeholder: ph });
    const name = input(q?.name || '', { placeholder: t('z. B. Filiale WAN') });
    const tenant = selectEl(tenantOptions(), String(q?.tenant_id ?? (ctx.viewTenant?.() || '')));
    const desc = input(q?.description || '', { placeholder: t('optional') });
    const warn = num(q?.warn, ''); const crit = num(q?.crit, '');
    const dir = selectEl([['', t('üblich (Speedtest: darunter, sonst darüber)')], ['above', t('Alarm, wenn Wert darüber')], ['below', t('Alarm, wenn Wert darunter')]], q?.dir || '');
    const plines = selectEl([['', t('keine (Standard)')], ['auto', t('automatisch (Warnung, wenn in der Nähe der Werte)')], ['warn', t('Warnung')], ['crit', t('Fehler')], ['both', t('Warnung und Fehler')]], q?.lines === 'none' ? '' : q?.lines || '');
    const lw = num(q?.loss_warn, '1'); const lc = num(q?.loss_crit, '20');
    const blf = baselineFields(q?.bl);
    const br = num(q?.breach_s !== undefined ? q.breach_s / 60 : '', '0'); const cl = num(q?.clear_s !== undefined ? q.clear_s / 60 : '', '0');
    const body = h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)),
      field(t('Beschreibung'), desc),
      h('div', { class: 'ipam-three dns-three' }, field(t('Warnung ab'), warn, t('in der Einheit des Tests: ms, %, Mbit/s')), field(t('Fehler ab'), crit), field(t('Richtung'), dir)),
      h('div', { class: 'ipam-two' }, field(t('Verlust: Warnung ab (%)'), lw, t('nur Ping und Probe zu Probe')), field(t('Verlust: Fehler ab (%)'), lc)),
      field(t('Linien im Diagramm'), plines),
      h('div', { class: 'ipam-two' }, field(t('Alarm nach (Minuten)'), br, t('so lange muss der Grenzwert durchgehend verletzt sein – 0 = sofort')), field(t('Entwarnung nach (Minuten)'), cl, t('so lange muss alles wieder in Ordnung sein – 0 = sofort'))));
    body.append(h('div', { class: 'section-title' }, t('Baseline')), blf.el);
    const mins = el => (el.value === '' ? undefined : Math.round(Number(el.value) * 60));
    const collect = () => ({ name: name.value, tenant_id: tenant.value || null, description: desc.value, warn: warn.value, crit: crit.value, dir: dir.value || undefined, lines: plines.value || undefined, loss_warn: lw.value, loss_crit: lc.value, breach_s: mins(br), clear_s: mins(cl), bl: blf.get() });
    const extra = isNew ? [] : [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Profil löschen'), message: t('„{0}“ löschen?', q.name) }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-thresholds/${q.id}`), t('Gelöscht'), refresh);
    } }, t('Löschen …'))];
    const m = modal(isNew ? t('Grenzwert-Profil anlegen') : t('Grenzwert-Profil bearbeiten'), body, t('Speichern'), mm => run(() => api(isNew ? 'POST' : 'PUT', isNew ? `${API}/probe-thresholds` : `${API}/probe-thresholds/${q.id}`, collect()), t('Gespeichert'), async () => { mm.close(); await refresh(); }), { wide: true, extra });
  }

  // ---------- Geräteprofile: welche Tests ein Gerät bekommt (Ping, SNMP mit Messprofil, API mit Messprofil) ----------
  // „Überwachung einrichten“ an einem CMDB-Gerät legt daraus die Tests an. Mitgelieferte lassen sich kopieren und anpassen.
  let devProfiles = null;
  let devProfilesP = null;
  const loadDevProfiles = () => (devProfilesP = (async () => { try { devProfiles = await api('GET', `${API}/probe-device-profiles`); } catch { devProfiles = []; } })());
  const DEV_KIND_LABEL = () => ({ network: t('Netzwerkgerät'), server: t('Server'), vm: t('VM / Container'), camera: t('Kamera'), printer: t('Drucker'), iot: t('Smart Home / IoT'), other: t('Sonstiges') });
  function devProfilesView() {
    const box = h('div', {}, h('div', { class: 'muted small' }, t('Lade …')));
    const draw = () => {
      const list = (devProfiles || []).filter(q => !q.tenant_id || visibleTenant(q.tenant_id));
      const testsText = q => [q.ping ? t('Ping') : null, q.snmp ? `SNMP${q.snmp.name ? ` (${t(q.snmp.name)})` : ` (${t('nur Interfaces')})`}` : null, q.api ? `API (${t(q.api.name)})` : null].filter(Boolean).join(' · ');
      const kindsText = q => (q.kinds.length ? q.kinds.map(k => DEV_KIND_LABEL()[k] || k).join(', ') : t('alle Arten'));
      put(box, scopedProfiles({
        key: 'devprofiles', kind: 'device', list, idOf: q => q.key,
        columns: [
          { key: 'name', label: t('Geräteprofil'), w: '32%', get: q => [t(q.name), tenantNameOf(q.tenant_id)].filter(Boolean).join(' '), sort: q => t(q.name).toLowerCase() },
          { key: 'origin', label: t('Herkunft'), w: '13%', get: q => (q.builtin ? 'b' : 'o'), options: [['b', t('mitgeliefert')], ['o', t('eigenes')]] },
          { key: 'kinds', label: t('Passt zu'), w: '22%', get: kindsText },
          { key: 'tests', label: t('Tests'), get: testsText },
          { key: 'used', label: t('Im Einsatz'), cls: 'num', w: '90px', get: q => String(q.used || 0), sort: q => q.used || 0 },
          { key: 'act', filter: false, w: '90px' }
        ],
        row: q => h('tr', { class: 'row', title: q.builtin ? t('Ansehen') : t('Bearbeiten'), onclick: () => devProfileDialog(q, draw) },
          h('td', {}, t(q.name), tenantChip(q.tenant_id)),
          h('td', { class: 'small' }, q.builtin ? h('span', { class: 'chip tiny', title: t('mitgeliefert – zum Anpassen kopieren') }, t('mitgeliefert')) : h('span', { class: 'muted' }, t('eigenes'))),
          h('td', { class: 'small' }, kindsText(q)),
          h('td', { class: 'small' }, testsText(q)),
          h('td', { class: 'num', title: t('Tests, die aus diesem Profil angelegt wurden') }, String(q.used || 0)),
          h('td', { class: 'nowrap' }, data.canTests ? h('button', { class: 'link-btn', onclick: e => { e.stopPropagation(); devProfileDialog({ ...q, id: null, builtin: false, key: null, name: t('{0} (Kopie)', t(q.name)) }, draw); } }, t('Kopieren')) : null))
      }));
    };
    if (devProfiles) draw(); else loadDevProfiles().then(draw);
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-devices', '', 'sm'), h('span', { class: 'dt-net' }, t('Geräteprofile')), h('span', { class: 'dt-name' }, t('welche Tests ein Gerät bekommt'))),
        h('div', { class: 'net-chips' }, data.canTests ? h('button', { class: 'btn small-btn', onclick: () => devProfileDialog({ ping: true, kinds: [] }, draw) }, t('Geräteprofil anlegen …')) : null)),
      helpBox(h('p', {}, t('Ein Geräteprofil bündelt die Tests für eine Geräteart: Ping (Erreichbarkeit), SNMP mit einem Messprofil (Ressourcen, Schnittstellen, Routing-Tabelle) und API mit einem Messprofil (Funktion). In der CMDB wählt man beim Gerät „Überwachung einrichten …“ ein Geräteprofil – die Tests entstehen auf der Probe am Standort des Geräts und gehören gleich zum Gerät.')),
        h('p', {}, t('Ein Geräteprofil ist eine Vorlage: Änderungen gelten für künftig eingerichtete Geräte, bestehende Tests bleiben, wie sie sind.'))),
      box);
  }
  function devProfileDialog(q, done) {
    const chk = (i, label, help) => h('label', { class: 'check-row' }, i, h('span', {}, label, help ? h('div', { class: 'muted small' }, help) : null));
    const ro = !!q.builtin || !data.canTests;
    const name = input(q.builtin ? t(q.name) : q.name || '');
    const tenant = selectEl(tenantOptions(), String(q.tenant_id ?? (ctx.viewTenant?.() || '')));
    const kinds = new Set(q.kinds || []);
    const kindBox = h('div', { class: 'filter-chips' }, Object.entries(DEV_KIND_LABEL()).map(([k, l]) => { const b = h('button', { type: 'button', class: `chip${kinds.has(k) ? ' on' : ''}`, disabled: ro, onclick: () => { if (kinds.has(k)) kinds.delete(k); else kinds.add(k); b.classList.toggle('on'); } }, l); return b; }));
    const ping = h('input', { type: 'checkbox', checked: q.ping !== false, disabled: ro });
    const profs = kit.profilesNow();
    const snmpSel = selectEl([['-', t('– kein SNMP –')], ['', t('nur Interfaces (ohne Messprofil)')], ...profs.filter(x => x.kind === 'snmp').map(x => [String(x.id), x.name])], q.snmp ? String(q.snmp.profile_id ?? '') : '-');
    const apiSel = selectEl([['', t('– keine API –')], ...profs.filter(x => x.kind === 'api').map(x => [String(x.id), x.name])], q.api ? String(q.api.profile_id ?? '') : '');
    const url = input(q.api?.url || 'https://{host}', { class: 'mono' });
    const auth = selectEl([['none', t('keine')], ['header', t('Kopfzeile')], ['bearer', 'Bearer'], ['basic', 'Basic'], ['query', t('in der Adresse')]], q.api?.auth || 'none');
    const authName = input(q.api?.auth_name || '', { placeholder: t('z. B. X-API-Key') });
    const prefix = input(q.api?.auth_prefix || '');
    const tls = h('input', { type: 'checkbox', checked: q.api?.verify_tls === true, disabled: ro });
    const apiBox = h('div', { class: 'mon-cred' }, h('div', { class: 'ipam-two' }, field(t('Adresse'), url, t('{host} = Adresse des Geräts')), field(t('Anmeldung'), auth)),
      h('div', { class: 'ipam-two' }, field(t('Name des Schlüssels'), authName), field(t('Vor den Schlüssel setzen'), prefix)), chk(tls, t('Zertifikat prüfen'), t('aus bei selbst signierten Zertifikaten (typisch bei Firewalls und Proxmox)')));
    for (const el of [name, tenant, snmpSel, apiSel, url, auth, authName, prefix]) el.disabled = ro;
    const syncApi = () => { apiBox.style.display = apiSel.value ? '' : 'none'; };
    apiSel.addEventListener('change', syncApi); syncApi();
    const body = h('div', { class: 'dns-form' },
      ro && q.builtin ? h('div', { class: 'muted small' }, t('Mitgeliefertes Profil – zum Anpassen kopieren.')) : null,
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)),
      field(t('Passt zu'), kindBox, t('wird bei diesen Geräte-Arten vorgeschlagen; ohne Auswahl bei allen')),
      chk(ping, t('Ping – Erreichbarkeit'), t('zählt zur Dimension Erreichbarkeit')),
      field(t('SNMP'), snmpSel, t('Ressourcen (CPU, RAM), Schnittstellen und – je nach Messprofil – Routing-Tabelle')),
      field(t('API'), apiSel, t('Funktion und Ressourcen aus der Antwort des Geräts')), apiBox);
    const extra = !q.builtin && q.id && data.canTests ? [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Geräteprofil löschen'), danger: true, confirmText: t('Löschen'), message: t('Geräteprofil „{0}“ löschen? Bereits eingerichtete Tests bleiben. (Rückgängig möglich)', q.name) }))) return;
      run(() => api('DELETE', `${API}/probe-device-profiles/${q.id}`), t('Gelöscht'), async () => { m.close(); await loadDevProfiles(); done?.(); paint(); });
    } }, t('Löschen …'))] : [];
    const m = ro ? openModal({ title: t(q.name), body, footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Schließen')), data.canTests ? h('button', { class: 'btn primary', onclick: () => { m.close(); devProfileDialog({ ...q, id: null, builtin: false, key: null, name: t('{0} (Kopie)', t(q.name)) }, done); } }, t('Kopieren …')) : null].filter(Boolean) })
      : modal(q.id ? t('Geräteprofil bearbeiten') : t('Geräteprofil anlegen'), body, t('Speichern'), mm => run(() => api(q.id ? 'PUT' : 'POST', q.id ? `${API}/probe-device-profiles/${q.id}` : `${API}/probe-device-profiles`, {
        name: name.value, tenant_id: tenant.value || null, kinds: [...kinds], ping: ping.checked, snmp: snmpSel.value === '-' ? null : snmpSel.value === '' ? '' : Number(snmpSel.value),
        api: apiSel.value ? { profile_id: Number(apiSel.value), url: url.value, auth: auth.value, auth_name: authName.value, auth_prefix: prefix.value, verify_tls: tls.checked } : null
      }), t('Gespeichert'), async () => { mm.close(); await loadDevProfiles(); done?.(); paint(); }), { extra });
  }

  // ---------- Messprofile: fertige Werte für eine Geräteart (mitgeliefert oder eigene) ----------
  function profilesView() {
    const list = kit.profilesNow().filter(q => !q.tenant_id || visibleTenant(q.tenant_id));
    // beide Tabellen mit denselben Spaltenbreiten – sie stehen genau untereinander
    const tbl = (kind, title) => scopedProfiles({
      key: `mprof:${kind}`, kind: 'measure', title, list: list.filter(q => q.kind === kind),
      columns: [
        { key: 'name', label: t('Profil'), w: '26%', get: q => [q.name, tenantNameOf(q.tenant_id)].filter(Boolean).join(' '), sort: q => q.name.toLowerCase() },
        { key: 'origin', label: t('Herkunft'), w: '12%', get: q => (q.builtin ? 'b' : 'o'), options: [['b', t('mitgeliefert')], ['o', t('eigenes')]] },
        { key: 'what', label: kind === 'api' ? t('Abfrage') : t('Art'), w: '18%', get: q => (kind === 'api' ? [q.path || '/', q.auth && q.auth !== 'none' ? ` · ${q.auth === 'header' ? q.auth_name : q.auth}` : ''].join('') : q.no_interfaces ? t('nur Werte') : t('Interfaces + Werte')) },
        { key: 'values', label: t('Werte'), get: q => q.values.map(v => v.label).join(' · ') },
        { key: 'used', label: t('Im Einsatz'), cls: 'num', w: '90px', get: q => String(q.used || 0), sort: q => q.used || 0 },
        { key: 'act', filter: false, w: '90px' }
      ],
      row: q => h('tr', { class: 'row', title: q.builtin ? t('Ansehen') : t('Bearbeiten'), onclick: () => profileDialog(q) },
        h('td', {}, q.name, tenantChip(q.tenant_id)),
        h('td', { class: 'small' }, q.builtin ? h('span', { class: 'chip tiny', title: t('mitgeliefert – zum Anpassen kopieren') }, t('mitgeliefert')) : h('span', { class: 'muted' }, t('eigenes'))),
        h('td', { class: 'mono small' }, kind === 'api' ? [q.path || '/', q.auth && q.auth !== 'none' ? ` · ${q.auth === 'header' ? q.auth_name : q.auth}` : ''].join('') : q.no_interfaces ? t('nur Werte') : t('Interfaces + Werte')),
        h('td', { class: 'small' }, q.values.map(v => v.label).join(' · ')),
        h('td', { class: 'num' }, String(q.used || 0)),
        h('td', { class: 'nowrap' }, h('button', { class: 'link-btn', onclick: e => { e.stopPropagation(); profileDialog({ ...q, id: null, builtin: false, name: t('{0} (Kopie)', q.name) }); } }, t('Kopieren'))))
    });
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-file-cog-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Messprofile')), h('span', { class: 'dt-name' }, t('welche Werte eine Geräteart liefert'))),
        h('div', { class: 'net-chips' },
          h('button', { class: 'btn small-btn', onclick: () => profileDialog({ kind: 'api' }) }, t('API-Profil anlegen …')),
          h('button', { class: 'btn small-btn', onclick: () => profileDialog({ kind: 'snmp' }) }, t('SNMP-Profil anlegen …')))),
      helpBox(h('p', {}, t('Ein Messprofil legt fest, welche Werte von einer Geräteart abgefragt werden – bei API mit Pfad und Anmeldeart, bei SNMP mit OIDs. Im Test wählt man das Profil und trägt nur noch Adresse und Zugangsdaten ein. Ändert man ein eigenes Profil, gilt das sofort für alle Tests damit.')), h('p', {}, t('Jeder Wert zählt zu einer Health-Dimension (Ressourcen, Schnittstellen, Funktion …). Welche Tests ein Gerät insgesamt bekommt, legen die Geräteprofile fest.'))),
      ...tbl('api', t('API (JSON/XML)')), ...tbl('snmp', 'SNMP'));
  }
  function profileDialog(q) {
    const ro = !!q.builtin;
    const isNew = !q.id;
    const kind = q.kind;
    const name = input(q.name || '', { placeholder: kind === 'api' ? t('z. B. Synology DSM') : t('z. B. HP ProCurve') });
    const tenant = selectEl(tenantOptions(), String(q.tenant_id ?? (ctx.viewTenant?.() || '')));
    const hint = input(q.hint || '', { placeholder: t('optional: Hinweis für den Test, z. B. wo es den Schlüssel gibt') });
    const path = input(q.path || '', { class: 'mono', placeholder: '/api/status' });
    const auth = selectEl([['none', t('ohne Anmeldung')], ['header', t('Schlüssel in Kopfzeile')], ['bearer', t('Bearer-Token')], ['basic', t('Benutzer und Kennwort (Basic)')], ['query', t('Schlüssel in der Adresse')]], q.auth || 'none');
    const authName = input(q.auth_name || '', { class: 'mono', placeholder: 'X-API-Key' });
    const prefix = input(q.auth_prefix || '', { class: 'mono', placeholder: t('optional') });
    const format = selectEl([['auto', t('automatisch')], ['json', 'JSON'], ['xml', 'XML'], ['text', t('Text')]], q.format || 'auto');
    const noIf = h('input', { type: 'checkbox', checked: !!q.no_interfaces });
    let doc = null;
    const ed = kit.valuesEditor({ kind, values: q.values || [], preview: () => doc });
    const tools = kind === 'api'
      ? kit.responsePanel({ probes: data.probes, preferIds: () => [], format: () => format.value,
        jobBody: () => { const u = sampleUrl.value.trim(); return { kind: 'api_sample', params: { url: u && !/^https?:\/\/[^/]+\/./.test(u) ? `${u.replace(/\/$/, '')}${path.value}` : u, auth: auth.value, auth_name: authName.value, auth_prefix: prefix.value, user: sampleUser.value, secret: sampleSecret.value, verify_tls: false, format: format.value } }; },
        onPick: c => ed.add(c), onDoc: fetch => { doc = fetch; ed.refreshPreview(); } })
      : kit.snmpTools({ probes: data.probes, preferIds: () => [], ifField: input(''), jobBody: () => ({ params: { host: sHost.value, port: 161, version: '2c', community: sComm.value } }), onPick: c => ed.add(c) });
    const sampleUrl = input('', { class: 'mono', placeholder: 'https://gerät' });
    const sampleUser = input('', { class: 'mono', autocomplete: 'off' });
    const sampleSecret = input('', { type: 'password', autocomplete: 'new-password' });
    const sHost = input('', { class: 'mono', placeholder: '192.168.5.1' });
    const sComm = input('', { type: 'password', autocomplete: 'new-password', placeholder: 'public' });
    const body = h('div', { class: 'dns-form' },
      ro ? h('div', { class: 'dhcp-msg' }, t('Mitgeliefertes Profil – zum Anpassen „Kopieren“ wählen.')) : null,
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)),
      field(t('Hinweis'), hint),
      kind === 'api' ? [h('div', { class: 'ipam-two' }, field(t('Pfad'), path, t('wird an die Adresse im Test angehängt')), field(t('Format'), format)),
        h('div', { class: 'ipam-three dns-three' }, field(t('Anmeldung'), auth), field(t('Name des Schlüssels'), authName, t('bei Kopfzeile oder Adresse')), field(t('Vor den Schlüssel setzen'), prefix))] : h('label', { class: 'check-row' }, noIf, h('span', {}, t('Keine Interfaces abfragen (nur diese Werte)'))),
      ro ? null : h('details', { class: 'dhcp-howto' }, h('summary', {}, kind === 'api' ? t('An einem Gerät ausprobieren') : t('An einem Gerät erkunden')),
        kind === 'api' ? h('div', { class: 'ipam-three dns-three' }, field(t('Adresse'), sampleUrl), field(t('Benutzer'), sampleUser), field(t('Schlüssel / Kennwort'), sampleSecret, t('nur für diesen Versuch, wird nicht gespeichert')))
          : h('div', { class: 'ipam-two' }, field(t('Gerät'), sHost), field(t('Community'), sComm, t('nur für diesen Versuch, wird nicht gespeichert'))),
        tools),
      h('div', { class: 'section-title' }, t('Werte')), ed.el);
    if (ro) for (const el of body.querySelectorAll('input, select, textarea, .pv-editor button')) el.disabled = true;
    const extra = !isNew && !ro ? [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Profil löschen'), message: t('„{0}“ löschen?', q.name) }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-profiles/${q.id}`), t('Gelöscht'), refresh);
    } }, t('Löschen …'))] : [];
    const collect = () => ({ kind, name: name.value, tenant_id: tenant.value || null, hint: hint.value, values: ed.get(), path: path.value, auth: auth.value, auth_name: authName.value, auth_prefix: prefix.value, format: format.value, no_interfaces: noIf.checked });
    const m = ro ? openModal({ title: q.name, body, wide: true })
      : modal(isNew ? t('Messprofil anlegen') : t('Messprofil bearbeiten'), body, t('Speichern'), mm => run(() => api(isNew ? 'POST' : 'PUT', isNew ? `${API}/probe-profiles` : `${API}/probe-profiles/${q.id}`, collect()), t('Gespeichert'), async () => { mm.close(); await refresh(); }), { wide: true, extra });
  }

  // ---------- Standortgruppen ----------

  function groupsView() {
    const list = groups();
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-folder-multiple-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Standortgruppen')), h('span', { class: 'dt-name' }, t('Sicht über mehrere Standorte'))),
        h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn', onclick: () => groupDialog() }, t('Gruppe anlegen …')))),
      helpBox(h('p', {}, t('Fasst Standorte zusammen, z. B. „Filialen Süd“. Das Dashboard zeigt je Gruppe den Zustand ihrer Probes; Tests lassen sich einer ganzen Gruppe zuweisen.'))),
      list.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Gruppe')), h('th', {}, t('Standorte')), h('th', { class: 'num' }, t('Probes')))),
        h('tbody', {}, list.map(g => h('tr', { class: 'row', onclick: () => groupDialog(g) }, h('td', {}, g.name, tenantChip(g.tenant_id)), h('td', { class: 'small' }, g.location_ids.map(locName).join(', ') || '–'),
          h('td', { class: 'num mono' }, String(data.probes.filter(p => p.location_id && g.location_ids.includes(p.location_id)).length))))))) : h('div', { class: 'ipam-empty muted' }, t('Noch keine Gruppe.')));
  }
  function groupDialog(g = null) {
    const name = input(g?.name || '');
    const tenant = selectEl(tenantOptions(), String(g?.tenant_id ?? ''));
    // nur Standorte des gewählten Mandanten (und globale); mit Suchfeld
    const pl = pickList([...model().locations.values()].sort((a, b) => a.name.localeCompare(b.name)).map(l => [l.id, locName(l.id), l.tenant_id]), g?.location_ids || [], { tall: true });
    const set = pl.set;
    const locs = pl.el;
    tenant.addEventListener('change', () => pl.setTenant(tenant.value || null));
    pl.setTenant(tenant.value || null);
    const extra = g ? [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Gruppe löschen'), message: t('„{0}“ löschen? Standorte und Probes bleiben.', g.name) }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probe-groups/${g.id}`), t('Gelöscht'), refresh);
    } }, t('Löschen …'))] : [];
    const m = modal(g ? t('Gruppe bearbeiten') : t('Gruppe anlegen'), h('div', { class: 'dns-form' }, h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)), field(t('Standorte'), locs)),
      t('Speichern'), mm => run(() => api(g ? 'PUT' : 'POST', g ? `${API}/probe-groups/${g.id}` : `${API}/probe-groups`, { name: name.value, tenant_id: tenant.value || null, location_ids: [...set] }), t('Gespeichert'), async () => { mm.close(); await refresh(); }), { extra });
  }

  // ---------- Einrichtung ----------

  function installCommands(code, base, insecure, pub) {
    const k = insecure ? 'k' : '';
    const q = [insecure ? 'k=1' : '', pub ? 'pub=1' : ''].filter(Boolean).join('&');
    const url = `${base}/probe-install/${code}/get.sh${q ? `?${q}` : ''}`;
    // Docker: gleicher Befehl für neu und „Neu einrichten“ – ein neuer Code richtet die Probe im selben Volume neu ein
    const image = data.probeImage || 'ghcr.io/blugger77/leitstand-probe:latest';
    const docker = ['docker rm -f leitstand-probe 2>/dev/null\ndocker run -d --name leitstand-probe --restart unless-stopped',
      '--network host --cap-add NET_RAW -v leitstand-probe:/data',
      `-e LEITSTAND_URL='${base}' -e LEITSTAND_CODE='${code}'`,
      ...(insecure ? ['-e LEITSTAND_INSECURE_PIN=1'] : []),
      image].join(' \\\n  ');
    return {
      proxmox: `bash <(curl -fsSL${k} '${url}')`,
      debian: `curl -fsSL${k} '${url}' | bash -s -- --here`,
      docker
    };
  }
  function enrollBox(p, enroll) {
    // Wo steht die Probe? Im eigenen Netz meldet sie sich über die Adresse, unter der du den Leitstand gerade öffnest;
    // an einem anderen Standort über die öffentliche Adresse (Einrichtung)
    const pubUrl = data.publicUrl && data.publicUrl !== location.origin ? data.publicUrl : '';
    const where = selectEl([['in', t('im eigenen Netz – über {0}', location.origin)], ...(pubUrl ? [['pub', t('an einem anderen Standort – über {0}', pubUrl)]] : [])], 'in');
    const insecure = h('input', { type: 'checkbox' });
    const out = h('div', {});
    const draw = () => {
      const pub = where.value === 'pub';
      const c = installCommands(enroll.code, pub ? pubUrl : location.origin, insecure.checked, pub);
      put(out,
        h('div', { class: 'section-title' }, t('Auf dem Proxmox-Host (legt einen LXC an)')), code(c.proxmox),
        h('div', { class: 'section-title' }, t('Oder direkt auf einem Debian/Ubuntu-Rechner')), code(c.debian),
        h('div', { class: 'section-title' }, t('Oder als Docker-Container (z. B. Opengear Operations Manager, NAS)')), code(c.docker),
        h('p', { class: 'muted small' }, t('Das Volume „leitstand-probe“ behält Schlüssel und Messpuffer; derselbe Befehl mit neuem Code richtet die Probe neu ein. Zustand: docker exec leitstand-probe probe-info')));
    };
    insecure.addEventListener('change', draw);
    where.addEventListener('change', draw);
    draw();
    return h('div', { class: 'dns-form' },
      helpBox(h('p', {}, t('Als root ausführen. Der Code gilt bis {0} und nur für eine Einrichtung; danach hat die Probe ihren eigenen Schlüssel.', zf(enroll.expires))),
        pubUrl ? null : h('p', { class: 'muted' }, t('Für Standorte außerhalb: unter Einrichtung die öffentliche Adresse eintragen.'))),
      field(t('Wo steht die Probe?'), where, t('Die Probe meldet sich künftig über diese Adresse beim Leitstand.')),
      h('label', { class: 'check-row' }, insecure, h('span', {}, t('Leitstand hat ein selbst signiertes Zertifikat'), h('div', { class: 'muted small' }, t('Die Probe merkt sich beim Einrichten den Fingerabdruck und nimmt danach nur noch genau dieses Zertifikat an.')))),
      out);
  }
  function showEnroll(p, enroll) {
    const m = openModal({ title: t('Probe „{0}“ einrichten', p.name), body: enrollBox(p, enroll), wide: true });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, h('span', { class: 'tb-space' }), h('button', { class: 'btn primary', onclick: () => m.close() }, t('Fertig'))));
  }
  function createProbeDialog() {
    const name = input('', { placeholder: 'probe1' });
    const tenant = selectEl(tenantOptions(), String(ctx.viewTenant?.() || ''));
    let loc = selectEl(locOptions(tenant.value ? Number(tenant.value) : null), '');
    const locHolder = h('div', {}, loc);
    // Standorte passend zum Mandanten
    tenant.addEventListener('change', () => { loc = selectEl(locOptions(tenant.value ? Number(tenant.value) : null), ''); locHolder.replaceChildren(loc); });
    const desc = input('', { placeholder: t('optional, z. B. im Rack auf proxmox') });
    const body = h('div', { class: 'dns-form' }, h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)), field(t('Standort'), locHolder), field(t('Beschreibung'), desc));
    modal(t('Probe anlegen'), body, t('Anlegen'), mm => run(() => api('POST', `${API}/probes`, { name: name.value, tenant_id: tenant.value || null, location_id: loc.value || null, description: desc.value }), null, async r => {
      mm.close();
      await refresh();
      showEnroll(r.probe, r.enroll);
    }));
  }
  // Typ einer Probe: selbst eingetragen, sonst vom Agent erkannt (Virtualisierung, Modell); mit Symbol
  const VIRT = () => ({ lxc: t('LXC-Container'), 'lxc-libvirt': t('LXC-Container'), docker: t('Docker-Container'), podman: t('Podman-Container'), 'systemd-nspawn': t('nspawn-Container'), openvz: t('OpenVZ-Container'),
    kvm: t('VM (KVM)'), qemu: t('VM (QEMU)'), vmware: t('VM (VMware)'), microsoft: t('VM (Hyper-V)'), oracle: t('VM (VirtualBox)'), xen: t('VM (Xen)'), wsl: 'WSL' });
  const platformIcon = txt => {
    const l = String(txt || '').toLowerCase();
    return /raspberry|rasp|pi ?[345]/.test(l) ? 'mdi-raspberry-pi' : /docker|podman/.test(l) ? 'mdi-docker' : /lxc|container|nspawn|openvz/.test(l) ? 'mdi-cube-outline'
      : /vm|kvm|qemu|vmware|hyper-v|virtualbox|xen|proxmox/.test(l) ? 'mdi-monitor-dashboard' : l ? 'mdi-server' : 'mdi-help-circle-outline';
  };
  function detectedPlatform(p) {
    const pl = p.health?.platform || {};
    if (pl.model && /raspberry/i.test(pl.model)) return pl.model.replace(/\s+Rev\s+[\d.]+$/i, '');
    if (pl.virt) return VIRT()[pl.virt] || pl.virt;
    const hw = [pl.vendor, pl.model].filter(v => v && !/to be filled|default string|system product name/i.test(v)).join(' ');
    return hw || (p.health?.agent ? t('Hardware') : '');
  }
  const platformOf = p => { const own = (p.platform || '').trim(); const det = detectedPlatform(p); const label = own || det; return { label, own: !!own, det, icon: platformIcon(label) }; };
  const AREA_SUGGEST = ['Core', 'Edge'];
  const areasInUse = () => [...new Set([...(data.areas || []).map(a => a.name), ...data.probes.map(p => (p.area || '').trim()).filter(Boolean)])];
  function probeDialog(p) {
    const name = input(p.name);
    const tenant = selectEl(tenantOptions(), String(p.tenant_id ?? ''));
    const loc = selectEl(locOptions(p.tenant_id), String(p.location_id ?? ''));
    const desc = input(p.description || '');
    const disabled = h('input', { type: 'checkbox', checked: p.disabled });
    const dlA = `probe-area-${Math.random().toString(36).slice(2, 7)}`; const dlP = `${dlA}-p`;
    const area = input(p.area || '', { list: dlA, placeholder: t('z. B. Core oder Edge') });
    const det = detectedPlatform(p);
    const plat = input(p.platform || '', { list: dlP, placeholder: det ? t('erkannt: {0}', det) : t('z. B. LXC Proxmox, Raspberry Pi 4') });
    const lists = [h('datalist', { id: dlA }, [...new Set([...areasInUse(), ...AREA_SUGGEST])].map(v => h('option', { value: v }))),
      h('datalist', { id: dlP }, [...new Set([...data.probes.map(q => q.platform).filter(Boolean), 'LXC (Proxmox)', 'VM (Proxmox)', 'Raspberry Pi 4', 'Raspberry Pi 5', 'Docker', 'Mini-PC'])].map(v => h('option', { value: v })))];
    const extra = [h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: t('Probe löschen'), message: t('„{0}“ mit allen Messwerten löschen? Der Agent auf der Probe wird danach abgewiesen – den Container selbst löschst du auf dem Proxmox-Host.', p.name) }))) return;
      m.close();
      run(() => api('DELETE', `${API}/probes/${p.id}`), t('Gelöscht'), async () => { section = 'dash'; await refresh(); });
    } }, t('Löschen …'))];
    const m = modal(t('Probe bearbeiten'), h('div', { class: 'dns-form' }, h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Mandant'), tenant)), field(t('Standort'), loc),
      h('div', { class: 'ipam-two' }, field(t('Einsatzbereich'), area, t('gliedert die Probes in der Seitenleiste, z. B. Core (große Probes im Rechenzentrum) und Edge (kleine Probes draußen)')),
        field(t('Typ'), plat, det ? t('leer lassen, dann gilt der erkannte Typ: {0}', det) : t('leer lassen, dann erkennt ihn der Agent (ab 1.5.8)'))), lists, field(t('Beschreibung'), desc),
      h('label', { class: 'check-row' }, disabled, h('span', {}, t('Gesperrt'), h('div', { class: 'muted small' }, t('Meldungen dieser Probe werden abgewiesen (z. B. Gerät verloren).'))))),
    t('Speichern'), mm => run(() => api('PUT', `${API}/probes/${p.id}`, { name: name.value, tenant_id: tenant.value || null, location_id: loc.value || null, description: desc.value, disabled: disabled.checked, area: area.value, platform: plat.value }), t('Gespeichert'), async () => { mm.close(); await refresh(); }), { extra });
  }
  function reEnrollDialog(p) {
    const revoke = h('input', { type: 'checkbox' });
    modal(p.enrolled ? t('Probe neu einrichten') : t('Einrichtungsbefehl'), h('div', { class: 'dns-form' },
      h('p', {}, p.enrolled ? t('Erzeugt einen neuen Einrichtungscode (24 Stunden gültig), z. B. für einen neu aufgesetzten Container. Die Messwerte bleiben.') : t('Erzeugt einen neuen Einrichtungscode (24 Stunden gültig).')),
      p.enrolled ? h('label', { class: 'check-row' }, revoke, h('span', {}, t('Bisherigen Schlüssel sofort sperren'), h('div', { class: 'muted small' }, t('Die laufende Probe wird abgewiesen, bis sie neu eingerichtet ist – z. B. wenn der Schlüssel in falsche Hände geraten sein könnte.')))) : null),
    t('Code erzeugen'), mm => run(() => api('POST', `${API}/probes/${p.id}/enroll`, { revoke: revoke.checked }), null, async r => { mm.close(); await refresh(); showEnroll(p, r); }));
  }

  // ---------- Einsatzbereiche: Gliederung der Probes (z. B. Core/Edge) verwalten ----------
  const areaPick = new Set();
  function areasView() {
    const ars = data.areas || [];
    const wrap = h('div', { class: 'ipam-detail' });
    const reload = async () => { await refresh(); };
    const areaDialog = a => {
      const name = input(a?.name || '', { placeholder: t('z. B. Core oder Edge') });
      const desc = input(a?.description || '', { placeholder: t('z. B. große Probes im Rechenzentrum') });
      // Mandant des Bereichs (fest nach dem Anlegen); global = für alle nicht autarken Mandanten
      const tenant = selectEl(tenantOptions(), String(a ? a.tenant_id ?? '' : ctx.viewTenant?.() || ''));
      if (a || ctx.viewTenant?.()) tenant.disabled = true;
      modal(a ? t('Einsatzbereich bearbeiten') : t('Einsatzbereich anlegen'), h('div', { class: 'dns-form' },
        h('div', { class: 'ipam-two' }, field(t('Name'), name, a && a.probes ? t('Umbenennen ändert den Bereich bei allen {0} Probes mit.', a.probes) : ''), field(t('Mandant'), tenant)),
        field(t('Beschreibung'), desc, t('erscheint beim Darüberfahren in der Seitenleiste'))),
      t('Speichern'), mm => run(() => api(a ? 'PUT' : 'POST', `${API}/probe-areas${a ? `/${a.id}` : ''}`, { name: name.value, description: desc.value, ...(a ? {} : { tenant_id: tenant.value || null }) }), t('Gespeichert'), async () => { mm.close(); await reload(); }));
      requestAnimationFrame(() => name.focus());
    };
    const delArea = async a => {
      if (!(await confirmDialog({ title: t('Einsatzbereich löschen'), message: a.probes ? t('„{0}“ löschen? Die {1} Probes darin stehen danach unter „ohne Einsatzbereich“ – sonst ändert sich an ihnen nichts.', a.name, a.probes) : t('„{0}“ löschen?', a.name) }))) return;
      run(() => api('DELETE', `${API}/probe-areas/${a.id}`), t('Gelöscht'), reload);
    };
    const move = (i, d) => { const ids = ars.map(a => a.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; run(() => api('POST', `${API}/probe-areas/order`, { ids }), null, reload); };
    // beide Tabellen mit denselben Breiten für die ersten Spalten – sie stehen untereinander
    const W1 = '104px'; const W2 = '26%';
    const areaTable = ars.length ? columnTable(h, 'areas', {
      items: ars, cls: 'probe-area-tbl',
      columns: [
        { key: 'order', label: t('Reihenfolge'), cls: 'num', w: W1, filter: false, sortable: false },
        { key: 'name', label: t('Einsatzbereich'), w: W2, get: a => a.name },
        { key: 'desc', label: t('Beschreibung'), get: a => a.description || '' },
        { key: 'probes', label: t('Probes'), cls: 'num', w: '90px', get: a => String(a.probes), sort: a => a.probes },
        { key: 'act', filter: false, w: '90px' }
      ],
      // Verschieben nur in der ungefilterten, unsortierten Liste
      row: (a, { plain }) => { const i = ars.indexOf(a); return h('tr', { class: 'row', onclick: () => areaDialog(a) },
        h('td', { class: 'num nowrap' }, h('div', { class: 'probe-row-acts' },
          h('button', { class: 'icon-btn', title: plain ? t('nach oben') : t('zum Verschieben Filter und Sortierung aufheben'), disabled: !plain || i === 0, onclick: e => { e.stopPropagation(); move(i, -1); } }, icon('mdi-chevron-up', '', 'sm')),
          h('button', { class: 'icon-btn', title: plain ? t('nach unten') : t('zum Verschieben Filter und Sortierung aufheben'), disabled: !plain || i === ars.length - 1, onclick: e => { e.stopPropagation(); move(i, 1); } }, icon('mdi-chevron-down', '', 'sm')))),
        h('td', {}, h('strong', {}, a.name)),
        h('td', { class: 'muted small' }, a.description || '–'),
        h('td', { class: 'num' }, String(a.probes)),
        h('td', { class: 'num nowrap' }, h('div', { class: 'probe-row-acts' },
          h('button', { class: 'icon-btn', title: t('Bearbeiten'), onclick: e => { e.stopPropagation(); areaDialog(a); } }, icon('mdi-pencil-outline', '', 'sm')),
          h('button', { class: 'icon-btn', title: t('Löschen …'), onclick: e => { e.stopPropagation(); delArea(a); } }, icon('mdi-delete-outline', '', 'sm'))))); }
    }).el
      : h('div', { class: 'ipam-empty muted' }, t('Noch keine Einsatzbereiche – lege z. B. „Core“ und „Edge“ an.'));
    // Probes: Einsatzbereich und Typ direkt ändern, mehrere gemeinsam zuweisen
    const ps = data.probes;
    for (const id of [...areaPick]) if (!ps.some(p => p.id === id)) areaPick.delete(id);
    const areaOpts = () => [['', t('ohne Einsatzbereich')], ...ars.map(a => [a.name, a.name])];
    const bar = h('div', { class: 'probe-pick-bar' });
    const tableBox = h('div', {});
    const bulk = async (body, msg) => run(() => api('POST', `${API}/probes/bulk`, { ids: [...areaPick], ...body }), msg, async () => { areaPick.clear(); await reload(); });
    const paintBar = () => {
      const n = areaPick.size;
      const sel = selectEl([['', t('Einsatzbereich wählen …')], ...areaOpts().map(([v, l]) => [v === '' ? '__none' : v, l])], '');
      sel.addEventListener('change', () => { if (!sel.value) return; bulk({ area: sel.value === '__none' ? '' : sel.value }, t('{0} Probes zugewiesen', n)); });
      put(bar, n ? [h('span', { class: 'small' }, t('{0} ausgewählt', n)), sel,
        h('button', { class: 'btn small-btn', onclick: () => {
          const plat = input('', { placeholder: t('z. B. LXC Proxmox, Raspberry Pi 4') });
          modal(t('Typ für {0} Probes', n), h('div', { class: 'dns-form' }, field(t('Typ'), plat, t('leer lassen, dann gilt wieder der vom Agent erkannte Typ'))),
            t('Übernehmen'), mm => { mm.close(); bulk({ platform: plat.value }, t('{0} Probes geändert', n)); });
        } }, t('Typ setzen …')),
        h('button', { class: 'link-btn small', onclick: () => { areaPick.clear(); paintBar(); paintTable(); } }, t('Auswahl aufheben'))]
        : h('span', { class: 'muted small' }, t('Probes ankreuzen, um sie gemeinsam einem Einsatzbereich zuzuweisen oder ihren Typ zu setzen.')));
    };
    let probeTbl = null;
    const paintTable = () => { if (probeTbl) probeTbl.paint(); };
    probeTbl = columnTable(h, 'area-probes', {
      items: () => ps, cls: 'probe-area-probes',
      columns: [
        { key: 'pick', cls: 'pick', w: W1, filter: false, sortable: false, label: list => h('input', { type: 'checkbox', title: t('alle angezeigten wählen'), checked: list.length > 0 && list.every(p => areaPick.has(p.id)), onchange: e => { for (const p of list) { if (e.target.checked) areaPick.add(p.id); else areaPick.delete(p.id); } paintBar(); paintTable(); } }) },
        { key: 'name', label: t('Probe'), w: W2, get: p => p.name },
        { key: 'loc', label: t('Standort'), get: p => (p.location_id ? locName(p.location_id) : '') },
        { key: 'area', label: t('Einsatzbereich'), w: '22%', get: p => p.area || '__none', options: areaOpts().map(([v, l]) => [v === '' ? '__none' : v.toLowerCase(), l]), match: (p, v) => (p.area || '__none').toLowerCase() === v },
        { key: 'plat', label: t('Typ'), w: '22%', get: p => p.platform || detectedPlatform(p) || '' }
      ],
      row: p => {
        const sel = selectEl(areaOpts(), p.area || '');
        sel.addEventListener('change', () => run(() => api('PUT', `${API}/probes/${p.id}`, { area: sel.value }), t('Gespeichert'), reload));
        const det = detectedPlatform(p);
        const plat = input(p.platform || '', { placeholder: det ? t('erkannt: {0}', det) : t('vom Agent ab 1.5.8'), class: 'probe-area-plat' });
        plat.addEventListener('change', () => run(() => api('PUT', `${API}/probes/${p.id}`, { platform: plat.value }), t('Gespeichert'), reload));
        const pf = platformOf(p);
        return h('tr', {},
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: areaPick.has(p.id), onchange: e => { if (e.target.checked) areaPick.add(p.id); else areaPick.delete(p.id); paintBar(); } })),
          h('td', { class: 'nowrap' }, dot(p), ' ', h('span', { class: 'probe-side-plat', title: pf.label }, icon(pf.icon, '', 'xs')), ` ${p.name}`),
          h('td', { class: 'small muted' }, p.location_id ? locName(p.location_id) : '–'),
          h('td', {}, sel),
          h('td', {}, plat));
      }
    });
    tableBox.append(probeTbl.el);
    paintBar();
    put(wrap,
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-file-tree-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Einsatzbereiche')), h('span', { class: 'dt-name' }, t('Gliederung der Probes in der Seitenleiste'))),
        h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn primary', onclick: () => areaDialog(null) }, t('Einsatzbereich anlegen …')))),
      helpBox(h('p', {}, t('Einsatzbereiche gliedern die Probes in der Seitenleiste, z. B. „Core“ für große Probes im Rechenzentrum und „Edge“ für kleine Probes draußen. Die Reihenfolge hier gilt auch in der Seitenleiste. Am Messen ändert ein Bereich nichts.'))),
      h('div', { class: 'section-title' }, t('Einsatzbereiche')), areaTable,
      h('div', { class: 'section-title' }, t('Probes zuordnen')), bar, tableBox);
    return wrap;
  }
  function setupView() {
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-cog-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Einrichtung')), h('span', { class: 'dt-name' }, t('Probes anlegen, Erreichbarkeit, Aufbewahrung'))),
        h('div', { class: 'net-chips' }, data.canAdmin ? h('button', { class: 'btn small-btn primary', onclick: () => createProbeDialog() }, t('Probe anlegen …')) : null)),
      h('div', { class: 'muted dns-loading' }, t('Lade …')));
    if (!data.canAdmin) { put(wrap, wrap.firstChild, h('div', { class: 'ipam-empty muted' }, t('Nur für Administratoren.'))); return wrap; }
    // Erreichbarkeit, Aufbewahrung und Schlüssel gelten für alle Mandanten: nur unter „Global“ mit globalem Admin-Recht
    if (!data.canSettings) {
      put(wrap, wrap.firstChild, h('div', { class: 'dhcp-msg' }, ctx.viewTenant?.()
        ? t('Erreichbarkeit, Aufbewahrung und Schlüssel gelten für alle Mandanten – zum Ändern oben auf „Global“ wechseln. Probes für diesen Mandanten legst du rechts oben an.')
        : t('Erreichbarkeit, Aufbewahrung und Schlüssel gelten für alle Mandanten und brauchen globale Admin-Rechte.')));
      return wrap;
    }
    api('GET', `${API}/probes/settings`).then(st => {
      if (!wrap.isConnected) return;
      const pub = input(st.public_url || '', { class: 'mono', placeholder: 'https://probes.example.com:8443' });
      const posUrl = input(st.position_url || '', { class: 'mono' });
      const sync = input(String(st.sync_s), { type: 'number', min: 15, max: 900, class: 'dns-num' });
      const keep = input(String(st.retention_days), { type: 'number', min: 1, max: 90, class: 'dns-num' });
      const raw = input(String(st.raw_days), { type: 'number', min: 2, max: 60, class: 'dns-num' });
      const daily = input(String(st.daily_years ?? 10), { type: 'number', min: 1, max: 30, class: 'dns-num' });
      const zones = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC', 'Europe/Vienna']; } })();
      const tzList = h('datalist', { id: 'probe-tz-list' }, ['UTC', ...zones].map(z => h('option', { value: z })));
      const lstz = input(st.timezone || '', { class: 'mono', list: 'probe-tz-list', autocomplete: 'off', placeholder: data.tz || 'Europe/Vienna' });
      const p2p = input(String(st.p2p_port ?? 8862), { type: 'number', min: 0, max: 65535, class: 'dns-num' });
      const auto = h('input', { type: 'checkbox', checked: st.auto_update !== false });
      const pending = data.probes.filter(p => !p.enrolled);
      put(wrap, wrap.firstChild,
        helpBox(h('p', {}, t('So funktioniert es: Eine Probe ist ein kleiner LXC (oder Rechner) mit dem Leitstand Probe-Agent. Sie baut die Verbindung zum Leitstand immer selbst auf (HTTPS, ausgehend), misst nach den zugewiesenen Tests und hält alle Ergebnisse lokal vor, bis der Leitstand sie bestätigt hat – auch tagelange Ausfälle gehen so nicht verloren.')),
          h('p', {}, t('Ablauf: „Probe anlegen …“ → angezeigten Befehl auf dem Proxmox-Host (oder direkt auf dem Rechner) ausführen → die Probe meldet sich hier.'))),
        h('div', { class: 'section-title' }, t('Erreichbarkeit')),
        h('div', { class: 'dns-form' },
          field(t('Öffentliche Adresse für Probes an anderen Standorten'), pub, t('z. B. https://probes.example.com:8443 – über Nginx Proxy Manager und eine Portweiterleitung der OPNsense. Probes im eigenen Netz brauchen sie nicht: sie melden sich über die Adresse, unter der du den Leitstand öffnest.')),
          helpBox(h('p', {}, t('Von außen dürfen nur diese zwei Pfade erreichbar sein – alles andere (Anmeldung, Netzplan, Startseite) bleibt intern:')),
            code('/api/probe-agent/\n/probe-install/'),
            h('p', {}, t('Beide kennen nur den Einmalcode bzw. den Schlüssel der jeweiligen Probe, begrenzen Fehlversuche je Adresse und geben sonst nichts heraus. Die Anleitung zeigt die passende Einstellung für Nginx Proxy Manager.')))),
        h('div', { class: 'section-title' }, t('Messung und Aufbewahrung')),
        h('div', { class: 'dns-form' },
          h('div', { class: 'dns-three' }, field(t('Meldung alle (Sekunden)'), sync, t('15 bis 900 – wie oft die Probes Ergebnisse schicken')), field(t('Puffer auf der Probe (Tage)'), keep, t('so lange hält die Probe Messungen, die der Leitstand noch nicht hat')), field(t('Einzelwerte im Leitstand (Tage)'), raw, t('danach bleiben Stundenwerte (gut ein Jahr)'))),
          h('div', { class: 'dns-three' }, field(t('Tageswerte im Leitstand (Jahre)'), daily, t('für Monats- und Jahresansichten – je Test und Probe nur eine Zeile am Tag')),
            field(t('Zeitzone des Leitstands'), lstz, t('für Standorte ohne eigene Zeitzone; leer = die des Containers ({0})', data.tz || 'Europe/Vienna')), tzList),
          field(t('Dienst für öffentliche Adresse und Ort'), posUrl, t('Die Probe fragt ihn alle 30 Minuten (JSON wie ipinfo.io). Leer = nicht abfragen.')),
          field(t('UDP-Port für Probe zu Probe'), p2p, t('Darauf beantworten die Probes signierte Pakete anderer Probes (höchstens 200 je Sekunde). 0 = aus.')),
          h('label', { class: 'check-row' }, auto, h('span', {}, t('Agents automatisch aktualisieren'), h('div', { class: 'muted small' }, t('Nach einem Leitstand-Update holen sich die Probes die neue Version selbst. Läuft sie nicht an, kehrt die Probe von selbst zur vorherigen zurück.')))),
          h('div', { class: 'dns-row' }, busyBtn(t('Speichern'), () => run(() => api('PUT', `${API}/probes/settings`, { public_url: pub.value, position_url: posUrl.value, sync_s: sync.value, retention_days: keep.value, raw_days: raw.value, daily_years: daily.value, timezone: lstz.value.trim(), p2p_port: p2p.value, auto_update: auto.checked }), t('Gespeichert'), refresh), 'btn primary'))),
        pending.length ? h('div', { class: 'section-title' }, t('Noch nicht eingerichtet')) : null,
        pending.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' }, h('tbody', {}, pending.map(p => h('tr', {},
          h('td', {}, p.name), h('td', { class: 'small muted' }, p.enroll_pending ? t('Code gültig bis {0}', zf(p.enroll_exp)) : t('kein gültiger Code')),
          h('td', {}, h('button', { class: 'link-btn', onclick: () => reEnrollDialog(p) }, t('Einrichtungsbefehl …')))))))) : null);
    }).catch(err => put(wrap, wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // ---------- Anleitung ----------
  let guideCache = null;
  let guideChapter = '';
  function guideView() {
    const nav = h('nav', { class: 'help-nav' });
    const content = h('div', { class: 'help-content dns-guide' }, h('div', { class: 'muted dns-loading' }, t('Lade Anleitung …')));
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-book-open-variant', '', 'sm'), h('span', { class: 'dt-net' }, t('Anleitung')), h('span', { class: 'dt-name' }, t('alles über Probes: Tests, Schichten, Diagramme, Grenzwerte, Baseline, Daten, Betrieb')))),
      h('div', { class: 'help-layout dns-guide-layout' }, nav, content));
    const l = lang();
    const show = doc => {
      const ch = doc.chapters.find(c => c.title === guideChapter) || doc.chapters[0];
      guideChapter = ch.title;
      put(nav, doc.chapters.map(c => h('button', { class: `help-link${c === ch ? ' on' : ''}`, onclick: () => { guideChapter = c.title; show(doc); } }, c.title)));
      put(content, ch === doc.chapters[0] ? h('div', { class: 'help-intro' }, mdBlocks(h, doc.intro)) : null, h('h3', {}, ch.title), ...mdBlocks(h, ch.lines));
      content.querySelectorAll('pre.help-code').forEach(pre => pre.replaceWith(code(pre.textContent)));
      content.scrollTop = 0;
    };
    (guideCache?.lang === l ? Promise.resolve(guideCache.doc) : fetch(`${API}/probes/guide?lang=${l}`, { credentials: 'same-origin' }).then(r => { if (!r.ok) throw new Error(t('Anleitung konnte nicht geladen werden')); return r.text(); })
      .then(text => { const doc = mdChapters(text); guideCache = { lang: l, doc }; return doc; }))
      .then(show).catch(err => put(content, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  // ---------- Seitenleiste ----------

  // Probes in der Seitenleiste, nach Bereich gegliedert (z. B. Core/Edge); Bereiche lassen sich zuklappen (gemerkt)
  const AREAS_CLOSED_KEY = 'leitstand.ipam.probes.areasClosed';
  function probeSideRows(ps) {
    const rowOf = (p, d = 1) => h('div', { class: `ipam-row k-net${section === `p:${p.id}` ? ' sel' : ''}`, style: { '--d': d }, onclick: () => setSection(`p:${p.id}`), title: [locName(p.location_id), p.last_seen ? t('zuletzt {0}', ago(p.last_seen)) : ''].filter(Boolean).join(' · ') },
          h('span', { class: 'caret none' }), dot(p), h('span', { class: 'probe-side-plat', title: platformOf(p).label || '' }, icon(platformOf(p).icon, '', 'xs')), h('span', { class: 'ipam-label' }, p.name), h('span', { class: 'dhcp-side-name probe-side-loc', title: locName(p.location_id) }, sideLoc(p.location_id)),
          p.updating ? h('span', { class: `mode-badge${p.update_stuck ? ' warn' : ''}`, title: p.update_stuck ? t('Update läuft nicht an') : t('Agent wird aktualisiert …') }, p.update_stuck ? '!' : h('span', { class: 'probe-spin' }))
            : p.agentOld ? h('span', { class: 'mode-badge muted', title: t('Agent-Update verfügbar') }, '↑') : null);
    // Reihenfolge wie unter „Einsatzbereiche“ festgelegt; leere Bereiche ohne sichtbare Probes erscheinen nicht
    const order = (data.areas || []).map(a => a.name.toLowerCase());
    const areas = [...new Set(ps.map(p => (p.area || '').trim()).filter(Boolean))].sort((a, b) => {
      const i = order.indexOf(a.toLowerCase()), j = order.indexOf(b.toLowerCase());
      return (i < 0 ? 1e6 : i) - (j < 0 ? 1e6 : j) || a.localeCompare(b, locale());
    });
    if (!areas.length) return ps.map(rowOf);
    const closed = new Set(lsGet(AREAS_CLOSED_KEY, []));
    const head = (key, label, list) => {
      const open = !closed.has(key);
      const off = list.filter(p => p.enrolled && !p.disabled && !p.online).length;
      const desc = (data.areas || []).find(a => a.name.toLowerCase() === key.toLowerCase())?.description;
      return h('div', { class: `ipam-row probe-area-head${list.some(p => `p:${p.id}` === section) && !open ? ' sel' : ''}`, style: { '--d': 1 }, title: [desc, open ? t('zuklappen') : t('aufklappen')].filter(Boolean).join(' – '),
        onclick: () => { if (open) closed.add(key); else closed.delete(key); lsSet(AREAS_CLOSED_KEY, [...closed]); paint(); } },
        h('span', { class: `caret${open ? ' open' : ''}` }, open ? '▾' : '▸'), h('span', { class: 'ipam-label' }, label),
        off ? h('span', { class: 'mode-badge warn', title: t('{0} Probes melden sich nicht', off) }, String(off)) : null,
        h('span', { class: 'ipam-sub' }, String(list.length)));
    };
    const out = [];
    for (const a of areas) { const list = ps.filter(p => (p.area || '').trim() === a); out.push(head(a, a, list)); if (!closed.has(a)) out.push(...list.map(p => rowOf(p, 2))); }
    const rest = ps.filter(p => !(p.area || '').trim());
    if (rest.length) { out.push(head('', t('ohne Einsatzbereich'), rest)); if (!closed.has('')) out.push(...rest.map(p => rowOf(p, 2))); }
    return out;
  }
  // Eingebettete Test-Ansichten (Monitoring › Geräte): bei jeder Änderung von Zeitraum, Ansicht, Vergleich … mitzeichnen
  const embeds = new Set();
  function paintEmbeds() { for (const f of [...embeds]) f(); }
  // Dieselbe Darstellung wie beim Aufklappen eines Tests unter Probes (Verlauf bzw. Kennzahlen, Werte, Interfaces) – für einen Test auf einer Probe
  function embedTest(el, probeId, testId) {
    let first = true;
    const draw = async () => {
      if (!first && !el.isConnected) { embeds.delete(draw); return; }
      first = false;
      if (!data.probes?.length) { try { await load(); } catch (err) { put(el, h('div', { class: 'kv-error' }, err.message)); return; } }
      loadInto(el, `${API}/probes/${probeId}`, d => {
        const x = (d.tests || []).find(y => y.id === testId);
        if (!x) { put(el, h('div', { class: 'muted small' }, t('Der Test läuft nicht auf dieser Probe.'))); return; }
        put(el, alertLine(x), boxMode[x.id] === 'kpi' ? kpiBox(d.probe, x) : seriesBox(d.probe, x, d.tests));
      }, err => put(el, h('div', { class: 'kv-error' }, err.message)));
    };
    embeds.add(draw);
    put(el, h('div', { class: 'muted small' }, t('Lade …')));
    draw();
  }
  function paint() {
    paintEmbeds();
    if (!container?.isConnected) return;
    const ps = probes();
    if (section.startsWith('p:') && !ps.some(p => `p:${p.id}` === section)) section = 'dash';
    // Zone der Anzeige: bei einer Probe die ihres Standorts, sonst (mehrere Probes) die des Browsers
    setSiteTz(section.startsWith('p:') ? ps.find(p => `p:${p.id}` === section)?.tz || data.tz : null);
    refreshRange();
    const item = (id, label, sub, iconName, extra = null) => h('div', { class: `ipam-row k-space${section === id || (id === 'tests' && section.startsWith('t:')) ? ' sel' : ''}`, style: { '--d': 0 }, onclick: () => setSection(id) },
      h('span', { class: 'caret none' }), icon(iconName, label, 'sm'), h('span', { class: 'ipam-label' }, label), extra, sub !== null && sub !== undefined ? h('span', { class: `ipam-sub${sub ? '' : ' zero'}` }, String(sub)) : null);
    const group = label => h('div', { class: 'dhcp-side-group muted small' }, label);
    const side = h('div', { class: 'ipam-side probe-side' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, t('Probes')), h('span', { class: 'tb-space' }),
        h('button', { class: `chip tiny probe-short${shortLoc ? ' on' : ''}`, title: shortLoc ? t('Standorte mit vollem Namen zeigen') : t('Standorte nur mit Kurzname zeigen'), onclick: () => { shortLoc = !shortLoc; try { localStorage.setItem(SHORT_KEY, shortLoc ? '1' : ''); } catch { /* egal */ } paint(); } }, t('Kurzname'))),
      h('div', { class: 'ipam-tree' },
        // Gliederung: Überblick · Probes · Messungen · Auswertung · Profile · Verwaltung – Zahlen rechtsbündig, auch 0
        group(t('Überblick')),
        item('dash', t('Dashboard'), null, 'mdi-view-dashboard-outline'),
        item('alerts', t('Alarme'), null, 'mdi-bell-alert-outline', data.alertsUnacked ? h('span', { class: 'mode-badge probe-ack-badge', title: t('{0} Alarme noch nicht quittiert', data.alertsUnacked) }, String(data.alertsUnacked)) : null),
        group(t('Probes')),
        ...probeSideRows(ps),
        ps.length ? null : h('div', { class: 'muted small reg-hint' }, t('noch keine')),
        group(t('Messungen')),
        item('tests', t('Tests'), tests().length, 'mdi-clipboard-pulse-outline'),
        item('packages', t('Testpakete'), (data.packages || []).length, 'mdi-package-variant-closed'),
        item('groups', t('Standortgruppen'), groups().length, 'mdi-folder-multiple-outline'),
        group(t('Auswertung')),
        item('boards', t('Dashboards'), (data.boards || []).length, 'mdi-view-dashboard-variant-outline'),
        item('charts', t('Diagramme'), (data.charts || []).length, 'mdi-chart-multiple'),
        group(t('Profile')),
        item('devprofiles', t('Geräteprofile'), devProfiles ? devProfiles.length : (!devProfilesP && loadDevProfiles().then(() => paint()), null), 'mdi-devices'),
        item('profiles', t('Messprofile'), kit.profilesNow().length, 'mdi-file-cog-outline'),
        item('thresholds', t('Grenzwert-Profile'), (data.thresholdProfiles || []).length, 'mdi-tune-variant'),
        group(t('Verwaltung')),
        data.canAdmin ? item('areas', t('Einsatzbereiche'), (data.areas || []).length, 'mdi-file-tree-outline') : null,
        data.canAdmin ? item('setup', t('Einrichtung'), null, 'mdi-cog-outline') : null,
        item('guide', t('Anleitung'), null, 'mdi-book-open-variant')),
      h('div', { class: 'muted small reg-hint' }, t('Probes melden sich selbst beim Leitstand und puffern ihre Messungen, wenn er nicht erreichbar ist.')));
    let main;
    if (section.startsWith('p:')) main = probeView(ps.find(p => `p:${p.id}` === section));
    else if (section === 'tests') main = testsView();
    else if (section.startsWith('t:')) main = resultsView(section.slice(2).split(',').map(Number));
    else if (section === 'groups') main = groupsView();
    else if (section === 'profiles') main = profilesView();
    else if (section === 'devprofiles') main = devProfilesView();
    else if (section === 'thresholds') main = thresholdsView();
    else if (section === 'alerts') main = alertsView();
    else if (section === 'boards') main = boardsView();
    else if (section === 'charts') main = chartsView();
    else if (section === 'packages') main = packagesView();
    else if (section === 'setup') main = setupView();
    else if (section === 'areas') main = areasView();
    else if (section === 'guide') main = guideView();
    else main = dashboardView();
    // Ansicht halten: Position sofort wieder setzen, und solange Diagramme noch laden, Platz freihalten –
    // sonst wird die Seite kurz kürzer und springt nach oben
    const old = container.querySelector('.ipam-detail');
    const sc = old?.scrollTop || 0;
    const oh = old?.scrollHeight || 0;
    container.replaceChildren(side, splitter, main);
    if (!gridEl()?.style.getPropertyValue('--probe-side-w')) restoreSideW();
    const d = container.querySelector('.ipam-detail');
    if (d && sc) {
      const gap = oh - d.scrollHeight;
      if (gap > 0) { const sp = h('div', { 'aria-hidden': 'true', style: { height: `${gap}px` } }); d.append(sp); setTimeout(() => sp.remove(), 2500); }
      d.scrollTop = sc;
    }
  }

  async function refresh() {
    try { await load(); paint(); } catch (err) { toast(err.message, 'error'); }
  }
  // Selbst aktualisieren (alle 30 s), solange der Bereich offen ist und niemand gerade etwas tut
  function startTimer() {
    clearInterval(timer);
    let n = 0;
    timer = setInterval(async () => {
      if (!container?.isConnected) { clearInterval(timer); return; }
      // alle 30 s – während ein Agent-Update läuft alle 5 s
      if (++n % 6 && !data.probes.some(p => p.updating && !p.update_stuck)) return;
      if (document.hidden || ctx.busy?.() || document.querySelector('.overlay .modal')) return;
      if (document.activeElement?.classList?.contains('probe-test-search')) return;
      if (section === 'setup' || section === 'guide') return;
      try { await load(); paint(); } catch { /* nächster Versuch */ }
    }, 5000);
  }

  return {
    render: el => { if (container !== el || !el.childElementCount) el.replaceChildren(h('div', { class: 'ipam-empty muted' }, t('Lade …'))); container = el; refresh(); startTimer(); },
    isBusy: () => section === 'setup',
    embedTest,
    showSection: s => setSection(s)
  };
}
