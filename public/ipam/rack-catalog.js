// Hersteller-Katalog für die Rack-Doku: Geräte mit Maßen, Daten und Anordnung der Front/Rückseite laut Datenblatt.
// Gezeichnet im Stil der Rack-Doku (kein Nachbau von Fotos oder Logos): Lage, Anzahl und Gruppen der Anschlüsse stimmen.
// Positionen als Anteil der Gehäusefront (x, w: Breite; y, h: Höhe), Ursprung links oben.
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f1 = v => (Math.round(v * 10) / 10).toString();

export const CATALOG = {
  'ubnt-usw-pro-max-16-poe': {
    vendor: 'Ubiquiti', series: 'UniFi', model: 'Pro Max 16 PoE', sku: 'USW-Pro-Max-16-PoE', kind: 'switch',
    u: 1, width_mm: 325.1, depth_mm: 160, weight_kg: 2.1, power_w: 210, poe_w: 180, ports: 18, body: 'silver',
    info: '12× GbE PoE+, 4× 2,5 GbE PoE++, 2× 10G SFP+ · 180 W PoE · Layer 3 · lüfterlos · externes Netzteil 54 V/210 W',
    front: [
      // Etherlighting-Leisten über den Portgruppen
      { t: 'light', x: .111, y: .06, w: .2, h: .035 }, { t: 'light', x: .321, y: .06, w: .199, h: .035 },
      { t: 'light', x: .529, y: .06, w: .199, h: .035 }, { t: 'light', x: .738, y: .06, w: .198, h: .035 },
      { t: 'screen', x: .0156, y: .229, w: .071, h: .525 },
      { t: 'label', x: .0156, y: .88, w: .075 },
      { t: 'rj45', x: .111, y: .49, w: .358, h: .30, n: 8, start: 1, poe: '+' },
      { t: 'rj45', x: .474, y: .49, w: .355, h: .30, n: 8, start: 9, poe: '+', poe2: { from: 13, mark: '++' } },
      { t: 'text', x: .74, y: .975, label: '2.5G' },
      { t: 'sfp', x: .841, y: .576, w: .095, h: .23, n: 2, start: 17, led: true },
      { t: 'text', x: .888, y: .975, label: '10G' },
      { t: 'reset', x: .956, y: .88 }
    ],
    rear: [
      { t: 'dc', x: .145, y: .5, label: '54V ⎓ 3.9A' },
      { t: 'screw', x: .03, y: .83 }, { t: 'screw', x: .5, y: .83 }, { t: 'screw', x: .968, y: .83 }
    ]
  }
};
// Auswahlliste: Hersteller › Modell
export const catalogOptions = () => Object.entries(CATALOG).sort((a, b) => `${a[1].vendor} ${a[1].model}`.localeCompare(`${b[1].vendor} ${b[1].model}`)).map(([k, m]) => [k, `${m.vendor} › ${m.model} (${m.sku})`]);

