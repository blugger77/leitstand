import { h, api, toast, openModal, confirmDialog, iconEl, svgIcon, copyText, weatherIcon, weatherText, setLocalIcons } from './ui.js';
import { TOOLS, generatePassword } from './tools.js';
import { looksLikeMac, looksLikeNetwork, looksLikeIp } from './nettools.js';
import { mountClock } from './clock.js';
import { installTooltips, tipScale, setTipScale } from './tooltip.js';

installTooltips();

const ACCENTS = {
  slate: { label: 'Schieferblau', color: '#8ea3c0' },
  sage: { label: 'Salbei', color: '#93ab9b' },
  sand: { label: 'Sand', color: '#bfa98a' },
  rose: { label: 'Altrosa', color: '#b8959a' },
  steel: { label: 'Stahl', color: '#98a4b0' },
  lavender: { label: 'Lavendel', color: '#a59cc0' }
};

const state = {
  settings: {},
  tabs: [],
  icons: [],
  loggedIn: false,
  me: null,          // angemeldeter Benutzer mit Rollen (siehe server/iam)
  userGroups: [],    // Gruppen für „Sichtbar für“ (nur für Redakteure)
  edit: false,
  tabId: null,
  integrations: [],
  status: {},
  data: {},
  weather: null
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ohne Speicher weiter */ } }
};

const REOPEN_KEY = 'leitstand.reopen'; // Netzplan nach automatischem Neuladen wieder öffnen
const NETPLAN_HASH = '#netzplan'; // Link-Tab bzw. Adresse, die direkt den Netzplan öffnet
const isNetplanLink = v => v === '/#netzplan' || v === NETPLAN_HASH;

// ---------- Laden ----------

async function loadBoard() {
  try {
    const board = await api('GET', '/api/board');
    state.settings = board.settings;
    state.tabs = board.tabs;
    state.icons = board.icons || [];
    setLocalIcons(state.icons);
    state.loggedIn = board.loggedIn;
    state.me = board.me || null;
    state.userGroups = board.userGroups || [];
    if (!state.loggedIn || !canEdit()) state.edit = false;
    // Link-Tabs öffnen nur eine Adresse – angezeigt wird immer ein normaler Tab (im Bearbeiten auch ein Link-Tab, falls es nur solche gibt)
    const shown = state.tabs.filter(t => !t.link);
    if (!state.tabs.some(t => t.id === state.tabId) || (state.tabs.find(t => t.id === state.tabId)?.link && shown.length)) {
      const saved = Number(store.get('leitstand.tab'));
      state.tabId = shown.some(t => t.id === saved) ? saved : (shown[0] || state.tabs[0])?.id ?? null;
    }
    document.title = state.settings.title || 'Leitstand';
    render();
    // nach einem automatischen Neuladen (neue Version) den Netzplan wieder öffnen – er merkt sich Ansicht und Auswahl selbst
    // ebenso über die Adresse …/#netzplan (Link-Tab „Netzplan“, Lesezeichen)
    const viaHash = location.hash === NETPLAN_HASH;
    if (sessionStorage.getItem(REOPEN_KEY) === 'ipam' || viaHash) {
      sessionStorage.removeItem(REOPEN_KEY);
      if (viaHash) history.replaceState(null, '', location.pathname + location.search);
      if (state.loggedIn && state.me?.ipam) openNetPlan();
      else if (viaHash && !state.loggedIn) showLogin(true, () => openTool('ipam'));
    }
  } catch (err) {
    if (err.status === 401) return showLogin(true);
    toast(err.message, 'error');
  }
}

async function refreshLive() {
  if (!state.tabId) return;
  const tab = state.tabId;
  const [status, data] = await Promise.all([
    api('GET', `/api/status?tab=${tab}`).catch(() => ({})),
    api('GET', `/api/data?tab=${tab}`).catch(() => ({}))
  ]);
  Object.assign(state.status, status);
  Object.assign(state.data, data);
  paintLive();
}

async function refreshWeather() {
  state.weather = await api('GET', '/api/weather').catch(() => null);
  renderWeather();
}

// ---------- Darstellung ----------

const PAGE_WIDTHS = { normal: '1880px', wide: '2560px', full: 'none' };

const accentColor = v => (ACCENTS[v]?.color || (/^#[0-9a-f]{6}$/i.test(v || '') ? v : ''));

function applyTheme() {
  const s = state.settings;
  const root = document.documentElement.style;
  // Farbe: Tab-eigene Werte vor den globalen (Design)
  const tab = currentTab();
  root.setProperty('--accent', accentColor(tab?.accent) || accentColor(s.accent) || ACCENTS.slate.color);
  root.setProperty('--tint', `${tab && tab.tint >= 0 ? tab.tint : s.tint || 0}%`);
  root.setProperty('--theme-fade', `${s.tabBgFx === 'none' ? 0 : Math.max(300, s.tabBgDuration)}ms`);
  root.setProperty('--glass-blur', `${s.glassBlur}px`);
  root.setProperty('--card-alpha', String(s.cardOpacity / 100));
  root.setProperty('--shadow-alpha', String(s.shadow / 100 * 0.55));
  root.setProperty('--bg-dim', String(s.backgroundDim / 100));
  root.setProperty('--bg-blur', `${s.backgroundBlur}px`);
  root.setProperty('--bg-sat', String(s.bgSaturation / 100));
  root.setProperty('--page-max', PAGE_WIDTHS[s.pageWidth] || PAGE_WIDTHS.normal);
  root.setProperty('--gap', `${s.gap}px`);
  root.setProperty('--radius', `${s.radius}px`);
  root.setProperty('--radius-sm', `${Math.round(s.radius * 0.7)}px`);
  root.setProperty('--tile-scale', String(s.tileScale / 100));
  root.setProperty('--icon-scale', String((s.iconScale || 100) / 100));
  root.setProperty('--ui-scale', String(s.uiScale / 100));
  root.setProperty('--clock-scale', String(s.clockScale / 100));
  // mehr Vorhersage-Tage: beide Seiten gleich breiter, damit die Suche mittig bleibt
  root.setProperty('--side-width', `${380 + (s.weatherDays - 3) * 56}px`);
  const body = document.body.classList;
  ['list', 'cards', 'icons'].forEach(v => body.toggle(`tiles-${v}`, s.tileStyle === v));
  ['none', 'lift', 'glow', 'zoom'].forEach(v => body.toggle(`fx-${v}`, s.hoverFx === v));
  body.toggle('no-desc', !s.showDescriptions);
  ['free', 'rows', 'uniform'].forEach(v => body.toggle(`align-${v}`, (s.tileAlign || 'free') === v));
  body.toggle('equal-groups', !!s.equalGroups);
  body.toggle('list-dividers', !!s.listDividers);
  body.toggle('outline-1', s.textOutline === 1);
  body.toggle('outline-2', s.textOutline === 2);
}

// Hintergrund: ein Bild/Video oder Diashow durch alle hochgeladenen Hintergründe
let currentBackground = null;
let slideTimer = null;
let slideList = [];

// Übergang: Diashow immer weich (1,4 s); beim Tab-Wechsel laut Einstellung (Art und Dauer)
function showBackground(bg, { fx = 'fade', duration = 1400 } = {}) {
  if (bg === currentBackground) return;
  currentBackground = bg;
  const media = document.getElementById('bg-media');
  const old = [...media.children];
  const ms = fx === 'none' ? 0 : duration;
  media.style.setProperty('--bg-fade', `${ms}ms`);
  media.dataset.fx = fx;
  if (!bg) {
    old.forEach(el => el.classList.remove('show'));
    setTimeout(() => old.forEach(el => el.remove()), ms + 50);
    return;
  }
  let layer;
  if (/\.(mp4|webm)(\?|$)/i.test(bg)) {
    layer = h('video', { autoplay: true, muted: true, loop: true, playsInline: true, src: bg });
    layer.muted = true;
    layer.play().catch(() => {});
  } else {
    layer = h('div', { class: 'bg-image', style: { backgroundImage: `url("${bg.replace(/"/g, '%22')}")` } });
  }
  layer.classList.add('bg-layer');
  media.append(layer);
  // weich überblenden, danach die alte Ebene entfernen
  requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('show')));
  setTimeout(() => old.forEach(el => el.remove()), ms + 200);
}

// Hintergrund des aktuellen Tabs (eigener) oder der globale samt Diashow
let slideFor = null;
async function renderBackground(opts) {
  const s = state.settings;
  const own = currentTab()?.background || '';
  if (own) {
    clearInterval(slideTimer);
    slideTimer = null;
    slideFor = null;
    return showBackground(own, opts);
  }
  if (slideTimer && slideFor === s.bgRotate && slideList.includes(currentBackground)) return; // Diashow läuft schon
  clearInterval(slideTimer);
  slideTimer = null;
  slideFor = null;
  if (!(s.bgRotate > 0)) return showBackground(s.background || '', opts);
  slideList = await api('GET', '/api/backgrounds').catch(() => []);
  if (!slideList.length) return showBackground(s.background || '', opts);
  slideFor = s.bgRotate;
  const next = () => {
    const others = slideList.filter(b => b !== currentBackground);
    showBackground(others.length ? others[Math.floor(Math.random() * others.length)] : slideList[0]);
  };
  if (!slideList.includes(currentBackground)) showBackground(slideList.includes(s.background) ? s.background : slideList[0], opts);
  slideTimer = setInterval(() => { if (!document.hidden) next(); }, s.bgRotate * 60_000);
}

document.addEventListener('visibilitychange', () => {
  const video = document.querySelector('#bg-media video');
  if (!video) return;
  if (document.hidden) video.pause(); else video.play().catch(() => {});
});

function render() {
  applyTheme();
  renderBackground();
  renderClock();
  renderWeather();
  renderTabs();
  renderGrid();
  renderEditBar();
  paintLive();
}

// Uhr (Aufbau nur, wenn sich Art oder Sekunden ändern – sonst läuft sie selbst weiter)
let clockKey = '';
let unmountClock = null;
function renderClock() {
  const el = document.getElementById('clock');
  const s = state.settings;
  const key = s.showClock ? `${s.clockStyle}|${s.clockSeconds}` : '';
  if (key === clockKey) return paintIp();
  clockKey = key;
  unmountClock?.();
  unmountClock = null;
  el.classList.toggle('hidden-widget', !s.showClock);
  if (!s.showClock) return el.replaceChildren();
  unmountClock = mountClock(el, { style: s.clockStyle, seconds: s.clockSeconds });
  paintIp();
}

// Eigene IP unter der Uhr: intern = Adresse, mit der der Browser Leitstand erreicht;
// öffentlich = vom Browser aus ermittelt (zeigt auch VPN), sonst die des Servers
let ipInfo = null;
let ipLoading = false;
async function refreshIp() {
  if (!state.settings.showIp) return;
  const mine = await api('GET', '/api/myip').catch(() => null);
  let pub = null;
  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch('https://api64.ipify.org?format=json', { signal: ctrl.signal, cache: 'no-store' });
    pub = (await r.json()).ip || null;
  } catch { /* Dienst blockiert oder offline -> Sicht des Servers */ }
  ipInfo = {
    lan: mine?.clientPublic ? null : mine?.client || null,
    wan: pub || mine?.clientPublic || mine?.server?.v4 || mine?.server?.v6 || null,
    viaServer: !pub,
    serverV4: mine?.server?.v4 || null,
    serverV6: mine?.server?.v6 || null
  };
  paintIp();
}

function paintIp() {
  const text = document.querySelector('#clock .clock-text');
  if (!text) return;
  let line = text.querySelector('.ip-line');
  if (state.settings.showIp && !ipInfo && !ipLoading) { ipLoading = true; refreshIp().finally(() => { ipLoading = false; }); }
  if (!state.settings.showIp || !ipInfo) return line?.remove();
  if (!line) { line = h('div', { class: 'ip-line' }); text.append(line); }
  const part = (label, ip, title, onclick) => ip ? h('span', { class: `ip-part${onclick ? ' clickable' : ''}`, title, onclick },
    h('span', { class: 'ip-label' }, label), h('span', { class: 'mono' }, ip)) : null;
  line.replaceChildren(...[
    part('LAN', ipInfo.lan, 'Interne Adresse dieses Geräts (wie Leitstand sie sieht)'),
    part('WAN', ipInfo.wan,
      [ipInfo.viaServer ? 'Öffentliche IP des Internet-Anschlusses (vom Server ermittelt)' : 'Öffentliche IP, mit der dieser Browser im Internet sichtbar ist',
        ipInfo.serverV6 ? `IPv6 des Servers: ${ipInfo.serverV6}` : '', 'Klicken zum Analysieren'].filter(Boolean).join('\n'),
      () => openTool('ipinfo', null, ipInfo.wan))
  ].filter(Boolean));
}
setInterval(() => { if (!document.hidden) refreshIp(); }, 5 * 60_000);

// Wetter
function renderWeather() {
  const el = document.getElementById('weather');
  const w = state.weather;
  el.classList.toggle('clickable', !!w?.page);
  el.title = w?.page ? 'Wetterseite öffnen' : '';
  el.onclick = w?.page ? openWeatherPage : null;
  if (w?.error) {
    // Ort bzw. Home Assistant ist eingestellt, aber die Abfrage scheitert -> Grund anzeigen
    el.classList.remove('hidden-widget');
    el.replaceChildren(h('div', { class: 'weather-error' },
      h('div', {}, 'Wetter nicht verfügbar'),
      h('div', { class: 'error-text small', title: w.error }, w.error)));
    return;
  }
  if (!w || !w.current) {
    el.classList.add('hidden-widget');
    el.replaceChildren();
    return;
  }
  el.classList.remove('hidden-widget');
  const temp = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? '–' : `${Math.round(v)}°`);
  el.replaceChildren(
    h('div', { class: 'weather-now' },
      weatherIcon(w.current.state, w.current.isDay),
      h('div', {},
        h('div', { class: 'weather-temp' }, temp(w.current.temp)),
        h('div', { class: 'weather-text' }, weatherText(w.current.state)),
        w.name ? h('div', { class: 'weather-place' }, w.name) : null)),
    h('div', { class: 'weather-days', style: { gridTemplateColumns: `repeat(${(w.days || []).length || 1}, 48px)` } }, (w.days || []).map(d =>
      h('div', { class: 'weather-day', title: d.rain !== null && d.rain !== undefined ? `Niederschlag ${d.rain} %` : '' },
        h('div', { class: 'wd-name' }, new Date(`${d.date}T12:00:00`).toLocaleDateString('de-AT', { weekday: 'short' }).replace('.', '')),
        weatherIcon(d.state, true),
        h('div', { class: 'wd-temp' }, `${temp(d.max)} / ${temp(d.min)}`)))));
}

