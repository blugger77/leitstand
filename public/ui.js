// Gemeinsame UI-Bausteine: Element-Helfer, API, Fenster, Bestätigung, Meldungen, Icons.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      // CSS-Variablen (--name) gehen nur über setProperty
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, val);
        else el.style[prop] = val;
      }
    }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Fehler ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Meldungen ----------

export function toast(message, type = 'info') {
  const root = document.getElementById('toasts');
  const el = h('div', { class: `toast glass ${type}` }, message);
  root.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, type === 'error' ? 5000 : 2500);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback für http:// im Heimnetz (Clipboard-API nur bei https)
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }, text);
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

// ---------- Fenster ----------

// wide: true = breit, 'xl' = sehr breit (Netzwerk-Tools)
// guard: Fenster mit Eingaben – wurde etwas geändert, fragen Klick daneben, Esc, Schließen und Abbrechen erst nach
// (gemeinsames Bestätigungsfenster). close() schließt immer (z. B. nach dem Speichern).
// guardText: { title, message, confirmText, cancelText } – übersetzte Texte für die Rückfrage
export function openModal({ title, body, footer, wide = false, onClose, seeThrough = false, guard = false, guardText = null }) {
  const root = document.getElementById('modals');
  let closed = false;
  let dirty = false;
  let asking = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.classList.remove('show');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => overlay.remove(), 200);
    onClose?.();
  };
  const requestClose = async () => {
    if (closed || asking) return;
    if (!guard || !dirty) { close(); return; }
    asking = true;
    const g = guardText || {};
    const ok = await confirmDialog({ title: g.title || 'Änderungen verwerfen?', message: g.message || 'Die Eingaben in diesem Fenster sind noch nicht gespeichert.', confirmText: g.confirmText || 'Verwerfen', cancelText: g.cancelText || 'Weiter bearbeiten', danger: true });
    asking = false;
    if (ok) close();
  };
  const onKey = e => { if (e.key === 'Escape' && root.lastElementChild === overlay) requestClose(); };
  const overlay = h('div', { class: `overlay${seeThrough ? ' see-through' : ''}`, onmousedown: e => { if (e.target === overlay) requestClose(); } },
    h('div', { class: `modal glass${wide ? ' wide' : ''}${wide === 'xl' ? ' xl' : ''}`, role: 'dialog' },
      h('div', { class: 'modal-head' },
        h('h3', {}, title),
        h('button', { class: 'icon-btn', title: 'Schließen', onclick: requestClose }, svgIcon('close'))),
      h('div', { class: 'modal-body' }, body),
      footer ? h('div', { class: 'modal-foot' }, footer) : null));
  // geändert = jemand hat in ein Feld getippt oder etwas umgestellt (Programm-Änderungen zählen nicht)
  if (guard) for (const ev of ['input', 'change']) overlay.addEventListener(ev, e => { if (e.isTrusted && e.target.closest?.('.modal-body') && !e.target.closest('[data-noguard]')) dirty = true; }, true);
  root.append(overlay);
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => overlay.classList.add('show'));
  return { close, requestClose, overlay, isDirty: () => dirty };
}

// Das eine gemeinsame Bestätigungsfenster für alle Rückfragen
export function confirmDialog({ title = 'Bitte bestätigen', message, confirmText = 'Löschen', danger = true, cancelText = 'Abbrechen' }) {
  return new Promise(resolve => {
    let result = false;
    const modal = openModal({
      title,
      body: typeof message === 'string' ? h('p', { class: 'confirm-text' }, message) : h('div', { class: 'confirm-text' }, message),
      footer: [
        h('button', { class: 'btn', onclick: () => modal.close() }, cancelText),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => { result = true; modal.close(); } }, confirmText)
      ],
      onClose: () => resolve(result)
    });
  });
}

// ---------- Icons ----------

const CDN = 'https://cdn.jsdelivr.net';

// Eigene Icons aus /data/icons (relative Pfade wie "adguard.png" oder "countries/austria.png")
let localIcons = new Set();
export function setLocalIcons(list) { localIcons = new Set(list || []); }

