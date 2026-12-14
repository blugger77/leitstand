// Sprache des Netzplans: Englisch (Standard beim ersten Start) oder Deutsch.
// Texte stehen im Code auf Deutsch; t('…', …werte) liefert die englische Fassung aus i18n-en.js.
// {0}, {1} … sind Platzhalter für eingesetzte Werte. Fehlt eine Übersetzung, bleibt der deutsche Text stehen.
// Das Datenmodell (Felder, Status-Werte, API) ist unabhängig davon immer englisch.
import EN from './i18n-en.js';

const KEY = 'leitstand.ipam.lang';
export const LANGS = [['en', 'EN', 'English'], ['de', 'DE', 'Deutsch']];

let current = (() => { try { return localStorage.getItem(KEY) || 'en'; } catch { return 'en'; } })();
// Der Server liest die Sprache für seine Meldungen aus diesem Cookie (ohne Cookie: Englisch)
const writeCookie = () => { document.cookie = `ipam_lang=${current}; path=/; max-age=31536000; SameSite=Lax`; };
writeCookie();

export const lang = () => current;
export const locale = () => (current === 'de' ? 'de-AT' : 'en-GB');
export function setLang(l) {
  current = l === 'de' ? 'de' : 'en';
  try { localStorage.setItem(KEY, current); } catch { /* egal */ }
  writeCookie();
}

export function t(key, ...args) {
  const text = current === 'en' ? (EN[key] ?? key) : key;
  return args.length ? text.replace(/\{(\d+)\}/g, (m, i) => (args[i] === undefined || args[i] === null ? '' : String(args[i]))) : text;
}