// ---------- Wetterseite (derselbe wetter-core.js wie TV-App und Tablet) ----------

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[data-src="${src}"]`)) return resolve();
    const s = h('script', { src, dataset: { src } });
    s.onload = resolve;
    s.onerror = () => reject(new Error(`${src} konnte nicht geladen werden`));
    document.head.append(s);
  });
}

let weatherOpen = false;
async function openWeatherPage() {
  const page = state.settings.weatherPage;
  if (weatherOpen || !page?.enabled) return;
  weatherOpen = true;
  let states = {};
  try {
    await loadScript('/wetter-core.js');
    states = await api('GET', '/api/ha/weather/states');
  } catch (err) {
    weatherOpen = false;
    return toast(err.message, 'error');
  }

  const host = h('div', { class: 'wx-host' });
  const frame = h('div', { class: 'wx-frame glass' }, host);
  const overlay = h('div', { class: 'wx-overlay', onmousedown: e => { if (e.target === overlay) close(); } }, frame);
  document.body.append(overlay);

  const ctl = window.WetterCore.create(host, {
    api: {
      state: eid => states[eid],
      ws: msg => api('POST', '/api/ha/weather/ws', { msg })
    },
    cfg: { entity: page.weather_entity, name: page.name, ...page.entities },
    icon: cond => `/weather/${cond}.svg`,
    tv: false,
    back: () => close(),
    page: 1,
    styleRoot: document.head
  });

  // Seite in einem Seitenverhältnis wie am Tablet, damit nichts gequetscht wird
  const layout = () => {
    const w = Math.min(window.innerWidth - 48, (window.innerHeight - 48) * 1.75);
    const hgt = Math.min(window.innerHeight - 48, w / 1.45);
    frame.style.width = `${w}px`;
    frame.style.height = `${hgt}px`;
    ctl.layout(host.clientWidth, host.clientHeight);
  };
  layout();
  requestAnimationFrame(() => overlay.classList.add('show'));

  // Zustände nachladen und nur geänderte melden
  const poll = setInterval(async () => {
    if (document.hidden) return;
    try {
      const next = await api('GET', '/api/ha/weather/states');
      for (const [eid, st] of Object.entries(next)) {
        const prev = states[eid];
        states[eid] = st;
        if (!prev || prev.last_updated !== st.last_updated || prev.state !== st.state) ctl.onState(eid);
      }
    } catch { /* nächster Versuch beim nächsten Intervall */ }
  }, 30_000);

  const onKey = e => {
    if (e.key === 'Escape' && !ctl.back()) close();
    else if (e.key === 'ArrowLeft' && ctl.page > 1) ctl.setPage(ctl.page - 1);
    else if (e.key === 'ArrowRight' && ctl.page < 3) ctl.setPage(ctl.page + 1);
  };
  window.addEventListener('resize', layout);
  document.addEventListener('keydown', onKey, true);

  function close() {
    clearInterval(poll);
    window.removeEventListener('resize', layout);
    document.removeEventListener('keydown', onKey, true);
    ctl.destroy();
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 200);
    weatherOpen = false;
  }
}

const WEATHER_FIELDS = [
  ['temperature', 'Temperatur'], ['feels_like', 'Gefühlt'], ['humidity', 'Luftfeuchte'], ['dewpoint', 'Taupunkt'],
  ['wind', 'Wind'], ['gust', 'Böen'], ['direction', 'Windrichtung'], ['pressure', 'Luftdruck'],
  ['rain_today', 'Regen heute'], ['raining', 'Regensensor'], ['uv', 'UV-Index'], ['lux', 'Helligkeit'],
  ['temperature_wp', 'Außenfühler Wärmepumpe'], ['warnings', 'Unwetterwarnungen'],
  ['sun', 'Sonne am Haus'], ['sunshine_today', 'Sonnenschein heute'],
  ['pv_east_power', 'PV Ost Leistung'], ['pv_west_power', 'PV West Leistung'],
  ['pv_east_energy', 'PV Ost Energie'], ['pv_west_energy', 'PV West Energie'], ['pv_today', 'PV Ertrag heute']
];

function openWeatherPageSettings() {
  const page = state.settings.weatherPage;
  const enabled = checkInput('Wetterseite aus Home Assistant verwenden (Klick aufs Wetter)', page.enabled);
  const name = textInput(page.name, { placeholder: 'Garten' });
  const weatherEntity = textInput(page.weather_entity, { placeholder: 'weather.forecast_home' });
  const inputs = Object.fromEntries(WEATHER_FIELDS.map(([k]) => [k, textInput(page.entities?.[k], { placeholder: 'sensor.…' })]));
  const result = h('div', { class: 'test-result' });
  const values = () => ({
    enabled: enabled.input.checked,
    name: name.value,
    weather_entity: weatherEntity.value.trim(),
    entities: Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]))
  });

  const check = async () => {
    result.replaceChildren(h('span', { class: 'muted' }, 'Prüfe …'));
    Object.values(inputs).concat(weatherEntity).forEach(el => el.classList.remove('invalid'));
    try {
      const r = await api('POST', '/api/weatherpage/check', values());
      r.missing.forEach(id => Object.values(inputs).concat(weatherEntity).filter(el => el.value.trim() === id).forEach(el => el.classList.add('invalid')));
      result.replaceChildren(r.missing.length
        ? h('span', { class: 'error-text' }, `${r.missing.length} von ${r.checked} Entitäten nicht gefunden (rot markiert)`)
        : h('span', { class: 'ok-text' }, `Alle ${r.checked} Entitäten gefunden`));
    } catch (err) {
      result.replaceChildren(h('span', { class: 'error-text' }, err.message));
    }
  };
  const save = async () => {
    try {
      state.settings = await api('PUT', '/api/weatherpage', values());
      modal.close();
      toast('Wetterseite gespeichert');
      refreshWeather();
    } catch (err) { toast(err.message, 'error'); }
  };

  const modal = openModal({
    title: 'Wetterseite',
    wide: true,
    body: [
      enabled.el,
      h('div', { class: 'field-row two' }, field('Name der Station', name), field('Wetter-Entität (Vorhersage)', weatherEntity)),
      h('p', { class: 'help' }, 'Voreingestellt sind die Entitäten deiner weather-page-card. Leere Felder werden ausgelassen.'),
      h('div', { class: 'entity-grid' }, WEATHER_FIELDS.map(([k, label]) => field(label, inputs[k]))),
      h('div', { class: 'test-row' }, h('button', { class: 'btn', onclick: check }, 'In Home Assistant prüfen'), result)],
    footer: [
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
}

// ---------- Familienkalender (derselbe calendar-popup.js wie in Home Assistant) ----------

let familyPopup = null;
async function openFamilyCalendar() {
  const cfg = state.settings.familyCalendar;
  if (!cfg?.entity) {
    if (state.loggedIn) return openFamilyCalendarSettings();
    return toast('Der Familienkalender ist noch nicht eingerichtet.', 'error');
  }
  let states;
  try {
    await loadScript('/ha-icon.js');
    await loadScript('/calendar-popup.js');
    states = await api('GET', '/api/ha/family/states');
  } catch (err) {
    return toast(err.message, 'error');
  }
  if (!states[cfg.entity]) return toast(`${cfg.entity} gibt es in Home Assistant nicht.`, 'error');

  // Schlankes "hass" für die Karte: nur Termine dieses Kalenders und die Wettervorhersage
  const hass = {
    states,
    callApi: async (method, path) => {
      const m = /^calendars\/[^?]+\?(.*)$/.exec(path);
      if (method !== 'GET' || !m) throw new Error('Aufruf nicht erlaubt');
      return api('GET', `/api/ha/family/events?${m[1]}`);
    },
    callWS: msg => api('POST', '/api/ha/family/ws', { msg })
  };

  if (!familyPopup) {
    familyPopup = document.createElement('ha-calendar-popup');
    familyPopup.style.display = 'none';
    document.body.append(familyPopup);
    const fit = () => {
      // gezeichnet für das 2880 × 1800 große Tablet – auf den Bildschirm verkleinert
      familyPopup.style.zoom = String(Math.min(window.innerWidth / 2880, window.innerHeight / 1800) * 1.08);
    };
    fit();
    window.addEventListener('resize', fit);
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || familyPopup.style.display === 'none') return;
      if (familyPopup._picker || familyPopup._tt || familyPopup._evModal || familyPopup._form) return;
      familyPopup.close();
    });
  }
  familyPopup.setup({
    entity: cfg.entity,
    weather_entity: states[state.settings.weatherPage?.weather_entity] ? state.settings.weatherPage.weather_entity : null,
    onChange: () => {
      Object.values(calendarView).forEach(v => { v.data = null; });
      renderGrid();
      paintLive();
    }
  });
  familyPopup.hass = hass;
  familyPopup.open();
}

async function openFamilyCalendarSettings() {
  const current = state.settings.familyCalendar?.entity || '';
  const sel = h('select', {}, h('option', { value: '' }, 'Lade Kalender …'));
  const modal = openModal({
    title: 'Familienkalender',
    body: [
      field('Kalender', sel, 'Der Kalender, den die Karte „Kalender Familie“ in Home Assistant verwendet. Lesen geht ohne Anmeldung, Termine anlegen und ändern nur angemeldet.'),
      h('p', { class: 'help' }, 'Öffnen über den Kalender-Knopf in einer Kalendergruppe oder als Kachel (Typ „Tool“ → Familienkalender).')],
    footer: [
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          try {
            state.settings = await api('PUT', '/api/familycalendar', { entity: sel.value });
            modal.close();
            toast('Familienkalender gespeichert');
            renderGrid();
          } catch (err) { toast(err.message, 'error'); }
        }
      }, 'Speichern')]
  });
  try {
    const list = await api('GET', '/api/homeassistant/calendars');
    sel.replaceChildren(h('option', { value: '' }, '– keiner –'), ...list.map(c => h('option', { value: c.entity }, `${c.name} (${c.entity})`)));
    sel.value = current;
  } catch (err) {
    sel.replaceChildren(h('option', { value: current }, current || '–'));
    toast(err.message, 'error');
  }
}

// Tabs
function renderTabs() {
  const nav = document.getElementById('tabs');
  nav.replaceChildren();
  if (state.tabs.length <= 1 && !state.edit) {
    nav.classList.add('hidden');
    return;
  }
  nav.classList.remove('hidden');
  const list = h('div', { class: 'tab-list' }, state.tabs.map(tab =>
    h('button', {
      // jeder Tab-Knopf in seiner eigenen Farbe; Effekt beim Darüberfahren je Tab oder global
      class: `tab${tab.id === state.tabId ? ' active' : ''}${tab.link ? ' tab-link' : ''} hover-${tab.hover || state.settings.tabHoverFx || 'color'}`,
      style: { '--tab-color': accentColor(tab.accent) || accentColor(state.settings.accent) || ACCENTS.slate.color },
      dataset: { id: tab.id },
      title: isNetplanLink(tab.link) ? 'Netzplan öffnen' : tab.link ? `${tab.link}${tab.linkTarget === 'same' ? '' : ' (neues Fenster)'}` : null,
      onclick: () => (tab.link ? openTabLink(tab) : selectTab(tab.id))
    }, tab.name, tab.link && !isNetplanLink(tab.link) ? h('span', { class: 'tab-ext' }, '↗') : null,
    state.edit ? h('span', { class: 'tab-edit', title: 'Tab bearbeiten', onclick: e => { e.stopPropagation(); openTabForm(tab); } }, svgIcon('pencil')) : null)));
  nav.append(list);
  if (state.edit) {
    nav.append(h('button', { class: 'tab add', onclick: () => openTabForm() }, svgIcon('plus'), 'Tab'));
    Sortable.create(list, {
      animation: 160,
      onEnd: () => reorder('tabs', 0, list)
    });
  }
}

// Link-Tab: Adresse öffnen statt Kacheln zu zeigen
function openTabLink(tab) {
  // Netzplan-Tab: öffnet den Netzplan hier im Leitstand
  if (isNetplanLink(tab.link)) return openTool('ipam');
  if (tab.linkTarget === 'same') location.href = tab.link;
  else window.open(tab.link, '_blank', 'noopener');
}

function selectTab(id) {
  if (id === state.tabId) return;
  const s = state.settings;
  const from = state.tabs.findIndex(t => t.id === state.tabId);
  const to = state.tabs.findIndex(t => t.id === id);
  state.tabId = id;
  store.set('leitstand.tab', String(id));
  applyTheme();
  renderTabs();
  renderGrid();
  animateTabEnter(to >= from ? 1 : -1);
  renderBackground({ fx: s.tabBgFx, duration: s.tabBgDuration });
  paintLive();
  refreshLive();
}

// Kacheln beim Tab-Wechsel weich einblenden (Gruppen leicht versetzt)
function animateTabEnter(dir) {
  const s = state.settings;
  const grid = document.getElementById('grid');
  if (s.tabTileFx === 'none' || !s.tabTileDuration || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  grid.style.setProperty('--tab-dur', `${s.tabTileDuration}ms`);
  grid.style.setProperty('--tab-dir', String(dir));
  const items = [...grid.children];
  items.forEach((el, i) => {
    el.classList.remove('tab-enter');
    el.dataset.fx = s.tabTileFx;
    el.style.animationDelay = `${Math.min(i, 8) * Math.round(s.tabTileDuration / 8)}ms`;
    void el.offsetWidth;
    el.classList.add('tab-enter');
    el.addEventListener('animationend', () => { el.classList.remove('tab-enter'); el.style.animationDelay = ''; }, { once: true });
  });
}

function currentTab() {
  return state.tabs.find(t => t.id === state.tabId);
}

// Spalten: laut Tab (höchstens so viele, wie hineinpassen) oder automatisch die ganze Breite füllen
function effectiveColumns(tab) {
  const s = state.settings;
  const grid = document.getElementById('grid');
  const width = (grid?.clientWidth || window.innerWidth - 64) / (s.uiScale / 100);
  const fit = Math.max(1, Math.floor((width + s.gap) / (s.minColumn + s.gap)));
  if (s.columnsMode !== 'auto') return Math.min(tab?.columns || 4, fit);
  // Automatisch: nicht mehr Spalten als Gruppen – so füllen sie die ganze Breite ohne leere Lücke
  const groups = (tab?.groups || []).filter(g => g.layout !== 'row' && g.widget !== 'calendar').length;
  return Math.max(1, Math.min(fit, groups || fit));
}

// Gruppen und Kacheln
function renderGrid() {
  const grid = document.getElementById('grid');
  grid.replaceChildren();
  const tab = currentTab();

  if (!state.tabs.length) {
    grid.style.gridTemplateColumns = '1fr';
    grid.append(h('div', { class: 'empty glass' },
      h('h2', {}, 'Willkommen im Leitstand'),
      h('p', {}, 'Noch ist alles leer. Übernimm deine GetHomepage-Konfiguration oder lege den ersten Tab an.'),
      h('div', { class: 'empty-actions' },
        h('button', { class: 'btn primary', onclick: () => requireEdit(openImport) }, svgIcon('import'), 'Aus GetHomepage importieren'),
        h('button', { class: 'btn', onclick: () => requireEdit(() => openTabForm()) }, svgIcon('plus'), 'Tab anlegen'))));
    return;
  }

  const cols = effectiveColumns(tab);
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

  for (const group of tab?.groups || []) grid.append(groupEl(group, cols));
  scheduleAlign();

  if (state.edit) {
    grid.append(h('button', { class: 'add-group', onclick: () => openGroupForm(null) }, svgIcon('plus'), 'Gruppe hinzufügen'));
    Sortable.create(grid, {
      animation: 160,
      handle: '.group-head',
      draggable: '.group',
      onEnd: () => reorder('groups', state.tabId, grid)
    });
  }
}

function groupEl(group, cols) {
  if (group.widget === 'calendar') return calendarGroupEl(group);
  if (group.widget === 'quick') return quickGroupEl(group);
  const isRow = group.layout === 'row';
  const list = h('div', {
    class: `tile-list${isRow ? ' row' : ''}`,
    dataset: { group: group.id },
    style: isRow ? { gridTemplateColumns: `repeat(${Math.min(group.columns, Math.max(1, cols * 2))}, minmax(0, 1fr))` } : {}
  }, group.tiles.map(tileEl));

  if (state.edit) {
    list.append(h('button', { class: 'add-tile', onclick: () => openTileForm(null, group.id) }, svgIcon('plus'), 'Kachel'));
    Sortable.create(list, {
      group: 'tiles',
      animation: 160,
      draggable: '.tile',
      onEnd: evt => {
        reorder('tiles', Number(evt.to.dataset.group), evt.to);
        if (evt.from !== evt.to) reorder('tiles', Number(evt.from.dataset.group), evt.from);
      }
    });
  }

  // Darstellung je Gruppe (sonst wie im Design); optional eingebaut/extern kennzeichnen
  const style = group.tileStyle || state.settings.tileStyle || 'list';
  return h('section', { class: `group glass ts-${style}${group.markOrigin ? ' mark-origin' : ''}${isRow ? ' span-all' : ''}`, dataset: { id: group.id } },
    h('div', { class: 'group-head' },
      h('h2', {}, group.name),
      state.edit ? h('div', { class: 'group-actions' },
        h('button', { class: 'icon-btn', title: 'Kachel hinzufügen', onclick: () => openTileForm(null, group.id) }, svgIcon('plus')),
        h('button', { class: 'icon-btn', title: 'Gruppe bearbeiten', onclick: () => openGroupForm(group) }, svgIcon('pencil'))) : null),
    list);
}

// ---------- Schnell-Eingabe: einfügen, erkennen, passende Aktion ----------

const RE_HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.?$/i;
function quickKind(raw) {
  const v = raw.trim();
  if (!v) return null;
  if (looksLikeMac(v) && !v.includes('/')) return { kind: 'mac', label: 'MAC-Adresse' };
  if (looksLikeIp(v)) {
    const priv = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(v) || /^(f[cd]|fe[89ab])/i.test(v);
    return { kind: 'ip', label: priv ? 'private IP-Adresse' : (v.includes(':') ? 'öffentliche IPv6-Adresse' : 'öffentliche IPv4-Adresse'), public: !priv };
  }
  if (looksLikeNetwork(v)) return { kind: 'net', label: 'Netz / Bereich' };
  if (RE_HOST.test(v) && /[a-z]/i.test(v)) return { kind: 'host', label: v.includes('.') ? 'Hostname / Domain' : 'Hostname' };
  return { kind: 'text', label: 'Text' };
}

function quickGroupEl(group) {
  const input = h('input', { type: 'text', class: 'quick-input mono', placeholder: 'IP, Netz, MAC oder Hostname einfügen …', spellcheck: false, autocomplete: 'off' });
  const kindEl = h('span', { class: 'quick-kind muted small' });
  const actions = h('div', { class: 'quick-actions' });
  const extra = h('div', { class: 'quick-extra' });
  const act = (icon, label, run, primary) => ({ icon, label, run, primary });

  const actionsFor = v => {
    const k = quickKind(v);
    if (!k) return [];
    const list = [];
    if (k.kind === 'ip') {
      list.push(act('mdi-magnify', 'IP analysieren', () => openTool('ipinfo', null, v)));
      if (k.public) list.push(act('mdi-lock-open-variant-outline', 'Ports prüfen', () => openTool('ipinfo', null, v, { autoScan: true })));
      list.push(act('mdi-calculator-variant-outline', 'Subnetz berechnen', () => openTool('subnet', null, v)));
    }
    if (k.kind === 'net') list.push(act('mdi-calculator-variant-outline', 'Subnetz berechnen', () => openTool('subnet', null, v)));
    if (k.kind === 'mac') list.push(act('mdi-expansion-card-variant', 'Hersteller suchen', () => openTool('mac', null, v)));
    if (k.kind === 'host') list.push(act('mdi-dns-outline', 'Auflösen', () => resolveHost(v)));
    if (['ip', 'net', 'mac', 'host'].includes(k.kind) && state.me?.ipam) list.push(act('mdi-lan', 'Im Netzplan suchen', () => openTool('ipam', null, v)));
    if (k.kind === 'host' || k.kind === 'text') list.push(act('mdi-web', 'Im Web suchen', () => {
      const url = (state.settings.searchUrl || 'https://duckduckgo.com/?q=') + encodeURIComponent(v);
      window.open(url, '_blank', 'noopener');
    }));
    if (list.length) list[0].primary = true;
    return list;
  };

  const resolveHost = async name => {
    extra.replaceChildren(h('span', { class: 'muted small' }, `Löse ${name} auf …`));
    try {
      const r = await api('GET', `/api/resolve?name=${encodeURIComponent(name)}`);
      if (!r.addresses.length) return extra.replaceChildren(h('span', { class: 'muted small' }, `${name}: keine Adresse gefunden`));
      extra.replaceChildren(h('span', { class: 'muted small' }, `${name} →`), ...r.addresses.map(a => h('button', {
        class: 'quick-chip mono', title: 'IP analysieren', onclick: () => openTool('ipinfo', null, a)
      }, a)));
    } catch (err) { extra.replaceChildren(h('span', { class: 'error-text small' }, err.message)); }
  };

  let current = [];
  const paint = () => {
    const v = input.value.trim();
    const k = quickKind(v);
    kindEl.textContent = k ? `erkannt: ${k.label}` : '';
    current = actionsFor(v);
    extra.replaceChildren();
    actions.replaceChildren(...(v ? current : [
      act('mdi-magnify', 'IP-Analyse', () => openTool('ipinfo')),
      act('mdi-calculator-variant-outline', 'Subnetz-Rechner', () => openTool('subnet')),
      act('mdi-expansion-card-variant', 'MAC-Hersteller', () => openTool('mac')),
      ...(state.me?.ipam ? [act('mdi-lan', 'Netzplan', () => openTool('ipam'))] : [])
    ]).map(a => h('button', { class: `quick-btn${a.primary ? ' primary' : ''}`, onclick: a.run },
      iconEl(a.icon, a.label, 'xs'), a.label, a.primary ? h('span', { class: 'quick-enter' }, '↵') : null)));
  };
  input.addEventListener('input', paint);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && current[0]) { e.preventDefault(); current[0].run(); }
    if (e.key === 'Escape') { input.value = ''; paint(); }
  });
  input.addEventListener('paste', () => setTimeout(paint, 0));

  // Passwort immer griffbereit
  const pw = h('span', { class: 'mono quick-pw' });
  const newPw = () => { pw.textContent = generatePassword(20, { upper: true, lower: true, digits: true, symbols: true, noSimilar: true }).value; };
  newPw();
  const pwRow = h('div', { class: 'quick-pw-row' },
    h('span', { class: 'muted small' }, 'Passwort'), pw,
    h('button', { class: 'icon-btn', title: 'Kopieren', onclick: async () => { await copyText(pw.textContent); toast('Passwort kopiert'); newPw(); } }, svgIcon('copy')),
    h('button', { class: 'icon-btn', title: 'Neues Passwort', onclick: newPw }, svgIcon('refresh')),
    h('button', { class: 'btn small-btn', onclick: () => openTool('password') }, 'Mehr …'));

  paint();
  return h('section', { class: 'group glass span-all quick-group', dataset: { id: group.id } },
    h('div', { class: 'group-head' },
      h('h2', {}, group.name),
      state.edit ? h('div', { class: 'group-actions' },
        h('button', { class: 'icon-btn', title: 'Gruppe bearbeiten', onclick: () => openGroupForm(group) }, svgIcon('pencil'))) : null),
    h('div', { class: 'quick-row' }, svgIcon('search'), input, kindEl),
    actions, extra, pwRow);
}

// ---------- Kalender (aus Home Assistant) ----------

const DAY = 86_400_000;
// groupId -> { start: 'YYYY-MM-DD', follow: true = beginnt immer mit heute, data }
const calendarView = {};

const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Ganztägige Termine kommen als "YYYY-MM-DD" (lokales Datum), andere mit Uhrzeit und Zeitzone
const parseWhen = v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(v));

function calendarGroupEl(group) {
  const view = calendarView[group.id] ||= { start: isoDate(new Date()), follow: true, data: null };
  const body = h('div', { class: 'cal-body' });
  const title = h('div', { class: 'cal-range' });
  const todayBtn = h('button', { class: 'btn small-btn' }, 'Heute');

  const go = start => {
    view.start = start;
    view.follow = start === isoDate(new Date());
    view.data = null;
    todayBtn.classList.toggle('active', view.follow);
    loadCalendar(group, body, title);
  };
  const shift = n => {
    const d = new Date(`${view.start}T00:00:00`);
    d.setDate(d.getDate() + n);
    go(isoDate(d));
  };
  todayBtn.addEventListener('click', () => go(isoDate(new Date())));
  todayBtn.classList.toggle('active', view.follow);
  const days = group.widgetConfig?.days || 7;

  const el = h('section', { class: 'group glass span-all calendar', dataset: { id: group.id } },
    h('div', { class: 'group-head' },
      h('h2', {}, group.name),
      h('div', { class: 'cal-nav' },
        title,
        h('button', { class: 'icon-btn', title: 'Zurück', onclick: () => shift(-days) }, svgIcon('left')),
        todayBtn,
        h('button', { class: 'icon-btn', title: 'Weiter', onclick: () => shift(days) }, svgIcon('right')),
        state.settings.familyCalendar?.entity ? h('button', { class: 'btn small-btn', title: 'Familienkalender öffnen', onclick: openFamilyCalendar }, svgIcon('calendar'), 'Familie') : null,
        state.edit ? h('button', { class: 'icon-btn', title: 'Kalender bearbeiten', onclick: () => openGroupForm(group) }, svgIcon('pencil')) : null)),
    body);
  loadCalendar(group, body, title);
  return el;
}

async function loadCalendar(group, body, title) {
  const view = calendarView[group.id];
  const days = group.widgetConfig?.days || 7;
  // Nach Mitternacht rückt die Ansicht mit, solange sie bei "heute" steht
  if (view.follow && view.start !== isoDate(new Date())) {
    view.start = isoDate(new Date());
    view.data = null;
  }
  const start = new Date(`${view.start}T00:00:00`);
  const end = new Date(start.getTime() + (days - 1) * DAY);
  const fmt = (d, opts) => d.toLocaleDateString('de-AT', opts);
  title.textContent = start.getMonth() === end.getMonth()
    ? `${fmt(start, { day: 'numeric' })}. – ${fmt(end, { day: 'numeric', month: 'long', year: 'numeric' })}`
    : `${fmt(start, { day: 'numeric', month: 'short' })} – ${fmt(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;

  if (!group.widgetConfig?.calendars?.length) {
    body.replaceChildren(h('div', { class: 'cal-empty muted' }, 'Noch keine Kalender ausgewählt – im Bearbeitungsmodus über den Stift einrichten.'));
    return;
  }
  if (view.data) return paintCalendar(group, body);
  if (!body.children.length) body.append(h('div', { class: 'cal-empty muted' }, 'Lade Termine …'));
  try {
    view.data = await api('GET', `/api/calendar/${group.id}?start=${view.start}`);
    paintCalendar(group, body);
  } catch (err) {
    body.replaceChildren(h('div', { class: 'cal-empty error-text' }, err.message));
  }
}

function paintCalendar(group, body) {
  const view = calendarView[group.id];
  const { calendars, events, errors } = view.data;
  const days = group.widgetConfig?.days || 7;
  const start = new Date(`${view.start}T00:00:00`);
  const today = isoDate(new Date());
  const tomorrow = isoDate(new Date(Date.now() + DAY));
  const time = d => d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });

  const columns = [];
  for (let i = 0; i < days; i++) {
    const dayStart = new Date(start);
    dayStart.setDate(start.getDate() + i);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayStart.getDate() + 1);
    const items = events.filter(e => parseWhen(e.start) < dayEnd && parseWhen(e.end || e.start) > dayStart
      || (!e.end && parseWhen(e.start) >= dayStart && parseWhen(e.start) < dayEnd));
    const isToday = isoDate(dayStart) === today;
    const isTomorrow = isoDate(dayStart) === tomorrow;
    const weekday = dayStart.toLocaleDateString('de-AT', { weekday: 'short' }).replace('.', '');
    const weekend = dayStart.getDay() % 6 === 0;
    columns.push(h('div', { class: `cal-day${isToday ? ' today' : ''}${weekend ? ' weekend' : ''}${dayStart.getDay() === 1 && i > 0 ? ' week-start' : ''}` },
      h('div', { class: 'cal-day-head' },
        h('span', { class: 'cal-wd' }, isToday ? 'Heute' : isTomorrow ? 'Morgen' : weekday,
          isToday || isTomorrow ? h('span', { class: 'cal-wd-sub' }, weekday) : null),
        h('span', { class: 'cal-dn' }, String(dayStart.getDate()),
          dayStart.getDate() === 1 || i === 0 ? h('span', { class: 'cal-mon' }, dayStart.toLocaleDateString('de-AT', { month: 'short' }).replace('.', '')) : null)),
      h('div', { class: 'cal-events' }, items.map(e => {
        const cal = calendars[e.cal] || {};
        const s = parseWhen(e.start);
        const startsBefore = !e.allDay && s < dayStart;
        return h('div', {
          class: `cal-event${e.allDay ? ' allday' : ''}`,
          style: { '--cal': cal.color || '#8ea3c0' },
          title: [e.title, cal.name, e.location].filter(Boolean).join(' · ')
        },
        !e.allDay ? h('span', { class: 'cal-time' }, startsBefore ? '…' : time(s)) : null,
        h('span', { class: 'cal-title' }, e.title));
      }))));
  }

  body.replaceChildren(
    h('div', { class: 'cal-grid', style: { gridTemplateColumns: `repeat(${days}, minmax(0, 1fr))` } }, columns),
    h('div', { class: 'cal-legend' },
      calendars.map(c => h('span', { class: 'cal-key', style: { '--cal': c.color } }, c.name)),
      errors?.length ? h('span', { class: 'error-text small', title: errors.join('\n') }, `${errors.length} Kalender nicht erreichbar`) : null));
}