// Unterstützt: eigene Icons (/icons/… oder Dateiname), Dashboard-Icons-Namen (proxmox, plex.png),
// mdi-…, si-…, vollständige URLs
export function iconEl(icon, name, size = 'md') {
  const wrap = h('div', { class: `ticon ${size}` });
  const monogram = () => {
    wrap.replaceChildren(h('span', { class: 'mono-letter' }, (name || '?').trim().slice(0, 2)));
    wrap.classList.add('monogram');
  };
  const value = String(icon || '').trim();
  if (!value) { monogram(); return wrap; }

  if (/^(mdi|si)-/.test(value)) {
    const src = value.startsWith('mdi-')
      ? `/vendor/mdi/${value.slice(4)}.svg`
      : `${CDN}/npm/simple-icons/icons/${value.slice(3)}.svg`;
    wrap.append(h('span', { class: 'mask-icon', style: { maskImage: `url("${src}")`, webkitMaskImage: `url("${src}")` } }));
    return wrap;
  }

  let sources;
  if (/^https?:\/\//.test(value) || value.startsWith('/icons/') || value.startsWith('/backgrounds/')) sources = [value];
  else if (localIcons.has(value)) sources = [`/icons/${value}`];
  else {
    const base = value.replace(/\.(png|svg|webp)$/i, '').toLowerCase();
    sources = ['svg', 'png', 'webp'].map(ext => `${CDN}/gh/homarr-labs/dashboard-icons/${ext}/${base}.${ext}`);
  }
  let i = 0;
  const img = h('img', { alt: '', loading: 'lazy', src: sources[0] });
  img.addEventListener('error', () => {
    i++;
    if (i < sources.length) img.src = sources[i];
    else monogram();
  });
  wrap.append(img);
  return wrap;
}

const PATHS = {
  close: 'M6 6l12 12M18 6L6 18',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  plus: 'M12 5v14M5 12h14',
  pencil: 'M4 20h4L19 9l-4-4L4 16v4z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  import: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  palette: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-2s-1-1.5-1-2.5 1-1.5 2-1.5h2a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 11.5h.01M10 7.5h.01M15 7.5h.01',
  check: 'M5 12l5 5 9-10',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  home: 'M4 11l8-7 8 7M6 9.5V20h12V9.5',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  calendar: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1-4 4-6 8-6s7 2 8 6',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.8-3.5 3.3-5 6.5-5s5.7 1.5 6.5 5M16 4.5a3.5 3.5 0 0 1 0 6.5M18 15c2 .6 3.2 2.2 3.5 5',
  key: 'M14 10a4 4 0 1 0-4 4l1.5 1.5H13v2h2v2h3v-3l-4-4.5z',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  unlock: 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.6-1.6',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  shrink: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7'
};

export function svgIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'svg-icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name] || '');
  svg.append(path);
  return svg;
}

// ---------- Wetter ----------
// Zustände wie in Home Assistant = Dateinamen der eigenen Icons in /weather/

const WEATHER_TEXT = {
  sunny: 'Sonnig', 'clear-night': 'Klar', partlycloudy: 'Teils bewölkt', cloudy: 'Bewölkt', fog: 'Nebel',
  rainy: 'Regen', pouring: 'Starkregen', 'snowy-rainy': 'Schneeregen', snowy: 'Schnee', hail: 'Hagel',
  lightning: 'Gewitter', 'lightning-rainy': 'Gewitter mit Regen', windy: 'Windig', 'windy-variant': 'Windig und bewölkt',
  exceptional: 'Unwetter'
};

// Nachtvarianten, die als eigene Datei vorhanden sind
const NIGHT = { sunny: 'clear-night', partlycloudy: 'partlycloudy-night', 'lightning-rainy': 'lightning-rainy-night' };

export const weatherText = state => WEATHER_TEXT[state] || state || '–';

export function weatherIcon(state, isDay = true) {
  const known = WEATHER_TEXT[state] ? state : 'exceptional';
  const file = !isDay && NIGHT[known] ? NIGHT[known] : known;
  return h('img', { class: 'wicon', src: `/weather/${file}.svg`, alt: weatherText(state), title: weatherText(state) });
}
