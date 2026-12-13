// Wetterseite für TV (Launcher) und Tablet (Home-Assistant-Karte) - derselbe
// Code für beide: zwei Seiten "Übersicht" (Jetzt, 7 Tage, Verlauf) und
// "Messwerte" (sechs Kacheln). Gezeichnet wird auf einer festen Breite von
// 1440 Punkten, die per zoom auf die Bildschirmbreite gebracht wird.
//
// WetterCore.create(host, {
//   api: { state(eid), ws(msg) },     // Zustand einer Entität / WebSocket-Aufruf an Home Assistant
//   cfg: { entity, temperature, temperature_wp, humidity, dewpoint, wind, gust, direction,
//          pressure, rain_today, raining, uv, lux, feels_like, name,
//          sun (Sensor "Sonne am Haus"), sunshine_today (Sonnenstunden heute),
//          pv_east_power, pv_west_power (W), pv_today (kWh heute),
//          pv_east_energy, pv_west_energy (kWh-Zähler je Dachseite) },
//   icon(cond) -> URL des Wettersymbols,
//   tv: true|false,                     // TV: Fernbedienung (data-f), Tablet: wischen/tippen
//   back: fn|null,                      // Zurück-Knopf (nur TV)
//   header: false,                      // ohne eigene Kopfzeile (Tablet: Seiten über die Navigationsleiste)
//   page: 1|2|3,                        // Startseite (Übersicht, Messwerte, Sonne)
// }) -> { setPage(n), onState(eid), layout(), destroy() }
(function () {
  const H = 3600000, DAY = 24 * H;
  const SNOW = "#E6ECF4"; // Schnee: fast weiß
  const C = { temp: "#D98A84", wp: "#B9A98C", rain: "#8FB6E0", hum: "#8FB6E0", wind: "#A9C3D9", up: "#93C79A", down: "#D9938C" };
  const TEXT = {
    "clear-night": "Klar", cloudy: "Bewölkt", exceptional: "Unwetter", fog: "Nebel", hail: "Hagel", lightning: "Gewitter", "lightning-rainy": "Gewitter mit Regen",
    partlycloudy: "Teilweise bewölkt", pouring: "Starkregen", rainy: "Regen", snowy: "Schnee", "snowy-rainy": "Schneeregen", sunny: "Sonnig", windy: "Windig", "windy-variant": "Windig und bewölkt",
  };
  const DIRS = ["N", "NO", "O", "SO", "S", "SW", "W", "NW"];
  const DIRL = ["Nord", "Nordost", "Ost", "Südost", "Süd", "Südwest", "West", "Nordwest"];
  const BFT = [[1, "Windstille"], [6, "leiser Zug"], [12, "leichte Brise"], [20, "schwache Brise"], [29, "mäßige Brise"], [39, "frische Brise"], [50, "starker Wind"], [62, "steifer Wind"], [75, "stürmischer Wind"], [89, "Sturm"], [103, "schwerer Sturm"], [118, "orkanartiger Sturm"], [1e9, "Orkan"]];
  const WARN_SVG = `<svg viewBox="0 0 24 24"><path d="M12 3.5 2.6 19.6a1 1 0 0 0 .87 1.5h17.06a1 1 0 0 0 .87-1.5Z"/><path d="M12 9.5v5"/><path d="M12 17.6v.1"/></svg>`;
  const ICONS = {
    thermo: '<svg viewBox="0 0 24 24"><path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/></svg>',
    rain: '<svg viewBox="0 0 24 24"><path d="M7 15a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 17 8a3.5 3.5 0 0 1 .5 7M9 18l-1 2.5M13 18l-1 2.5M17 18l-1 2.5"/></svg>',
    wind: '<svg viewBox="0 0 24 24"><path d="M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7"/></svg>',
    drop: '<svg viewBox="0 0 24 24"><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/></svg>',
    gauge: '<svg viewBox="0 0 24 24"><path d="M4 18a9 9 0 1 1 16 0M12 13l4-4"/><circle cx="12" cy="14" r="1.2"/></svg>',
    sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  };

  const num = (v) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
  const f = (v, d = 0) => (v == null || isNaN(v) ? "–" : (Math.round(v * Math.pow(10, d)) / Math.pow(10, d) || 0).toLocaleString("de-AT", { minimumFractionDigits: d, maximumFractionDigits: d }).replace("-", "−"));
  const sg = (v, d = 0) => (v == null ? "–" : (v > 0 ? "+" : "") + f(v, d));
  const hm = (t) => new Date(t).toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" });
  const midnight = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const dirIdx = (deg) => Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  const tOf = (v) => (typeof v === "number" ? v : Date.parse(v));
  // "heute 14 Uhr", "morgen 6 Uhr", "Sa · 13 Uhr"
  // Unwetterwarnungen (GeoSphere Austria, sensor.unwetter_warnungen aus
  // configuration.yaml): Art, Stufe in gedämpften Farben
  const WTYP = { storm: "Sturm", rain: "Regen", snow: "Schnee", black_ice: "Glatteis", thunderstorm: "Gewitter", heat: "Hitze", cold: "Kälte" };
  const WLV = { yellow: ["Gelb", "#D9C27A"], orange: ["Orange", "#D99A6A"], red: ["Rot", "#C9706A"] };
  const WRANK = { yellow: 1, orange: 2, red: 3 };
  // Symbol nach der Warnung: Art -> [Symbol, Symbole der Vorhersage, die schon
  // passen] - passt die Vorhersage nicht (z.B. "bewölkt" bei Schneewarnung),
  // zeigt der Tag das Symbol der Warnung. Hitze und Kälte ändern nichts.
  const WICON = {
    snow: ["snowy", ["snowy", "snowy-rainy"]],
    rain: ["pouring", ["rainy", "pouring", "lightning-rainy", "snowy", "snowy-rainy"]],
    thunderstorm: ["lightning-rainy", ["lightning", "lightning-rainy"]],
    storm: ["windy", ["windy", "windy-variant", "lightning", "lightning-rainy", "pouring"]],
    black_ice: ["snowy-rainy", ["snowy-rainy", "snowy", "rainy", "pouring"]],
  };
  const wCond = (cond, typ) => (WICON[typ] && !WICON[typ][1].includes(cond) ? WICON[typ][0] : cond);
  // Farbe der Stufe als CSS-Variablen: --wc Farbe, --wb Hintergrund, --wl Rand
  const wVars = (lv, bg = 0.16) => {
    const h = WLV[lv][1], r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    return `--wc:${h};--wb:rgba(${r},${g},${b},${bg});--wl:rgba(${r},${g},${b},.7)`;
  };
  // "heute 18:00", "morgen 06:00", "Do 10:00"
  const wTime = (t) => {
    const d = new Date(t), dd = Math.round((midnight(t) - midnight(Date.now())) / DAY);
    return `${dd === 0 ? "heute" : dd === 1 ? "morgen" : d.toLocaleDateString("de-AT", { weekday: "short" }).replace(".", "")} ${hm(t)}`;
  };
  const when = (t, now) => {
    const dd = Math.round((midnight(t) - midnight(now)) / DAY);
    const h = `${new Date(t).getHours()} Uhr`;
    return dd === 0 ? `heute ${h}` : dd === 1 ? `morgen ${h}` : dd === -1 ? `gestern ${h}` : `${new Date(t).toLocaleDateString("de-AT", { weekday: "short" }).replace(".", "")} · ${h}`;
  };

  const CSS = `
.wx2{position:relative;width:1440px;font-family:Roboto,"Helvetica Neue",Arial,sans-serif;color:#f2f4f7;--muted:rgba(242,244,247,.62);--dim:rgba(242,244,247,.42);-webkit-font-smoothing:antialiased;user-select:none}
.wx2 *{box-sizing:border-box}
.wx2 svg{fill:none;stroke:none;stroke-width:1;stroke-linecap:butt;stroke-linejoin:miter}
.wx2 .w-ic svg,.wx2 .w-cap svg,.wx2 .w-tab svg,.wx2 .w-bk svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.wx2 .w-tile{background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.08);border-radius:12px;position:relative}
.wx2 .w-cap{font-size:12px;font-weight:700;letter-spacing:.8px;color:var(--dim);text-transform:uppercase;display:flex;align-items:center;gap:7px}
.wx2 .w-cap svg{width:15px;height:15px}
.wx2 .w-hdr{position:absolute;left:22px;right:22px;top:14px;height:46px;display:flex;align-items:center;gap:16px}
.wx2 .w-bk{width:42px;height:42px;border-radius:10px;border:1px solid rgba(255,255,255,.14);display:flex;align-items:center;justify-content:center;color:var(--muted)}
.wx2 .w-bk svg{width:20px;height:20px}
.wx2 .w-hdr h1{margin:0;font-size:26px;font-weight:500}
.wx2 .w-seg{position:absolute;left:50%;transform:translateX(-50%);display:flex;gap:4px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:4px}
.wx2 .w-seg span{padding:7px 18px;border-radius:999px;font-size:14px;color:var(--muted);cursor:pointer}
.wx2 .w-seg span.w-on{background:rgba(242,244,247,.92);color:#14181e;font-weight:600}
.wx2 .w-hint{margin-left:auto;font-size:13px;color:var(--dim);display:flex;align-items:center;gap:8px}
.wx2 .w-hint kbd{font-family:inherit;border:1px solid rgba(255,255,255,.2);border-radius:6px;padding:2px 7px;color:var(--muted)}
.wx2 .w-dots{display:flex;gap:6px;margin-left:6px}.wx2 .w-dots i{width:7px;height:7px;border-radius:50%;background:rgba(255,255,255,.2)}.wx2 .w-dots i.w-on{background:#f2f4f7}
.wx2 .focus{outline:3px solid rgba(242,244,247,.85);outline-offset:3px}
.wx2 .w-pg{position:absolute;left:22px;right:22px;top:74px;bottom:22px;display:none;gap:12px}
.wx2 .w-pg.w-on{display:grid}
.wx2.w-nohead .w-pg{top:0;bottom:0;left:0;right:0}
.wx2 .w-p1{grid-template-columns:520px 1fr;grid-template-rows:1fr 1fr}
.wx2 .w-p1 .w-hist{grid-column:1/-1;padding:14px 18px 6px;min-height:0;overflow:hidden}
.wx2 .w-p2{grid-template-columns:repeat(3,1fr);grid-template-rows:1fr 1fr}
.wx2 .w-p3{grid-template-rows:1fr 1fr}
.wx2 .w-p3 .w-tile{padding:16px 20px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.wx2 .w-shd{display:flex;justify-content:space-between;align-items:center;gap:16px}
.wx2 .w-ssum{display:flex;gap:26px;align-items:baseline;margin-top:6px;white-space:nowrap}
.wx2 .w-ssum b{font-size:30px;font-weight:400}.wx2 .w-ssum span{font-size:13px;color:var(--muted)}
.wx2 .w-snow{color:#e9c27a!important;display:inline-flex;align-items:center;gap:7px}.wx2 .w-snow i{width:8px;height:8px;border-radius:50%;background:#e9c27a;box-shadow:0 0 0 4px rgba(233,194,122,.18)}
.wx2 .w-sbody{flex:1;min-height:0;display:grid;grid-template-columns:600px 1fr;gap:24px;margin-top:8px}
.wx2 .w-sbody>div{min-height:0;min-width:0}
.wx2 .w-ys{display:flex;gap:28px;font-size:13px;color:rgba(242,244,247,.55);margin-top:4px;white-space:nowrap}.wx2 .w-ys b{color:#f2f4f7;font-weight:500;font-size:16px;margin-left:4px}
.wx2 .w-ybody{flex:1;min-height:0;margin-top:6px}
.wx2 .w-mbody{flex:1;min-height:0;display:grid;grid-template-columns:1fr 470px;gap:28px;margin-top:8px}
.wx2 .w-mbody>div{min-height:0;min-width:0}
.wx2 .w-mf{display:grid;grid-template-columns:64px 1fr auto;align-items:center;gap:12px;padding:10px 0;border-top:1px solid rgba(255,255,255,.07)}
.wx2 .w-mf b{font-size:15px;font-weight:500}.wx2 .w-mf span{font-size:15px;color:#e9c27a}.wx2 .w-mf span.w-no{color:var(--dim)}.wx2 .w-mf em{font-style:normal;text-align:right;font-size:14px;color:rgba(242,244,247,.7)}
.wx2 .w-sl text{font-family:Roboto,sans-serif}
/* Jetzt */
.wx2 .w-hero{padding:18px 22px 16px;display:flex;flex-direction:column}
.wx2 .w-hero .w-top{display:flex;justify-content:space-between;align-items:center}
.wx2 .w-live{font-size:12px;color:#93C79A;display:flex;align-items:center;gap:6px}.wx2 .w-live i{width:7px;height:7px;border-radius:50%;background:#93C79A;box-shadow:0 0 0 4px rgba(147,199,154,.15)}
.wx2 .w-live.w-old{color:var(--dim)}.wx2 .w-live.w-old i{background:rgba(242,244,247,.4);box-shadow:none}
.wx2 .w-hero .w-main{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;gap:22px}
.wx2 .w-col{display:flex;flex-direction:column;gap:10px;min-width:0}
.wx2 .w-sky{width:200px;height:200px;max-height:100%;flex:none;object-fit:contain;margin:-8px 0}
.wx2 .w-big{font-size:92px;font-weight:300;line-height:1;letter-spacing:-2px;font-variant-numeric:tabular-nums;white-space:nowrap}
.wx2 .w-big span{font-size:24px;color:var(--muted);letter-spacing:0;margin-left:4px;vertical-align:42px}
.wx2 .w-side{border-top:1px solid rgba(255,255,255,.1);padding-top:10px;display:flex;flex-direction:column;gap:4px}
.wx2 .w-cond{font-size:22px;white-space:nowrap}.wx2 .w-sub{font-size:16px;color:var(--muted);white-space:nowrap}.wx2 .w-sub b{color:#f2f4f7;font-weight:500}
.wx2 .w-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.wx2 .w-strip div{background:rgba(255,255,255,.035);border-radius:8px;padding:12px 14px;font-size:12px;color:var(--dim);display:flex;flex-direction:column;gap:3px;white-space:nowrap}
.wx2 .w-strip b{font-size:18px;color:#f2f4f7;font-weight:500}
/* 7 Tage */
.wx2 .w-days{padding:16px 18px;display:flex;flex-direction:column}
.wx2 .w-dgrid{display:grid;grid-template-columns:repeat(7,1fr);gap:8px;margin-top:12px;flex:1}
.wx2 .w-dy{background:rgba(255,255,255,.03);border-radius:10px;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:16px 4px 14px}
.wx2 .w-dy.w-on{background:rgba(255,255,255,.075)}
.wx2 .w-dy.w-wday{background:var(--wb);box-shadow:inset 0 0 0 1.5px var(--wl)}.wx2 .w-dy.w-wday .w-n{color:var(--wc)}
.wx2 .w-dy .w-n{font-size:17px;font-weight:600;text-align:center}.wx2 .w-dy .w-dt{font-size:11px;color:var(--dim);text-align:center}
.wx2 .w-dy img{width:92px;height:92px;max-width:100%;object-fit:contain;margin:-6px 0}
.wx2 .w-dy .w-t{font-size:20px;font-weight:600}.wx2 .w-dy .w-t span{font-size:14px;color:var(--dim);font-weight:400;margin-left:4px}
.wx2 .w-bar{width:70%;height:4px;border-radius:2px;background:rgba(255,255,255,.08);position:relative}.wx2 .w-bar i{position:absolute;top:0;bottom:0;border-radius:2px;background:linear-gradient(90deg,#8FB6E0,#e9c27a)}
.wx2 .w-dy .w-r{font-size:13px;color:var(--dim);white-space:nowrap}.wx2 .w-dy .w-r.w-w{color:#8FB6E0}
/* Verlauf */
.wx2 .w-chd{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.wx2 .w-tabs{display:flex;gap:8px;align-items:center}
.wx2 .w-tab{display:inline-flex;align-items:center;gap:7px;padding:6px 13px;border-radius:999px;font-size:13px;color:var(--muted);background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);cursor:pointer;white-space:nowrap}
.wx2 .w-tab svg{width:15px;height:15px}
.wx2 .w-tab.w-on{background:rgba(242,244,247,.92);color:#14181e;border-color:transparent;font-weight:600}
.wx2 .w-leg{display:flex;gap:16px;font-size:13px;color:var(--muted);align-items:center}
.wx2 .w-leg span{display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.wx2 .w-leg i{width:16px;height:3px;border-radius:2px;display:inline-block}
.wx2 .w-leg i.w-d{height:0;border-top:3px dashed}
.wx2 .w-leg .w-sep{width:1px;height:18px;background:rgba(255,255,255,.12)}
.wx2 .w-msg{color:var(--dim);font-size:15px;padding:30px 0;text-align:center}
.wx2 .w-ch text{font-family:Roboto,sans-serif}
.wx2 .w-ch .w-day{fill:rgba(242,244,247,.8);font-size:13px;font-weight:600}.wx2 .w-ch .w-dd{fill:rgba(242,244,247,.45);font-weight:400}
.wx2 .w-ch .w-lab{fill:rgba(242,244,247,.5);font-size:10px;font-weight:700;letter-spacing:.8px}
.wx2 .w-ch .w-sc{fill:rgba(242,244,247,.32);font-size:10px}
.wx2 .w-ch .w-v{fill:rgba(242,244,247,.85);font-size:12px;font-weight:600}
.wx2 .w-ch .w-bv{fill:rgba(143,182,224,.9);font-size:10px;font-weight:600}
.wx2 .w-ch .w-now{font-size:12px;font-weight:600}
.wx2 .w-ch .w-tt{fill:#14181e;font-size:11px;font-weight:700}
.wx2 .w-ch .w-ax{fill:rgba(242,244,247,.55);font-size:12px}
/* Messwerte */
.wx2 .w-c2{padding:18px 22px 16px;display:flex;flex-direction:column;min-height:0;min-width:0}
.wx2 .w-c2 .w-hd{display:flex;align-items:baseline;gap:8px;margin-top:10px}
.wx2 .w-c2 .w-val{font-size:40px;font-weight:400;line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap}
.wx2 .w-c2 .w-val.w-txt{font-size:36px}
.wx2 .w-c2 .w-u{font-size:17px;color:var(--muted)}
.wx2 .w-c2 .w-lb{font-size:14px;color:var(--muted);margin-top:6px;height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wx2 .w-c2 .w-viz{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:10px 0}
.wx2 .w-c2 .w-viz>svg{height:100%;max-height:150px;width:auto;display:block}
.wx2 .w-kv{display:flex;flex-direction:column;gap:5px;border-top:1px solid rgba(255,255,255,.07);padding-top:9px}
.wx2 .w-kv div{display:flex;justify-content:space-between;align-items:baseline;font-size:13px;color:var(--dim)}
.wx2 .w-kv b{color:#f2f4f7;font-weight:500;font-size:14px;white-space:nowrap}
.wx2 .w-tr{display:inline-flex;gap:5px;align-items:baseline;font-weight:500}
.wx2 .w-wk{display:flex;align-items:flex-end;gap:10px;height:100%;max-height:150px;width:100%}
.wx2 .w-wk div{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;font-size:11px;color:var(--dim);gap:5px;min-width:0}
.wx2 .w-wk .w-gl{width:100%;max-width:40px;flex:1;min-height:0}
.wx2 .w-wk b{font-size:12px;color:#8FB6E0;font-weight:600}
.wx2 .w-wk .w-now span{color:#f2f4f7}
.wx2 .w-uv2{width:100%;align-self:center}
.wx2 .w-uv2 .w-b{height:10px;border-radius:5px;background:linear-gradient(90deg,#86ae98,#e2c38c 30%,#d9a07a 55%,#d9938c 75%,#b4a6d6);position:relative}
.wx2 .w-uv2 .w-b i{position:absolute;top:-5px;width:16px;height:16px;border-radius:50%;background:#f2f4f7;border:3px solid #14181e;margin-left:-8px}
.wx2 .w-uv2 .w-l{position:relative;height:16px;margin-top:10px;font-size:12px;color:var(--dim)}.wx2 .w-uv2 .w-l span{position:absolute;transform:translateX(-50%)}
.wx2 .w-uv2 .w-z{display:flex;justify-content:space-between;font-size:11px;color:var(--dim);margin-top:6px;letter-spacing:.3px}
.wx2 .w-two{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:30px;height:100%;width:100%}
.wx2 .w-two>svg{height:100%;max-height:180px;width:auto;justify-self:end}
.wx2 .w-two .w-tx{display:flex;flex-direction:column;gap:18px;min-width:0}
.wx2 .w-two .w-tx div{display:flex;flex-direction:column;gap:2px}
.wx2 .w-two .w-tx em{font-style:normal;font-size:12px;color:var(--dim);white-space:nowrap}
.wx2 .w-two .w-tx b{font-size:30px;font-weight:400;line-height:1;white-space:nowrap}
.wx2 .w-two.w-wd .w-tx{gap:12px}
/* Unwetter */
.wx2 .w-warn{position:absolute;left:22px;right:22px;top:72px;height:40px;border-radius:10px;display:flex;align-items:center;gap:12px;padding:0 16px;font-size:15px;cursor:pointer;color:#f2f4f7;background:var(--wb);border:1.5px solid var(--wl);white-space:nowrap;overflow:hidden}
.wx2 .w-warn.w-pre{border-style:dashed}
.wx2 .w-warn svg{width:20px;height:20px;flex:none;color:var(--wc);fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.wx2 .w-warn b{font-weight:600;color:var(--wc)}.wx2 .w-warn .w-wt{color:var(--muted);overflow:hidden;text-overflow:ellipsis;min-width:0}
.wx2 .w-warn .w-wm{margin-left:auto;color:var(--muted);flex:none}
.wx2.w-nohead .w-warn{left:0;right:0;top:0}
.wx2.w-hasw .w-pg{top:122px}.wx2.w-nohead.w-hasw .w-pg{top:50px}
.wx2 .w-dy .w-wd{display:inline-flex;vertical-align:-2px;margin-left:4px}.wx2 .w-dy .w-wd svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.wx2 .w-wpop{position:absolute;left:22px;right:22px;top:72px;bottom:22px;display:flex;flex-direction:column;gap:12px}
.wx2.w-nohead .w-wpop{left:0;right:0;top:0;bottom:0}
.wx2 .w-wph{display:flex;align-items:center;gap:14px}.wx2 .w-wph h2{margin:0;font-size:26px;font-weight:500;flex:1}
.wx2 .w-wcl{padding:10px 24px;border-radius:999px;background:rgba(242,244,247,.92);color:#14181e;font-weight:600;font-size:17px;cursor:pointer}
.wx2 .w-wls{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:14px;padding:3px}
.wx2 .w-wc{border-radius:12px;padding:20px 26px;background:rgba(255,255,255,.035);border:1.5px solid var(--wl);border-left-width:6px}
.wx2 .w-wc.w-pre{border-style:dashed;border-left-style:solid}
.wx2 .w-wc .w-wch{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.wx2 .w-wc .w-wch b{font-size:25px;font-weight:600;color:var(--wc)}.wx2 .w-wc .w-wch span{font-size:18px;color:var(--muted)}
.wx2 .w-wc p{margin:12px 0 0;font-size:21px;line-height:1.45;color:rgba(242,244,247,.88);white-space:normal}
.wx2 .w-wc p em{font-style:normal;display:block;font-size:13px;font-weight:700;letter-spacing:.9px;color:var(--dim);text-transform:uppercase;margin-bottom:4px}
.wx2 .w-wsrc{font-size:13px;color:var(--dim)}
.wx2 .w-rot{transform-box:view-box;transform-origin:70px 70px;transition:transform 1.4s ease-in-out,opacity .6s}.wx2 .w-two.w-wd .w-tx b{font-size:24px}
`;

  // ---------- Grafiken der Kacheln ----------
  // Halbkreis: Bereich lo..hi, Wert v, farbige Zonen, Beschriftung an den Enden
  const arc = (lo, hi, v, zones, l1, l2) => {
    const cx = 70, cy = 66, R = 54;
    const ang = (x) => Math.PI * (1 - (Math.max(lo, Math.min(hi, x)) - lo) / (hi - lo));
    const P = (x) => [cx + R * Math.cos(ang(x)), cy - R * Math.sin(ang(x))];
    const seg = (a, b, c) => { const [p1, q1] = P(a), [p2, q2] = P(b); return `<path d="M${p1.toFixed(1)} ${q1.toFixed(1)}A${R} ${R} 0 0 1 ${p2.toFixed(1)} ${q2.toFixed(1)}" stroke="${c}" stroke-width="10"/>`; };
    const dot = v == null ? "" : (() => { const [nx, ny] = P(v); return `<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="8" fill="#f2f4f7" stroke="#161b22" stroke-width="3"/>`; })();
    return `<svg viewBox="0 0 140 84">${seg(lo, hi, "rgba(255,255,255,.08)")}${zones.map((z) => seg(z.a, z.b, z.c)).join("")}${dot}<text x="16" y="82" text-anchor="middle" font-size="9" fill="rgba(242,244,247,.45)">${l1}</text><text x="124" y="82" text-anchor="middle" font-size="9" fill="rgba(242,244,247,.45)">${l2}</text></svg>`;
  };
  // Wind: Kompass, Fächer = woher, Pfeil = wohin. Fächer und Pfeil liegen in
  // einer Gruppe, die bei neuer Richtung weich in die neue Lage dreht (rot =
  // aufsummierter Winkel, damit immer der kurze Weg gedreht wird)
  const compass = (rot, show, dir) => {
    const P = (a, r) => [70 + r * Math.sin((a * Math.PI) / 180), 70 - r * Math.cos((a * Math.PI) / 180)];
    const [w1x, w1y] = P(-22, 54), [w2x, w2y] = P(22, 54);
    return `<svg viewBox="0 0 140 140"><defs><radialGradient id="wx2wg" cx="70" cy="70" r="54" gradientUnits="userSpaceOnUse"><stop offset=".3" stop-color="#8FB6E0" stop-opacity="0"/><stop offset="1" stop-color="#8FB6E0" stop-opacity=".45"/></radialGradient></defs>
 <circle cx="70" cy="70" r="56" fill="rgba(255,255,255,.025)" stroke="rgba(255,255,255,.12)" stroke-width="1.5"/>
 ${Array.from({ length: 36 }, (_, i) => `<line x1="70" y1="${i % 9 ? 16 : 14}" x2="70" y2="${i % 9 ? 19 : 22}" stroke="rgba(255,255,255,${i % 9 ? 0.18 : 0.4})" stroke-width="1.2" transform="rotate(${i * 10} 70 70)"/>`).join("")}
 ${[["N", 0], ["O", 90], ["S", 180], ["W", 270]].map(([n, a]) => { const [x, y] = P(a, 41); return `<text x="${x.toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="rgba(242,244,247,${n === "N" ? 0.7 : 0.4})">${n}</text>`; }).join("")}
 <g class="w-rot" style="transform:rotate(${rot}deg);opacity:${show ? 1 : 0}">
  <path d="M70 70 L${w1x.toFixed(1)} ${w1y.toFixed(1)} A54 54 0 0 1 ${w2x.toFixed(1)} ${w2y.toFixed(1)} Z" fill="url(#wx2wg)"/>
  <line x1="70" y1="22" x2="70" y2="112" stroke="#8FB6E0" stroke-width="2" stroke-linecap="round" stroke-dasharray="6 5"><animate attributeName="stroke-dashoffset" from="22" to="0" dur="1.6s" repeatCount="indefinite"/></line><path d="M70 122 L63 108 L77 108 Z" fill="#8FB6E0"/></g>
 <circle cx="70" cy="70" r="17" fill="#181d24" stroke="rgba(255,255,255,.12)"/>
 <text x="70" y="74" text-anchor="middle" font-size="12" font-weight="700" fill="#f2f4f7" data-live="dirc">${dir}</text></svg>`;
  };
  // Regenmesser-Glas mit leicht bewegtem Wasser
  // Schnee: weiße, ruhende Schicht mit welliger Oberfläche statt Wasser
  const snowPile = (x0, w, yy, base, op) => {
    const n = Math.max(2, Math.round(w / 6)), dx = w / n;
    let d = `M${x0.toFixed(1)} ${base + 2} V${(yy + 1).toFixed(1)}`;
    for (let k = 0; k < n; k++) d += ` q${(dx / 2).toFixed(1)} ${k % 2 ? -2.2 : -3.2} ${dx.toFixed(1)} 0`;
    return `<path d="${d} V${base + 2} Z" fill="${SNOW}" fill-opacity="${op}"/>`;
  };
  const glass = (mm, max, now, i, snow) => {
    const lv = mm > 0 ? Math.max(6, Math.min(1, mm / max) * 80) : 0, y = 96 - lv;
    const wave = (yy, op, from, to, dur) => `<path d="M-44 ${yy} q11 -4 22 0 t22 0 t22 0 t22 0 t22 0 V110 H-44 Z" fill="#8FB6E0" fill-opacity="${op}"><animateTransform attributeName="transform" type="translate" from="${from} 0" to="${to} 0" dur="${dur}s" repeatCount="indefinite"/></path>`;
    const fill = !lv ? "" : snow ? snowPile(6, 32, y, 104, 0.85) : wave(y, 0.75, 0, 44, (3 + i * 0.3).toFixed(1)) + wave(y + 2, 0.35, 44, 0, (4 + i * 0.2).toFixed(1));
    return `<svg viewBox="0 0 44 104" class="w-gl"><defs><clipPath id="wx2g${i}"><path d="M6 2 V92 Q6 100 14 100 H30 Q38 100 38 92 V2 Z"/></clipPath></defs>
 <g clip-path="url(#wx2g${i})">${fill}</g>
 ${[20, 40, 60, 80].map((t) => `<line x1="6" x2="${t % 40 ? 12 : 15}" y1="${96 - t}" y2="${96 - t}" stroke="rgba(255,255,255,.25)" stroke-width="1"/>`).join("")}
 <path d="M6 2 V92 Q6 100 14 100 H30 Q38 100 38 92 V2" fill="rgba(255,255,255,.03)" stroke="rgba(242,244,247,${now ? 0.55 : 0.28})" stroke-width="1.6"/></svg>`;
  };
  // Farbe einer Temperatur: kalt blau, mild hell, warm gelb, heiß rot (gedämpft)
  const TSTOPS = [[-15, [111, 152, 208]], [0, [156, 195, 230]], [10, [226, 195, 140]], [20, [217, 160, 122]], [30, [217, 138, 132]]];
  const tcol = (v) => {
    if (v == null) return "rgba(242,244,247,.4)";
    const x = Math.max(TSTOPS[0][0], Math.min(TSTOPS[TSTOPS.length - 1][0], v));
    let i = 0;
    while (i < TSTOPS.length - 2 && x > TSTOPS[i + 1][0]) i++;
    const [a, ca] = TSTOPS[i], [b, cb] = TSTOPS[i + 1], k = (x - a) / (b - a);
    return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * k)).join(",")})`;
  };
  // Thermometer, eckig und ohne Kugel: Röhre mit der Farbskala, Säule in der
  // Farbe der Temperatur (steigt beim ersten Zeichnen), Max/Min als Marken
  const thermo = (v, mn, mx, animate) => {
    const lo = Math.min(-10, Math.floor(((mn ?? v ?? 0) - 2) / 5) * 5), hi = Math.max(lo + 25, Math.ceil(((mx ?? v ?? 0) + 2) / 5) * 5);
    const Y = (x) => 118 - ((Math.max(lo, Math.min(hi, x)) - lo) / (hi - lo)) * 110, X = 40;
    const ticks = []; for (let t = lo; t <= hi; t += 5) ticks.push(t);
    const top = v == null ? 122 : Y(v);
    const grad = ticks.map((t) => `<stop offset="${((t - lo) / (hi - lo)).toFixed(3)}" stop-color="${tcol(t)}"/>`).join("");
    const an = animate ? `<animate attributeName="y" from="122" to="${top}" dur="1.6s" fill="freeze"/><animate attributeName="height" from="0" to="${122 - top}" dur="1.6s" fill="freeze"/>` : "";
    return `<svg viewBox="0 0 64 130"><defs><linearGradient id="wx2tg" x1="0" y1="118" x2="0" y2="8" gradientUnits="userSpaceOnUse">${grad}</linearGradient></defs>
 ${ticks.map((t) => `<line x1="${X - 24}" x2="${X - 14}" y1="${Y(t)}" y2="${Y(t)}" stroke="rgba(255,255,255,.25)"/><text x="${X - 27}" y="${Y(t) + 3}" text-anchor="end" font-size="8" fill="rgba(242,244,247,.45)">${t}°</text>`).join("")}
 <rect x="${X - 10}" y="4" width="20" height="122" rx="3" fill="rgba(255,255,255,.04)" stroke="rgba(242,244,247,.3)" stroke-width="1.4"/>
 <rect x="${X - 6}" y="8" width="12" height="114" rx="1.5" fill="url(#wx2tg)" fill-opacity=".14"/>
 <rect x="${X - 6}" y="${top}" width="12" height="${122 - top}" rx="1.5" fill="url(#wx2tg)">${an}</rect>
 ${mx != null ? `<line x1="${X + 10}" x2="${X + 19}" y1="${Y(mx)}" y2="${Y(mx)}" stroke="${tcol(mx)}" stroke-width="2"/>` : ""}
 ${mn != null ? `<line x1="${X + 10}" x2="${X + 19}" y1="${Y(mn)}" y2="${Y(mn)}" stroke="${tcol(mn)}" stroke-width="2"/>` : ""}</svg>`;
  };
  const uvBar = (uv) => `<div class="w-uv2"><div class="w-b">${uv != null ? `<i style="left:${Math.max(0, Math.min(100, (uv / 11) * 100))}%"></i>` : ""}</div><div class="w-l">${[[0, 0], [3, 27.3], [6, 54.5], [8, 72.7], [11, 100]].map((x) => `<span style="left:${x[1]}%">${x[0]}</span>`).join("")}</div><div class="w-z"><span>niedrig</span><span>mäßig</span><span>hoch</span><span>sehr hoch</span></div></div>`;

  // ---------- Sonne am Haus ----------
  // Sonnenstand wie im Sensor "Sonne am Haus" (configuration.yaml): NOAA-
  // Näherung je Tag, Bergprofil (Horizonthöhe alle 7,5° ab Nord), Fassade
  // besonnt bei weniger als 85° zwischen Sonne und Fassadenrichtung
  const FAC = [["haus", "Haus", null], ["ost", "Ost", 90], ["sued", "Süd", 180], ["west", "West", 270], ["nord", "Nord", 0]];
  const SUN = "#e9c27a";
  // Dachflächen der PV: Ost 90° und West 270°, Neigung laut Energieausweis.
  // Erwartete Leistung bei klarem Himmel: Direktstrahlung (Meinel, nur wenn
  // die Sonne über den Bergen steht) auf die geneigte Fläche plus Himmelslicht
  const PVF = [["pv_ost", "PV Ost", 90], ["pv_west", "PV West", 270]];
  function sunDay(date, geo, step = 2, withPath = false) {
    const { lat, lon, hz } = geo, la = (lat * Math.PI) / 180;
    const y0 = new Date(date.getFullYear(), 0, 1), doy = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()) - y0) / DAY) + 1;
    const g = ((2 * Math.PI) / 365) * (doy - 0.5);
    const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const d = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const open = {}, spans = {}, path = [], kwh = { pv_ost: 0, pv_west: 0 }, pw = [];
    FAC.concat([["flat"]], PVF).forEach(([k]) => ((spans[k] = []), (open[k] = null)));
    const pv = geo.pv, tl = pv ? (pv.tilt * Math.PI) / 180 : 0;
    for (let m = 0; m <= 1440; m += step) {
      const ts = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, m).getTime();
      const um = (((ts / 60000) % 1440) + 1440) % 1440;
      const ha = (((((um + eqt + 4 * lon) % 1440) + 1440) % 1440) / 4 - 180) * (Math.PI / 180);
      const cz = Math.sin(la) * Math.sin(d) + Math.cos(la) * Math.cos(d) * Math.cos(ha);
      const elv = 90 - (Math.acos(Math.max(-1, Math.min(1, cz))) * 180) / Math.PI;
      const az = (((Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(d) * Math.cos(la)) * 180) / Math.PI + 180) % 360 + 360) % 360;
      const i = Math.min(47, Math.floor(az / 7.5)), hor = hz[i] + (hz[i + 1] - hz[i]) * (az / 7.5 - i);
      const vis = elv > hor && m < 1440;
      if (withPath && elv > -1) path.push([m, az, elv, vis]);
      const on = { haus: vis, flat: elv > -0.83 && m < 1440 };
      FAC.forEach(([k, , n]) => n != null && (on[k] = vis && Math.abs((((az - n + 540) % 360) + 360) % 360 - 180) < 85));
      if (pv && m < 1440) {
        const er = (elv * Math.PI) / 180, P = {};
        const am = elv > 0 ? 1 / (Math.sin(er) + 0.50572 * Math.pow(elv + 6.07995, -1.6364)) : 0;
        const dni = elv > 0 ? 1361 * Math.pow(0.7, Math.pow(am, 0.678)) : 0, dhi = 0.12 * dni;
        PVF.forEach(([k, , n]) => {
          const ci = Math.sin(er) * Math.cos(tl) + Math.cos(er) * Math.sin(tl) * Math.cos(((az - n) * Math.PI) / 180);
          on[k] = vis && ci > 0.02;
          const poa = (on[k] ? dni * ci : 0) + (elv > 0 ? (dhi * (1 + Math.cos(tl))) / 2 : 0);
          P[k] = (poa / 1000) * pv.kwp[k] * pv.pr; // kW
          kwh[k] += (P[k] * step) / 60;
        });
        if (withPath) pw.push([m, P.pv_ost, P.pv_west]);
      }
      Object.keys(on).forEach((k) => {
        if (on[k] && open[k] == null) open[k] = m;
        else if (!on[k] && open[k] != null) spans[k].push([open[k], m]), (open[k] = null);
      });
    }
    return { spans, path, kwh, pw };
  }
  const mins = (sp) => (sp || []).reduce((a, s) => a + s[1] - s[0], 0);
  const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const spanTxt = (sp) => (sp && sp.length ? sp.map((s) => `${hhmm(s[0])}–${hhmm(s[1])}`).join(", ") : "keine Sonne");
  const durTxt = (m) => `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")}`;

  // ---------- Verlauf (mehrere Spuren auf einer Zeitachse) ----------
  // rows: [{ label, h, series:[{pts,color,w,op,dash,labels,bars,own,scale,area,band}], lo?, padTop?, padBot?, scale?, arrows?, nowV, nowY, nowC, unit }]
  function strips(W, rows, o) {
    const { t0, t1, now } = o;
    const x = (t) => ((t - t0) / (t1 - t0)) * W;
    const span = t1 - t0;
    let g = "", y0 = 0;
    const totalH = rows.reduce((s, r) => s + r.h + (r.gap ?? 8), 0);
    // Tagesband
    g += `<rect x="0" y="0" width="${W}" height="30" rx="6" fill="rgba(255,255,255,.045)"/>`;
    for (let m = midnight(t0); m <= t1; m = midnight(m + DAY + H)) {
      const a = Math.max(0, x(m)), b = Math.min(W, x(m + DAY));
      if (m > t0) g += `<line x1="${x(m).toFixed(1)}" x2="${x(m).toFixed(1)}" y1="0" y2="${40 + totalH}" stroke="rgba(255,255,255,${span > 8 * DAY ? 0.07 : 0.2})"/>`;
      const d = new Date(m);
      if (span <= 8 * DAY && b - a > 46) {
        const long = b - a > 200;
        g += `<text x="${((a + b) / 2).toFixed(1)}" y="20" text-anchor="middle" class="w-day">${long ? d.toLocaleDateString("de-AT", { weekday: "long" }) + ` <tspan class="w-dd">${d.getDate()}.${d.getMonth() + 1}.</tspan>` : d.toLocaleDateString("de-AT", { weekday: "short" }).replace(".", "") + (b - a > 90 ? ` <tspan class="w-dd">${d.getDate()}.${d.getMonth() + 1}.</tspan>` : "")}</text>`;
      }
    }
    if (span > 8 * DAY) {
      const m0 = new Date(t0), m1 = new Date(t1);
      g += `<text x="12" y="20" class="w-day">${m0.getDate()}.${m0.getMonth() + 1}. – ${m1.getDate()}.${m1.getMonth() + 1}.</text>`;
    }
    y0 = 40;
    rows.forEach((r) => {
      const top = y0, h = r.h;
      g += `<rect x="0" y="${top}" width="${W}" height="${h}" rx="8" fill="rgba(255,255,255,.025)"/>`;
      if (now < t1) g += `<rect x="${x(now).toFixed(1)}" y="${top}" width="${(W - x(now)).toFixed(1)}" height="${h}" fill="rgba(255,255,255,.025)"/>`;
      // senkrechtes Raster: bei 2 Tagen jede Stunde fein, alle 3 Stunden deutlicher
      if (span <= 3 * DAY) {
        for (let t = Math.ceil(t0 / H) * H; t <= t1; t += H) g += `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${top}" y2="${top + h}" stroke="rgba(255,255,255,${new Date(t).getHours() % 3 ? 0.03 : 0.08})"/>`;
      } else {
        const step = span > 8 * DAY ? DAY : DAY / 2;
        for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) g += `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${top}" y2="${top + h}" stroke="rgba(255,255,255,.05)"/>`;
      }
      const main = r.series.filter((s) => !s.own && !s.scale);
      const vals = main.flatMap((s) => s.pts.concat(s.band || []).map((p) => p.v)).filter((v) => v != null && !isNaN(v));
      let lo = r.lo ?? (vals.length ? Math.min(...vals) : 0), hi = vals.length ? Math.max(...vals) : 1;
      if (r.nowY != null) { lo = Math.min(lo, r.nowY); hi = Math.max(hi, r.nowY); }
      if (hi - lo < (r.minSpan || 1)) hi = lo + (r.minSpan || 1);
      const pad = (hi - lo) * 0.15;
      if (r.lo == null) lo -= pad;
      hi += pad;
      const pt = r.padTop ?? 30, pb = r.padBot ?? 8;
      const y = (v) => top + pt + (h - pt - pb) * (1 - (v - lo) / (hi - lo));
      [lo + (hi - lo) * 0.33, lo + (hi - lo) * 0.66].forEach((v) => (g += `<line x1="0" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="rgba(255,255,255,.05)"/>`));
      g += `<clipPath id="wx2c${Math.round(top)}"><rect x="0" y="${top}" width="${W}" height="${h}" rx="8"/></clipPath><g clip-path="url(#wx2c${Math.round(top)})">`;
      r.series.forEach((s) => {
        if (!s.pts.length) return;
        if (s.bars) {
          const bw = Math.max(2, (W / (span / (s.step || H))) * 0.7);
          s.pts.forEach((p, k) => {
            if (!(p.v > 0)) return;
            const bx = x(p.t) - bw / 2;
            if (s.own) {
              // Regen als kleines Glas mit leicht bewegtem Wasser (wie die Kacheln)
              const gh = h * 0.17, base = top + h - 6, gt = base - gh;
              const yy = base - Math.max(3, Math.min(1, p.v / s.own) * (gh - 4));
              const id = `wx2r${Math.round(top)}_${s.outline ? "f" : "m"}${k}`;
              const r = Math.min(4, bw / 3);
              const shape = `M${bx.toFixed(1)} ${gt.toFixed(1)} V${(base - r).toFixed(1)} Q${bx.toFixed(1)} ${base.toFixed(1)} ${(bx + r).toFixed(1)} ${base.toFixed(1)} H${(bx + bw - r).toFixed(1)} Q${(bx + bw).toFixed(1)} ${base.toFixed(1)} ${(bx + bw).toFixed(1)} ${(base - r).toFixed(1)} V${gt.toFixed(1)}`;
              const wl = bw / 2;
              const wave = (yw, op, from, to, dur) => `<path d="M${(bx - bw).toFixed(1)} ${yw.toFixed(1)} q${(wl / 2).toFixed(1)} -2 ${wl.toFixed(1)} 0 t${wl.toFixed(1)} 0 t${wl.toFixed(1)} 0 t${wl.toFixed(1)} 0 t${wl.toFixed(1)} 0 V${(base + 2).toFixed(1)} H${(bx - bw).toFixed(1)} Z" fill="${s.color}" fill-opacity="${op}"><animateTransform attributeName="transform" type="translate" from="${from} 0" to="${to} 0" dur="${dur}s" repeatCount="indefinite"/></path>`;
              const op = s.outline ? 0.35 : 0.75;
              const fill = p.snow ? snowPile(bx, bw, yy, base, s.outline ? 0.45 : 0.85) : wave(yy, op, 0, bw, (2.6 + (k % 5) * 0.3).toFixed(1)) + wave(yy + 1.5, op / 2, bw, 0, (3.4 + (k % 4) * 0.25).toFixed(1));
              g += `<clipPath id="${id}"><path d="${shape} Z"/></clipPath><g clip-path="url(#${id})">${fill}</g>`;
              g += `<path d="${shape}" stroke="rgba(242,244,247,${s.outline ? 0.3 : 0.45})" stroke-width="1.2" ${s.outline ? 'stroke-dasharray="3 2"' : ""}/>`;
              if (s.vals && p.v >= 0.3 && bw > 8) g += `<text x="${(bx + bw / 2).toFixed(1)}" y="${(gt - 5).toFixed(1)}" text-anchor="middle" class="w-bv" ${p.snow ? `style="fill:${SNOW}"` : ""}>${f(p.v, 1)}</text>`;
              return;
            }
            const base = top + h - pb, yy = y(p.v);
            g += `<rect x="${bx.toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${(base - yy).toFixed(1)}" rx="2" fill="${s.color}" fill-opacity="${s.op ?? 0.8}"/>`;
          });
          return;
        }
        const yS = s.scale ? (v) => top + pt + (h - pt - pb) * (1 - (v - s.scale[0]) / (s.scale[1] - s.scale[0])) : y;
        const d = s.pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${yS(p.v).toFixed(1)}`).join("");
        if (s.band && s.band.length) {
          const b = s.band.map((p) => `L${x(p.t).toFixed(1)} ${yS(p.v).toFixed(1)}`).reverse().join("");
          g += `<path d="${d}${b}Z" fill="${s.color}" fill-opacity="${s.bandOp ?? 0.14}"/>`;
          g += `<path d="${s.band.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${yS(p.v).toFixed(1)}`).join("")}" stroke="${s.color}" stroke-opacity=".45" stroke-width="1" ${s.dash ? 'stroke-dasharray="5 4"' : ""}/>`;
        }
        if (s.area) g += `<path d="${d}L${x(s.pts[s.pts.length - 1].t).toFixed(1)} ${top + h}L${x(s.pts[0].t).toFixed(1)} ${top + h}Z" fill="${s.color}" fill-opacity=".08"/>`;
        g += `<path d="${d}" stroke="${s.color}" stroke-width="${s.w ?? 1.5}" stroke-opacity="${s.op ?? 1}" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? 'stroke-dasharray="5 5"' : ""}/>`;
        if (s.labels) s.pts.filter((p) => p.lab && x(p.t) > 14 && x(p.t) < W - 14).forEach((p) => (g += `<circle cx="${x(p.t).toFixed(1)}" cy="${yS(p.v).toFixed(1)}" r="2.8" fill="${s.color}"/><text x="${x(p.t).toFixed(1)}" y="${(yS(p.v) - 10).toFixed(1)}" text-anchor="middle" class="w-v">${f(p.v)}${r.unitShort || ""}</text>`));
      });
      g += `</g>`;
      if (r.arrows) r.arrows.filter((a) => x(a.t) > 200 && x(a.t) < W - 8).forEach((a) => (g += `<g transform="translate(${x(a.t).toFixed(1)} ${top + 16}) rotate(${(a.d + 180) % 360})"><path d="M0 -6 L4 4.5 L0 2.2 L-4 4.5 Z" fill="rgba(242,244,247,${a.t < now ? 0.55 : 0.3})"/></g>`));
      g += `<text x="12" y="${top + 19}" class="w-lab">${r.label}</text>`;
      if (r.scale) [lo + (hi - lo) * 0.33, lo + (hi - lo) * 0.66].forEach((v) => (g += `<text x="${W - 8}" y="${(y(v) - 4).toFixed(1)}" text-anchor="end" class="w-sc">${f(v, r.scaleDec || 0)}</text>`));
      if (r.nowV && r.nowY != null && now <= t1) {
        const ny = y(r.nowY), below = ny < top + 34 && h > 100;
        g += `<circle cx="${x(now).toFixed(1)}" cy="${ny.toFixed(1)}" r="5" fill="${r.nowC}" stroke="#14181e" stroke-width="2"/>`;
        const tw = r.nowV.length * 7.2 + 14;
        const tx = Math.min(x(now) + 10, W - tw - 4);
        g += `<g transform="translate(${tx.toFixed(1)} ${(ny + (below ? 22 : -10)).toFixed(1)})"><rect x="-4" y="-15" width="${tw.toFixed(1)}" height="21" rx="5" fill="rgba(14,17,22,.85)"/><text x="3" y="0" class="w-now" fill="${r.nowC}">${r.nowV}</text></g>`;
      }
      y0 += h + (r.gap ?? 8);
    });
    const yEnd = y0 - (rows.length ? rows[rows.length - 1].gap ?? 8 : 0);
    if (now >= t0 && now <= t1) {
      g += `<line x1="${x(now).toFixed(1)}" x2="${x(now).toFixed(1)}" y1="36" y2="${yEnd}" stroke="rgba(242,244,247,.55)" stroke-dasharray="4 4"/>`;
      g += `<g transform="translate(${Math.max(30, Math.min(W - 30, x(now))).toFixed(1)} 15)"><rect x="-30" y="-12" width="60" height="23" rx="6" fill="#e9edf2"/><text y="4" text-anchor="middle" class="w-tt">${hm(now)}</text></g>`;
    }
    // Zeitachse
    const ax = span > 8 * DAY ? 5 * DAY : span > 3 * DAY ? DAY : 6 * H;
    let first = span > 3 * DAY ? midnight(t0) + DAY : Math.ceil(t0 / H) * H;
    for (let t = first; t <= t1; t += span > 3 * DAY ? ax : H) {
      if (span <= 3 * DAY && new Date(t).getHours() % 3) {
        g += `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${yEnd - 4}" y2="${yEnd}" stroke="rgba(255,255,255,.25)"/>`;
        continue;
      }
      const d = new Date(t);
      const lab = span > 3 * DAY ? `${d.getDate()}.${d.getMonth() + 1}.` : `${String(d.getHours()).padStart(2, "0")}:00`;
      const xa = x(t), an = xa < 20 ? "start" : xa > W - 20 ? "end" : "middle"; // Ränder nicht abschneiden
      g += `<line x1="${xa.toFixed(1)}" x2="${xa.toFixed(1)}" y1="${yEnd - 8}" y2="${yEnd}" stroke="rgba(255,255,255,.4)"/><text x="${xa.toFixed(1)}" y="${yEnd + 17}" text-anchor="${an}" class="w-ax">${lab}</text>`;
    }
    return `<svg class="w-ch" width="${W}" height="${yEnd + 24}" viewBox="0 0 ${W} ${yEnd + 24}">${g}</svg>`;
  }

  // ---------- Seite ----------
  function create(host, o) {
    const cfg = o.cfg || {};
    const api = o.api;
    const S = { rot: 0, sunDay: 0, sunFac: "haus", sunMonth: 0, sunYear: null, page: o.page || 1, tab: "temp", range: 2, data: null, first: true, timer: null, redraw: 0, swipeX: null };
    const el = document.createElement("div");
    el.className = "wx2";
    // Stil einmal je Umgebung (Dokument oder Karte von Home Assistant)
    const sr = o.styleRoot || document.head;
    if (!sr.querySelector(":scope > style.wx2css")) {
      const css = document.createElement("style");
      css.className = "wx2css";
      css.textContent = CSS;
      sr.appendChild(css);
    }
    host.appendChild(el);

    const st = (eid) => (eid ? api.state(eid) : null);
    const val = (eid) => { const s = st(eid); return s ? num(s.state) : null; };
    // Wind/Böen in km/h (Station liefert evtl. m/s)
    const kmh = (eid) => { const s = st(eid), v = s ? num(s.state) : null; if (v == null) return null; const u = (s.attributes || {}).unit_of_measurement; return u === "m/s" ? v * 3.6 : v; };

    // ----- Daten laden -----
    async function stats(ids, start, period, types) {
      ids = ids.filter(Boolean);
      if (!ids.length) return {};
      try {
        const r = await api.ws({ type: "recorder/statistics_during_period", start_time: new Date(start).toISOString(), statistic_ids: ids, period, types });
        const out = {};
        ids.forEach((id) => (out[id] = ((r || {})[id] || []).map((p) => ({ t: tOf(p.start), mean: p.mean, min: p.min, max: p.max, change: p.change }))));
        return out;
      } catch (e) {
        return {};
      }
    }
    async function forecast(type) {
      if (!cfg.entity) return [];
      try {
        const r = await api.ws({ type: "call_service", domain: "weather", service: "get_forecasts", service_data: { type }, target: { entity_id: cfg.entity }, return_response: true });
        return (((r && r.response) || {})[cfg.entity] || {}).forecast || [];
      } catch (e) {
        return [];
      }
    }
    async function load() {
      const now = Date.now();
      const back = S.range === 2 ? DAY : S.range * DAY;
      const start = Math.min(now - back, midnight(now) - 6 * DAY);
      const ids = [cfg.temperature, cfg.temperature_wp, cfg.humidity, cfg.wind, cfg.gust, cfg.pressure, cfg.uv];
      const [hourly, daily, hs, rainH, rainD, five] = await Promise.all([
        forecast("hourly"),
        forecast("daily"),
        stats(ids, start, "hour", ["mean", "min", "max"]),
        stats([cfg.rain_today], now - back, S.range === 2 ? "hour" : "day", ["change"]),
        stats([cfg.rain_today], midnight(now) - 6 * DAY, "day", ["change"]),
        stats([cfg.temperature], now - 65 * 60000, "5minute", ["mean"]),
      ]);
      // gemessene Sonnenstunden je Tag im laufenden Jahr (Tageshöchstwert von "Sonnenschein heute")
      const y0 = new Date(new Date(now).getFullYear(), 0, 1).getTime();
      const sh = cfg.sunshine_today ? await stats([cfg.sunshine_today], y0, "day", ["max"]) : {};
      // PV: Ertrag je Tag (Jahr), je Dachseite (kWh-Zähler) und Leistung heute (5 Minuten)
      const [pvd, pvs, pvp] = await Promise.all([
        stats([cfg.pv_today], y0, "day", ["max"]),
        stats([cfg.pv_east_energy, cfg.pv_west_energy], y0, "day", ["change"]),
        stats([cfg.pv_east_power, cfg.pv_west_power], midnight(now), "5minute", ["mean"]),
      ]);
      S.data = { now, back, hourly, daily, hs, rainH: rainH[cfg.rain_today] || [], rainD: rainD[cfg.rain_today] || [], five: five[cfg.temperature] || [], sunshine: (sh[cfg.sunshine_today] || []).map((p) => ({ t: p.t, v: p.max })),
        pvDay: (pvd[cfg.pv_today] || []).map((p) => ({ t: p.t, v: p.max })),
        pvSide: { pv_ost: pvs[cfg.pv_east_energy] || [], pv_west: pvs[cfg.pv_west_energy] || [] },
        pvPow: { pv_ost: pvp[cfg.pv_east_power] || [], pv_west: pvp[cfg.pv_west_power] || [] } };
      render();
    }

    // ----- Werte ableiten -----
    function derive() {
      const D = S.data || { now: Date.now(), hourly: [], daily: [], hs: {}, rainH: [], rainD: [], five: [] };
      const now = Date.now(), m0 = midnight(now);
      const series = (id) => (D.hs[id] || []).filter((p) => p.mean != null);
      const today = (id) => series(id).filter((p) => p.t >= m0);
      const wx = st(cfg.entity), wa = (wx && wx.attributes) || {};
      const t = val(cfg.temperature) ?? num(wa.temperature);
      const tt = series(cfg.temperature).filter((p) => p.t >= now - DAY); // letzte 24 Stunden (wie die Shelly-App)
      const tMax = tt.length || t != null ? Math.max(...tt.map((p) => p.max ?? p.mean), t ?? -1e9) : null;
      const tMin = tt.length || t != null ? Math.min(...tt.map((p) => p.min ?? p.mean), t ?? 1e9) : null;
      const five = D.five.filter((p) => p.mean != null);
      const trend = t != null && five.length ? t - five[0].mean : null;
      const at = (id, ago) => { const p = series(id).filter((q) => q.t <= now - ago).pop(); return p ? p.mean : null; };
      const hum = val(cfg.humidity) ?? num(wa.humidity);
      const pres = val(cfg.pressure) ?? num(wa.pressure);
      const wind = kmh(cfg.wind), gust = kmh(cfg.gust), deg = val(cfg.direction);
      const gt = today(cfg.gust);
      let peak = null;
      gt.forEach((p) => { const v = p.max ?? p.mean; if (peak == null || v > peak.v) peak = { v, t: p.t }; });
      const gu = (st(cfg.gust) || { attributes: {} }).attributes.unit_of_measurement === "m/s" ? 3.6 : 1;
      const wu = (st(cfg.wind) || { attributes: {} }).attributes.unit_of_measurement === "m/s" ? 3.6 : 1;
      if (peak) peak.v *= gu;
      if (gust != null && (!peak || gust > peak.v)) peak = { v: gust, t: now };
      const w24 = series(cfg.wind).filter((p) => p.t >= now - DAY);
      const wMean = w24.length ? (w24.reduce((s, p) => s + p.mean, 0) / w24.length) * wu : null;
      const uv = val(cfg.uv);
      let uvPeak = null;
      today(cfg.uv).forEach((p) => { const v = p.max ?? p.mean; if (uvPeak == null || v > uvPeak.v) uvPeak = { v, t: p.t }; });
      if (uv != null && (!uvPeak || uv > uvPeak.v)) uvPeak = { v: uv, t: now };
      // Regen: je Tag (7 Tage) und zuletzt
      const days = [];
      for (let i = 6; i >= 0; i--) {
        const d0 = midnight(m0 - i * DAY + H);
        const row = D.rainD.find((p) => midnight(p.t + H) === d0);
        const dt = series(cfg.temperature).filter((p) => p.t >= d0 && p.t < d0 + DAY);
        const dMean = dt.length ? dt.reduce((a, p) => a + p.mean, 0) / dt.length : null;
        days.push({ t: d0, snow: dMean != null && dMean <= 1, v: i === 0 && val(cfg.rain_today) != null ? val(cfg.rain_today) : row && row.change != null ? Math.max(0, row.change) : row ? 0 : null });
      }
      const rainToday = val(cfg.rain_today);
      const raining = (st(cfg.raining) || {}).state === "on";
      const wet = D.rainH.filter((p) => p.change > 0.05).pop();
      const lastRainDay = days.slice().reverse().find((d) => d.v > 0.05);
      const fc = (D.hourly || []).map((h) => ({ t: tOf(h.datetime), temp: num(h.temperature), rain: num(h.precipitation), hum: num(h.humidity), wind: num(h.wind_speed), gust: num(h.wind_gust_speed), deg: num(h.wind_bearing), cond: h.condition })).filter((h) => h.t > now - H);
      const next = fc.find((h) => h.t > now && h.rain >= 0.1);
      const upd = st(cfg.temperature);
      return {
        D, now, wx, wa, t, tMax, tMin, trend, feels: val(cfg.feels_like) ?? num(wa.apparent_temperature),
        hum, hum24: hum != null && at(cfg.humidity, DAY) != null ? hum - at(cfg.humidity, DAY) : null, dew: val(cfg.dewpoint) ?? num(wa.dew_point),
        pres, p3: pres != null && at(cfg.pressure, 3 * H) != null ? pres - at(cfg.pressure, 3 * H) : null, p24: pres != null && at(cfg.pressure, DAY) != null ? pres - at(cfg.pressure, DAY) : null,
        wind, gust, deg, peak, wMean, uv, uvPeak, lux: val(cfg.lux), wp: val(cfg.temperature_wp),
        days, rainToday, raining, lastRain: wet ? wet.t : lastRainDay ? lastRainDay.t : null, lastRainExact: !!wet, next, fc,
        measured: upd && upd.last_updated ? Date.parse(upd.last_updated) : null, station: val(cfg.temperature) != null,
      };
    }

    // ----- Unwetterwarnungen -----
    // Abschnitte derselben Warnung (gleiche id) zu einer zusammenfassen:
    // frühester Beginn, spätestes Ende, höchste Stufe
    const WARN = cfg.warnings || "sensor.unwetter_warnungen";
    function warnings() {
      const s0 = st(WARN), a = (s0 && s0.attributes) || {};
      const m = new Map();
      const add = (x, aktiv) => {
        const k = x.id != null ? String(x.id) : `${x.typ}|${x.von}`;
        const von = tOf(x.von), bis = tOf(x.bis);
        const o0 = m.get(k);
        if (!o0) return m.set(k, { ...x, von, bis, aktiv });
        o0.von = Math.min(o0.von, von);
        o0.bis = Math.max(o0.bis, bis);
        if ((WRANK[x.stufe] || 0) > (WRANK[o0.stufe] || 0)) o0.stufe = x.stufe;
        o0.aktiv = o0.aktiv || aktiv;
      };
      (a.aktiv || []).forEach((x) => add(x, true));
      (a.vorab || []).forEach((x) => add(x, false));
      const now = Date.now();
      return Array.from(m.values())
        .filter((w) => WLV[w.stufe] && !(w.bis < now))
        .map((w) => ({ ...w, aktiv: w.aktiv || w.von <= now }))
        .sort((x, y) => (y.aktiv - x.aktiv) || (WRANK[y.stufe] - WRANK[x.stufe]) || x.von - y.von);
    }
    const wSpan = (w) => (w.aktiv ? `bis ${wTime(w.bis)}` : `${wTime(w.von)} bis ${wTime(w.bis)}`);
    function warnBand(list) {
      if (!list.length) return "";
      const w = list[0];
      const more = list.length - 1;
      return `<div class="w-warn ${w.aktiv ? "" : "w-pre"}" style="${wVars(w.stufe, w.aktiv ? 0.16 : 0.08)}" data-warn ${o.tv ? `data-f data-row="wxwarn" data-key="wx:warn"` : ""}>${WARN_SVG}
        <span><b>${w.aktiv ? "" : "Vorwarnung "}${esc(WTYP[w.typ] || "Unwetter")} · ${WLV[w.stufe][0]}</b> · ${esc(wSpan(w))}</span>
        <span class="w-wt">${esc(w.lage || w.folgen || w.text || "")}</span><span class="w-wm">${more ? `+${more} weitere · ` : ""}Details ›</span></div>`;
    }
    function warnPopup(list) {
      const p = (t, v) => (v ? `<p><em>${t}</em>${esc(v)}</p>` : "");
      return `<div class="w-wpop"><div class="w-wph">${WARN_SVG.replace("<svg", '<svg style="width:26px;height:26px;fill:none;stroke:#D9C27A;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round"')}<h2>Unwetterwarnungen</h2>
        <span class="w-wcl" data-wclose ${o.tv ? `data-f data-row="wxwl" data-key="wx:wclose"` : ""}>Schließen</span></div>
        <div class="w-wls">${list.length ? list.map((w, i) => `<div class="w-wc ${w.aktiv ? "" : "w-pre"}" style="${wVars(w.stufe)}" ${o.tv ? `data-f data-row="wxwl" data-key="wx:wc${i}"` : ""}>
          <div class="w-wch"><b>${w.aktiv ? "" : "Vorwarnung "}${esc(WTYP[w.typ] || "Unwetter")} · ${WLV[w.stufe][0]}</b><span>${esc(w.aktiv ? `seit ${wTime(w.von)} · ${wSpan(w)}` : wSpan(w))}</span></div>
          ${p("Warnung", w.text)}${p("Auswirkungen", w.folgen)}${p("Empfehlungen", w.rat)}${p("Wetterlage", w.lage)}</div>`).join("") : `<div class="w-msg">Derzeit keine Warnungen</div>`}</div>
        <div class="w-wsrc">Quelle: GeoSphere Austria (CC BY 4.0) · warnungen.geosphere.at</div></div>`;
    }

    // ----- Zeichnen -----
    const icon = (cond, cls) => (cond ? `<img class="${cls}" src="${esc(o.icon(cond))}" alt="" onerror="this.style.visibility='hidden'">` : "");
    const kv = (rows) => `<div class="w-kv">${rows.map((r) => `<div><span>${r[0]}</span><b>${r[1]}</b></div>`).join("")}</div>`;
    const trend = (v, d, unit, up, down) => (v == null ? "–" : `<span class="w-tr" style="color:${Math.abs(v) < Math.pow(10, -d) ? "var(--muted)" : v > 0 ? up || "var(--muted)" : down || "var(--muted)"}">${Math.abs(v) < Math.pow(10, -d) ? "→" : v > 0 ? "↗" : "↘"} ${sg(v, d)}${unit}</span>`);

    function header() {
      const seg = ["Übersicht", "Messwerte", "Sonne"].map((n, i) => `<span class="${i + 1 === S.page ? "w-on" : ""}" ${o.tv ? `data-f data-row="wxseg" data-key="wx:p${i + 1}"` : ""} data-p="${i + 1}">${n}</span>`).join("");
      const hint = o.tv ? `<kbd>‹</kbd><kbd>›</kbd> Seite wechseln` : `wischen oder tippen<span class="w-dots">${[1, 2, 3].map((i) => `<i class="${i === S.page ? "w-on" : ""}"></i>`).join("")}</span>`;
      return `<div class="w-hdr">${o.back ? `<div class="w-bk" data-f data-row="wxseg" data-key="head:back">${ICONS.back}</div>` : ""}<h1>${esc(cfg.title || "Wetter")}</h1><div class="w-seg">${seg}</div><div class="w-hint">${hint}</div></div>`;
    }

    function hero(V) {
      const cond = V.wx ? V.wx.state : null;
      const fresh = V.measured && Date.now() - V.measured < 30 * 60000;
      return `<div class="w-tile w-hero">
        <div class="w-top"><span class="w-cap">${ICONS.thermo}Jetzt · ${esc(cfg.name || "Garten")}</span>${V.station ? `<span class="w-live ${fresh ? "" : "w-old"}"><i></i><span data-live="meas">gemessen ${V.measured ? hm(V.measured) : "–"}</span></span>` : ""}</div>
        <div class="w-main">${icon(cond, "w-sky")}<div class="w-col"><div class="w-big"><b data-live="t" style="font-weight:inherit">${f(V.t, 1)}</b><span>°C</span></div>
          <div class="w-side"><div class="w-cond">${esc(TEXT[cond] || cond || "–")}</div><div class="w-sub">gefühlt <b data-live="feels">${f(V.feels, 1)}°</b></div><div class="w-sub">24 h <b>${f(V.tMax, 1)}°</b> / <b>${f(V.tMin, 1)}°</b></div></div></div></div>
        <div class="w-strip"><div><span>Letzte Stunde</span><b>${V.trend == null ? "–" : `${Math.abs(V.trend) < 0.05 ? "→" : V.trend > 0 ? "↗" : "↘"} ${sg(V.trend, 1)}°`}</b></div>
          <div><span>Regen jetzt</span><b>${V.raining ? "ja" : "nein"}</b></div>
          <div><span>Nächster Regen</span><b>${V.next ? when(V.next.t, V.now) : "nicht in Sicht"}</b></div></div></div>`;
    }

    function days(V) {
      const list = (V.D.daily || []).slice(0, 7);
      if (!list.length) return `<div class="w-tile w-days"><span class="w-cap">7 Tage</span><div class="w-msg">Wird geladen …</div></div>`;
      const all = list.flatMap((d) => [num(d.temperature), num(d.templow)]).filter((v) => v != null);
      const lo = Math.min(...all), hi = Math.max(...all), sp = Math.max(1, hi - lo);
      const u = V.wa.wind_speed_unit || "km/h";
      return `<div class="w-tile w-days"><span class="w-cap">${list.length} Tage</span><div class="w-dgrid" style="grid-template-columns:repeat(${list.length},1fr)">${list
        .map((d, i) => {
          const dt = new Date(d.datetime), a = num(d.temperature), b = num(d.templow), r = num(d.precipitation);
          // Warnung an diesem Tag: Dreieck in der Farbe der höchsten Stufe
          // Tag mit Warnung: Rahmen in der Warnfarbe, Symbol nach der Warnung
          const d0 = midnight(dt.getTime()), dw = V.warn.filter((w) => w.von < d0 + DAY && w.bis > d0).sort((x, y) => WRANK[y.stufe] - WRANK[x.stufe]), wd = dw[0];
          const wt = wd ? `<span class="w-wd">${WARN_SVG}</span>` : "";
          const cond = dw.reduce((c, w) => (c === d.condition ? wCond(c, w.typ) : c), d.condition);
          return `<div class="w-dy ${i ? "" : "w-on"} ${wd ? "w-wday" : ""}" ${wd ? `style="${wVars(wd.stufe, 0.08)}"` : ""}><div><div class="w-n">${i ? dt.toLocaleDateString("de-AT", { weekday: "short" }).replace(".", "") : "Heute"}${wt}</div><div class="w-dt">${dt.getDate()}.${dt.getMonth() + 1}.</div></div>${icon(cond, "")}
            <div class="w-t">${f(a)}°<span>${f(b)}°</span></div><div class="w-bar"><i style="left:${(((b ?? lo) - lo) / sp) * 100}%;right:${100 - (((a ?? hi) - lo) / sp) * 100}%"></i></div>
            <div class="w-r ${r > 0 ? "w-w" : ""}">${r > 0 ? `${f(r, 1)} l/m²` : "kein Regen"}</div><div class="w-r">${num(d.wind_speed) != null ? `${f(num(d.wind_speed))} ${esc(u)}${d.wind_bearing != null ? " " + DIRS[dirIdx(num(d.wind_bearing))] : ""}` : ""}</div></div>`;
        })
        .join("")}</div></div>`;
    }

    function chart(V, box) {
      const tabs = [["temp", "thermo", "Temperatur · Regen · Feuchte"], ["wind", "wind", "Wind"]].map(([k, ic, n]) => `<span class="w-tab ${k === S.tab ? "w-on" : ""}" ${o.tv ? `data-f data-row="wxtab" data-key="wx:t:${k}"` : ""} data-tab="${k}">${ICONS[ic]}${n}</span>`).join("");
      const rng = [[2, "2 Tage"], [7, "7 Tage"], [30, "30 Tage"]].map(([k, n]) => `<span class="w-tab ${k === S.range ? "w-on" : ""}" ${o.tv ? `data-f data-row="wxtab" data-key="wx:r:${k}"` : ""} data-range="${k}">${n}</span>`).join("");
      const leg = S.tab === "temp"
        ? `<span><i style="background:${C.temp}"></i>Temperatur</span>${cfg.temperature_wp ? `<span style="opacity:.5"><i style="background:${C.wp};height:2px"></i>Wärmepumpe</span>` : ""}<span><i style="background:${C.rain};width:8px;height:12px;border-radius:2px"></i>Regen</span><span><i style="background:${C.hum}"></i>Feuchte</span>`
        : `<span><i style="background:${C.wind}"></i>Wind</span><span><i style="background:${C.wind};opacity:.35;height:9px"></i>Böen</span>`;
      box.innerHTML = `<div class="w-chd"><div class="w-tabs">${tabs}</div><div class="w-leg">${leg}<span class="w-sep"></span><span><i style="background:rgba(242,244,247,.7)"></i>gemessen</span><span><i class="w-d" style="color:rgba(242,244,247,.7)"></i>Prognose</span></div><div class="w-tabs">${rng}</div></div><div class="cbody"></div>`;
      const body = box.querySelector(".cbody");
      const W = body.clientWidth, Hh = box.clientHeight - body.offsetTop - 8;
      if (!S.data) return (body.innerHTML = `<div class="w-msg">Verlauf wird geladen …</div>`);
      const now = V.now, D = V.D;
      // 2 Tage: heute 00:00 bis morgen 24:00
      const t0 = S.range === 2 ? midnight(now) : now - D.back;
      const fcEnd = V.fc.length ? V.fc[V.fc.length - 1].t : now;
      const t1 = S.range === 2 ? midnight(now + 2 * DAY + H) : Math.max(now + 6 * H, Math.min(now + 48 * H, fcEnd));
      const meas = (id, k = 1) => (D.hs[id] || []).filter((p) => p.mean != null && p.t >= t0 - H).map((p) => ({ t: p.t + H / 2, v: p.mean * k }));
      const withNow = (pts, v) => (v == null ? pts : pts.concat([{ t: now, v }]));
      // Prognose ab "jetzt": weicht sie vom Messwert ab (Wetterdienst rechnet
      // für ein grobes Gebiet, im Tal ist es nachts oft kälter), wird sie über
      // die ersten 6 Stunden an die Messung angeglichen - kein Sprung
      const fcs = (key, start) => {
        const p = V.fc.filter((h) => h[key] != null && h.t > now && h.t <= t1 + H).map((h) => ({ t: h.t, v: h[key] }));
        if (!p.length || start == null) return p;
        const off = start - p[0].v;
        return [{ t: now, v: start }].concat(p.map((q) => ({ t: q.t, v: q.v + off * Math.max(0, 1 - (q.t - now) / (6 * H)) })));
      };
      const labelEvery = S.range === 2;
      const lab = (pts) => pts.map((p) => ({ ...p, lab: labelEvery && new Date(p.t).getMinutes() === 0 && new Date(p.t).getHours() % 6 === 0 && Math.abs(p.t - now) > 2 * H }));
      const lab2 = (pts) => pts.map((p) => { const d = new Date(p.t - H / 2); return { ...p, lab: labelEvery && d.getHours() % 6 === 0 && Math.abs(p.t - now) > 2 * H }; });
      const avail = Math.max(120, Hh - 40 - 24);
      let rows;
      const humH = Math.max(76, Math.round(avail * 0.22)); // Feuchte-Spur
      if (S.tab === "temp") {
        const tm = withNow(lab2(meas(cfg.temperature)), V.t);
        const rainStep = S.range === 2 ? H : DAY;
        // Schnee, wenn es in der Stunde (bzw. am Tag) höchstens 1 °C hatte
        const tAt = (t, step) => { const q = (D.hs[cfg.temperature] || []).filter((p) => p.mean != null && p.t >= t && p.t < t + step); return q.length ? q.reduce((a, p) => a + p.mean, 0) / q.length : null; };
        const rainM = D.rainH.filter((p) => p.t >= t0 - rainStep).map((p) => { const tm = tAt(p.t, rainStep); return { t: p.t + rainStep / 2, v: p.change, snow: tm != null && tm <= 1 }; });
        const rainF = S.range === 2 ? V.fc.filter((h) => h.t > now && h.t <= t1).map((h) => ({ t: h.t + H / 2, v: h.rain, snow: /snow/.test(h.cond || "") || (h.temp != null && h.temp <= 1) })) : [];
        const rMax = Math.max(2, ...rainM.map((p) => p.v || 0), ...rainF.map((p) => p.v || 0));
        rows = [
          { label: "TEMPERATUR °C · REGEN l/m²", h: avail - humH - 8, gap: 8, padTop: 36, padBot: Math.round((avail - humH) * 0.24), unitShort: "°", nowV: V.t != null ? `jetzt ${f(V.t, 1)}°` : null, nowY: V.t, nowC: C.temp,
            series: [
              { pts: meas(cfg.temperature_wp), color: C.wp, w: 0.9, op: 0.25 },
              { pts: tm, color: C.temp, labels: true },
              { pts: lab(fcs("temp", V.t)), color: C.temp, dash: true, labels: true },
              { pts: rainM, color: C.rain, bars: true, own: rMax, step: rainStep, vals: true },
              { pts: rainF, color: C.rain, bars: true, own: rMax, step: H, op: 0.3, outline: true, vals: true },
            ] },
          { label: "LUFTFEUCHTE %", h: humH, gap: 0, padTop: 22, minSpan: 10, nowV: V.hum != null ? `${f(V.hum)} %` : null, nowY: V.hum, nowC: C.hum,
            series: [{ pts: withNow(meas(cfg.humidity), V.hum), color: C.hum }, { pts: fcs("hum", V.hum), color: C.hum, dash: true, op: 0.7 }] },
        ];
      } else {
        const ku = (id) => ((st(id) || { attributes: {} }).attributes.unit_of_measurement === "m/s" ? 3.6 : 1);
        const wm = withNow(meas(cfg.wind, ku(cfg.wind)), V.wind), gm = withNow((D.hs[cfg.gust] || []).filter((p) => p.t >= t0 - H).map((p) => ({ t: p.t + H / 2, v: (p.max ?? p.mean) * ku(cfg.gust) })), V.gust);
        const fu = (V.wa.wind_speed_unit || "km/h") === "m/s" ? 3.6 : 1;
        const wf = fcs("wind", V.wind).map((p) => ({ ...p, v: p.t === now ? p.v : p.v * fu })), gf = fcs("gust", V.gust).map((p) => ({ ...p, v: p.t === now ? p.v : p.v * fu }));
        const arrows = S.range === 2 ? V.fc.filter((h) => h.deg != null && h.t > now && new Date(h.t).getHours() % 3 === 0).map((h) => ({ t: h.t, d: h.deg })) : [];
        if (V.deg != null) arrows.unshift({ t: now - H, d: V.deg });
        rows = [{ label: "WIND & BÖEN km/h", h: avail, gap: 0, lo: 0, padTop: 36, scale: true, arrows, nowV: V.wind != null ? `${f(V.wind, 1)} · Böen ${f(V.gust, 1)}` : null, nowY: V.wind, nowC: C.wind,
          series: [{ pts: wm, color: C.wind, band: gm }, { pts: wf, color: C.wind, band: gf.length === wf.length ? gf : [], dash: true, op: 0.7, bandOp: 0.05 }] }];
      }
      body.innerHTML = strips(W, rows, { t0, t1, now });
      // Schnee in der Legende nur, wenn welcher im Zeitraum ist
      if (rows.some((r) => r.series.some((sr) => sr.own && sr.pts.some((p) => p.snow && p.v > 0)))) {
        const rl = [...box.querySelectorAll(".w-leg span")].find((e) => e.textContent === "Regen");
        if (rl) rl.insertAdjacentHTML("afterend", `<span><i style="background:${SNOW};width:8px;height:12px;border-radius:2px"></i>Schnee</span>`);
      }
    }

    // Wind: Beaufort, Richtung und Drehwinkel des Kompasses (kurzer Weg)
    function windInfo(V) {
      const bi = V.wind == null ? null : BFT.findIndex((b) => V.wind < b[0]);
      const calm = V.wind != null && V.wind < 1; // bei Windstille ist die Richtung bedeutungslos
      const dl = V.deg == null || calm ? null : dirIdx(V.deg);
      if (dl != null) S.rot += ((((V.deg - S.rot) % 360) + 540) % 360) - 180;
      return {
        bft: bi == null ? "–" : `${BFT[bi][1]} · Beaufort ${bi}`,
        show: dl != null,
        c: dl == null ? "–" : DIRS[dl],
        dirl: calm ? "keine" : dl == null ? "–" : DIRL[dl],
        dirs: calm ? "windstill" : dl == null ? "" : `${f(V.deg)}° · weht nach ${DIRS[(dl + 4) % 8]}`,
      };
    }

    function cells(V) {
      const hl = V.hum == null ? "–" : V.hum < 40 ? "trocken" : V.hum <= 60 ? "angenehm" : "feucht";
      const pl = V.pres == null ? "–" : (V.pres < 1000 ? "Tief" : V.pres > 1020 ? "Hoch" : "normal") + (V.p3 == null ? "" : V.p3 <= -3 ? " · Umschwung" : V.p3 < -1 ? " · fallend" : V.p3 > 1 ? " · steigend" : " · beständig");
      const ul = V.uv == null ? "–" : V.uv < 0.5 ? "keine Belastung" : V.uv < 3 ? "niedrig" : V.uv < 6 ? "mäßig" : V.uv < 8 ? "hoch" : V.uv < 11 ? "sehr hoch" : "extrem";
      const maxR = Math.max(4, ...V.days.map((d) => d.v || 0));
      const glasses = `<div class="w-wk">${V.days.map((d, i) => `<div class="${i === 6 ? "w-now" : ""}"><b ${d.snow && d.v > 0.05 ? `style="color:${SNOW}"` : ""}>${d.v > 0.05 ? f(d.v, 1) : "–"}</b>${glass(d.v || 0, maxR, i === 6, i, d.snow)}<span>${i === 6 ? "Heute" : new Date(d.t).toLocaleDateString("de-AT", { weekday: "short" }).replace(".", "")}</span></div>`).join("")}</div>`;
      const sum7 = V.days.reduce((s, d) => s + (d.v || 0), 0);
      const rainLbl = V.raining ? `${V.t != null && V.t <= 1 ? "schneit" : "regnet"} gerade · heute ${f(V.rainToday, 1)} l/m²` : V.lastRain ? `letzter Regen ${V.lastRainExact ? when(V.lastRain, V.now).replace(" Uhr", ":00") : Math.round((midnight(V.now) - midnight(V.lastRain)) / DAY) === 0 ? "heute" : new Date(V.lastRain).toLocaleDateString("de-AT", { weekday: "long" })} · l/m² pro Tag` : "kein Regen in den letzten 7 Tagen";
      const W = windInfo(V);
      const cl = [
        ["wind", "Wind", `<b data-live="wind" style="font-weight:inherit">${f(V.wind, 1)}</b>`, "km/h", `<span data-live="bft">${W.bft}</span>`,
          `<div class="w-two w-wd">${compass(S.rot, W.show, W.c)}<div class="w-tx"><div><em>Richtung</em><b data-live="dirl">${W.dirl}</b><em data-live="dirs">${W.dirs}</em></div><div><em>Böen</em><b data-live="gust">${f(V.gust, 1)} km/h</b></div></div></div>`,
          [["Spitze heute", V.peak ? `${f(V.peak.v, 1)} km/h · ${V.peak.t >= V.now - 60000 ? "jetzt" : new Date(V.peak.t).getHours() + " Uhr"}` : "–"], ["Mittel 24 h", V.wMean != null ? `${f(V.wMean, 1)} km/h` : "–"]]],
        ["rain", "Niederschlag", V.raining ? (V.t != null && V.t <= 1 ? "Schnee" : "Regen") : "Trocken", "", rainLbl, glasses, [["heute", `${f(V.rainToday, 1)} l/m²`], ["7 Tage", `${f(sum7, 1)} l/m²`]]],
        ["drop", "Luftfeuchte", `<b data-live="hum" style="font-weight:inherit">${f(V.hum)}</b>`, "%", hl, arc(0, 100, V.hum, [{ a: 40, b: 60, c: "rgba(143,182,224,.45)" }], "0 %", "100 %"), [["Taupunkt", `${f(V.dew, 1)}°`], ["24 h", trend(V.hum24, 0, " %")]]],
        ["gauge", "Luftdruck", f(V.pres), "hPa", pl, arc(980, 1050, V.pres, [{ a: 980, b: 1000, c: "rgba(143,182,224,.4)" }, { a: 1025, b: 1050, c: "rgba(233,194,122,.4)" }], "Tief", "Hoch"), [["3 h", trend(V.p3, 1, " hPa", C.up, C.down)], ["24 h", trend(V.p24, 1, " hPa", C.up, C.down)]]],
        ["sun", "UV-Index", f(V.uv), "", ul, uvBar(V.uv), [["max. heute", V.uvPeak ? `${f(V.uvPeak.v)} · ${V.uvPeak.t >= V.now - 60000 ? "jetzt" : new Date(V.uvPeak.t).getHours() + " Uhr"}` : "–"], ["Helligkeit", V.lux != null ? `${f(V.lux)} lx` : "–"]]],
        ["thermo", "Temperatur", `<b data-live="t" style="font-weight:inherit">${f(V.t, 1)}</b>`, "°C", `gefühlt <span data-live="feels">${f(V.feels, 1)}°</span> · ${esc(cfg.name || "Garten")}`,
          `<div class="w-two">${thermo(V.t, V.tMin, V.tMax, S.first)}<div class="w-tx"><div><em>max 24 h</em><b style="color:${tcol(V.tMax)}">${f(V.tMax, 1)}°</b></div><div><em>min 24 h</em><b style="color:${tcol(V.tMin)}">${f(V.tMin, 1)}°</b></div></div></div>`,
          [["letzte Stunde", trend(V.trend, 1, "°")], ["Außenfühler Wärmepumpe", V.wp != null ? `${f(V.wp, 1)}°` : "–"]]],
      ];
      return cl.map((c) => `<div class="w-tile w-c2"><span class="w-cap">${ICONS[c[0]]}${c[1]}</span><div class="w-hd"><span class="w-val ${/\d/.test(c[2]) || c[0] === "wind" ? "" : "w-txt"}">${c[2]}</span><span class="w-u">${c[3]}</span></div><div class="w-lb">${c[4]}</div><div class="w-viz">${c[5]}</div>${kv(c[6])}</div>`).join("");
    }

    // ----- Seite "Sonne" -----
    function sunGeo() {
      const s = st(cfg.sun), a = (s && s.attributes) || {};
      const hz = Array.isArray(a.berge) ? a.berge.map(Number) : null;
      const pv = a.pv_neigung != null ? { tilt: Number(a.pv_neigung), pr: Number(a.pv_wirkungsgrad || 0.8), kwp: { pv_ost: Number(a.pv_ost_kwp || 0), pv_west: Number(a.pv_west_kwp || 0) } } : null;
      return hz && hz.length === 49 && a.breite != null ? { lat: Number(a.breite), lon: Number(a.laenge), hz, pv } : null;
    }
    // mögliche Sonnenstunden je Tag im Jahr (einmal je Jahr gerechnet)
    function sunYear(geo, year) {
      if (S.sunYear && S.sunYear.year === year) return S.sunYear.days;
      const days = [];
      for (let d = new Date(year, 0, 1); d.getFullYear() === year; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
        const r = sunDay(d, geo, 6);
        const h = {};
        Object.keys(r.spans).forEach((k) => (h[k] = mins(r.spans[k]) / 60));
        days.push({ t: d.getTime(), h, e: r.kwh });
      }
      S.sunYear = { year, days };
      return days;
    }
    function tabs(items, attr, cur) {
      return `<div class="w-tabs">${items.map(([v, n]) => `<span class="w-tab ${String(v) === String(cur) ? "w-on" : ""}" ${o.tv ? `data-f data-row="wx${attr}" data-key="wx:${attr}:${v}"` : ""} data-${attr}="${v}">${n}</span>`).join("")}</div>`;
    }
    function sunPage(A, B) {
      const geo = sunGeo();
      if (!geo) {
        A.innerHTML = `<span class="w-cap">☀ Sonne am Haus</span><div class="w-msg">Sensor „Sonne am Haus“ fehlt – Abschnitt „Sonne am Haus“ in die configuration.yaml übernehmen und Home Assistant neu starten.</div>`;
        B.innerHTML = "";
        return;
      }
      const now = new Date(), nowM = now.getHours() * 60 + now.getMinutes();
      const DAYS = [[0, "Heute", now], [1, "Morgen", new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)], [2, "21. Juni", new Date(now.getFullYear(), 5, 21)], [3, "21. Dez.", new Date(now.getFullYear(), 11, 21)]];
      const [, dayName, date] = DAYS[S.sunDay] || DAYS[0];
      const r = sunDay(date, geo, 2, true), sp = r.spans, isToday = S.sunDay === 0;
      const nowOn = isToday ? FAC.filter(([k]) => k !== "haus" && sp[k].some((x) => x[0] <= nowM && x[1] > nowM)).map((f) => f[1]) : [];
      const measured = val(cfg.sunshine_today);
      A.innerHTML = `<div class="w-shd"><span class="w-cap">☀ Sonne am Haus · ${dayName === "Heute" ? "heute" : dayName}</span>${tabs(DAYS.map((d) => [d[0], d[1]]), "sday", S.sunDay)}</div>
        <div class="w-ssum"><b>${spanTxt(sp.haus)}</b><span>${durTxt(mins(sp.haus))} Sonne am Haus · ohne Berge ${spanTxt(sp.flat)} (${durTxt(mins(sp.flat))})</span>
        ${isToday ? `<span class="w-snow"><i></i>${nowOn.length ? `jetzt besonnt: ${nowOn.join(", ")}` : "jetzt keine Sonne am Haus"}</span>${measured != null ? `<span>gemessen heute <b style="font-size:15px;font-weight:500;color:#f2f4f7">${durTxt(measured * 60)}</b></span>` : ""}` : ""}</div>
        <div class="w-sbody"><div class="w-pano"></div><div class="w-stl"></div></div>`;
      // Panorama: Berge, Sonnenbahn (gelb = am Haus, grau = hinter dem Berg), 21.6./21.12. strichliert
      {
        const box = A.querySelector(".w-pano"), W = box.clientWidth, Hp = box.clientHeight, az0 = 45, az1 = 315;
        const x = (a) => ((a - az0) / (az1 - az0)) * W, y = (e) => Hp - 22 - (e / 70) * (Hp - 34);
        let g = "";
        for (let e = 0; e <= 70; e += 10) g += `<line x1="0" x2="${W}" y1="${y(e).toFixed(1)}" y2="${y(e).toFixed(1)}" stroke="rgba(255,255,255,${e ? 0.05 : 0.18})"/>`;
        [[45, "NO"], [90, "O"], [135, "SO"], [180, "S"], [225, "SW"], [270, "W"], [315, "NW"]].forEach(([a, n]) => (g += `<text x="${x(a)}" y="${Hp - 6}" text-anchor="${a === az0 ? "start" : a === az1 ? "end" : "middle"}" font-size="11" fill="rgba(242,244,247,.55)">${n}</text>`));
        const hz = geo.hz.map((h, i) => [i * 7.5, h]).filter((p) => p[0] >= az0 - 8 && p[0] <= az1 + 8);
        g += `<path d="M${x(hz[0][0])} ${y(0)} ${hz.map((p) => `L${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(" ")} L${x(hz[hz.length - 1][0])} ${y(0)} Z" fill="rgba(124,140,160,.28)" stroke="rgba(170,186,204,.6)" stroke-width="1.3"/>`;
        const pd = (pts, fn) => { let d = "", on = false; pts.forEach((p) => { if (p[1] < az0 || p[1] > az1 || p[2] < 0 || !fn(p)) return (on = false); d += `${on ? "L" : "M"}${x(p[1]).toFixed(1)} ${y(p[2]).toFixed(1)} `; on = true; }); return d; };
        if (S.sunDay !== 2) g += `<path d="${pd(sunDay(DAYS[2][2], geo, 6, true).path, () => true)}" stroke="${SUN}" stroke-opacity=".35" stroke-width="1.4" stroke-dasharray="5 5"/>`;
        if (S.sunDay !== 3) g += `<path d="${pd(sunDay(DAYS[3][2], geo, 6, true).path, () => true)}" stroke="#8FB6E0" stroke-opacity=".45" stroke-width="1.4" stroke-dasharray="5 5"/>`;
        g += `<path d="${pd(r.path, (p) => !p[3])}" stroke="rgba(242,244,247,.35)" stroke-width="2.4"/><path d="${pd(r.path, (p) => p[3])}" stroke="${SUN}" stroke-width="3"/>`;
        r.path.filter((p) => p[0] % 120 === 0 && p[2] > 2 && p[1] > az0 && p[1] < az1).forEach((p) => (g += `<text x="${x(p[1]).toFixed(1)}" y="${(y(p[2]) - 8).toFixed(1)}" text-anchor="middle" font-size="10" fill="rgba(242,244,247,.5)">${p[0] / 60} h</text>`));
        if (isToday) {
          const q = r.path.reduce((b, p) => (Math.abs(p[0] - nowM) < Math.abs(b[0] - nowM) ? p : b), r.path[0] || [0, 0, -9]);
          if (q[2] > 0 && q[1] > az0 && q[1] < az1) g += `<circle cx="${x(q[1]).toFixed(1)}" cy="${y(q[2]).toFixed(1)}" r="12" fill="${SUN}" fill-opacity=".18"/><circle cx="${x(q[1]).toFixed(1)}" cy="${y(q[2]).toFixed(1)}" r="6.5" fill="${q[3] ? SUN : "rgba(242,244,247,.6)"}"/>`;
        }
        box.innerHTML = `<svg class="w-sl" width="${W}" height="${Hp}">${g}</svg>`;
      }
      // Zeitleiste je Fassade und PV-Dachfläche (dort zusätzlich die gemessene Leistung heute)
      {
        const box = A.querySelector(".w-stl"), TW = box.clientWidth - 76, Hh = box.clientHeight;
        const rows = FAC.filter((q) => q[0] !== "haus").concat(geo.pv ? PVF : []), rh = (Hh - 22) / rows.length;
        const t0 = 4 * 60, t1 = 22 * 60, tx = (m) => 66 + ((m - t0) / (t1 - t0)) * (TW - 66);
        let h = "";
        for (let m = t0; m <= t1; m += 60) h += `<line x1="${tx(m)}" x2="${tx(m)}" y1="0" y2="${rows.length * rh}" stroke="rgba(255,255,255,${m % 180 ? 0.03 : 0.08})"/>`;
        for (let m = 6 * 60; m <= t1; m += 180) h += `<text x="${tx(m)}" y="${rows.length * rh + 15}" text-anchor="middle" font-size="11" fill="rgba(242,244,247,.5)">${hhmm(m)}</text>`;
        const pvPow = (S.data && S.data.pvPow) || {};
        rows.forEach(([k, n], i) => {
          const yy = i * rh + rh / 2, isPV = k.startsWith("pv_"), bh = Math.min(22, rh - 10);
          if (isPV && i === rows.length - 2) h += `<line x1="0" x2="${TW + 70}" y1="${(i * rh).toFixed(1)}" y2="${(i * rh).toFixed(1)}" stroke="rgba(255,255,255,.08)"/>`;
          h += `<text x="0" y="${yy + 5}" font-size="14" font-weight="500" fill="${isPV ? "#93C79A" : "#f2f4f7"}">${n}</text><rect x="66" y="${yy - bh / 2}" width="${TW - 66}" height="${bh}" rx="5" fill="rgba(255,255,255,.035)"/>`;
          sp[k].forEach(([a, b]) => {
            h += `<rect x="${tx(a).toFixed(1)}" y="${yy - bh / 2}" width="${Math.max(3, tx(b) - tx(a)).toFixed(1)}" height="${bh}" rx="5" fill="${SUN}" fill-opacity="${isPV ? 0.35 : 0.8}"/>`;
            if (!isPV && tx(b) - tx(a) > 76) h += `<text x="${((tx(a) + tx(b)) / 2).toFixed(1)}" y="${yy + 4}" text-anchor="middle" font-size="11" font-weight="600" fill="#14181e">${hhmm(a)}–${hhmm(b)}</text>`;
          });
          if (isPV) {
            // erwartete Leistung bei klarem Himmel (strichliert) und gemessen heute (grün)
            const exp = r.pw.map((q) => ({ m: q[0], v: q[k === "pv_ost" ? 1 : 2] }));
            const ms = isToday ? (pvPow[k] || []).filter((q) => q.mean != null).map((q) => { const d = new Date(q.t + 150000); return { m: d.getHours() * 60 + d.getMinutes(), v: q.mean / 1000 }; }) : [];
            const vmax = Math.max(0.1, ...exp.map((q) => q.v), ...ms.map((q) => q.v));
            const py = (v) => yy + bh / 2 - (v / vmax) * (bh - 2);
            const path = (pts) => pts.filter((q) => q.m >= t0 && q.m <= t1).map((q, j) => `${j ? "L" : "M"}${tx(q.m).toFixed(1)} ${py(q.v).toFixed(1)}`).join("");
            h += `<path d="${path(exp)}" stroke="${SUN}" stroke-opacity=".7" stroke-width="1.2" stroke-dasharray="3 3"/>`;
            if (ms.length) h += `<path d="${path(ms)}" stroke="#93C79A" stroke-width="1.8"/>`;
            const done = isToday && ms.length ? ms.reduce((a, q) => a + q.v * (5 / 60), 0) : null;
            h += `<text x="${TW + 10}" y="${yy + 5}" font-size="13" fill="#f2f4f7">${done != null ? `${f(done, 1)} / ` : ""}${f(r.kwh[k], 1)} kWh</text>`;
            return;
          }
          const tot = mins(sp[k]);
          h += `<text x="${TW + 10}" y="${yy + 5}" font-size="13" fill="${tot ? "#f2f4f7" : "rgba(242,244,247,.35)"}">${tot ? durTxt(tot) : "–"}</text>`;
        });
        if (isToday) h += `<line x1="${tx(nowM)}" x2="${tx(nowM)}" y1="0" y2="${rows.length * rh}" stroke="rgba(242,244,247,.6)" stroke-dasharray="4 4"/>`;
        box.innerHTML = `<svg class="w-sl" width="${TW + 76}" height="${Hh}" style="overflow:visible">${h}</svg>`;
      }
      // Jahr bzw. Monat: Sonnenstunden je Fassade oder PV-Ertrag
      const year = now.getFullYear(), Y = sunYear(geo, year), k = S.sunFac, isPV = k === "pv";
      const mess = {}, pvM = {}, side = { pv_ost: {}, pv_west: {} };
      ((S.data && S.data.sunshine) || []).forEach((p) => (mess[midnight(p.t + H)] = p.v));
      ((S.data && S.data.pvDay) || []).forEach((p) => p.v != null && (pvM[midnight(p.t + H)] = p.v));
      Object.keys(side).forEach((kk) => (((S.data && S.data.pvSide) || {})[kk] || []).forEach((p) => p.change != null && (side[kk][midnight(p.t + H)] = Math.max(0, p.change))));
      // Kennzahlen je Tag: möglich, ohne Berge, gemessen
      const posOf = (d) => (isPV ? d.e.pv_ost + d.e.pv_west : d.h[k]);
      const flatOf = isPV ? null : (d) => d.h.flat;
      const measOf = (d) => (isPV ? pvM[d.t] : k === "haus" ? mess[d.t] : undefined);
      const U = isPV ? "kWh" : "h", fmtV = (v) => (isPV ? `${f(v, v < 10 ? 1 : 0)} kWh` : durTxt(v * 60));
      const facTabs = tabs(FAC.filter((q) => q[0] !== "nord").map((q) => [q[0], q[1]]).concat(geo.pv ? [["pv", "PV"]] : []), "sfac", k);
      const MN = ["Jänner", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
      const m = S.sunMonth;
      const monTabs = tabs(m ? [[0, "Jahr"], [m === 1 ? 12 : m - 1, "‹"], [m, MN[m - 1]], [m === 12 ? 1 : m + 1, "›"]] : [[0, "Jahr"], [now.getMonth() + 1, "Monat ›"]], "smon", m);
      const legend = `<div class="w-leg"><span><i style="background:${SUN}"></i>${isPV ? "möglich bei klarem Himmel" : "möglich (Berge, ohne Wolken)"}</span>${m || isPV ? "" : `<span><i class="w-d" style="color:rgba(242,244,247,.45)"></i>ohne Berge</span>`}<span><i style="background:${isPV ? "#93C79A" : SUN};opacity:${isPV ? 0.7 : 0.5};height:10px;width:7px"></i>${isPV ? "erzeugt" : "gemessen"}</span></div>`;
      const title = isPV ? "PV-Ertrag" : `Sonnenstunden ${k === "haus" ? "am Haus" : `Fassade ${FAC.find((q) => q[0] === k)[1]}`}`;
      const today = midnight(now.getTime()), MC = isPV ? "#93C79A" : SUN;
      const sumBy = (arr, fn) => arr.reduce((a, d) => a + (fn(d) || 0), 0);
      if (!m) {
        const withM = Y.filter((d) => measOf(d) != null && d.t <= today);
        const pos = sumBy(Y, posOf), meas = sumBy(withM, measOf), posM = sumBy(withM, posOf);
        B.innerHTML = `<div class="w-shd"><span class="w-cap">☀ ${title} · ${year}</span>${legend}<div style="display:flex;gap:14px">${facTabs}${monTabs}</div></div>
          <div class="w-ys"><span>möglich<b>${f(pos)} ${U}</b></span>${withM.length ? `<span>${isPV ? "erzeugt" : "gemessen"}<b>${f(meas)} ${U}</b></span><span>${isPV ? "erreicht" : "Anteil"}<b>${posM ? f((meas / posM) * 100) : "–"} %</b></span>` : ""}${isPV ? "" : `<span>durch Berge verloren<b>${f(sumBy(Y, (d) => d.h.flat - d.h.haus))} h</b></span>`}<span>heute möglich<b>${fmtV(posOf(Y.find((d) => d.t === today) || Y[0]))}</b></span></div><div class="w-ybody"></div>`;
        const box = B.querySelector(".w-ybody"), W = box.clientWidth, Hc = box.clientHeight, n = Y.length, x = (i) => ((i + 0.5) / n) * W, top = 12, bot = 36;
        const vtop = Math.max(...Y.map((d) => Math.max(flatOf ? flatOf(d) : 0, posOf(d), measOf(d) || 0)));
        const st = isPV ? (vtop > 16 ? 5 : 2) : 4, vmax = Math.max(st, Math.ceil(vtop / st) * st), yv = (v) => top + (Hc - top - bot) * (1 - v / vmax);
        let g = "";
        for (let v = 0; v <= vmax; v += st) g += `<line x1="0" x2="${W}" y1="${yv(v)}" y2="${yv(v)}" stroke="rgba(255,255,255,${v ? 0.05 : 0.18})"/>${v ? `<text x="${W - 4}" y="${yv(v) - 4}" text-anchor="end" font-size="10" fill="rgba(242,244,247,.32)">${v} ${U}</text>` : ""}`;
        Y.forEach((d, i) => {
          const dd = new Date(d.t);
          if (dd.getDate() === 1) {
            const ms = Y.filter((q) => new Date(q.t).getMonth() === dd.getMonth()), xm = x(i) + (ms.length / 2) * (W / n) - W / n / 2;
            const mm = sumBy(ms.filter((q) => measOf(q) != null), measOf);
            g += `<line x1="${(x(i) - W / n / 2).toFixed(1)}" x2="${(x(i) - W / n / 2).toFixed(1)}" y1="${top}" y2="${Hc - bot}" stroke="rgba(255,255,255,.06)"/>`;
            g += `<g ${o.tv ? "" : `data-smon="${dd.getMonth() + 1}" style="cursor:pointer"`}><rect x="${(x(i) - W / n / 2).toFixed(1)}" y="${Hc - bot}" width="${((ms.length * W) / n).toFixed(1)}" height="${bot}" fill="transparent"/><text x="${xm.toFixed(1)}" y="${Hc - bot + 15}" text-anchor="middle" font-size="12" fill="rgba(242,244,247,.7)">${MN[dd.getMonth()].slice(0, 3)}</text><text x="${xm.toFixed(1)}" y="${Hc - bot + 30}" text-anchor="middle" font-size="10.5" fill="rgba(242,244,247,.42)">${mm ? `${f(mm)} / ` : ""}${f(sumBy(ms, posOf))} ${U}</text></g>`;
          }
          const mv = measOf(d);
          if (mv != null) g += `<rect x="${(x(i) - (W / n) * 0.4).toFixed(1)}" y="${yv(mv).toFixed(1)}" width="${((W / n) * 0.8).toFixed(2)}" height="${(yv(0) - yv(mv)).toFixed(1)}" fill="${MC}" fill-opacity=".5"/>`;
        });
        const ln = (fn) => Y.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${yv(fn(d)).toFixed(1)}`).join("");
        if (flatOf) g += `<path d="${ln(flatOf)} L${x(n - 1)} ${yv(0)} L${x(0)} ${yv(0)} Z" fill="rgba(242,244,247,.035)"/><path d="${ln(flatOf)}" stroke="rgba(242,244,247,.3)" stroke-width="1.2" stroke-dasharray="5 5"/>`;
        g += `<path d="${ln(posOf)}" stroke="${SUN}" stroke-width="2"/>`;
        const ti = Y.findIndex((d) => d.t === today);
        if (ti >= 0) g += `<line x1="${x(ti)}" x2="${x(ti)}" y1="${top}" y2="${Hc - bot}" stroke="rgba(242,244,247,.6)" stroke-dasharray="4 4"/><circle cx="${x(ti)}" cy="${yv(posOf(Y[ti]))}" r="5" fill="${SUN}" stroke="#14181e" stroke-width="2"/>`;
        const iMax = Y.reduce((b2, d, i) => (posOf(d) > posOf(Y[b2]) ? i : b2), 0);
        g += `<text x="${x(iMax)}" y="${yv(posOf(Y[iMax])) - 8}" text-anchor="middle" font-size="11" fill="rgba(242,244,247,.7)">max ${fmtV(posOf(Y[iMax]))}</text>`;
        box.innerHTML = `<svg class="w-sl" width="${W}" height="${Hc}">${g}</svg>`;
        box.querySelectorAll("[data-smon]").forEach((e) => (e.onclick = () => { S.sunMonth = Number(e.dataset.smon); render(); }));
      } else {
        const R = Y.filter((d) => new Date(d.t).getMonth() === m - 1), withM = R.filter((d) => measOf(d) != null && d.t <= today);
        const pos = sumBy(R, posOf), meas = sumBy(withM, measOf), posM = sumBy(withM, posOf);
        const mid = sunDay(new Date(year, m - 1, 15), geo, 2).spans;
        const side_rows = isPV
          ? PVF.map(([kk, nn]) => `<div class="w-mf"><b style="font-size:14px">${nn}</b><span class="${mid[kk].length ? "" : "w-no"}">${spanTxt(mid[kk])}</span><em>${f(sumBy(R, (d) => side[kk][d.t]))} / ${f(sumBy(R, (d) => d.e[kk]))} kWh</em></div>`).join("")
          : FAC.filter((q) => q[0] !== "haus").map(([kk, nn]) => `<div class="w-mf"><b>${nn}</b><span class="${mid[kk].length ? "" : "w-no"}">${spanTxt(mid[kk])}</span><em>${f(sumBy(R, (d) => d.h[kk]))} h</em></div>`).join("");
        B.innerHTML = `<div class="w-shd"><span class="w-cap">☀ ${title} · ${MN[m - 1]} ${year}</span>${legend}<div style="display:flex;gap:14px">${facTabs}${monTabs}</div></div>
          <div class="w-mbody"><div class="w-mc"></div><div><div style="font-size:13px;color:var(--muted);margin-bottom:8px">typischer Tag (Monatsmitte) · ${isPV ? "Sonne auf den Modulen" : `am Haus <b style="color:#f2f4f7;font-weight:500">${spanTxt(mid.haus)}</b>`}</div>
          ${side_rows}
          <div style="font-size:12px;color:var(--dim);margin-top:8px">${isPV ? "rechts: erzeugt / möglich bei klarem Himmel im ganzen Monat" : "rechts: mögliche Stunden im ganzen Monat (ohne Wolken)"}</div></div></div>`;
        const box = B.querySelector(".w-mc"), W = box.clientWidth, Hc = box.clientHeight, n = R.length, x = (i) => ((i + 0.5) / n) * W, top = 34, bot = 24;
        const vtop = Math.max(...R.map((d) => Math.max(posOf(d), measOf(d) || 0))), st = isPV ? (vtop > 12 ? 4 : 2) : vtop > 9 ? 3 : 2;
        const vmax = Math.max(st * 2, Math.ceil(vtop / st) * st), yv = (v) => top + (Hc - top - bot) * (1 - v / vmax);
        let g = `<text x="0" y="14" font-size="13" fill="rgba(242,244,247,.55)">${withM.length ? `${isPV ? "erzeugt" : "gemessen"} <tspan fill="#f2f4f7" font-size="17" font-weight="500">${f(meas)} ${U}</tspan> von ${f(posM)} ${U} möglich (${posM ? f((meas / posM) * 100) : "–"} %) · ` : ""}möglich im Monat <tspan fill="#f2f4f7" font-size="17" font-weight="500">${f(pos)} ${U}</tspan>${flatOf ? ` · ohne Berge ${f(sumBy(R, flatOf))} h` : ""}</text>`;
        for (let v = 0; v <= vmax; v += st) g += `<line x1="0" x2="${W}" y1="${yv(v)}" y2="${yv(v)}" stroke="rgba(255,255,255,${v ? 0.05 : 0.18})"/>${v ? `<text x="${W - 2}" y="${yv(v) - 4}" text-anchor="end" font-size="10" fill="rgba(242,244,247,.32)">${v} ${U}</text>` : ""}`;
        R.forEach((d, i) => {
          const bw = (W / n) * 0.62, dd = new Date(d.t), mv = measOf(d), pv = posOf(d);
          g += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${yv(pv).toFixed(1)}" width="${bw.toFixed(1)}" height="${(yv(0) - yv(pv)).toFixed(1)}" rx="3" fill="rgba(233,194,122,.13)" stroke="rgba(233,194,122,${d.t === today ? 0.9 : 0.45})" stroke-width="1"/>`;
          if (mv != null) g += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${yv(mv).toFixed(1)}" width="${bw.toFixed(1)}" height="${(yv(0) - yv(mv)).toFixed(1)}" rx="3" fill="${MC}" fill-opacity=".75"/>`;
          if (dd.getDate() % 5 === 0 || dd.getDate() === 1) g += `<text x="${x(i).toFixed(1)}" y="${Hc - 6}" text-anchor="middle" font-size="11" fill="rgba(242,244,247,.5)">${dd.getDate()}.</text>`;
        });
        box.innerHTML = `<svg class="w-sl" width="${W}" height="${Hc}">${g}</svg>`;
      }
    }

    function render() {
      if (!el.isConnected) return;
      const keep = o.tv && document.querySelector(".wx2 .focus");
      let focusKey = keep ? keep.dataset.key : null;
      if (focusKey && /^wx:p\d$/.test(focusKey)) focusKey = `wx:p${S.page}`;
      const V = derive();
      V.warn = warnings();
      if (!V.warn.length) S.warnOpen = false;
      if (S.warnOpen && focusKey && !/^wx:w/.test(focusKey)) focusKey = "wx:wclose";
      if (!S.warnOpen && focusKey && /^wx:w(c|close)/.test(focusKey)) focusKey = "wx:warn";
      el.classList.toggle("w-nohead", o.header === false);
      el.classList.toggle("w-hasw", V.warn.length > 0);
      // Warnungen offen: statt der Seiten die ganzen Texte
      if (S.warnOpen) {
        el.innerHTML = `${o.header === false ? "" : header()}${warnPopup(V.warn)}`;
        wire();
        if (o.onRender) o.onRender(focusKey || "wx:wclose");
        return;
      }
      el.innerHTML = `${o.header === false ? "" : header()}${warnBand(V.warn)}
        <div class="w-pg w-p1 ${S.page === 1 ? "w-on" : ""}">${hero(V)}${days(V)}<div class="w-tile w-hist"></div></div>
        <div class="w-pg w-p2 ${S.page === 2 ? "w-on" : ""}">${cells(V)}</div>
        <div class="w-pg w-p3 ${S.page === 3 ? "w-on" : ""}"><div class="w-tile w-sa"></div><div class="w-tile w-sb"></div></div>`;
      if (S.page === 1) chart(V, el.querySelector(".w-hist"));
      if (S.page === 3) sunPage(el.querySelector(".w-sa"), el.querySelector(".w-sb"));
      if (S.page === 2) S.first = false;
      wire();
      if (o.onRender) o.onRender(focusKey);
    }

    function wire() {
      el.querySelectorAll("[data-p]").forEach((b) => {
        const go = () => setPage(Number(b.dataset.p));
        b.onclick = go;
        b._ok = go;
        b._left = () => (S.page > 1 ? (setPage(S.page - 1), true) : false);
        b._right = () => (S.page < 3 ? (setPage(S.page + 1), true) : false);
      });
      el.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = b._ok = () => { S.tab = b.dataset.tab; render(); }));
      el.querySelectorAll("[data-range]").forEach((b) => (b.onclick = b._ok = () => { S.range = Number(b.dataset.range); render(); load(); }));
      el.querySelectorAll("[data-sday]").forEach((b) => (b.onclick = b._ok = () => { S.sunDay = Number(b.dataset.sday); render(); }));
      el.querySelectorAll("[data-sfac]").forEach((b) => (b.onclick = b._ok = () => { S.sunFac = b.dataset.sfac; render(); }));
      el.querySelectorAll("[data-smon]").forEach((b) => (b.onclick = b._ok = () => { S.sunMonth = Number(b.dataset.smon); render(); }));
      const bk = el.querySelector('[data-key="head:back"]');
      if (bk && o.back) bk._ok = bk.onclick = o.back;
      el.querySelectorAll("[data-warn]").forEach((b) => (b.onclick = b._ok = () => { S.warnOpen = true; render(); }));
      el.querySelectorAll("[data-wclose]").forEach((b) => (b.onclick = b._ok = closeWarn));
      // TV: lange Texte - die Liste blättert mit der Auswahl mit
      el.querySelectorAll(".w-wc[data-f]").forEach((c) => (c._focus = () => c.scrollIntoView({ block: "nearest" })));
    }

    function closeWarn() {
      if (!S.warnOpen) return false;
      S.warnOpen = false;
      render();
      return true;
    }

    function setPage(n) {
      if (n === S.page) return;
      S.page = n;
      render();
      if (o.onPage) o.onPage(n);
    }

    // Tablet mit eigener Kopfzeile: wischen
    if (!o.tv && o.header !== false) {
      el.addEventListener("touchstart", (e) => (S.swipeX = e.touches[0].clientX), { passive: true });
      el.addEventListener("touchend", (e) => {
        if (S.swipeX == null) return;
        const dx = e.changedTouches[0].clientX - S.swipeX;
        S.swipeX = null;
        if (Math.abs(dx) > 80) setPage(Math.max(1, Math.min(3, S.page + (dx < 0 ? 1 : -1))));
      });
    }

    function layout(width, height) {
      const z = width / 1440;
      el.style.zoom = z;
      el.style.height = `${height / z}px`;
      render();
    }

    const watched = () => Object.values(cfg).filter((v) => typeof v === "string" && v.includes("."));
    // Laufende Werte sofort nachführen (Wind, Richtung, Temperatur ...), ohne
    // neu zu zeichnen - der Kompass dreht weich in die neue Richtung
    function live() {
      if (!el.isConnected) return;
      const V = derive(), W = windInfo(V);
      const set = (k, v) => el.querySelectorAll(`[data-live="${k}"]`).forEach((e) => e.textContent !== v && (e.textContent = v));
      set("t", f(V.t, 1));
      set("feels", `${f(V.feels, 1)}°`);
      set("meas", `gemessen ${V.measured ? hm(V.measured) : "–"}`);
      set("wind", f(V.wind, 1));
      set("bft", W.bft);
      set("gust", `${f(V.gust, 1)} km/h`);
      set("dirl", W.dirl);
      set("dirs", W.dirs);
      set("dirc", W.c);
      set("hum", f(V.hum));
      el.querySelectorAll(".w-rot").forEach((g) => {
        g.style.opacity = W.show ? 1 : 0;
        g.style.transform = `rotate(${S.rot}deg)`;
      });
    }
    function onState(eid) {
      // neue oder geänderte Warnung: gleich neu zeichnen
      if (eid === WARN) return render();
      if (eid && !watched().includes(eid)) return;
      clearTimeout(S.liveT);
      S.liveT = setTimeout(live, 300);
      // Grafiken (Halbkreise, Säule, Verlauf) höchstens jede Minute neu
      if (S.redraw) return;
      S.redraw = setTimeout(() => { S.redraw = 0; render(); }, 60000);
    }

    load();
    S.timer = setInterval(load, 5 * 60000);
    return {
      el,
      setPage,
      get page() { return S.page; },
      onState,
      layout,
      reload: load,
      // Zurück (TV): offene Warnungen schließen - true = erledigt
      back: closeWarn,
      destroy() {
        clearInterval(S.timer);
        clearTimeout(S.redraw);
        clearTimeout(S.liveT);
        el.remove();
      },
    };
  }

  window.WetterCore = { create, CSS };
})();