function tileEl(t) {
  const newTab = t.newTab ?? state.settings.newTab;
  const isLink = !state.edit && t.kind !== 'tool' && t.url;
  const tool = t.kind === 'tool' ? TOOLS[t.tool] : null;
  const attrs = {
    class: `tile ${t.kind}`,
    dataset: { id: t.id },
    title: t.url || ''
  };
  if (isLink) {
    attrs.href = t.url;
    if (newTab) { attrs.target = '_blank'; attrs.rel = 'noopener noreferrer'; }
  }
  if (state.edit) attrs.onclick = () => openTileForm(t.id, t.groupId);
  else if (tool) attrs.onclick = () => openTool(t.tool, t.name);

  const compact = t.kind === 'bookmark';
  return h(isLink ? 'a' : 'div', attrs,
    h('div', { class: 'tile-main' },
      iconEl(t.icon || tool?.icon, t.name, compact ? 'sm' : 'md'),
      h('div', { class: 'tile-text' },
        h('div', { class: 'tile-name' }, t.name, t.kind !== 'tool' && t.url ? h('span', { class: 'ext-mark', 'aria-hidden': 'true' }, '↗') : null),
        t.description && !compact ? h('div', { class: 'tile-desc' }, t.description) : null),
      t.monitor !== 'none' ? h('span', { class: 'dot', dataset: { state: 'unknown' } }) : null,
      state.edit && t.legacyType && !t.integration ? h('span', { class: 'badge', title: 'Widget aus GetHomepage übernommen – Integration noch nicht zugeordnet' }, t.legacyType) : null),
    t.kind !== 'tool' && t.links?.length ? tileLinksEl(t, newTab) : null,
    t.integration ? h('div', { class: 'stats' }) : null);
}

// Zusatzlinks als kleine Knöpfe; liegen in der Kachel, öffnen aber ihr eigenes Ziel
function tileLinksEl(t, newTab) {
  const go = (l, e, forceNew) => {
    if (state.edit) return;
    e.preventDefault();
    e.stopPropagation();
    if (forceNew || newTab) window.open(l.url, '_blank', 'noopener,noreferrer');
    else location.href = l.url;
  };
  return h('div', { class: 'tile-links' }, t.links.map((l, i) => h('span', {
    class: 'tile-link', role: 'link', tabindex: 0, title: l.url, dataset: { idx: i },
    onclick: e => go(l, e, e.ctrlKey || e.metaKey),
    onauxclick: e => { if (e.button === 1) go(l, e, true); },
    onkeydown: e => { if (e.key === 'Enter') go(l, e); }
  },
  l.icon ? iconEl(l.icon, l.name, 'xs') : null,
  h('span', { class: 'tile-link-name' }, l.name),
  l.monitor ? h('span', { class: 'dot sm', dataset: { state: 'unknown' } }) : null)));
}

