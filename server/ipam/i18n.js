// Meldungen des Netzplans auf Deutsch oder Englisch.
// Im Code stehen sie auf Deutsch, z. B. fail(T('VLAN {0} gibt es bereits', vid)); T merkt sich Schlüssel und Werte,
// übersetzt wird erst bei der Antwort. Sprache: Cookie ipam_lang (vom Netzplan gesetzt), sonst Englisch (API).
// Das Wörterbuch teilt sich der Server mit der Oberfläche (public/ipam/i18n-en.js).
import EN from '../../public/ipam/i18n-en.js';

const fill = (text, args) => text.replace(/\{(\d+)\}/g, (m, i) => (args[i] === undefined || args[i] === null ? '' : String(args[i])));

export class Msg extends String {
  constructor(key, args) {
    super(fill(key, args));
    this.key = key;
    this.args = args;
  }
}

export const T = (key, ...args) => new Msg(key, args);

// Werte des Benutzers (Namen …) nie übersetzen – sonst würde z. B. ein Mandant „Privat“ zu „Private“
export class Raw extends String {}
export const raw = v => new Raw(v ?? '');

// Fertige Texte ohne Schlüssel (z. B. aus der gemeinsamen Netzberechnung) über die Muster mit {0} … erkennen
let patterns = null;
function byPattern(text) {
  // das genaueste Muster zuerst (meiste feste Zeichen) – sonst greift z. B. „{0} ({1})“ vor „Verlust {0} % (Grenze {1} %)“
  patterns ||= Object.keys(EN).filter(k => /\{\d+\}/.test(k)).map(k => ({
    re: new RegExp(`^${k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\d+)\}/g, '(.*?)')}$`), key: k, fixed: k.replace(/\{\d+\}/g, '').length
  })).sort((a, b) => b.fixed - a.fixed);
  for (const p of patterns) {
    const m = p.re.exec(text);
    if (m) return fill(EN[p.key], m.slice(1));
  }
  return text;
}

export function translate(msg, lang) {
  if (lang !== 'en') return String(msg);
  const tr = v => (v instanceof Msg ? fill(EN[v.key] ?? v.key, v.args.map(tr)) : v instanceof Raw ? String(v) : typeof v === 'string' ? EN[v] ?? byPattern(v) : v);
  return String(tr(msg));
}

export const langOf = req => (/(?:^|;\s*)ipam_lang=de\b/.test(req.headers?.cookie || '') ? 'de' : 'en');
