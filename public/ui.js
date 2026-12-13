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

export function openModal({ title, body, footer, wide = false, onClose }) {
  const root = document.getElementById('modals');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.classList.remove('show');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => overlay.remove(), 200);
    onClose?.();
  };
  const onKey = e => { if (e.key === 'Escape' && root.lastElementChild === overlay) close(); };
  const overlay = h('div', { class: 'overlay', onmousedown: e => { if (e.target === overlay) close(); } },
    h('div', { class: `modal glass${wide ? ' wide' : ''}`, role: 'dialog' },
      h('div', { class: 'modal-head' },
        h('h3', {}, title),
        h('button', { class: 'icon-btn', title: 'Schließen', onclick: close }, svgIcon('close'))),
      h('div', { class: 'modal-body' }, body),
      footer ? h('div', { class: 'modal-foot' }, footer) : null));
  root.append(overlay);
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => overlay.classList.add('show'));
  return { close, overlay };
}

// Das eine gemeinsame Bestätigungsfenster für alle Rückfragen
export function confirmDialog({ title = 'Bitte bestätigen', message, confirmText = 'Löschen', danger = true }) {
  return new Promise(resolve => {
    let result = false;
    const modal = openModal({
      title,
      body: h('p', { class: 'confirm-text' }, message),
      footer: [
        h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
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
      ? `${CDN}/npm/@mdi/svg/svg/${value.slice(4)}.svg`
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
  calendar: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4'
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
// Open-Meteo-Wettercodes -> Home-Assistant-Zustände (Dateinamen der eigenen Icons in /weather/)

const WEATHER = [
  [[0], 'Klar', 'sunny'],
  [[1, 2], 'Teils bewölkt', 'partlycloudy'],
  [[3], 'Bedeckt', 'cloudy'],
  [[45, 48], 'Nebel', 'fog'],
  [[51, 53, 55], 'Nieselregen', 'rainy'],
  [[61, 63, 80, 81], 'Regen', 'rainy'],
  [[65, 82], 'Starkregen', 'pouring'],
  [[56, 57, 66, 67], 'Schneeregen', 'snowy-rainy'],
  [[71, 73, 75, 77, 85, 86], 'Schnee', 'snowy'],
  [[95], 'Gewitter', 'lightning-rainy'],
  [[96, 99], 'Gewitter mit Hagel', 'hail']
];

// Nachtvarianten, die als eigene Datei vorhanden sind
const NIGHT = { sunny: 'clear-night', partlycloudy: 'partlycloudy-night', 'lightning-rainy': 'lightning-rainy-night' };

export function weatherInfo(code, wind = 0) {
  const hit = WEATHER.find(([codes]) => codes.includes(Number(code)));
  let state = hit ? hit[2] : 'exceptional';
  let text = hit ? hit[1] : '–';
  // Sturm ohne Niederschlag: Wind-Icons wie in HA
  if (Number(wind) >= 50 && ['sunny', 'partlycloudy', 'cloudy'].includes(state)) {
    state = state === 'cloudy' ? 'windy-variant' : 'windy';
    text = 'Stürmisch';
  }
  return { text, state };
}

export function weatherIcon(code, isDay = true, wind = 0) {
  const { state, text } = weatherInfo(code, wind);
  const file = !isDay && NIGHT[state] ? NIGHT[state] : state;
  return h('img', { class: 'wicon', src: `/weather/${file}.svg`, alt: text, title: text });
}
