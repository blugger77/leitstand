// Eingebaute Tools. Jedes Tool rendert sich in ein Fenster: render(container, { arg, loggedIn }).
// Netzwerk-Tools (Subnetz, MAC) liegen in nettools.js.
// Neues Tool: Eintrag in TOOLS ergänzen und die id serverseitig in TOOLS (server/index.js) freigeben.
import { h, copyText, toast } from './ui.js';
import { NET_TOOLS } from './nettools.js';

// ---------- Passwort-Generator ----------

const SETS = {
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lower: 'abcdefghijklmnopqrstuvwxyz',
  digits: '0123456789',
  symbols: '!#$%&*+-=?@^_~.,:;'
};
const SIMILAR = /[Il1O0o]/g;

function randomInt(max) {
  // Gleichverteilte Zufallszahl ohne Modulo-Verzerrung
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % max;
}

export function generatePassword(length, options) {
  const pools = Object.keys(SETS)
    .filter(k => options[k])
    .map(k => (options.noSimilar ? SETS[k].replace(SIMILAR, '') : SETS[k]));
  if (!pools.length) return { value: '', bits: 0 };
  const all = pools.join('');
  const chars = pools.map(p => p[randomInt(p.length)]); // mindestens ein Zeichen je Gruppe
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return { value: chars.slice(0, length).join(''), bits: Math.round(length * Math.log2(all.length)) };
}

function renderPassword(root) {
  const opts = { upper: true, lower: true, digits: true, symbols: true, noSimilar: true };
  let length = 20;
  const output = h('input', { class: 'tool-output mono', readonly: true });
  const strength = h('div', { class: 'strength' }, h('div', { class: 'strength-bar' }));
  const strengthText = h('span', { class: 'muted small' });
  const lengthLabel = h('span', { class: 'range-value' }, String(length));

  const regenerate = () => {
    const { value, bits } = generatePassword(length, opts);
    output.value = value;
    const pct = Math.min(100, bits / 128 * 100);
    strength.firstChild.style.width = `${pct}%`;
    strength.dataset.level = bits < 50 ? 'weak' : bits < 80 ? 'ok' : 'strong';
    strengthText.textContent = `${bits} Bit Entropie – ${bits < 50 ? 'schwach' : bits < 80 ? 'mittel' : 'stark'}`;
  };

  const check = (key, label) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: opts[key], onchange: e => { opts[key] = e.target.checked; regenerate(); } }),
    h('span', {}, label));

  root.append(
    h('div', { class: 'tool-row' },
      output,
      h('button', { class: 'btn', onclick: regenerate, title: 'Neu erzeugen' }, 'Neu'),
      h('button', { class: 'btn primary', onclick: async () => { await copyText(output.value); toast('Passwort kopiert'); } }, 'Kopieren')),
    h('div', { class: 'strength-row' }, strength, strengthText),
    h('div', { class: 'field' },
      h('label', {}, 'Länge ', lengthLabel),
      h('input', { type: 'range', min: 8, max: 64, value: length, oninput: e => { length = Number(e.target.value); lengthLabel.textContent = length; regenerate(); } })),
    h('div', { class: 'check-grid' },
      check('upper', 'Großbuchstaben'), check('lower', 'Kleinbuchstaben'),
      check('digits', 'Ziffern'), check('symbols', 'Sonderzeichen'),
      check('noSimilar', 'Ähnliche Zeichen vermeiden (I l 1 O 0)'))
  );
  regenerate();
}

export const TOOLS = {
  password: { name: 'Passwort-Generator', icon: 'mdi-form-textbox-password', render: renderPassword },
  ...NET_TOOLS,
  // Vollbild-Tools: öffnen eine eigene Seite statt eines Fensters – siehe openTool in app.js
  ipam: { name: 'Netzplan', icon: 'mdi-lan', fullscreen: true, login: true },
  familycal: { name: 'Familienkalender', icon: 'mdi-calendar-heart', fullscreen: true }
};