// Status-Punkte und Integrationswerte aktualisieren, ohne neu aufzubauen
function paintLive() {
  scheduleAlign();
  for (const el of document.querySelectorAll('#grid .tile')) {
    const id = el.dataset.id;
    const paintDot = (dot, st) => {
      if (!dot || !st) return;
      dot.dataset.state = st.state;
      dot.title = st.state === 'up' ? `Erreichbar${st.ms !== null ? ` · ${st.ms} ms` : ''}` : `Nicht erreichbar · ${st.detail}`;
    };
    paintDot(el.querySelector('.tile-main > .dot'), state.status[id]);
    for (const link of el.querySelectorAll('.tile-link')) paintDot(link.querySelector('.dot'), state.status[`${id}:${link.dataset.idx}`]);
    const stats = el.querySelector('.stats');
    const d = state.data[id];
    if (stats && d) {
      if (d.error) {
        stats.replaceChildren(h('div', { class: 'stat-error', title: d.error }, d.error));
        stats.style.gridTemplateColumns = '';
      } else {
        stats.style.gridTemplateColumns = `repeat(${Math.max(1, d.values.length)}, minmax(0, 1fr))`;
        stats.replaceChildren(...d.values.map(v =>
          h('div', { class: 'stat' }, h('div', { class: 'stat-value' }, v.value), h('div', { class: 'stat-label' }, v.label))));
      }
    }
  }
}

// Kacheln gruppenübergreifend ausrichten: „rows“ = die n-te Kachel aller Gruppen derselben Bildschirmzeile
// gleich hoch (Namen und Werte liegen auf einer Linie), „uniform“ = alle Kacheln des Tabs gleich hoch
function alignTiles() {
  const grid = document.getElementById('grid');
  const mode = state.settings.tileAlign || 'free';
  const lists = [...grid.querySelectorAll('.group:not(.ts-icons) > .tile-list:not(.row)')];
  const tilesOf = l => [...l.children].filter(el => el.classList.contains('tile'));
  lists.forEach(l => tilesOf(l).forEach(t => { t.style.minHeight = ''; }));
  if (mode === 'free' || window.innerWidth < 700) return;
  const set = (tiles, hgt) => tiles.forEach(t => { t.style.minHeight = `${hgt}px`; });
  if (mode === 'uniform') {
    for (const kind of ['bookmark', 'other']) {
      const all = lists.flatMap(tilesOf).filter(t => (kind === 'bookmark') === t.classList.contains('bookmark'));
      if (all.length) set(all, Math.max(...all.map(t => t.offsetHeight)));
    }
    return;
  }
  // Gruppen nach Bildschirmzeile sammeln (gleiche Oberkante)
  const rows = new Map();
  for (const l of lists) {
    const top = Math.round(l.closest('.group').getBoundingClientRect().top);
    if (!rows.has(top)) rows.set(top, []);
    rows.get(top).push(tilesOf(l));
  }
  for (const groups of rows.values()) {
    if (groups.length < 2) continue;
    const n = Math.max(...groups.map(g => g.length));
    for (let i = 0; i < n; i++) {
      const row = groups.map(g => g[i]).filter(Boolean);
      set(row, Math.max(...row.map(t => t.offsetHeight)));
    }
  }
}
let alignTimer = null;
const scheduleAlign = () => { cancelAnimationFrame(alignTimer); alignTimer = requestAnimationFrame(alignTiles); };

window.addEventListener('resize', () => {
  scheduleAlign();
  const grid = document.getElementById('grid');
  if (state.tabs.length) grid.style.gridTemplateColumns = `repeat(${effectiveColumns(currentTab())}, minmax(0, 1fr))`;
});

async function reorder(kind, parentId, container) {
  const selector = kind === 'tabs' ? '.tab[data-id]' : kind === 'groups' ? '.group[data-id]' : '.tile[data-id]';
  const ids = [...container.querySelectorAll(`:scope > ${selector}`)].map(el => Number(el.dataset.id));
  try {
    await api('POST', '/api/reorder', { kind, parentId, ids });
    await loadBoard();
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------- Suche / Schnellstart ----------

// Treffer gewichten: Name vor Beschreibung vor Adresse. Bei der Adresse zählt nur Host und Pfad
// (ohne "https://"), sonst passt fast jede Eingabe auf jede Kachel.
function rankTiles(tiles, q) {
  const words = q.split(/\s+/).filter(Boolean);
  const hostPath = url => String(url || '').toLowerCase().replace(/^https?:\/\//, '');
  const scoreOne = (t, w) => {
    const name = (t.name || '').toLowerCase();
    const desc = (t.description || '').toLowerCase();
    if (name.startsWith(w)) return 100;
    if (name.split(/[\s\-_./]+/).some(part => part.startsWith(w))) return 80;
    if (w.length >= 2 && name.includes(w)) return 60;
    if (desc.split(/[\s\-_./]+/).some(part => part.startsWith(w))) return 40;
    if (w.length >= 3 && desc.includes(w)) return 30;
    if (w.length >= 3 && hostPath(t.url).includes(w)) return 20;
    return 0;
  };
  return tiles
    .map(t => {
      const scores = words.map(w => scoreOne(t, w));
      return { t, score: scores.every(x => x > 0) ? scores.reduce((a, b) => a + b, 0) : 0 };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name, 'de'))
    .map(x => x.t);
}

function initSearch() {
  const input = document.getElementById('search');
  const results = document.getElementById('search-results');
  let matches = [];
  let selected = 0;

  const allTiles = () => state.tabs.flatMap(tab => tab.groups.flatMap(g => g.tiles.map(t => ({ ...t, tabName: tab.name, groupName: g.name }))));

  const open = item => {
    if (item.kind === 'tool') return openTool(item.tool, item.title || item.name, item.arg);
    if (!item.url) return;
    if (item.newTab ?? state.settings.newTab) window.open(item.url, '_blank', 'noopener');
    else location.href = item.url;
  };

  const paint = () => {
    results.replaceChildren();
    const q = input.value.trim();
    if (!q) { results.classList.remove('open'); return; }
    results.classList.add('open');
    matches.forEach((m, i) => results.append(
      h('div', { class: `result${i === selected ? ' selected' : ''}`, onmousedown: e => { e.preventDefault(); open(m); clear(); } },
        iconEl(m.icon || TOOLS[m.tool]?.icon, m.name, 'sm'),
        h('div', { class: 'result-text' },
          h('div', {}, m.name),
          h('div', { class: 'muted small' }, `${m.tabName} · ${m.groupName}`)))));
    results.append(h('div', { class: `result web${selected === matches.length ? ' selected' : ''}`, onmousedown: e => { e.preventDefault(); webSearch(q); } },
      svgIcon('search'), h('div', {}, `Im Web suchen: „${q}“`)));
  };

  const webSearch = q => {
    const url = (state.settings.searchUrl || 'https://duckduckgo.com/?q=') + encodeURIComponent(q);
    if (state.settings.newTab) window.open(url, '_blank', 'noopener'); else location.href = url;
    clear();
  };

  const clear = () => { input.value = ''; matches = []; paint(); input.blur(); };

  // Eingebaute Tools sind auch ohne eigene Kachel über die Suche erreichbar;
  // Adressen/Netze und MAC-Adressen öffnen direkt das passende Netzwerk-Tool.
  const toolHits = raw => {
    const hits = [];
    const tool = (id, name, arg) => ({ kind: 'tool', tool: id, name, title: TOOLS[id].name, arg, icon: TOOLS[id].icon, tabName: 'Werkzeug', groupName: TOOLS[id].name });
    if (looksLikeMac(raw)) hits.push(tool('mac', `Hersteller zu ${raw}`, raw));
    else if (looksLikeNetwork(raw)) {
      if (looksLikeIp(raw)) hits.push(tool('ipinfo', `IP ${raw} analysieren`, raw));
      hits.push(tool('subnet', `Subnetz ${raw} berechnen`, raw));
      if (state.me?.ipam) hits.push(tool('ipam', `${raw} im Netzplan suchen`, raw));
    }
    const tiles = new Set(allTiles().filter(t => t.kind === 'tool').map(t => t.tool));
    const builtin = Object.entries(TOOLS).filter(([id]) => !tiles.has(id))
      .map(([id, t]) => ({ ...tool(id, t.name), tabName: 'Werkzeug', groupName: 'eingebaut', description: id === 'mac' ? 'mac oui vendor' : id === 'subnet' ? 'ip cidr netz maske' : id === 'ipinfo' ? 'ip whois asn rdap blacklist public öffentlich' : '' }));
    return [...hits, ...rankTiles(builtin, raw.toLowerCase())];
  };

  input.addEventListener('input', () => {
    const raw = input.value.trim();
    const q = raw.toLowerCase();
    matches = q ? [...toolHits(raw), ...rankTiles(allTiles(), q)].slice(0, 7) : [];
    selected = 0;
    paint();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { selected = Math.min(matches.length, selected + 1); paint(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { selected = Math.max(0, selected - 1); paint(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      if (selected < matches.length) { open(matches[selected]); clear(); }
      else if (input.value.trim()) webSearch(input.value.trim());
    } else if (e.key === 'Escape') clear();
  });
  input.addEventListener('blur', () => setTimeout(() => results.classList.remove('open'), 150));
  input.addEventListener('focus', () => { if (input.value.trim()) results.classList.add('open'); });

  // Einfach lostippen: Tastatureingaben landen automatisch in der Suche
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    if (document.getElementById('modals').children.length || weatherOpen) return;
    if (familyPopup && familyPopup.style.display !== 'none') return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    input.focus();
  });
}

// ---------- Tools ----------

function openTool(id, title, arg, extra = {}) {
  const tool = TOOLS[id];
  if (!tool) return toast('Tool nicht gefunden', 'error');
  if (tool.login && !state.loggedIn) return showLogin(true, () => openTool(id, title, arg));
  if (id === 'ipam' && !state.me?.ipam) return toast('Keine Berechtigung für den Netzplan', 'error');
  if (id === 'familycal') return openFamilyCalendar();
  if (id === 'ipam') return openNetPlan(arg);
  const body = h('div', { class: 'tool' });
  openModal({ title: title || tool.name, body, wide: tool.wide });
  tool.render(body, { arg, loggedIn: state.loggedIn, canEdit: canEdit(), ownIp: ipInfo?.wan || null, login: () => showLogin(true), ...extra });
}

// Netzplan (IPAM) ist ein eigenständiges Modul (public/ipam/) und wird erst bei Bedarf geladen.
// Es bekommt nur diese Schnittstelle, damit Fenster und Bestätigungen überall gleich sind.
async function openNetPlan(query) {
  try {
    const { openIpam } = await import('./ipam/ipam.js');
    openIpam({ h, api, toast, openModal, confirmDialog, icon: iconEl, svgIcon, copyText }, { query });
  } catch (err) {
    toast(`Netzplan konnte nicht geladen werden: ${err.message}`, 'error');
  }
}

// ---------- Anmeldung und Rollen ----------

// Rollen in Leitstand: Betrachter < Redakteur < Admin; Superuser darf alles
const APP_RANK = { viewer: 1, editor: 2, admin: 3 };
const hasRole = role => !!state.me && (state.me.superuser || (APP_RANK[state.me.app] || 0) >= APP_RANK[role]);
const canEdit = () => hasRole('editor');
const isAdmin = () => hasRole('admin');

async function requireEdit(then) {
  if (state.loggedIn) {
    if (!canEdit()) return toast('Keine Bearbeitungsrechte – ein Admin kann sie unter „Benutzer & Rechte“ vergeben', 'error');
    if (!state.edit) { state.edit = true; render(); }
    then?.();
    return;
  }
  showLogin(false, () => {
    if (!canEdit()) return toast('Angemeldet – ohne Bearbeitungsrechte', 'info');
    state.edit = true; render(); then?.();
  });
}

// Anmelden: Benutzername + Passwort, ggf. Bestätigungscode (Zwei-Faktor), oder mit Microsoft (Entra ID)
async function showLogin(forView, after) {
  const methods = await api('GET', '/api/auth/methods').catch(() => ({}));
  const user = h('input', { type: 'text', placeholder: 'Benutzername', autocomplete: 'username', value: store.get('leitstand.user') || '',
    autocapitalize: 'off', spellcheck: 'false' });
  const pass = h('input', { type: 'password', placeholder: 'Passwort', autocomplete: 'current-password' });
  const code = h('input', { type: 'text', placeholder: '123456', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 6 });
  const codeField = h('div', { class: 'field', style: 'display:none' }, h('label', {}, 'Bestätigungscode aus der Authenticator-App'), code);
  const credFields = h('div', {}, field('Benutzername', user), field('Passwort', pass));
  let needCode = false;
  const submit = async () => {
    try {
      const r = await api('POST', '/api/auth/login', { username: user.value.trim(), password: pass.value, ...(needCode ? { totp: code.value } : {}) });
      if (r.needTotp) {
        needCode = true;
        credFields.style.display = 'none';
        codeField.style.display = '';
        setTimeout(() => code.focus(), 30);
        return;
      }
      store.set('leitstand.user', user.value.trim());
      modal.close();
      state.loggedIn = true;
      state.me = r.me;
      await loadBoard();
      if (isAdmin() && !state.integrations.length) state.integrations = await api('GET', '/api/integrations').catch(() => []);
      after?.();
    } catch (err) {
      toast(err.message, 'error');
      (needCode ? code : pass).select();
    }
  };
  [user, pass, code].forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); }));
  code.addEventListener('input', () => { if (/^\d{6}$/.test(code.value)) submit(); });
  const entra = methods.entra?.enabled
    ? h('div', { class: 'login-alt' },
      h('div', { class: 'login-or' }, 'oder'),
      h('a', { class: 'btn login-ms', href: '/api/auth/entra/start' }, msLogo(), methods.entra.label || 'Mit Microsoft anmelden'))
    : null;
  const modal = openModal({
    title: forView ? 'Anmelden' : 'Bearbeiten – Anmelden',
    body: h('div', { class: 'login-form' }, credFields, codeField, entra),
    footer: [h('button', { class: 'btn primary', onclick: submit }, 'Anmelden')]
  });
  setTimeout(() => (user.value ? pass : user).focus(), 50);
}

function msLogo() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'ms-logo');
  [['1', '1', '#b4836f'], ['11', '1', '#93ab7f'], ['1', '11', '#7f9fbf'], ['11', '11', '#c9b27a']].forEach(([x, y, fill]) => {
    const r = document.createElementNS(ns, 'rect');
    Object.entries({ x, y, width: 8, height: 8, fill }).forEach(([k, v]) => r.setAttribute(k, v));
    svg.append(r);
  });
  return svg;
}

// Benutzer-Knopf unten rechts: abgemeldet → Anmelden, angemeldet → Konto-Menü
function renderUserButton() {
  const btn = document.getElementById('user-btn');
  const me = state.me;
  btn.replaceChildren(me ? h('span', { class: 'user-initials' }, initials(me.displayName || me.username)) : svgIcon('user'));
  btn.title = me ? `${me.displayName || me.username} – Konto` : 'Anmelden';
  btn.classList.toggle('hidden', state.edit);
  // Ansicht als (Superuser testet Rechte): deutlich sichtbar, mit Beenden
  btn.classList.toggle('viewas', !!me?.viewAs);
  if (me?.viewAs) btn.title = `Ansicht als „${me.viewAs.label}“ – Klick: Konto, Ansicht beenden`;
  let bar = document.getElementById('viewas-bar');
  if (me?.viewAs) {
    if (!bar) { bar = h('div', { id: 'viewas-bar', class: 'viewas-bar' }); document.body.prepend(bar); }
    bar.replaceChildren(h('span', {}, `Ansicht als „${me.viewAs.label}“ – Leitstand und Netzplan zeigen genau diese Rechte.`),
      h('button', { class: 'btn small', onclick: async () => { try { await api('DELETE', '/api/auth/view-as'); } catch { /* egal */ } location.reload(); } }, 'Ansicht beenden'));
  } else bar?.remove();
  document.getElementById('edit-toggle').classList.toggle('hidden', state.edit || (state.loggedIn && !canEdit()));
}

