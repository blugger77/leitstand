// Gemeinsame UI-Bausteine: Element-Helfer, API, Fenster, Bestätigung, Meldungen, Icons.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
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

// Unterstützt: Dashboard-Icons-Namen (proxmox, plex.png), mdi-…, si-…, vollständige URLs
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
  if (/^https?:\/\//.test(value) || value.startsWith('/backgrounds/')) sources = [value];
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
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'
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

const WEATHER = [
  [[0], 'Klar', 'clear'],
  [[1, 2], 'Teils bewölkt', 'partly'],
  [[3], 'Bedeckt', 'cloud'],
  [[45, 48], 'Nebel', 'fog'],
  [[51, 53, 55, 56, 57], 'Nieselregen', 'rain'],
  [[61, 63, 65, 66, 67, 80, 81, 82], 'Regen', 'rain'],
  [[71, 73, 75, 77, 85, 86], 'Schnee', 'snow'],
  [[95, 96, 99], 'Gewitter', 'storm']
];

export function weatherInfo(code) {
  const hit = WEATHER.find(([codes]) => codes.includes(Number(code)));
  return hit ? { text: hit[1], kind: hit[2] } : { text: '–', kind: 'cloud' };
}

const WEATHER_SVG = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 11 3.5 3.5 0 0 0 7 18z"/>',
  partlyDay: '<path d="M8 3v1.5M3.5 8H2M4.8 4.8l1 1M12 6a4 4 0 0 0-6.9 2.7"/><path d="M9 20h8a3.5 3.5 0 0 0 .5-7 5 5 0 0 0-9.6 1A3 3 0 0 0 9 20z"/>',
  partlyNight: '<path d="M10 4.5A4.5 4.5 0 0 0 4 9a4.5 4.5 0 0 0 2 1"/><path d="M9 20h8a3.5 3.5 0 0 0 .5-7 5 5 0 0 0-9.6 1A3 3 0 0 0 9 20z"/>',
  fog: '<path d="M4 9h16M3 13h18M5 17h14"/>',
  rain: '<path d="M7 15h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 8 3.5 3.5 0 0 0 7 15z"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>',
  snow: '<path d="M7 15h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 8 3.5 3.5 0 0 0 7 15z"/><path d="M8 19h.01M12 21h.01M16 19h.01M10 17h.01M14 17h.01"/>',
  storm: '<path d="M7 15h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 8 3.5 3.5 0 0 0 7 15z"/><path d="M12 15l-2 4h3l-2 4"/>'
};

export function weatherIcon(code, isDay = true) {
  const { kind } = weatherInfo(code);
  const key = kind === 'clear' ? (isDay ? 'sun' : 'moon') : kind === 'partly' ? (isDay ? 'partlyDay' : 'partlyNight') : kind;
  const span = h('span', { class: `wicon w-${kind}` });
  span.innerHTML = `<svg viewBox="0 0 24 24">${WEATHER_SVG[key]}</svg>`; // feste, eigene SVGs
  return span;
}
