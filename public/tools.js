// Eingebaute Tools. Jedes Tool rendert sich in ein Fenster (Container-Element).
// Neues Tool: Eintrag in TOOLS ergänzen und die id serverseitig in TOOLS (server/index.js) freigeben.
import { h, copyText, toast } from './ui.js';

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

function generatePassword(length, options) {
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

// ---------- Subnetz-Rechner (IPv4) ----------

const ipToInt = ip => ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
const intToIp = n => [24, 16, 8, 0].map(s => (n >>> s) & 255).join('.');
const validIp = ip => /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(o => Number(o) <= 255);

function maskToPrefix(mask) {
  const n = ipToInt(mask);
  const prefix = n.toString(2).replace(/0+$/, '').length;
  const check = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
  return check === n ? prefix : null;
}

function calcSubnet(input) {
  const text = input.trim();
  let ip, prefix;
  let m = /^([\d.]+)\s*\/\s*(\d{1,2})$/.exec(text);
  if (m) { ip = m[1]; prefix = Number(m[2]); }
  else if ((m = /^([\d.]+)\s+([\d.]+)$/.exec(text))) { ip = m[1]; prefix = validIp(m[2]) ? maskToPrefix(m[2]) : null; }
  else if (validIp(text)) { ip = text; prefix = 24; }
  if (!ip || !validIp(ip)) throw new Error('Ungültige IP-Adresse');
  if (prefix === null || prefix === undefined || prefix > 32) throw new Error('Ungültige Netzmaske');

  const addr = ipToInt(ip);
  const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
  const network = (addr & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const total = 2 ** (32 - prefix);
  const hosts = prefix >= 31 ? total : total - 2;
  const first = prefix >= 31 ? network : network + 1;
  const last = prefix >= 31 ? broadcast : broadcast - 1;
  const o1 = addr >>> 24;
  const o2 = (addr >>> 16) & 255;
  const isPrivate = o1 === 10 || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 192 && o2 === 168);
  const binMask = intToIp(mask).split('.').map(o => Number(o).toString(2).padStart(8, '0')).join('.');

  return [
    ['Netzwerk', `${intToIp(network)}/${prefix}`],
    ['Netzmaske', intToIp(mask)],
    ['Wildcard', intToIp(~mask >>> 0)],
    ['Broadcast', intToIp(broadcast)],
    ['Erster Host', intToIp(first)],
    ['Letzter Host', intToIp(last)],
    ['Nutzbare Hosts', hosts.toLocaleString('de-AT')],
    ['Bereich', o1 === 127 ? 'Loopback' : isPrivate ? 'Privat (RFC 1918)' : (o1 === 169 && o2 === 254) ? 'Link-Local' : 'Öffentlich'],
    ['Maske binär', binMask]
  ];
}

function renderSubnet(root) {
  const input = h('input', { class: 'tool-output mono', value: '192.168.1.0/24', placeholder: '192.168.1.10/24 oder 192.168.1.10 255.255.255.0' });
  const result = h('div', { class: 'kv' });
  const update = () => {
    result.replaceChildren();
    try {
      for (const [k, v] of calcSubnet(input.value)) {
        result.append(h('div', { class: 'kv-key' }, k), h('div', { class: 'kv-val mono', title: 'Klicken zum Kopieren', onclick: async () => { await copyText(v); toast(`${k} kopiert`); } }, v));
      }
    } catch (err) {
      result.append(h('div', { class: 'kv-error' }, err.message));
    }
  };
  input.addEventListener('input', update);
  root.append(h('div', { class: 'tool-row' }, input), result);
  update();
  setTimeout(() => input.focus(), 50);
}

export const TOOLS = {
  password: { name: 'Passwort-Generator', icon: 'mdi-form-textbox-password', render: renderPassword },
  subnet: { name: 'Subnetz-Rechner', icon: 'mdi-ip-network', render: renderSubnet },
  // öffnet den Familienkalender (calendar-popup.js) statt eines Fensters – siehe app.js
  familycal: { name: 'Familienkalender', icon: 'mdi-calendar-heart', fullscreen: true }
};