const initials = name => String(name).split(/[\s.@_-]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';

async function openAccount() {
  if (!state.me) return showLogin(true);
  const { openAccountMenu } = await import('./iam/iam-ui.js');
  openAccountMenu(iamCtx());
}

// Schnittstelle für die Benutzerverwaltung (public/iam/), gleiche Fenster und Bestätigungen wie überall
const iamCtx = () => ({ h, api, toast, openModal, confirmDialog, svgIcon, copyText, me: state.me, logout, reload: loadBoard, scope: 'app', openNetplan: () => openTool('ipam') });

function renderEditBar() {
  const bar = document.getElementById('editbar');
  bar.replaceChildren();
  bar.classList.toggle('show', state.edit);
  renderUserButton();
  if (!state.edit) return;
  bar.append(
    h('span', { class: 'editbar-title' }, 'Bearbeitungsmodus'),
    h('button', { class: 'btn', onclick: () => openTabForm() }, svgIcon('plus'), 'Tab'),
    h('button', { class: 'btn', onclick: () => openGroupForm(null), disabled: !state.tabs.length }, svgIcon('plus'), 'Gruppe'),
    h('button', { class: 'btn', onclick: openImport }, svgIcon('import'), 'Import'),
    h('button', { class: 'btn', onclick: openSettings }, svgIcon('palette'), 'Design'),
    isAdmin() ? h('button', { class: 'btn', onclick: () => openHomeAssistant() }, svgIcon('home'), 'Home Assistant') : null,
    h('button', { class: 'btn', onclick: () => openIntegrationDocs(), title: 'Was auf den Zielsystemen einzurichten ist' }, svgIcon('key'), 'Integrationen einrichten'),
    h('button', { class: 'btn', title: 'Konto', onclick: openAccount }, svgIcon('user')),
    h('button', { class: 'btn primary', onclick: () => { state.edit = false; render(); } }, svgIcon('check'), 'Fertig'));
}

async function logout() {
  await api('POST', '/api/auth/logout').catch(() => {});
  state.loggedIn = false;
  state.me = null;
  state.edit = false;
  await loadBoard();
  render();
}

// ---------- Einrichtung der Integrationen (Doku) ----------

// Kleines Markup aus den Anleitungen: `code` und **fett** – ohne innerHTML
function richText(text) {
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1] !== undefined ? h('code', {}, m[1]) : h('strong', {}, m[2]));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function setupEl(def) {
  const su = def?.setup;
  if (!su) return null;
  return h('div', { class: 'setup-doc' },
    su.where ? h('div', { class: 'setup-where' }, 'Wo: ', su.where) : null,
    h('ol', { class: 'setup-steps' }, su.steps.map(st => h('li', {}, richText(st)))),
    su.notes?.length ? h('ul', { class: 'setup-notes' }, su.notes.map(n => h('li', {}, richText(n)))) : null,
    def.metrics?.length ? h('div', { class: 'setup-metrics' }, 'Mögliche Werte: ', def.metrics.map(mt => h('span', { class: 'chip', title: `Schlüssel: ${mt.key}` }, mt.label))) : null);
}

const DOC_GENERAL = [
  'Kachel im Bearbeitungsmodus öffnen → Typ „Dienst“ → **Integration** wählen. Zugangsdaten richtet nur ein Admin ein; sie werden verschlüsselt gespeichert und nie an den Browser zurückgegeben.',
  'Ist die **Paperless-URL / Proxmox-URL …** leer, nimmt Leitstand den Link der Kachel.',
  'Mit **Verbindung testen** im Kachel-Dialog sofort prüfen – die Fehlermeldung nennt meist den Grund (Zugriff verweigert, Zertifikat, Host nicht erreichbar).',
  'Selbst signierte Zertifikate (Heimnetz): bei der Integration **Zertifikat nicht prüfen** anhaken.',
  'Für jede Integration einen **eigenen Benutzer bzw. Token mit nur Leserechten** anlegen – so lässt er sich einzeln widerrufen.',
  'Unter **Angezeigte Werte** wählst du je Kachel, was erscheint (höchstens 6). Nichts gewählt = alle.'
];

async function openIntegrationDocs(focus) {
  if (!state.integrations.length) state.integrations = await api('GET', '/api/integrations').catch(() => []);
  const list = [...state.integrations].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const nav = h('div', { class: 'doc-nav' });
  const body = h('div', { class: 'doc-body' });
  const show = id => {
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.id === id));
    body.scrollTop = 0;
    if (id === '_general') return body.replaceChildren(h('h3', {}, 'Allgemein'), h('ol', { class: 'setup-steps' }, DOC_GENERAL.map(t => h('li', {}, richText(t)))));
    if (id === '_ha') return body.replaceChildren(h('h3', {}, 'Home Assistant (Wetterseite, Kalender, Geräte)'),
      setupEl({ setup: { where: 'Home Assistant', steps: [
        'Unten links auf das eigene Profil → Reiter **Sicherheit** → „Langlebige Zugangstoken“ → **Token erstellen**, Namen z. B. `Leitstand`. Der Token wird nur einmal angezeigt.',
        'In Leitstand: Bearbeitungsleiste → **Home Assistant** → Adresse (z. B. `http://192.168.1.20:8123`) und Token eintragen → „Verbindung testen“.'
      ], notes: ['Der Token hat die Rechte des Benutzers, der ihn erstellt – am besten einen eigenen HA-Benutzer ohne Admin-Rechte nehmen.'] } }));
    const def = list.find(d => d.id === id);
    body.replaceChildren(h('h3', {}, def.name), def.description ? h('p', { class: 'help' }, def.description) : null,
      setupEl(def) || h('p', { class: 'muted' }, 'Keine besonderen Schritte nötig.'),
      h('div', { class: 'doc-fields' }, h('div', { class: 'setup-where' }, 'Felder in Leitstand'),
        h('div', { class: 'kv' }, def.fields.flatMap(f => [h('div', { class: 'kv-key' }, f.label), h('div', { class: 'kv-val' }, f.help || (f.secret ? 'geheim – wird verschlüsselt gespeichert' : ''))]))));
  };
  nav.append(
    h('button', { dataset: { id: '_general' }, onclick: () => show('_general') }, 'Allgemein'),
    h('button', { dataset: { id: '_ha' }, onclick: () => show('_ha') }, 'Home Assistant'),
    h('div', { class: 'doc-sep' }),
    ...list.map(d => h('button', { dataset: { id: d.id }, onclick: () => show(d.id) }, d.name)));
  openModal({ title: 'Integrationen einrichten', wide: true, body: h('div', { class: 'doc-page' }, nav, body) });
  show(focus && list.some(d => d.id === focus) ? focus : '_general');
}

// Formular-Bausteine
function field(label, control, help) {
  return h('div', { class: 'field' }, h('label', {}, label), control, help ? h('div', { class: 'help' }, help) : null);
}
const textInput = (value, attrs = {}) => h('input', { type: 'text', value: value ?? '', ...attrs });
function selectInput(options, value) {
  const sel = h('select', {}, options.map(([v, l]) => h('option', { value: v }, l)));
  sel.value = value ?? options[0]?.[0];
  return sel;
}
function checkInput(label, checked) {
  const input = h('input', { type: 'checkbox', checked: !!checked });
  return { el: h('label', { class: 'check' }, input, h('span', {}, label)), input };
}

