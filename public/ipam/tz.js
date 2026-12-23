// Zeitzone der Anzeige im Netzplan: gespeichert wird immer UTC, angezeigt wird
//   'site'    – Ortszeit: bei einer Probe die ihres Standorts, in Ansichten mit mehreren Probes die des Browsers,
//               sonst (DNS, DHCP, Netze, Protokoll …) die des Leitstands (Standard),
//   'browser' – die Zeitzone dieses Browsers,
//   'utc'     – UTC.
// Eine Einstellung für den ganzen Netzplan (je Browser gemerkt).
// Alle Zeitangaben tragen ihre Zone (z. B. „MEZ“, „UTC“), Tage/Wochen/Monate rechnen in der Zone der Anzeige
// (Sommerzeit inklusive: ein Tag hat dann 23 oder 25 Stunden).
import { locale } from './i18n.js';

const KEY = 'leitstand.ipam.probes.tzmode';
export const browserTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
let mode = (() => { try { const v = localStorage.getItem(KEY); return ['site', 'browser', 'utc'].includes(v) ? v : 'site'; } catch { return 'site'; } })();
let site = null; // Zeitzone des Standorts der gerade angezeigten Probe (null = mehrere Probes)
let scope = 'leitstand'; // was „Standort“ gerade heißt: 'probe' (eine Probe), 'multi' (mehrere Probes), 'leitstand'
let leitstand = null; // Zeitzone des Leitstands (vom Server)
const subs = new Set();
// Bescheid geben, wenn sich Zone oder Bereich ändern (z. B. das Kürzel in der Kopfleiste)
export const onTzChange = fn => { subs.add(fn); return () => subs.delete(fn); };
const notify = () => { for (const fn of subs) { try { fn(); } catch { /* egal */ } } };
export const setLeitstandTz = z => { leitstand = z || null; };
export const leitstandTz = () => leitstand || browserTz;
// Bereich: Probes setzen 'probe'/'multi' (mit Zone der Probe), alle anderen Bereiche 'leitstand'
export const setScope = (s, z = null) => { scope = s; site = s === 'probe' ? z || null : null; notify(); };
export const tzScope = () => scope;

export const tzMode = () => mode;
export const setTzMode = m => { mode = m; try { localStorage.setItem(KEY, m); } catch { /* egal */ } notify(); };
export const setSiteTz = z => { site = z || null; scope = z ? 'probe' : 'multi'; notify(); };
// Ortszeit des Bereichs: Probe → ihr Standort, mehrere Probes → keine, sonst der Leitstand
export const siteTz = () => (scope === 'probe' ? site : scope === 'leitstand' ? leitstandTz() : null);
// Zone der Anzeige
export const viewTz = () => (mode === 'utc' ? 'UTC' : mode === 'site' && siteTz() ? siteTz() : browserTz);

const cache = new Map();
const dtf = (opts, tz) => {
  const k = `${locale()}|${tz}|${JSON.stringify(opts)}`;
  let f = cache.get(k);
  if (!f) { f = new Intl.DateTimeFormat(locale(), { ...opts, timeZone: tz }); cache.set(k, f); if (cache.size > 300) cache.delete(cache.keys().next().value); }
  return f;
};
const ms = v => (v instanceof Date ? v.getTime() : typeof v === 'string' ? Date.parse(v) : v);
// formatieren wie toLocaleString, aber in der Zone der Anzeige (oder der angegebenen)
export const zf = (v, opts = { dateStyle: 'short', timeStyle: 'short' }, tz = viewTz()) => dtf(opts, tz).format(ms(v));
// Kurzname der Zone zu einem Zeitpunkt: „MEZ“/„MESZ“, „EST“, sonst „GMT+1“; UTC als „UTC“
export const zAbbr = (v = Date.now(), tz = viewTz()) => {
  if (tz === 'UTC' || tz === 'Etc/UTC') return 'UTC';
  const pick = f => f.formatToParts(ms(v)).find(p => p.type === 'timeZoneName')?.value || '';
  const own = pick(dtf({ timeZoneName: 'short' }, tz));
  // ohne eigenes Kürzel in der Sprache („GMT-5“): das gebräuchliche englische nehmen, wenn es eines gibt („EST“)
  if (/^(GMT|UTC)[+-]/.test(own)) { const en = pick(new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })); if (en && !/^(GMT|UTC)[+-]/.test(en)) return en; }
  return own || tz;
};
// Abstand der Zone zu UTC in ms (Osten positiv)
const partsF = new Map();
export const zOff = (v, tz = viewTz()) => {
  const t0 = ms(v);
  let f = partsF.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); partsF.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(t0).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(t0 / 1000) * 1000;
};
// Wandzeit-Felder in der Zone: Jahr, Monat (0–11), Tag, Stunde, Minute, Wochentag (0 = Sonntag)
export const zp = (v, tz = viewTz()) => {
  const d = new Date(ms(v) + zOff(v, tz));
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() };
};
// „lokale“ Zeitachse (Wandzeit als ms) → echter Zeitpunkt (mit Sommerzeit)
export const fromLocal = (local, tz = viewTz()) => { const g = local - zOff(local, tz); return local - zOff(g, tz); };
export const toLocal = (v, tz = viewTz()) => ms(v) + zOff(v, tz);
// Zeitpunkt aus Wandzeit-Feldern (Monat/Tag dürfen überlaufen, z. B. Tag 0 = letzter des Vormonats)
export const zt = (y, mo, d, h = 0, mi = 0, tz = viewTz()) => fromLocal(Date.UTC(y, mo, d, h, mi), tz);
export const zMidnight = (v, tz = viewTz()) => { const p = zp(v, tz); return zt(p.y, p.mo, p.d, 0, 0, tz); };
export const zSameDay = (a, b, tz = viewTz()) => { const x = zp(a, tz); const y = zp(b, tz); return x.y === y.y && x.mo === y.mo && x.d === y.d; };
// Name der Zone für Hinweise: „Europe/Vienna (MEZ)“ bzw. „UTC“
export const zName = (tz = viewTz()) => (tz === 'UTC' ? 'UTC' : `${tz} (${zAbbr(Date.now(), tz)})`);
// kurz für Knöpfe: Ort und Kürzel, z. B. „New York (EST)“
export const zCity = (tz = viewTz()) => (tz === 'UTC' ? 'UTC' : `${tz.split('/').pop().replace(/_/g, ' ')} (${zAbbr(Date.now(), tz)})`);