// Gehäusefarben
const BODY = {
  silver: { a: '#a9adb2', b: '#8e9298', edge: '#6f747a', text: '#2b2f34', jack: '#34383d', jackIn: '#0c0e10', frame: '#c4c8cc' },
  black: { a: '#2c3138', b: '#1f2328', edge: '#3b424b', text: '#c9ced5', jack: '#121417', jackIn: '#050607', frame: '#4b525a' }
};
const screw = (x, y, r = 1.5) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="#8a9097" stroke="#2a2d31" stroke-width=".35"/><path d="M${f1(x - r * .6)},${f1(y)} H${f1(x + r * .6)} M${f1(x)},${f1(y - r * .6)} V${f1(y + r * .6)}" stroke="#3a3e44" stroke-width=".45"/>`;

// Front oder Rückseite eines Katalog-Geräts. w/hgt: ganze Fläche im Rack (bei Montage auf den Schienen inkl. Winkel),
// ear: Breite der Winkel auf den Schienen; opening: Breite der 19"-Öffnung in px (für den Maßstab)
export function catalogFace(m, it, w, hgt, { view = 'front', ear = 9, onRails = true, opening = 268 } = {}) {
  const C = BODY[m.body] || BODY.black;
  const o = [];
  const gid = `rkc-${m.body}`;
  o.push(`<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.a}"/><stop offset="1" stop-color="${C.b}"/></linearGradient></defs>`);
  // Gehäusebreite im Maßstab der Öffnung (450 mm); schmale Geräte sitzen mittig, Winkel überbrücken bis zur Schiene
  const pxmm = opening / 450;
  const bw = Math.min(onRails ? w - ear * 2 : w, (m.width_mm || 440) * pxmm);
  const bx = (w - bw) / 2;
  const by = .6, bh = hgt - 1.6;
  if (view === 'front' && onRails) {
    // Montagewinkel: Blech von der Schiene bis zum Gehäuse, je zwei Schrauben in der Schiene, eine ins Gehäuse
    for (const [x0, x1] of [[0, bx + 3], [bx + bw - 3, w]]) {
      o.push(`<rect x="${f1(x0)}" y="${f1(by + 1)}" width="${f1(x1 - x0)}" height="${f1(bh - 2)}" rx=".6" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/>`);
      o.push(`<rect x="${f1(x0)}" y="${f1(by + 1)}" width="${f1(x1 - x0)}" height="${f1(bh - 2)}" rx=".6" fill="url(#rkf-sheen)"/>`);
    }
    const sx = ear >= 14 ? ear - 9 : ear / 2;
    o.push(screw(sx, 5.7), screw(sx, 19.7), screw(w - sx, 5.7), screw(w - sx, 19.7));
    // Langlöcher in beiden Winkeln, gespiegelt (symmetrisch)
    if (bx > ear + 8) for (let x = ear + 4; x < bx - 6; x += 6) for (const xx of [x, w - x - 3]) o.push(`<rect x="${f1(xx)}" y="${f1(hgt / 2 - 3.5)}" width="3" height="7" rx="1.2" fill="#000" fill-opacity=".35"/>`);
  }
  // Schatten, Gehäuse, Glanz
  o.push(`<rect x="${f1(bx + .6)}" y="${f1(by + .8)}" width="${f1(bw)}" height="${f1(bh)}" rx="1" fill="#000" fill-opacity=".35"/>`);
  o.push(`<rect x="${f1(bx)}" y="${f1(by)}" width="${f1(bw)}" height="${f1(bh)}" rx=".9" fill="url(#${gid})" stroke="${C.edge}" stroke-width=".45"/>`, `<rect x="${f1(bx)}" y="${f1(by)}" width="${f1(bw)}" height="${f1(bh)}" rx=".9" fill="url(#rkf-sheen)"/>`);
  o.push(`<path d="M${f1(bx + .5)},${f1(by + bh - .7)} H${f1(bx + bw - .5)}" stroke="#000" stroke-opacity=".25" stroke-width=".6"/>`);
  // von hinten: links und rechts vertauscht
  const X = (fx, fw = 0) => (view === 'rear' ? bx + (1 - fx - fw) * bw : bx + fx * bw);
  const Y = fy => by + fy * bh;
  for (const e of view === 'rear' ? m.rear || [] : m.front || []) {
    if (e.t === 'screen') {
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(ww)}" height="${f1(hh)}" rx="1.2" fill="#0b0d10" stroke="#000" stroke-width=".4"/>`
        + `<rect x="${f1(x + .8)}" y="${f1(y + .8)}" width="${f1(ww - 1.6)}" height="${f1(hh - 1.6)}" rx=".8" fill="#111a24"/>`
        + `<circle cx="${f1(x + ww / 2)}" cy="${f1(y + hh / 2)}" r="${f1(Math.min(ww, hh) * .16)}" fill="#cfd6de" fill-opacity=".85"/>`
        + `<path d="M${f1(x + ww / 2)},${f1(y + 1.5)} V${f1(y + hh - 1.5)} M${f1(x + 1.5)},${f1(y + hh / 2)} H${f1(x + ww - 1.5)}" stroke="#2f5d8a" stroke-opacity=".6" stroke-width=".35"/>`
        + [[.22, .22], [.78, .22], [.22, .78], [.78, .78]].map(([a, b]) => `<circle cx="${f1(x + ww * a)}" cy="${f1(y + hh * b)}" r=".9" fill="#5f88b7"/>`).join(''));
    }
    if (e.t === 'label') {
      // Name unter dem Display, auf dessen Breite gekürzt
      const full = it.show_name === 0 ? '' : String(it.name || m.model);
      const max = Math.max(4, Math.floor(((e.w || .1) * bw) / 1.75));
      const name = full.length > max ? `${full.slice(0, max - 1)}…` : full;
      o.push(`<text x="${f1(X(e.x, e.w || 0))}" y="${f1(Y(e.y) + 1.2)}" class="rkc-lbl" fill="${C.text}"><title>${esc(full)}</title>${esc(name)}</text>`);
    }
    if (e.t === 'rj45') {
      // Portblock: heller Rahmen, Buchsen mit dunklem Gehäuse, Öffnung mit Rastnase, Kontakte oben, Nummer mit PoE-Kennung darunter
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      o.push(`<rect x="${f1(x - .7)}" y="${f1(y - .7)}" width="${f1(ww + 1.4)}" height="${f1(hh + 1.4)}" rx=".5" fill="${C.jack}" stroke="${C.frame}" stroke-width=".5"/>`);
      const pw = ww / e.n;
      for (let i = 0; i < e.n; i++) {
        const k = view === 'rear' ? e.n - 1 - i : i;
        const px = x + k * pw + .2, w0 = pw - .4;
        const ox = px + w0 * .14, oy = y + hh * .16, ow = w0 * .72, oh = hh * .6;
        const nr = e.start + i;
        const mark = e.poe2 && nr >= e.poe2.from ? e.poe2.mark : e.poe || '';
        o.push(`<g data-port="${nr}"><title>${esc(`Port ${nr}`)}</title><rect x="${f1(px)}" y="${f1(y)}" width="${f1(w0)}" height="${f1(hh)}" rx=".25" fill="${C.jack}" stroke="#000" stroke-opacity=".45" stroke-width=".25"/>`
          + `<path d="M${f1(ox)},${f1(oy)} H${f1(ox + ow)} V${f1(oy + oh)} H${f1(ox + ow * .66)} V${f1(oy + oh + hh * .14)} H${f1(ox + ow * .34)} V${f1(oy + oh)} H${f1(ox)} Z" fill="${C.jackIn}"/>`
          + `<rect x="${f1(ox + ow * .12)}" y="${f1(oy + .35)}" width="${f1(ow * .76)}" height=".45" fill="#b89b5e" fill-opacity=".8"/>`
          + `<path d="M${f1(ox)},${f1(oy)} H${f1(ox + ow)}" stroke="#fff" stroke-opacity=".08" stroke-width=".3"/>`
          + `<text x="${f1(px + w0 / 2)}" y="${f1(y + hh + 2.2)}" class="rkc-num" fill="${C.text}" text-anchor="middle">${nr}${mark ? `<tspan class="rkc-poe">ϟ${mark}</tspan>` : ''}</text></g>`);
      }
    }
    if (e.t === 'light') {
      const x = X(e.x, e.w), y = Y(e.y);
      o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(e.w * bw)}" height="${f1(Math.max(.8, e.h * bh))}" rx=".4" fill="#15181b"/><rect x="${f1(x + .4)}" y="${f1(y + .2)}" width="${f1(e.w * bw - .8)}" height=".35" fill="#6f93bf" fill-opacity=".35"/>`);
    }
    if (e.t === 'text') o.push(`<text x="${f1(X(e.x))}" y="${f1(Y(e.y))}" class="rkc-tiny" fill="${C.text}" text-anchor="middle">${esc(e.label)}</text>`);
    if (e.t === 'sfp') {
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      const cw = ww / e.n;
      for (let i = 0; i < e.n; i++) {
        const cx = x + i * cw + .3, w0 = cw - .6;
        o.push(`<g data-port="${e.start + i}"><title>${esc(`Port ${e.start + i} (SFP)`)}</title><rect x="${f1(cx)}" y="${f1(y)}" width="${f1(w0)}" height="${f1(hh)}" rx=".3" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/><rect x="${f1(cx + .7)}" y="${f1(y + .7)}" width="${f1(w0 - 1.4)}" height="${f1(hh - 1.4)}" fill="#0b0c0e"/>`
          + `<rect x="${f1(cx + w0 * .3)}" y="${f1(y + hh - 1.6)}" width="${f1(w0 * .4)}" height=".6" fill="#6b7178"/>`
          + (e.led ? `<rect x="${f1(cx + w0 / 2 - .7)}" y="${f1(y - 2.6)}" width="1.4" height="1.3" fill="#15181b"/>` : '')
          + `<text x="${f1(cx + w0 / 2)}" y="${f1(y + hh + 2.2)}" class="rkc-num" fill="${C.text}" text-anchor="middle">${e.start + i}</text></g>`);
      }
    }
    if (e.t === 'bar') {
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw;
      o.push(`<rect x="${f1(x)}" y="${f1(y - .5)}" width="${f1(ww)}" height="1" rx=".4" fill="${C.edge}" fill-opacity=".7"/><text x="${f1(x + ww / 2)}" y="${f1(y + .35)}" class="rkc-tiny" fill="${C.a}" text-anchor="middle">${esc(e.label || '')}</text>`);
    }
    if (e.t === 'reset') o.push(`<circle cx="${f1(X(e.x))}" cy="${f1(Y(e.y))}" r=".8" fill="#15181b"/><text x="${f1(X(e.x) + 1.4)}" y="${f1(Y(e.y) + .9)}" class="rkc-tiny" fill="${C.text}">RESET</text>`);
    if (e.t === 'dc') {
      const x = X(e.x), y = Y(e.y);
      o.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="2.6" fill="#0b0c0e" stroke="#555b62" stroke-width=".4"/><circle cx="${f1(x)}" cy="${f1(y)}" r=".8" fill="#9aa1a8"/>`
        + (e.label ? `<text x="${f1(x)}" y="${f1(y + 5.4)}" class="rkc-tiny" fill="${C.text}" text-anchor="middle">${esc(e.label)}</text>` : ''));
    }
    if (e.t === 'screw') o.push(screw(X(e.x), Y(e.y), 1.2));
  }
  return o.join('').replace(/width="-[\d.]+"/g, 'width="0"');
}
export const CATALOG_CSS = `.rkc-lbl{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:3px;font-weight:700}.rkc-num{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:2.4px}
  .rkc-poe{font-size:1.8px}.rkc-tiny{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:2.1px;font-weight:600}`;