// Tab
function openTabForm(tab) {
  const name = textInput(tab?.name, { placeholder: 'z. B. Privat' });
  const cols = selectInput([1, 2, 3, 4, 5, 6, 7, 8].map(n => [String(n), `${n} Spalten`]), String(tab?.columns || 4));
  // Eigener Hintergrund (Bild oder Video); leer = globaler Hintergrund aus dem Design. Vorschau sofort, nur für den offenen Tab
  let background = tab?.background || '';
  const isCurrent = !tab || tab.id === state.tabId;
  const previewBg = () => { if (isCurrent) showBackground(background || state.settings.background || '', { fx: 'fade', duration: 500 }); };
  const bgList = h('div', { class: 'bg-list' });
  const bgUrl = textInput(/^https?:/.test(background) ? background : '', { placeholder: 'oder Bild-/Video-URL (https://…)' });
  const pick = v => { background = v; previewBg(); paintBgs(); };
  bgUrl.addEventListener('change', () => pick(bgUrl.value.trim()));
  async function paintBgs() {
    const list = await api('GET', '/api/backgrounds').catch(() => []);
    const thumb = p => /\.(mp4|webm)$/i.test(p) ? h('video', { src: p, muted: true, preload: 'metadata' }) : h('img', { src: p, alt: '', loading: 'lazy' });
    bgList.replaceChildren(
      h('button', { class: `bg-item none${!background ? ' active' : ''}`, onclick: () => { bgUrl.value = ''; pick(''); } }, 'Wie global (Design)'),
      ...list.map(p => h('div', { class: `bg-item${background === p ? ' active' : ''}`, onclick: () => { bgUrl.value = ''; pick(p); } },
        thumb(p), /\.(mp4|webm)$/i.test(p) ? h('span', { class: 'bg-tag' }, 'Video') : null)),
      h('label', { class: 'bg-item upload' }, svgIcon('upload'), 'Hochladen',
        h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm', hidden: true, onchange: async e => {
          const file = e.target.files[0];
          if (!file) return;
          toast(`Lade ${file.name} hoch …`);
          try {
            const res = await fetch('/api/backgrounds', { method: 'POST', credentials: 'same-origin', headers: { 'X-Filename': file.name, 'Content-Type': 'application/octet-stream' }, body: file });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Upload fehlgeschlagen');
            pick(data.path);
          } catch (err) { toast(err.message, 'error'); }
        } })));
  }
  paintBgs();

  // Farbe dieses Tabs: Akzent (wie global / Palette / eigene) und Farbton auf Karten und Hintergrund
  const orig = { accent: tab?.accent || '', tint: tab?.tint ?? -1 };
  let accent = orig.accent;
  let tint = orig.tint;
  const previewTheme = () => {
    if (!isCurrent || !tab) return;
    const t = currentTab();
    Object.assign(t, { accent, tint });
    applyTheme();
  };
  const colorRow = h('div', { class: 'swatches tab-swatches' });
  const custom = h('input', { type: 'color', value: /^#/.test(accent) ? accent : '#8ea3c0', title: 'Eigene Farbe' });
  const paintColors = () => colorRow.replaceChildren(
    h('button', { class: `swatch global${!accent ? ' active' : ''}`, title: `Wie global (${ACCENTS[state.settings.accent]?.label || ''})`, style: { background: accentColor(state.settings.accent) }, onclick: () => { accent = ''; paintColors(); previewTheme(); } }, 'G'),
    ...Object.entries(ACCENTS).map(([id, a]) => h('button', { class: `swatch${accent === id ? ' active' : ''}`, title: a.label, style: { background: a.color }, onclick: () => { accent = id; paintColors(); previewTheme(); } })),
    h('label', { class: `swatch custom${/^#/.test(accent) ? ' active' : ''}`, title: 'Eigene Farbe', style: { background: /^#/.test(accent) ? accent : '' } }, /^#/.test(accent) ? null : '+', custom));
  custom.addEventListener('input', () => { accent = custom.value; paintColors(); previewTheme(); });
  paintColors();
  const tintGlobal = checkInput('Farbton wie global', tint < 0);
  const tintVal = h('span', { class: 'range-value' });
  const tintRange = h('input', { type: 'range', min: 0, max: 40, value: tint < 0 ? state.settings.tint || 0 : tint });
  const syncTint = () => {
    tintRange.disabled = tintGlobal.input.checked;
    tint = tintGlobal.input.checked ? -1 : Number(tintRange.value);
    tintVal.textContent = tintGlobal.input.checked ? `${state.settings.tint || 0} % (global)` : `${tint} %`;
    previewTheme();
  };
  tintRange.addEventListener('input', syncTint);
  tintGlobal.input.addEventListener('change', syncTint);
  syncTint();
  const HOVER_FX = [['none', 'Keiner'], ['soft', 'Aufhellen'], ['color', 'In Tab-Farbe'], ['underline', 'Unterstreichen'], ['lift', 'Anheben'], ['glow', 'Leuchten']];
  const globalHover = HOVER_FX.find(([v]) => v === (state.settings.tabHoverFx || 'color'))?.[1] || '';
  const hoverSel = selectInput([['', `Wie global (${globalHover})`], ...HOVER_FX], tab?.hover || '');
  const link = textInput(tab?.link || '', { placeholder: 'leer = normaler Tab mit Kacheln' });
  const linkTarget = selectInput([['new', 'Neues Fenster'], ['same', 'Gleiches Fenster']], tab?.linkTarget || 'new');
  // Schnellwahl: Tab öffnet direkt den Netzplan
  const netBtn = h('button', { type: 'button', class: 'btn small', title: 'Der Tab öffnet den Netzplan direkt', onclick: () => { link.value = '/#netzplan'; if (!name.value.trim()) name.value = 'Netzplan'; } }, 'Netzplan');
  let saved = false;
  const save = async () => {
    try {
      const body = { name: name.value, columns: Number(cols.value), background, accent, tint, hover: hoverSel.value, link: link.value.trim(), linkTarget: linkTarget.value };
      if (tab) await api('PUT', `/api/tabs/${tab.id}`, body);
      else state.tabId = (await api('POST', '/api/tabs', body)).id;
      saved = true;
      modal.close();
      await loadBoard();
    } catch (err) { toast(err.message, 'error'); }
  };
  const remove = async () => {
    if (!await confirmDialog({ message: `Tab „${tab.name}“ mit allen Gruppen und Kacheln löschen?` })) return;
    await api('DELETE', `/api/tabs/${tab.id}`);
    modal.close();
    await loadBoard();
  };
  const modal = openModal({
    title: tab ? 'Tab bearbeiten' : 'Neuer Tab',
    wide: true,
    onClose: () => {
      if (saved) return;
      if (tab && isCurrent) { Object.assign(currentTab(), orig); applyTheme(); }
      renderBackground({ fx: 'fade', duration: 500 });
    },
    body: [field('Name', name),
      field('Link (optional)', h('div', { class: 'tab-link-row' }, link, linkTarget, netBtn), 'Mit Link öffnet der Tab beim Anklicken direkt diese Adresse, statt Kacheln zu zeigen – z. B. https://… oder /ipam/ für einen Pfad im Leitstand. „Netzplan“ macht daraus einen Tab, der den Netzplan direkt öffnet.'),
      field('Spalten (auf breiten Bildschirmen)', cols),
      field('Farbe dieses Tabs', colorRow, '„G“ = Akzentfarbe aus dem Design, „+“ = eigene Farbe.'),
      field('Farbton', h('div', { class: 'tint-row' }, tintRange, tintVal, tintGlobal.el), 'Färbt Karten und Hintergrund leicht in der Tab-Farbe ein.'),
      field('Effekt beim Darüberfahren (Tab-Knopf)', hoverSel),
      field('Hintergrund dieses Tabs', h('div', {}, bgList, bgUrl), 'Bild oder Video (animiert). „Wie global“ nimmt den Hintergrund bzw. die Diashow aus dem Design. Den Übergang beim Wechseln stellst du im Design unter „Tab-Wechsel“ ein.')],
    footer: [
      tab ? h('button', { class: 'btn danger left', onclick: remove }, svgIcon('trash'), 'Löschen') : null,
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
  setTimeout(() => name.focus(), 50);
}

// Gruppe
const CAL_PALETTE = ['#8ea3c0', '#93ab9b', '#bfa98a', '#b8959a', '#a59cc0', '#7fa9a8', '#c2a07f', '#98a4b0'];

async function openGroupForm(group) {
  const name = textInput(group?.name, { placeholder: 'z. B. Netzwerk' });
  const tabSel = selectInput(state.tabs.map(t => [String(t.id), t.name]), String(state.tabId));
  const content = selectInput([['', 'Kacheln'], ['quick', 'Schnell-Eingabe (Werkzeuge)'], ['calendar', 'Kalender (Home Assistant)']], group?.widget || '');
  const styleNames = { list: 'Liste', cards: 'Karten', icons: 'Nur Symbole' };
  const tileStyle = selectInput([['', `Wie im Design (${styleNames[state.settings.tileStyle] || 'Liste'})`], ['list', 'Liste'], ['cards', 'Karten'], ['icons', 'Nur Symbole (Raster)']], group?.tileStyle || '');
  const styleField = field('Darstellung der Kacheln', tileStyle, 'Nur für diese Gruppe – z. B. Werkzeuge als Symbol-Raster, Dienste als Liste.');
  const markOrigin = checkInput('Eingebaute Tools und externe Links unterscheiden', group?.markOrigin);
  const markField = h('div', { class: 'field' }, markOrigin.el, h('div', { class: 'help' }, 'Eingebaute Tools mit gefüllter Fläche, externe Links mit Rahmen und ↗.'));
  const layout = selectInput([['column', 'Liste (untereinander)'], ['row', 'Zeile (volle Breite)']], group?.layout || 'column');
  const cols = selectInput([2, 3, 4, 5, 6, 7, 8].map(n => [String(n), `${n} Spalten`]), String(group?.columns || 4));
  const layoutField = field('Darstellung', layout);
  const colsField = field('Spalten in der Zeile', cols);

  // Kalender-Einstellungen
  const calConfig = group?.widgetConfig || { days: 7, calendars: [] };
  const daysSel = selectInput([['7', '1 Woche'], ['14', '2 Wochen']], String(calConfig.days || 7));
  const calList = h('div', { class: 'cal-pick' });
  const calBox = h('div', { class: 'sub' }, field('Zeitraum', daysSel), field('Kalender', calList));
  const picks = new Map(calConfig.calendars.map(c => [c.entity, { ...c }]));

  const loadCalendars = async () => {
    calList.replaceChildren(h('span', { class: 'muted small' }, 'Lade Kalender aus Home Assistant …'));
    try {
      const list = await api('GET', '/api/homeassistant/calendars');
      calList.replaceChildren(...list.map((c, i) => {
        const pick = picks.get(c.entity);
        const check = h('input', { type: 'checkbox', checked: !!pick });
        let color = pick?.color || CAL_PALETTE[i % CAL_PALETTE.length];
        const swatches = h('div', { class: 'mini-swatches' });
        const paintSwatches = () => swatches.replaceChildren(...CAL_PALETTE.map(col =>
          h('button', { class: `mini-swatch${col === color ? ' active' : ''}`, style: { background: col }, onclick: () => { color = col; if (picks.has(c.entity)) picks.get(c.entity).color = col; paintSwatches(); } })));
        paintSwatches();
        check.addEventListener('change', () => {
          if (check.checked) picks.set(c.entity, { entity: c.entity, name: c.name, color });
          else picks.delete(c.entity);
        });
        return h('div', { class: 'cal-pick-row' }, h('label', { class: 'check' }, check, h('span', {}, c.name)), swatches);
      }));
      if (!list.length) calList.replaceChildren(h('span', { class: 'muted small' }, 'Home Assistant meldet keine Kalender.'));
    } catch (err) {
      calList.replaceChildren(h('div', { class: 'note' },
        h('div', {}, err.message),
        h('button', { class: 'btn', style: { marginTop: '8px' }, onclick: () => openHomeAssistant(loadCalendars) }, svgIcon('home'), 'Home Assistant verbinden')));
    }
  };

  let calendarsLoaded = false;
  const sync = () => {
    const isCal = content.value === 'calendar';
    const isWidget = !!content.value;
    calBox.style.display = isCal ? '' : 'none';
    layoutField.style.display = isWidget ? 'none' : '';
    styleField.style.display = isWidget ? 'none' : '';
    markField.style.display = isWidget ? 'none' : '';
    colsField.style.display = !isWidget && layout.value === 'row' ? '' : 'none';
    if (content.value === 'quick' && !name.value) name.value = 'Schnell-Eingabe';
    if (isCal && !calendarsLoaded) { calendarsLoaded = true; loadCalendars(); }
    if (isCal && !name.value) name.value = 'Kalender';
  };
  layout.addEventListener('change', sync);
  content.addEventListener('change', sync);

  const save = async () => {
    try {
      const isCal = content.value === 'calendar';
      const body = {
        name: name.value,
        layout: layout.value,
        columns: Number(cols.value),
        tabId: Number(tabSel.value),
        widget: content.value || null,
        widgetConfig: isCal ? { days: Number(daysSel.value), calendars: [...picks.values()] } : null,
        tileStyle: tileStyle.value,
        markOrigin: markOrigin.input.checked
      };
      if (group) await api('PUT', `/api/groups/${group.id}`, body);
      else await api('POST', '/api/groups', body);
      if (group) delete calendarView[group.id];
      modal.close();
      await loadBoard();
    } catch (err) { toast(err.message, 'error'); }
  };
  const remove = async () => {
    const what = group.widget === 'calendar' ? `Kalender „${group.name}“` : group.widget === 'quick' ? `Schnell-Eingabe „${group.name}“` : `Gruppe „${group.name}“ mit allen Kacheln`;
    if (!await confirmDialog({ message: `${what} löschen?` })) return;
    await api('DELETE', `/api/groups/${group.id}`);
    modal.close();
    await loadBoard();
  };
  const modal = openModal({
    title: group ? 'Gruppe bearbeiten' : 'Neue Gruppe',
    body: [field('Name', name), field('Tab', tabSel), field('Inhalt', content), layoutField, colsField, styleField, markField, calBox],
    footer: [
      group ? h('button', { class: 'btn danger left', onclick: remove }, svgIcon('trash'), 'Löschen') : null,
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
  sync();
  setTimeout(() => name.focus(), 50);
}

// Home-Assistant-Verbindung
async function openHomeAssistant(after) {
  const current = await api('GET', '/api/homeassistant').catch(() => ({ url: '', tokenSet: false, insecure: false }));
  const url = textInput(current.url, { placeholder: 'http://192.168.1.125:8123' });
  const token = h('input', { type: 'password', autocomplete: 'off', placeholder: current.tokenSet ? 'gespeichert – leer lassen zum Beibehalten' : 'Long-Lived Access Token' });
  const insecure = checkInput('Zertifikat nicht prüfen (selbst signiert)', current.insecure);
  const result = h('div', { class: 'test-result' });
  const values = () => ({ url: url.value, token: token.value, insecure: insecure.input.checked });

  const test = async () => {
    result.replaceChildren(h('span', { class: 'muted' }, 'Teste …'));
    try {
      const r = await api('POST', '/api/homeassistant/test', values());
      result.replaceChildren(h('span', { class: 'ok-text' }, `Verbunden – ${r.calendars} Kalender gefunden`));
    } catch (err) {
      result.replaceChildren(h('span', { class: 'error-text' }, err.message));
    }
  };
  const save = async () => {
    try {
      await api('PUT', '/api/homeassistant', values());
      Object.keys(calendarView).forEach(k => delete calendarView[k]);
      modal.close();
      toast('Home-Assistant-Verbindung gespeichert');
      if (after) after(); else render();
    } catch (err) { toast(err.message, 'error'); }
  };
  const modal = openModal({
    title: 'Home Assistant verbinden',
    body: [
      field('Adresse', url),
      field('Token', token, 'In Home Assistant: Profil → Sicherheit → Langlebige Zugangstoken → Token erstellen. Wird verschlüsselt gespeichert.'),
      insecure.el,
      h('div', { class: 'test-row' }, h('button', { class: 'btn', onclick: test }, 'Verbindung testen'), result),
      h('div', { class: 'ha-pages' },
        h('div', { class: 'help' }, 'Seiten aus Home Assistant (nach dem Speichern der Verbindung):'),
        h('div', { class: 'ha-pages-row' },
          h('button', { class: 'btn', onclick: () => { modal.close(); openWeatherPageSettings(); }, disabled: !current.tokenSet }, 'Wetterseite einrichten'),
          h('button', { class: 'btn', onclick: () => { modal.close(); openFamilyCalendarSettings(); }, disabled: !current.tokenSet }, svgIcon('calendar'), 'Familienkalender einrichten')))],
    footer: [
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
  setTimeout(() => url.focus(), 50);
}

// Kachel
async function openTileForm(tileId, groupId) {
  if (!state.integrations.length) state.integrations = await api('GET', '/api/integrations').catch(() => []);
  let tile = null;
  if (tileId) {
    try { tile = await api('GET', `/api/tiles/${tileId}`); } catch (err) { return toast(err.message, 'error'); }
  }

  const kind = selectInput([['service', 'Dienst'], ['bookmark', 'Lesezeichen'], ['tool', 'Tool']], tile?.kind || 'service');
  const name = textInput(tile?.name, { placeholder: 'z. B. Proxmox' });
  const description = textInput(tile?.description, { placeholder: 'kurze Beschreibung (optional)' });
  const url = textInput(tile?.url, { placeholder: 'https://…', type: 'url' });
  const icon = textInput(tile?.icon, { placeholder: 'proxmox · mdi-router · si-plex · https://…' });
  const iconPreview = h('div', { class: 'icon-preview' });
  const paintIcon = () => iconPreview.replaceChildren(iconEl(icon.value || TOOLS[toolSel.value]?.icon, name.value || '?', 'md'));
  const newTab = selectInput([['default', 'Standard (laut Design)'], ['new', 'Neuer Tab'], ['same', 'Gleicher Tab']],
    tile?.newTab === true ? 'new' : tile?.newTab === false ? 'same' : 'default');

  const monitor = selectInput([['none', 'Keine'], ['http', 'HTTP-Abfrage'], ['ping', 'Ping']], tile?.monitor || 'none');
  const monitorUrl = textInput(tile?.monitorUrl, { placeholder: 'leer = Link der Kachel' });
  const insecure = checkInput('Zertifikat nicht prüfen (selbst signiert)', tile?.insecure);
  const monitorFields = h('div', { class: 'sub' }, field('Prüfziel (URL oder Host)', monitorUrl), insecure.el);

  // Zusatzlinks: weitere Ziele (z. B. Unterseiten, Admin-Oberfläche) als kleine Knöpfe in der Kachel
  const links = (tile?.links || []).map(l => ({ ...l }));
  const linksBox = h('div', { class: 'links-edit' });
  const paintLinks = () => {
    linksBox.replaceChildren(...links.map((l, i) => {
      const nameIn = textInput(l.name, { placeholder: 'Name, z. B. Admin' });
      const urlIn = textInput(l.url, { placeholder: 'https://…/unterseite', type: 'url' });
      const iconIn = textInput(l.icon, { placeholder: 'Icon (optional)' });
      const mon = checkInput('überwachen', l.monitor);
      nameIn.addEventListener('input', () => { l.name = nameIn.value; });
      urlIn.addEventListener('input', () => { l.url = urlIn.value; });
      iconIn.addEventListener('input', () => { l.icon = iconIn.value; });
      mon.input.addEventListener('change', () => { l.monitor = mon.input.checked; });
      return h('div', { class: 'link-edit' },
        h('div', { class: 'link-edit-row' }, nameIn, urlIn),
        h('div', { class: 'link-edit-row' }, iconIn, mon.el,
          h('button', { class: 'icon-btn', title: 'Link entfernen', onclick: () => { links.splice(i, 1); paintLinks(); } }, svgIcon('trash'))));
    }), links.length < 8
      ? h('button', { class: 'btn add-link', onclick: () => { links.push({ name: '', url: '', icon: '', monitor: false }); paintLinks(); linksBox.querySelector('.link-edit:last-of-type input')?.focus(); } }, svgIcon('plus'), 'Link hinzufügen')
      : null);
  };
  paintLinks();
  const linksField = field('Zusatzlinks', linksBox, 'Erscheinen als kleine Knöpfe in der Kachel. „überwachen“ prüft den Link per HTTP – der Punkt steht direkt am Knopf.');

  const toolSel = selectInput(Object.entries(TOOLS).map(([id, t]) => [id, t.name]), tile?.tool || 'password');
  const toolField = field('Tool', toolSel);

  const integration = selectInput([['', 'Keine'], ...state.integrations.map(i => [i.id, i.name])], tile?.integration || '');
  const refresh = selectInput([[10, '10 Sekunden'], [30, '30 Sekunden'], [60, '1 Minute'], [300, '5 Minuten'], [900, '15 Minuten']].map(([v, l]) => [String(v), l]), String(tile?.refresh || 30));
  const configBox = h('div', { class: 'sub' });
  // Sichtbar für: leer = alle, sonst nur Mitglieder der gewählten Gruppen (Redakteure sehen immer alles)
  const visibleSel = new Set((tile?.visibleGroups || []).map(Number));
  const visibleField = field('Sichtbar für', state.userGroups.length
    ? h('div', { class: 'check-list' }, state.userGroups.map(g => {
      const c = checkInput(g.name, visibleSel.has(g.id));
      c.input.addEventListener('change', () => (c.input.checked ? visibleSel.add(g.id) : visibleSel.delete(g.id)));
      return c.el;
    }))
    : h('div', { class: 'help' }, 'Noch keine Gruppen angelegt (Konto → Benutzer & Rechte).'),
  'Nichts gewählt = für alle sichtbar.');
  // Angezeigte Werte der Integration (leer = alle, höchstens 6) – darf auch ein Redakteur ändern
  const showSel = new Set(tile?.show || []);
  const showBox = h('div', { class: 'show-list' });
  const showField = field('Angezeigte Werte', showBox, 'Nichts gewählt = alle Werte (höchstens 6).');
  const paintShow = () => {
    const def = state.integrations.find(i => i.id === (isAdmin() ? integration.value : tile?.integration));
    const metrics = def?.metrics || [];
    showField.style.display = kind.value === 'service' && metrics.length ? '' : 'none';
    for (const k of [...showSel]) if (!metrics.some(m => m.key === k)) showSel.delete(k);
    showBox.replaceChildren(...metrics.map(m => {
      const c = checkInput(m.label, showSel.has(m.key));
      c.input.addEventListener('change', () => {
        if (c.input.checked && showSel.size >= 6) { c.input.checked = false; return toast('Höchstens 6 Werte', 'error'); }
        if (c.input.checked) showSel.add(m.key); else showSel.delete(m.key);
      });
      return c.el;
    }));
  };
  const testResult = h('div', { class: 'test-result' });
  let configInputs = {};

  const renderConfig = () => {
    configInputs = {};
    configBox.replaceChildren();
    testResult.replaceChildren();
    const def = state.integrations.find(i => i.id === integration.value);
    if (!def) { configBox.style.display = 'none'; return; }
    configBox.style.display = '';
    if (def.description) configBox.append(h('p', { class: 'help' }, def.description));
    if (def.setup) configBox.append(h('details', { class: 'setup-box' },
      h('summary', {}, `Einrichtung auf dem Zielsystem (${def.setup.where || def.name})`),
      setupEl(def),
      h('button', { class: 'btn small-btn', onclick: () => openIntegrationDocs(def.id) }, 'Alle Anleitungen')));
    const sameIntegration = tile?.integration === def.id;
    for (const f of def.fields) {
      const value = sameIntegration ? tile.config?.[f.key] : undefined;
      const isSet = sameIntegration && tile.secretsSet?.includes(f.key);
      let control;
      if (f.type === 'checkbox') {
        const c = checkInput(f.label, value);
        configInputs[f.key] = () => c.input.checked;
        configBox.append(c.el);
        continue;
      }
      if (f.type === 'textarea') control = h('textarea', { rows: 3, placeholder: isSet ? 'gespeichert – leer lassen zum Beibehalten' : (f.placeholder || '') }, value ?? '');
      else if (f.type === 'select') control = selectInput(f.options.map(o => [o, o]), value);
      else control = h('input', {
        type: f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text',
        value: value ?? '',
        placeholder: isSet ? 'gespeichert – leer lassen zum Beibehalten' : (f.placeholder || ''),
        autocomplete: 'off'
      });
      configInputs[f.key] = () => control.value;
      configBox.append(field(f.label + (f.required ? ' *' : ''), control, f.help));
    }
    configBox.append(field('Aktualisierung', refresh),
      h('div', { class: 'test-row' }, h('button', { class: 'btn', onclick: testIntegration }, 'Verbindung testen'), testResult));
  };

  const collect = () => ({
    kind: kind.value,
    name: name.value,
    description: description.value,
    url: url.value,
    icon: icon.value,
    newTab: newTab.value === 'default' ? null : newTab.value === 'new',
    monitor: kind.value === 'tool' ? 'none' : monitor.value,
    monitorUrl: monitorUrl.value,
    insecure: insecure.input.checked,
    tool: toolSel.value,
    integration: kind.value === 'service' ? integration.value || null : null,
    refresh: Number(refresh.value),
    config: Object.fromEntries(Object.entries(configInputs).map(([k, get]) => [k, get()])),
    visibleGroups: [...visibleSel],
    links: kind.value === 'tool' ? [] : links.filter(l => l.name.trim() || l.url.trim()),
    // in der Reihenfolge der Integration speichern
    show: (state.integrations.find(i => i.id === (isAdmin() ? integration.value : tile?.integration))?.metrics || []).map(m => m.key).filter(k => showSel.has(k)),
    groupId
  });

  async function testIntegration() {
    testResult.replaceChildren(h('span', { class: 'muted' }, 'Teste …'));
    try {
      const r = await api('POST', '/api/integrations/test', { ...collect(), id: tile?.id });
      testResult.replaceChildren(r.error
        ? h('span', { class: 'error-text' }, r.error)
        : h('span', { class: 'ok-text' }, r.values.map(v => `${v.label}: ${v.value}`).join(' · ') || 'OK'));
    } catch (err) {
      testResult.replaceChildren(h('span', { class: 'error-text' }, err.message));
    }
  }

  const linkFields = [field('Link', url), field('Öffnen in', newTab)];
  const adminNote = h('div', { class: 'help' }, tile?.integration
    ? `Integration „${state.integrations.find(i => i.id === tile.integration)?.name || tile.integration}“ – Zugangsdaten ändert ein Admin.`
    : 'Integrationen mit Zugangsdaten richtet ein Admin ein.');
  const monitorField = field('Überwachung', monitor);
  const integrationField = field('Integration', integration);
  const sync = () => {
    const k = kind.value;
    linkFields.forEach(f => { f.style.display = k === 'tool' ? 'none' : ''; });
    toolField.style.display = k === 'tool' ? '' : 'none';
    monitorField.style.display = k === 'tool' ? 'none' : '';
    linksField.style.display = k === 'tool' ? 'none' : '';
    monitorFields.style.display = k !== 'tool' && monitor.value !== 'none' ? '' : 'none';
    insecure.el.style.display = monitor.value === 'http' ? '' : 'none';
    integrationField.style.display = k === 'service' && isAdmin() ? '' : 'none';
    configBox.style.display = k === 'service' && integration.value && isAdmin() ? '' : 'none';
    adminNote.style.display = k === 'service' && !isAdmin() ? '' : 'none';
    paintIcon();
  };
  kind.addEventListener('change', sync);
  monitor.addEventListener('change', sync);
  toolSel.addEventListener('change', () => { if (!name.value) name.value = TOOLS[toolSel.value].name; sync(); });
  integration.addEventListener('change', () => { renderConfig(); paintShow(); sync(); });
  kind.addEventListener('change', paintShow);
  icon.addEventListener('input', paintIcon);
  name.addEventListener('input', paintIcon);

  const legacyNote = tile?.legacy && !tile.integration ? h('div', { class: 'note' },
    h('strong', {}, `Aus GetHomepage übernommen: Widget „${tile.legacy.type}“`),
    h('div', {}, `Gespeicherte Einstellungen: ${tile.legacy.keys.join(', ') || '–'}. Sobald die passende Integration verfügbar ist, kann sie hier ausgewählt werden.`)) : null;

  const save = async () => {
    try {
      if (tile) await api('PUT', `/api/tiles/${tile.id}`, collect());
      else await api('POST', '/api/tiles', collect());
      modal.close();
      delete state.data[tile?.id];
      await loadBoard();
      refreshLive();
    } catch (err) { toast(err.message, 'error'); }
  };
  const remove = async () => {
    if (!await confirmDialog({ message: `Kachel „${tile.name}“ löschen?` })) return;
    await api('DELETE', `/api/tiles/${tile.id}`);
    modal.close();
    await loadBoard();
  };

  const modal = openModal({
    title: tile ? 'Kachel bearbeiten' : 'Neue Kachel',
    wide: true,
    body: h('div', { class: 'form-grid' },
      h('div', { class: 'form-col' },
        field('Typ', kind), toolField,
        h('div', { class: 'name-row' }, iconPreview, field('Name', name)),
        field('Beschreibung', description),
        ...linkFields,
        field('Icon', h('div', { class: 'input-row' }, icon,
          h('button', { class: 'btn', onclick: () => openIconPicker(value => { icon.value = value; paintIcon(); }) }, svgIcon('grid'), 'Eigene Icons')),
          'Eigenes Icon auswählen, oder: Name aus den Dashboard-Icons (z. B. proxmox), mdi-… (Material Design), si-… (Simple Icons), Bild-URL')),
      h('div', { class: 'form-col' },
        legacyNote,
        monitorField, monitorFields,
        linksField,
        integrationField, configBox, adminNote, showField,
        visibleField)),
    footer: [
      tile ? h('button', { class: 'btn danger left', onclick: remove }, svgIcon('trash'), 'Löschen') : null,
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
  renderConfig();
  paintShow();
  sync();
  setTimeout(() => name.focus(), 50);
}

// Eigene Icons: auswählen, hochladen (Dateien oder ganzer Ordner), löschen
function openIconPicker(onPick) {
  const search = h('input', { type: 'text', placeholder: 'Icons durchsuchen …' });
  const grid = h('div', { class: 'icon-grid' });
  const count = h('span', { class: 'muted small' });

  const refresh = async () => {
    state.icons = await api('GET', '/api/icons').catch(() => state.icons);
    setLocalIcons(state.icons);
    paint();
  };

  const paint = () => {
    const q = search.value.trim().toLowerCase();
    const list = state.icons.filter(p => p.toLowerCase().includes(q));
    count.textContent = `${list.length} von ${state.icons.length} Icons`;
    grid.replaceChildren(...list.map(p => h('div', {
      class: 'icon-cell',
      title: p,
      onclick: () => { onPick(`/icons/${p}`); modal.close(); }
    },
    h('div', { class: 'icon-thumb' }, h('img', { src: `/icons/${encodeURI(p)}`, alt: '', loading: 'lazy' })),
    h('div', { class: 'icon-name' }, p.replace(/\.[^.]+$/, '')),
    h('button', {
      class: 'icon-del', title: 'Löschen',
      onclick: async e => {
        e.stopPropagation();
        if (!await confirmDialog({ message: `Icon „${p}“ löschen? Kacheln, die es verwenden, zeigen danach ihr Kürzel.` })) return;
        await api('DELETE', `/api/icons?path=${encodeURIComponent(p)}`);
        refresh();
      }
    }, svgIcon('trash')))));
    if (!list.length) grid.append(h('div', { class: 'muted icon-empty' }, state.icons.length ? 'Kein Treffer' : 'Noch keine eigenen Icons – lade einzelne Dateien oder einen ganzen Ordner hoch.'));
  };

  const upload = async (files, fromFolder) => {
    const list = [...files].filter(f => /\.(png|jpe?g|svg|webp|gif|ico|avif)$/i.test(f.name));
    if (!list.length) return toast('Keine Bilddateien gefunden', 'error');
    let ok = 0;
    for (const f of list) {
      // Bei Ordner-Upload den ausgewählten Ordnernamen weglassen, Unterordner behalten
      const rel = fromFolder && f.webkitRelativePath ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name;
      try {
        const res = await fetch('/api/icons', { method: 'POST', credentials: 'same-origin', headers: { 'X-Filename': encodeURIComponent(rel), 'Content-Type': 'application/octet-stream' }, body: f });
        if (res.ok) ok++;
      } catch { /* einzelne Fehler zählen unten */ }
    }
    toast(ok === list.length ? `${ok} Icons hochgeladen` : `${ok} von ${list.length} Icons hochgeladen`, ok === list.length ? 'info' : 'error');
    refresh();
  };

  search.addEventListener('input', paint);
  const modal = openModal({
    title: 'Eigene Icons',
    wide: true,
    body: [
      h('div', { class: 'icon-toolbar' },
        search,
        h('label', { class: 'btn' }, svgIcon('upload'), 'Dateien',
          h('input', { type: 'file', multiple: true, accept: 'image/*,.ico', hidden: true, onchange: e => upload(e.target.files, false) })),
        h('label', { class: 'btn' }, svgIcon('upload'), 'Ordner',
          h('input', { type: 'file', webkitdirectory: true, hidden: true, onchange: e => upload(e.target.files, true) }))),
      count,
      grid]
  });
  paint();
  setTimeout(() => search.focus(), 50);
}

// Import
function openImport() {
  const files = {};
  const picker = (key, label) => {
    const status = h('span', { class: 'muted small' }, 'keine Datei');
    const input = h('input', {
      type: 'file', accept: '.yaml,.yml,.txt',
      onchange: async e => {
        const f = e.target.files[0];
        files[key] = f ? await f.text() : undefined;
        status.textContent = f ? f.name : 'keine Datei';
      }
    });
    return field(label, h('div', { class: 'file-row' }, input, status));
  };
  const replace = checkInput('Bestehende Tabs, Gruppen und Kacheln ersetzen', false);

  const run = async () => {
    if (replace.input.checked && state.tabs.length &&
      !await confirmDialog({ message: 'Alle bestehenden Tabs, Gruppen und Kacheln werden gelöscht und durch den Import ersetzt.', confirmText: 'Ersetzen' })) return;
    try {
      const r = await api('POST', '/api/import', { ...files, replace: replace.input.checked });
      modal.close();
      state.tabId = null;
      await loadBoard();
      refreshLive();
      const widgets = Object.entries(r.widgets).map(([k, v]) => `${k} (${v})`).join(', ');
      openModal({
        title: 'Import abgeschlossen',
        body: h('div', { class: 'kv' },
          h('div', { class: 'kv-key' }, 'Neue Tabs'), h('div', { class: 'kv-val' }, String(r.tabs)),
          h('div', { class: 'kv-key' }, 'Gruppen'), h('div', { class: 'kv-val' }, String(r.groups)),
          h('div', { class: 'kv-key' }, 'Dienste'), h('div', { class: 'kv-val' }, String(r.services)),
          h('div', { class: 'kv-key' }, 'Lesezeichen'), h('div', { class: 'kv-val' }, String(r.bookmarks)),
          h('div', { class: 'kv-key' }, 'Widgets gemerkt'), h('div', { class: 'kv-val' }, widgets || '–'),
          ...conversionRows(r.conversion))
      });
    } catch (err) { toast(err.message, 'error'); }
  };

  const convert = async () => {
    try {
      const r = await api('POST', '/api/import/convert');
      modal.close();
      await loadBoard();
      refreshLive();
      openModal({ title: 'Widgets übernommen', body: h('div', { class: 'kv' }, ...conversionRows(r)) });
    } catch (err) { toast(err.message, 'error'); }
  };

  const modal = openModal({
    title: 'Aus GetHomepage importieren',
    body: [
      h('p', { class: 'help' }, 'Die Dateien liegen im config-Ordner von GetHomepage. Der Import läuft komplett auf deinem Server – API-Keys aus Widgets werden verschlüsselt gespeichert.'),
      picker('settings', 'settings.yaml (Tabs und Layout)'),
      picker('services', 'services.yaml'),
      picker('bookmarks', 'bookmarks.yaml'),
      replace.el],
    footer: [
      h('button', { class: 'btn left', onclick: convert, title: 'Bereits importierte Widgets mit den jetzt verfügbaren Integrationen verbinden' }, 'Gemerkte Widgets übernehmen'),
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: run }, svgIcon('import'), 'Importieren')]
  });
}

function conversionRows(c) {
  if (!c) return [];
  const unsupported = Object.entries(c.unsupported || {}).map(([k, v]) => `${k} (${v})`).join(', ');
  return [
    h('div', { class: 'kv-key' }, 'Als Integration übernommen'), h('div', { class: 'kv-val' }, String(c.converted)),
    c.placeholders ? h('div', { class: 'kv-key' }, 'Mit Platzhaltern ({{HOMEPAGE_VAR…}})') : null,
    c.placeholders ? h('div', { class: 'kv-val' }, `${c.placeholders} – Zugangsdaten bitte in der Kachel eintragen`) : null,
    unsupported ? h('div', { class: 'kv-key' }, 'Noch ohne Integration') : null,
    unsupported ? h('div', { class: 'kv-val' }, unsupported) : null
  ];
}

// Design-Einstellungen mit Live-Vorschau, in Bereiche gegliedert (wie die TV-App)
const DESIGN_KEYS = ['accent', 'tint', 'listDividers', 'tileAlign', 'equalGroups', 'iconScale', 'background', 'backgroundDim', 'backgroundBlur', 'glassBlur', 'cardOpacity', 'shadow', 'showClock',
  'pageWidth', 'columnsMode', 'minColumn', 'gap', 'tileStyle', 'radius', 'tileScale', 'showDescriptions', 'hoverFx',
  'uiScale', 'textOutline', 'clockSeconds', 'clockScale', 'showIp', 'bgSaturation', 'bgRotate',
  'tabBgFx', 'tabBgDuration', 'tabTileFx', 'tabTileDuration', 'tabHoverFx'];

// Schriftgröße der Hinweis-Popups (gilt in diesem Browser überall, auch im Netzplan)
function tipSlider() {
  const value = h('span', { class: 'range-value' }, `${tipScale()} %`);
  const input = h('input', { type: 'range', min: 80, max: 180, step: 5, value: tipScale(), oninput: e => { setTipScale(Number(e.target.value)); value.textContent = `${e.target.value} %`; } });
  return h('div', { class: 'field', title: 'Fahr mit der Maus über diesen Regler, um die Größe zu sehen' }, h('label', {}, 'Schriftgröße der Hinweis-Popups', ' ', value), input);
}

async function openSettings() {
  const original = JSON.parse(JSON.stringify(state.settings));
  const s = state.settings;
  let saved = false;
  let bgChanged = false;
  const preview = () => {
    applyTheme();
    if (bgChanged) { bgChanged = false; renderBackground(); }
    renderClock();
    renderGrid();
    paintLive();
  };

  // --- Bausteine ---
  const slider = (key, label, min, max, unit = '', step = 1) => {
    const value = h('span', { class: 'range-value' }, `${s[key]}${unit}`);
    const input = h('input', { type: 'range', min, max, step, value: s[key], oninput: e => { s[key] = Number(e.target.value); value.textContent = `${s[key]}${unit}`; preview(); } });
    return h('div', { class: 'field' }, h('label', {}, label, ' ', value), input);
  };
  // Auswahl als Segmente (wie die Listen der TV-App)
  const choice = (key, label, options, onChange) => {
    const row = h('div', { class: 'seg' });
    const paint = () => row.replaceChildren(...options.map(([v, text]) =>
      h('button', { class: s[key] === v ? 'on' : '', onclick: () => { s[key] = v; paint(); onChange?.(); preview(); } }, text)));
    paint();
    return field(label, row);
  };
  const toggle = (key, label) => {
    const c = checkInput(label, s[key]);
    c.input.addEventListener('change', () => { s[key] = c.input.checked; preview(); });
    return c.el;
  };

  // --- Farbe & Hintergrund ---
  const accentRow = h('div', { class: 'swatches' });
  const paintSwatches = () => accentRow.replaceChildren(...Object.entries(ACCENTS).map(([id, a]) =>
    h('button', { class: `swatch${s.accent === id ? ' active' : ''}`, title: a.label, style: { background: a.color }, onclick: () => { s.accent = id; paintSwatches(); preview(); } })));
  paintSwatches();

  const bgList = h('div', { class: 'bg-list' });
  const bgUrl = textInput(/^https?:/.test(s.background) ? s.background : '', { placeholder: 'oder Bild-/Video-URL (https://…)' });
  bgUrl.addEventListener('change', () => { s.background = bgUrl.value.trim(); bgChanged = true; preview(); paintBackgrounds(); });
  const setBg = p => { s.background = p; bgChanged = true; preview(); paintBackgrounds(); };

  async function paintBackgrounds() {
    const list = await api('GET', '/api/backgrounds').catch(() => []);
    const thumb = path => /\.(mp4|webm)$/i.test(path)
      ? h('video', { src: path, muted: true, preload: 'metadata' })
      : h('img', { src: path, alt: '', loading: 'lazy' });
    bgList.replaceChildren(
      h('button', { class: `bg-item none${!s.background ? ' active' : ''}`, onclick: () => { bgUrl.value = ''; setBg(''); } }, 'Kein Hintergrund'),
      ...list.map(p => h('div', { class: `bg-item${s.background === p ? ' active' : ''}`, onclick: () => { bgUrl.value = ''; setBg(p); } },
        thumb(p),
        /\.(mp4|webm)$/i.test(p) ? h('span', { class: 'bg-tag' }, 'Video') : null,
        h('button', {
          class: 'bg-del', title: 'Löschen',
          onclick: async e => {
            e.stopPropagation();
            if (!await confirmDialog({ message: 'Diesen Hintergrund löschen?' })) return;
            await api('DELETE', `/api/backgrounds/${encodeURIComponent(p.split('/').pop())}`);
            if (s.background === p) setBg('');
            else paintBackgrounds();
          }
        }, svgIcon('trash')))),
      h('label', { class: 'bg-item upload' }, svgIcon('upload'), 'Hochladen',
        h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm', hidden: true, onchange: upload })));
  }
  async function upload(e) {
    const file = e.target.files[0];
    if (!file) return;
    toast(`Lade ${file.name} hoch …`);
    try {
      const res = await fetch('/api/backgrounds', { method: 'POST', credentials: 'same-origin', headers: { 'X-Filename': file.name, 'Content-Type': 'application/octet-stream' }, body: file });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload fehlgeschlagen');
      setBg(data.path);
    } catch (err) { toast(err.message, 'error'); }
  }
  paintBackgrounds();

  // --- Allgemein ---
  const title = textInput(s.title);
  const newTab = checkInput('Links standardmäßig in neuem Tab öffnen', s.newTab);
  const weatherName = textInput(s.weatherName, { placeholder: 'z. B. Bad Hofgastein' });
  const weatherLat = textInput(s.weatherLat, { placeholder: '47.17' });
  const weatherLon = textInput(s.weatherLon, { placeholder: '13.10' });
  const searchUrl = textInput(s.searchUrl);

  // --- Profile ---
  const profileBox = h('div', { class: 'profiles' });
  const designValues = () => Object.fromEntries(DESIGN_KEYS.map(k => [k, s[k]]));
  const saveProfiles = async profiles => {
    const fresh = await api('PUT', '/api/designprofiles', { profiles });
    s.designProfiles = fresh.designProfiles;
    original.designProfiles = fresh.designProfiles;
    paintProfiles();
  };
  const paintProfiles = () => {
    const list = s.designProfiles || [];
    const nameIn = textInput('', { placeholder: `Profil ${list.length + 1}` });
    profileBox.replaceChildren(...[
      ...list.map((p, i) => h('div', { class: 'profile-row' },
        h('span', { class: 'profile-name' }, p.name),
        h('button', { class: 'btn small-btn', onclick: () => { Object.assign(s, p.values); bgChanged = true; paintSwatches(); preview(); toast(`„${p.name}“ geladen – Speichern nicht vergessen`); } }, 'Laden'),
        h('button', { class: 'btn small-btn', onclick: async () => {
          if (!await confirmDialog({ message: `„${p.name}“ mit dem aktuellen Aussehen überschreiben?`, confirmText: 'Überschreiben', danger: false })) return;
          saveProfiles(list.map((q, j) => (j === i ? { ...q, values: designValues() } : q)));
        } }, 'Überschreiben'),
        h('button', { class: 'icon-btn', title: 'Löschen', onclick: async () => {
          if (!await confirmDialog({ message: `Profil „${p.name}“ löschen?` })) return;
          saveProfiles(list.filter((_, j) => j !== i));
        } }, svgIcon('trash')))),
      list.length ? null : h('p', { class: 'help' }, 'Noch keine Profile gespeichert.'),
      h('div', { class: 'input-row profile-new' }, nameIn,
        h('button', { class: 'btn', onclick: () => saveProfiles([...list, { name: nameIn.value.trim() || `Profil ${list.length + 1}`, values: designValues() }]).then(() => toast('Profil gespeichert')) }, svgIcon('plus'), 'Aktuelles Aussehen speichern'))
    ].filter(Boolean));
  };
  paintProfiles();

  // --- Bereiche ---
  const sections = [
    ['Farbe & Hintergrund', [
      field('Akzentfarbe', accentRow),
      slider('tint', 'Farbton auf Karten und Hintergrund (Standard für alle Tabs)', 0, 40, ' %'),
      h('p', { class: 'help' }, 'Jeder Tab kann eigene Farbe und eigenen Farbton haben (Stift am Tab) – sonst gilt das hier.'),
      field('Hintergrund', bgList),
      h('div', { class: 'field' }, bgUrl),
      h('div', { class: 'two-col' },
        slider('backgroundDim', 'Abdunklung', 0, 95, ' %'),
        slider('backgroundBlur', 'Unschärfe', 0, 30, ' px'),
        slider('bgSaturation', 'Sättigung', 0, 200, ' %', 5),
        slider('bgRotate', 'Diashow: wechseln alle', 0, 120, ' Min.')),
      h('p', { class: 'help' }, 'Diashow 0 = aus. Sonst wechselt der Hintergrund zufällig durch alle hochgeladenen Bilder und Videos.')]],
    ['Layout', [
      choice('pageWidth', 'Breite der Seite', [['normal', 'Begrenzt'], ['wide', 'Breit'], ['full', 'Ganze Bildschirmbreite']]),
      choice('columnsMode', 'Spalten', [['tab', 'Wie beim Tab eingestellt'], ['auto', 'Automatisch – Breite füllen']]),
      choice('tileAlign', 'Kacheln ausrichten', [['free', 'Frei (kompakt)'], ['rows', 'Zeilen angleichen'], ['uniform', 'Alle gleich hoch']]),
      h('p', { class: 'help' }, '„Zeilen angleichen“: die n-te Kachel jeder Gruppe nebeneinander bekommt dieselbe Höhe – Namen und Werte liegen auf einer Linie. „Alle gleich hoch“: jede Kachel so hoch wie die höchste.'),
      toggle('equalGroups', 'Gruppen in einer Zeile gleich hoch (unten bündig)'),
      h('div', { class: 'two-col' },
        slider('minColumn', 'Mindestbreite einer Spalte', 200, 520, ' px', 10),
        slider('gap', 'Abstand', 0, 48, ' px')),
      h('div', { class: 'two-col' },
        slider('glassBlur', 'Milchglas-Effekt', 0, 40, ' px'),
        slider('cardOpacity', 'Deckkraft der Karten', 0, 90, ' %')),
      slider('shadow', 'Schatten', 0, 100, ' %')]],
    ['Kacheln', [
      choice('tileStyle', 'Darstellung', [['list', 'Liste'], ['cards', 'Karten'], ['icons', 'Nur Symbole']]),
      toggle('listDividers', 'Feine Trennlinien zwischen den Kacheln (bei „Liste“)'),
      choice('radius', 'Ecken', [[0, 'Eckig'], [6, 'Leicht gerundet'], [12, 'Gerundet'], [16, 'Rund'], [24, 'Sehr rund']]),
      choice('hoverFx', 'Effekt beim Darüberfahren', [['none', 'Keiner'], ['lift', 'Anheben'], ['glow', 'Leuchten'], ['zoom', 'Vergrößern']]),
      slider('tileScale', 'Größe der Kacheln', 70, 150, ' %', 5),
      slider('iconScale', 'Größe der Icons', 60, 200, ' %', 5),
      toggle('showDescriptions', 'Beschreibung unter dem Namen anzeigen')]],
    ['Schrift & Uhr', [
      slider('uiScale', 'Größe der ganzen Oberfläche', 70, 150, ' %', 5),
      choice('textOutline', 'Schrift mit dunklem Rand (für helle Hintergründe)', [[0, 'Aus'], [1, 'Leicht'], [2, 'Stark']]),
      toggle('showClock', 'Uhr und Datum anzeigen'),
      choice('clockStyle', 'Uhr', [['simple', 'Schlicht'], ['flip', 'Flip (digital)'], ['analog', 'Analog'], ['both', 'Analog + Flip']]),
      toggle('clockSeconds', 'Sekunden anzeigen'),
      toggle('showIp', 'Interne und öffentliche IP unter der Uhr anzeigen'),
      slider('clockScale', 'Größe der Uhr', 60, 200, ' %', 5),
      tipSlider()]],
    ['Tab-Wechsel', [
      h('p', { class: 'help' }, 'Jeder Tab kann einen eigenen Hintergrund haben (Tab bearbeiten). Hier stellst du ein, wie gewechselt wird.'),
      choice('tabBgFx', 'Hintergrund', [['none', 'Sofort'], ['fade', 'Überblenden'], ['zoom', 'Überblenden mit Zoom']]),
      slider('tabBgDuration', 'Dauer Hintergrund', 200, 3000, ' ms', 100),
      choice('tabHoverFx', 'Tab-Knopf beim Darüberfahren (Standard, je Tab änderbar)', [['none', 'Keiner'], ['soft', 'Aufhellen'], ['color', 'In Tab-Farbe'], ['underline', 'Unterstreichen'], ['lift', 'Anheben'], ['glow', 'Leuchten']]),
      choice('tabTileFx', 'Kacheln', [['none', 'Sofort'], ['fade', 'Einblenden'], ['slide', 'Seitlich schieben'], ['rise', 'Von unten'], ['zoom', 'Zoomen']]),
      slider('tabTileDuration', 'Dauer Kacheln', 100, 1200, ' ms', 50),
      h('button', { class: 'btn', onclick: () => {
        animateTabEnter(1);
        const back = currentBackground;
        if (back) { showBackground('', { fx: s.tabBgFx, duration: s.tabBgDuration }); setTimeout(() => showBackground(back, { fx: s.tabBgFx, duration: s.tabBgDuration }), s.tabBgDuration + 100); }
      } }, 'Vorschau')]],
    ['Profile', [
      h('p', { class: 'help' }, 'Ein Profil merkt sich das komplette Aussehen (Farben, Hintergrund, Layout, Kacheln, Schrift).'),
      profileBox]],
    ['Allgemein', [
      field('Titel', title),
      newTab.el,
      h('div', { class: 'field-row' }, field('Wetter: Ort', weatherName), field('Breite', weatherLat), field('Länge', weatherLon)),
      choice('weatherDays', 'Vorhersage in der Kopfzeile', [[3, '3 Tage'], [4, '4 Tage'], [5, '5 Tage']]),
      field('Websuche', searchUrl, 'Suchbegriff wird angehängt, z. B. https://www.google.com/search?q=')]]
  ];

  let active = 0;
  const nav = h('div', { class: 'settings-nav' });
  const pane = h('div', { class: 'settings-pane' });
  const paintSection = () => {
    nav.replaceChildren(...sections.map(([name], i) => h('button', { class: i === active ? 'on' : '', onclick: () => { active = i; paintSection(); } }, name)));
    pane.replaceChildren(...sections[active][1]);
  };
  paintSection();

  const save = async () => {
    try {
      Object.assign(s, {
        title: title.value,
        newTab: newTab.input.checked,
        weatherName: weatherName.value,
        weatherLat: weatherLat.value,
        weatherLon: weatherLon.value,
        searchUrl: searchUrl.value
      });
      state.settings = await api('PUT', '/api/settings', s);
      saved = true;
      modal.close();
      render();
      refreshWeather();
    } catch (err) { toast(err.message, 'error'); }
  };

  const modal = openModal({
    title: 'Design & Einstellungen',
    wide: true,
    seeThrough: true, // Live-Vorschau dahinter sichtbar lassen
    onClose: () => {
      if (saved) return;
      state.settings = original;
      currentBackground = null;
      render();
    },
    body: h('div', { class: 'settings-layout' }, nav, pane),
    footer: [
      h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onclick: save }, 'Speichern')]
  });
}

// ---------- Start ----------

document.getElementById('edit-toggle').addEventListener('click', () => requireEdit());
document.getElementById('user-btn').addEventListener('click', openAccount);
// Rückmeldung der Microsoft-Anmeldung
{
  const params = new URLSearchParams(location.search);
  if (params.has('login_error')) {
    setTimeout(() => toast(`Anmeldung fehlgeschlagen: ${params.get('login_error')}`, 'error'), 300);
    history.replaceState(null, '', location.pathname);
  }
}
initSearch();
loadBoard().then(() => {
  refreshLive();
  refreshWeather();
  refreshIp();
});
setInterval(() => { if (!document.hidden) refreshLive(); }, 15_000);

// Nach einem Update (neues Image) die Seite selbst neu laden – aber nicht mitten im Bearbeiten
let uiVersion = null;
let versionNoted = false;
async function checkVersion() {
  const v = await api('GET', '/api/version').then(r => r.ui).catch(() => null);
  if (!v) return;
  if (!uiVersion) { uiVersion = v; return; }
  if (v === uiVersion) return;
  // nicht mitten in der Arbeit: offenes Fenster, Bearbeiten oder Eingabe im Netzplan (Dialog oder Feld mit Fokus)
  const netplan = document.querySelector('.ipam-overlay');
  const busyNet = netplan && (netplan.querySelector('.overlay .modal') || netplan.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName));
  if (state.edit || document.querySelector('#modals .overlay') || busyNet) {
    if (!versionNoted) toast('Neue Leitstand-Version verfügbar – wird nach dem Schließen geladen');
    versionNoted = true;
    return;
  }
  // war der Netzplan offen, öffnet er sich nach dem Neuladen wieder (statt auf der Startseite zu landen)
  try { if (netplan) sessionStorage.setItem(REOPEN_KEY, 'ipam'); } catch { /* egal */ }
  location.reload();
}
checkVersion();
setInterval(() => { if (!document.hidden) checkVersion(); }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });
setInterval(() => { if (!document.hidden) refreshWeather(); }, 15 * 60_000);
setInterval(() => {
  if (document.hidden) return;
  Object.values(calendarView).forEach(v => { v.data = null; });
  renderGrid();
  paintLive();
}, 5 * 60_000);
