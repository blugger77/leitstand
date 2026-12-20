// Netzwerk-Tools: Subnetz-Rechner (IPv4/IPv6) und MAC-Hersteller-Suche.
// Die Rechenlogik (BigInt, IPv4 und IPv6) liegt in ipcore.js.
import { h, api, copyText, toast, svgIcon } from './ui.js';
import {
  FAM, parseAddr, fmt, fmtV4, fmtV6, fmtV6Full, allOnes, maskOf, parseNetwork,
  rangeLabel, v4Class, calcNetwork, reverseZone, num, big, summarize
} from './ipcore.js';

// ====================================================================
// Oberfläche Subnetz-Rechner
// ====================================================================

const copyable = (text, label) => h('span', {
  class: 'copyable mono', title: 'Klicken zum Kopieren',
  onclick: async () => { await copyText(text); toast(`${label || text} kopiert`); }
}, text);

const kvRow = (key, value, copy = value) => [
  h('div', { class: 'kv-key' }, key),
  h('div', { class: 'kv-val mono', title: 'Klicken zum Kopieren', onclick: async () => { await copyText(String(copy)); toast(`${key} kopiert`); } }, value)
];

function binaryView(c) {
  const { fam, prefix } = c;
  const rows = fam.v === 4
    ? [['Adresse', c.addr], ['Maske', c.mask], ['Netz', c.network], ['Broadcast', c.last]]
    : [['Adresse', c.addr], ['Netz', c.network], ['Letzte', c.last]];
  const wrap = h('div', { class: `bin-view v${fam.v}` });
  for (const [label, value] of rows) {
    const line = h('div', { class: 'bin-line' }, h('span', { class: 'bin-label' }, label));
    if (fam.v === 4) {
      const bits = value.toString(2).padStart(32, '0');
      for (let o = 0; o < 4; o++) {
        const oct = h('span', { class: 'bin-oct' });
        for (let i = o * 8; i < o * 8 + 8; i++) oct.append(h('span', { class: i < prefix ? 'nb' : 'hb' }, bits[i]));
        line.append(oct);
      }
    } else {
      const hex = fmtV6Full(value).replace(/:/g, '');
      for (let g = 0; g < 8; g++) {
        const grp = h('span', { class: 'bin-oct' });
        for (let i = g * 4; i < g * 4 + 4; i++) {
          const cls = (i + 1) * 4 <= prefix ? 'nb' : i * 4 < prefix ? 'pb' : 'hb';
          grp.append(h('span', { class: cls }, hex[i]));
        }
        line.append(grp);
      }
    }
    wrap.append(line);
  }
  wrap.append(h('div', { class: 'bin-legend muted small' },
    h('span', { class: 'nb' }, '■'), ' Netzanteil  ', h('span', { class: 'hb' }, '■'), ` Hostanteil (${fam.bits - prefix} Bit)`));
  return wrap;
}

function prefixOptions(fam) {
  const opts = [];
  for (let p = fam.bits; p >= 0; p--) {
    const label = fam.v === 4 ? `/${p}  ·  ${fmtV4(maskOf(fam, p))}` : `/${p}`;
    opts.push(h('option', { value: String(p) }, label));
  }
  return opts;
}

function renderSubnet(root, ctx = {}) {
  const saved = (() => { try { return localStorage.getItem('leitstand.subnet'); } catch { return null; } })();
  let current = null;

  const tabs = h('div', { class: 'seg net-tabs' });
  const panes = {};
  const showPane = id => {
    for (const [k, el] of Object.entries(panes)) el.hidden = k !== id;
    for (const b of tabs.children) b.classList.toggle('on', b.dataset.id === id);
    if (id === 'table') paintTable();
  };
  for (const [id, label] of [['calc', 'Rechner'], ['sum', 'Zusammenfassen'], ['table', 'Maskentabelle']]) {
    tabs.append(h('button', { dataset: { id }, onclick: () => showPane(id) }, label));
  }

  // ---------- Rechner ----------
  const input = h('input', { type: 'text', class: 'tool-output mono', spellcheck: false, autocomplete: 'off', value: ctx.arg || saved || '192.168.1.10/24', placeholder: '192.168.1.10/24 · 10.0.0.1 255.255.0.0 · 2001:db8::/48' });
  const prefixSel = h('select', { class: 'prefix-sel mono' });
  let selFam = null;
  const head = h('div', { class: 'net-head' });
  const body = h('div', { class: 'net-body' });
  const split = h('div', { class: 'net-split' });
  const checkInput = h('input', { type: 'text', class: 'mono', spellcheck: false, placeholder: 'Adresse prüfen, z. B. 192.168.1.77' });
  const checkOut = h('span', { class: 'check-out' });

  const setInput = text => { input.value = text; update(); };

  prefixSel.addEventListener('change', () => {
    const addrText = current?.addrText || input.value.trim().split(/[\s/]/)[0];
    setInput(`${addrText}/${prefixSel.value}`);
  });

  const paintCheck = () => {
    checkOut.textContent = '';
    checkOut.className = 'check-out';
    const t = checkInput.value.trim();
    if (!t || !current) return;
    const a = parseAddr(t);
    if (!a) { checkOut.textContent = 'keine gültige Adresse'; checkOut.classList.add('bad'); return; }
    if (a.fam !== current.fam) { checkOut.textContent = `andere Adressfamilie (${a.fam.label})`; checkOut.classList.add('bad'); return; }
    const inside = (a.value & current.mask) === current.network;
    checkOut.textContent = inside ? '✓ liegt im Netz' : '✗ liegt nicht im Netz';
    checkOut.classList.add(inside ? 'good' : 'bad');
  };
  checkInput.addEventListener('input', paintCheck);

  function update() {
    const parsed = parseNetwork(input.value);
    head.replaceChildren();
    body.replaceChildren();
    split.replaceChildren();
    if (!parsed || parsed.error) {
      current = null;
      body.append(h('div', { class: 'kv-error' }, parsed?.error || 'Bitte eine IPv4- oder IPv6-Adresse eingeben, z. B. 192.168.1.10/24'));
      return;
    }
    try { localStorage.setItem('leitstand.subnet', input.value.trim()); } catch { /* egal */ }
    if (selFam !== parsed.fam) { prefixSel.replaceChildren(...prefixOptions(parsed.fam)); selFam = parsed.fam; }
    prefixSel.value = String(parsed.prefix);

    const c = calcNetwork(parsed);
    current = { ...c, addrText: parsed.addrText };
    const { fam } = c;
    const cidr = `${fmt(fam, c.network)}/${c.prefix}`;

    const step = dir => {
      const next = c.network + BigInt(dir) * c.size;
      if (next < 0n || next > allOnes(fam)) return;
      setInput(`${fmt(fam, next)}/${c.prefix}`);
    };
    head.append(
      h('button', { class: 'icon-btn step', title: 'Vorheriges Netz gleicher Größe', disabled: c.network === 0n, onclick: () => step(-1) }, '‹'),
      h('div', { class: 'net-cidr' }, copyable(cidr, 'Netz')),
      h('button', { class: 'icon-btn step', title: 'Nächstes Netz gleicher Größe', disabled: c.last === allOnes(fam), onclick: () => step(1) }, '›'),
      h('div', { class: 'net-chips' },
        h('span', { class: 'chip' }, fam.label),
        h('span', { class: 'chip' }, rangeLabel(fam, c.addr)),
        fam.v === 4 ? h('span', { class: 'chip' }, `Klasse ${v4Class(c.addr)}`) : null,
        parsed.note ? h('span', { class: 'chip warn' }, parsed.note) : null,
        !parsed.given ? h('span', { class: 'chip warn' }, `Kein Präfix angegeben – /${c.prefix} angenommen`) : null));

    const kv = h('div', { class: 'kv' });
    if (fam.v === 4) {
      kv.append(
        ...kvRow('Netzwerk', fmtV4(c.network)),
        ...kvRow('Netzmaske', `${fmtV4(c.mask)}  (/${c.prefix})`, fmtV4(c.mask)),
        ...kvRow('Wildcard', fmtV4(~c.mask & 0xffffffffn)),
        ...kvRow('Broadcast', c.prefix >= 31 ? '–' : fmtV4(c.last)),
        ...kvRow('Erster Host', fmtV4(c.first)),
        ...kvRow('Letzter Host', fmtV4(c.lastHost)),
        ...kvRow('Nutzbare Hosts', `${num(c.usable)}${c.prefix === 31 ? ' (Punkt-zu-Punkt, RFC 3021)' : c.prefix === 32 ? ' (Einzeladresse)' : ''}`, c.usable),
        ...kvRow('Adressen gesamt', num(c.size), c.size),
        ...kvRow('Reverse-Zone', reverseZone(fam, c.network, c.prefix)),
        ...kvRow('Adresse dezimal', String(c.addr)),
        ...kvRow('Adresse hex', `0x${c.addr.toString(16).toUpperCase().padStart(8, '0')}`)
      );
    } else {
      kv.append(
        ...kvRow('Netzwerk', fmtV6(c.network)),
        ...kvRow('Präfix', `/${c.prefix}`),
        ...kvRow('Erste Adresse', fmtV6(c.network)),
        ...kvRow('Letzte Adresse', fmtV6(c.last)),
        ...kvRow('Adresse', fmtV6(c.addr)),
        ...kvRow('Ausgeschrieben', fmtV6Full(c.addr)),
        ...kvRow('Adressen', big(c.size), c.size),
        ...(c.prefix <= 64 ? kvRow('/64-Netze', big(1n << BigInt(64 - c.prefix)), 1n << BigInt(64 - c.prefix)) : []),
        ...kvRow('Reverse-Zone', reverseZone(fam, c.network, c.prefix))
      );
    }
    body.append(
      h('div', { class: 'net-col' }, kv),
      h('div', { class: 'net-col' },
        binaryView(c),
        h('div', { class: 'net-check' }, checkInput, checkOut)));
    paintCheck();
    paintSplit(c);
    if (!panes.table.hidden) paintTable();
  }

  // ---------- Aufteilen ----------
  let splitPrefix = null;
  function paintSplit(c) {
    const { fam } = c;
    const maxPrefix = Math.min(fam.bits, c.prefix + 16);
    if (c.prefix >= fam.bits) return;
    if (splitPrefix === null || splitPrefix <= c.prefix || splitPrefix > maxPrefix) {
      splitPrefix = Math.min(maxPrefix, fam.v === 4 ? Math.max(c.prefix + 1, Math.min(24, maxPrefix)) : Math.max(c.prefix + 1, Math.min(64, maxPrefix)));
      if (splitPrefix <= c.prefix) splitPrefix = c.prefix + 1;
    }
    const sel = h('select', { class: 'mono', onchange: e => { splitPrefix = Number(e.target.value); paintSplit(c); } });
    for (let p = c.prefix + 1; p <= maxPrefix; p++) {
      sel.append(h('option', { value: String(p), selected: p === splitPrefix }, fam.v === 4 ? `/${p}  ·  ${fmtV4(maskOf(fam, p))}` : `/${p}`));
    }
    sel.value = String(splitPrefix);
    const count = 1n << BigInt(splitPrefix - c.prefix);
    const subSize = 1n << BigInt(fam.bits - splitPrefix);
    const hostsEach = fam.v === 4 && splitPrefix < 31 ? subSize - 2n : subSize;
    const LIMIT = 256;
    const shown = count > BigInt(LIMIT) ? LIMIT : Number(count);
    const ownIndex = (c.addr - c.network) / subSize;

    const rows = [];
    for (let i = 0; i < shown; i++) {
      const net = c.network + BigInt(i) * subSize;
      const sub = calcNetwork({ fam, addr: net, prefix: splitPrefix });
      rows.push(h('tr', { class: BigInt(i) === ownIndex ? 'own' : '', title: 'Klicken zum Berechnen', onclick: () => setInput(`${fmt(fam, net)}/${splitPrefix}`) },
        h('td', { class: 'muted' }, String(i + 1)),
        h('td', { class: 'mono' }, `${fmt(fam, net)}/${splitPrefix}`),
        h('td', { class: 'mono' }, `${fmt(fam, sub.first)} – ${fmt(fam, sub.lastHost)}`),
        fam.v === 4 ? h('td', { class: 'mono' }, splitPrefix >= 31 ? '–' : fmtV4(sub.last)) : null));
    }
    const copyAll = async () => {
      const lines = [];
      const n = count > 65536n ? 65536 : Number(count);
      for (let i = 0; i < n; i++) lines.push(`${fmt(fam, c.network + BigInt(i) * subSize)}/${splitPrefix}`);
      await copyText(lines.join('\n'));
      toast(`${num(BigInt(n))} Netze kopiert`);
    };
    split.replaceChildren(...[
      h('div', { class: 'split-head' },
        h('span', { class: 'section-title' }, 'Aufteilen in'),
        sel,
        h('span', { class: 'muted small' }, `${big(count)} Netze à ${big(hostsEach)} ${fam.v === 4 ? 'Hosts' : 'Adressen'}`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small-btn', onclick: copyAll, title: count > 65536n ? 'Die ersten 65.536 Netze' : '' }, 'Liste kopieren')),
      h('div', { class: 'split-table' },
        h('table', { class: 'net-table' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Netz'), h('th', {}, fam.v === 4 ? 'Hosts' : 'Bereich'), fam.v === 4 ? h('th', {}, 'Broadcast') : null)),
          h('tbody', {}, rows))),
      count > BigInt(LIMIT) ? h('div', { class: 'muted small split-more' }, `Angezeigt: die ersten ${LIMIT} von ${big(count)} Netzen`) : null
    ].filter(Boolean));
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', e => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' || !current) return;
    // Pfeiltasten: Präfix ändern
    e.preventDefault();
    const p = current.prefix + (e.key === 'ArrowUp' ? -1 : 1);
    if (p >= 0 && p <= current.fam.bits) setInput(`${current.addrText}/${p}`);
  });

  panes.calc = h('div', { class: 'net-pane' },
    h('div', { class: 'tool-row' }, input, prefixSel),
    head, h('div', { class: 'net-grid' }, body), split);

  // ---------- Zusammenfassen ----------
  const sumInput = h('textarea', { class: 'tool-output mono sum-input', rows: 7, spellcheck: false, placeholder: 'Netze, Adressen oder Bereiche – je Zeile oder mit Komma getrennt:\n192.168.0.0/24\n192.168.1.0/24\n10.0.0.1 - 10.0.0.30\n2001:db8:1::/48' });
  const sumOut = h('div', { class: 'sum-out' });
  const paintSum = () => {
    sumOut.replaceChildren();
    if (!sumInput.value.trim()) {
      sumOut.append(h('div', { class: 'muted small' }, 'Fasst Netze zur kleinstmöglichen Liste zusammen (Routen-Aggregation) und zeigt das gemeinsame Supernetz.'));
      return;
    }
    const { result, invalid } = summarize(sumInput.value);
    for (const r of Object.values(result)) {
      const text = r.cidrs.map(x => `${fmt(r.fam, x.network)}/${x.prefix}`).join('\n');
      sumOut.append(h('div', { class: 'sum-block' },
        h('div', { class: 'split-head' },
          h('span', { class: 'section-title' }, `${r.fam.label}: ${r.inputs} Einträge → ${r.cidrs.length} ${r.cidrs.length === 1 ? 'Netz' : 'Netze'}`),
          h('span', { class: 'muted small' }, `${big(r.total)} Adressen`),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small-btn', onclick: async () => { await copyText(text); toast('Zusammenfassung kopiert'); } }, 'Kopieren')),
        h('div', { class: 'sum-list' }, r.cidrs.map(x => copyable(`${fmt(r.fam, x.network)}/${x.prefix}`))),
        h('div', { class: 'muted small' }, 'Gemeinsames Supernetz: ', copyable(`${fmt(r.fam, r.supernet.network)}/${r.supernet.prefix}`, 'Supernetz'))));
    }
    if (invalid.length) sumOut.append(h('div', { class: 'kv-error' }, `Nicht erkannt: ${invalid.slice(0, 8).join(', ')}${invalid.length > 8 ? ' …' : ''}`));
  };
  sumInput.addEventListener('input', paintSum);
  panes.sum = h('div', { class: 'net-pane' }, sumInput, sumOut);
  paintSum();

  // ---------- Maskentabelle ----------
  const tableWrap = h('div', { class: 'split-table tall' });
  function paintTable() {
    const fam = FAM[4];
    const cur = current?.fam.v === 4 ? current.prefix : null;
    const rows = [];
    for (let p = 32; p >= 0; p--) {
      const size = 1n << BigInt(32 - p);
      const usable = p >= 31 ? size : size - 2n;
      rows.push(h('tr', {
        class: p === cur ? 'own' : '',
        title: 'Präfix im Rechner übernehmen',
        onclick: () => { setInput(`${current?.fam.v === 4 ? current.addrText : '192.168.1.0'}/${p}`); showPane('calc'); }
      },
        h('td', { class: 'mono' }, `/${p}`),
        h('td', { class: 'mono' }, fmtV4(maskOf(fam, p))),
        h('td', { class: 'mono' }, fmtV4(~maskOf(fam, p) & 0xffffffffn)),
        h('td', { class: 'mono num' }, num(size)),
        h('td', { class: 'mono num' }, num(usable)),
        h('td', { class: 'mono num muted' }, p <= 24 ? `${num(1n << BigInt(24 - p))} × /24` : `1/${2 ** (p - 24)} /24`)));
    }
    tableWrap.replaceChildren(h('table', { class: 'net-table' },
      h('thead', {}, h('tr', {}, ['Präfix', 'Maske', 'Wildcard', 'Adressen', 'Hosts', 'Größe'].map(t => h('th', {}, t)))),
      h('tbody', {}, rows)));
    tableWrap.querySelector('tr.own')?.scrollIntoView({ block: 'center' });
  }
  panes.table = h('div', { class: 'net-pane' }, tableWrap);

  root.classList.add('net-tool');
  root.append(tabs, panes.calc, panes.sum, panes.table);
  showPane('calc');
  update();
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

// ====================================================================
// MAC-Hersteller
// ====================================================================

const MAC_TEST = /(?:^|[^0-9a-f])(?:[0-9a-f]{1,2}([:-])[0-9a-f]{1,2}(?:\1[0-9a-f]{1,2}){4}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})(?:$|[^0-9a-f])/i;
const PREFIX_TEST = /^(?:[0-9a-f]{2}[:.-]?){2}[0-9a-f]{2}(?:[:.-]?[0-9a-f]{1,2}){0,2}$/i;

// Für die Suchleiste: sieht die Eingabe wie eine MAC-Adresse bzw. ein OUI-Präfix aus?
// (mindestens eine Ziffer, damit Wörter wie „facade“ nicht als MAC gelten)
export const looksLikeMac = q => /\d/.test(q) && (MAC_TEST.test(q.trim()) || PREFIX_TEST.test(q.trim()));
// … oder wie eine Adresse/ein Netz?
export function looksLikeNetwork(q) {
  const t = q.trim();
  if (looksLikeMac(t) && !t.includes('/')) return false;
  const n = parseNetwork(t);
  return !!n && !n.error;
}

const FORMATS = {
  colon: { label: 'aa:bb:cc', fn: hex => hex.match(/../g).join(':') },
  colonUp: { label: 'AA:BB:CC', fn: hex => hex.toUpperCase().match(/../g).join(':') },
  dash: { label: 'AA-BB-CC', fn: hex => hex.toUpperCase().match(/../g).join('-') },
  cisco: { label: 'aabb.ccdd', fn: hex => hex.match(/..../g).join('.') },
  bare: { label: 'aabbcc', fn: hex => hex }
};

function fmtPrefix(hex) {
  const up = hex.toUpperCase();
  return (up.match(/.{1,2}/g) || []).join(':');
}

// IPv6-Link-Local-Adresse nach EUI-64 (wie sie z. B. SLAAC bildet)
function eui64(hex) {
  const b = hex.match(/../g).map(x => parseInt(x, 16));
  b[0] ^= 2;
  const iid = [b[0], b[1], b[2], 0xff, 0xfe, b[3], b[4], b[5]];
  let n = 0xfe80n << 112n;
  for (let i = 0; i < 8; i++) n |= BigInt(iid[i]) << BigInt((7 - i) * 8);
  return fmtV6(n);
}

function flagChips(item) {
  const chips = [];
  if (item.block) chips.push(h('span', { class: 'chip' }, `${item.block} · ${fmtPrefix(item.prefix)}`));
  if (item.full) {
    chips.push(h('span', { class: 'chip' }, item.multicast ? 'Multicast/Gruppe' : 'Unicast'));
    chips.push(h('span', { class: `chip${item.local ? ' warn' : ''}` }, item.local ? 'Lokal verwaltet' : 'Global eindeutig'));
  }
  return chips;
}

function vendorText(item) {
  if (item.special && !item.vendor) return item.special;
  if (item.vendor) return item.vendor;
  if (item.local) return 'Lokal verwaltete Adresse';
  return 'Unbekannter Hersteller';
}

function renderMac(root, ctx = {}) {
  let style = (() => { try { return localStorage.getItem('leitstand.macformat') || 'colon'; } catch { return 'colon'; } })();
  if (!FORMATS[style]) style = 'colon';
  let last = null;
  let seq = 0;
  let timer = null;

  const input = h('textarea', {
    class: 'tool-output mono mac-input', rows: 2, spellcheck: false, autocomplete: 'off',
    placeholder: 'MAC-Adresse, OUI (z. B. 00:0C:29) oder Herstellername – auch ganze ARP-/MAC-Tabellen einfügen'
  });
  if (ctx.arg) input.value = ctx.arg;
  const out = h('div', { class: 'mac-out' });
  const foot = h('div', { class: 'mac-foot muted small' });

  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(220, input.scrollHeight + 2)}px`; };

  const paintFoot = status => {
    foot.replaceChildren();
    if (!status) return;
    const date = status.updated ? new Date(status.updated).toLocaleDateString('de-AT') : null;
    foot.append(h('span', {}, status.count
      ? `Herstellerliste: ${num(BigInt(status.count))} Einträge · Stand ${date} · Quelle ${status.source}`
      : 'Herstellerliste noch nicht geladen – der Server holt sie, sobald er Internet hat.'));
    if (ctx.loggedIn) {
      const btn = h('button', { class: 'btn small-btn', disabled: status.updating, onclick: async () => {
        btn.disabled = true;
        btn.textContent = 'Lädt …';
        try {
          const s = await api('POST', '/api/tools/oui/update');
          toast(`Herstellerliste aktualisiert (${num(BigInt(s.count))} Einträge)`);
          query();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Aktualisieren';
        }
      } }, status.updating ? 'Lädt …' : 'Aktualisieren');
      foot.append(btn);
    }
  };

  const formatSeg = () => h('div', { class: 'seg small-seg' }, Object.entries(FORMATS).map(([id, f]) =>
    h('button', { class: id === style ? 'on' : '', onclick: () => {
      style = id;
      try { localStorage.setItem('leitstand.macformat', id); } catch { /* egal */ }
      paint();
    } }, f.label)));

  function paintSingle(item) {
    const card = h('div', { class: 'mac-card' },
      h('div', { class: 'mac-vendor' }, vendorText(item)),
      item.vendor && item.special ? h('div', { class: 'muted' }, item.special) : null,
      h('div', { class: 'net-chips' }, flagChips(item)));
    if (/IEEE Registration Authority/i.test(item.vendor || '')) {
      card.append(h('div', { class: 'mac-hint' }, 'Dieser Block ist in kleinere Blöcke (MA-M/MA-S) aufgeteilt. Für den eigentlichen Hersteller mehr Stellen eingeben.'));
    }
    if (item.full && item.local && !item.special) {
      card.append(h('div', { class: 'mac-hint' }, 'Lokal verwaltet: meist eine zufällige (private) WLAN-Adresse von Handy oder Laptop oder eine virtuelle Schnittstelle. Ein Hersteller lässt sich daraus nicht ableiten.'));
    }
    if (item.full) {
      const kv = h('div', { class: 'kv' });
      for (const [id, f] of Object.entries(FORMATS)) kv.append(...kvRow(f.label, f.fn(item.hex)));
      if (!item.multicast) kv.append(...kvRow('IPv6 Link-Local (EUI-64)', eui64(item.hex)));
      card.append(kv);
    } else {
      card.append(h('div', { class: 'kv' }, ...kvRow('Präfix', fmtPrefix(item.hex))));
    }
    out.append(card);
  }

  function paintList(items) {
    const vendors = new Map();
    for (const it of items) {
      const v = vendorText(it);
      vendors.set(v, (vendors.get(v) || 0) + 1);
    }
    const fmtFn = FORMATS[style].fn;
    const csv = async () => {
      const lines = ['MAC;Hersteller;Hinweis;Anzahl', ...items.map(it => [fmtFn(it.hex), it.vendor || '', [it.special, it.local && !it.special ? 'lokal verwaltet' : ''].filter(Boolean).join(', '), it.count].join(';'))];
      await copyText(lines.join('\n'));
      toast('Liste als CSV kopiert');
    };
    out.append(
      h('div', { class: 'split-head' },
        h('span', { class: 'section-title' }, `${items.length} Adressen · ${vendors.size} ${vendors.size === 1 ? 'Hersteller' : 'Hersteller'}`),
        h('span', { class: 'spacer' }),
        formatSeg(),
        h('button', { class: 'btn small-btn', onclick: csv }, 'Als CSV kopieren')),
      h('div', { class: 'net-chips vendor-chips' }, [...vendors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14)
        .map(([v, n]) => h('span', { class: 'chip' }, `${v} `, h('b', {}, String(n))))),
      h('div', { class: 'split-table tall' },
        h('table', { class: 'net-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'MAC'), h('th', {}, 'Hersteller'), h('th', {}, 'Hinweis'), h('th', { class: 'num' }, ''))),
          h('tbody', {}, items.map(it => h('tr', {},
            h('td', {}, copyable(fmtFn(it.hex), 'MAC')),
            h('td', { class: it.vendor ? '' : 'muted' }, it.vendor || (it.local ? 'lokal verwaltet' : '–')),
            h('td', { class: 'muted' }, [it.special, it.block].filter(Boolean).join(' · ')),
            h('td', { class: 'muted num' }, it.count > 1 ? `${it.count}×` : '')))))));
  }

  function paintVendors(data) {
    const q = input.value.trim();
    if (!data.total) {
      out.append(h('div', { class: 'muted' }, `Kein Hersteller gefunden für „${q}“.`));
      return;
    }
    const copyAll = async () => {
      await copyText(data.rows.map(r => `${fmtPrefix(r.prefix)}\t${r.block}\t${r.vendor}`).join('\n'));
      toast('Präfixe kopiert');
    };
    out.append(
      h('div', { class: 'split-head' },
        h('span', { class: 'section-title' }, `${num(BigInt(data.total))} Präfixe für „${q}“`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small-btn', onclick: copyAll }, 'Liste kopieren')),
      h('div', { class: 'split-table tall' },
        h('table', { class: 'net-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Präfix'), h('th', {}, 'Block'), h('th', {}, 'Hersteller'))),
          h('tbody', {}, data.rows.map(r => h('tr', {},
            h('td', {}, copyable(fmtPrefix(r.prefix), 'Präfix')),
            h('td', { class: 'muted' }, r.block),
            h('td', {}, r.vendor)))))),
      data.total > data.rows.length ? h('div', { class: 'muted small split-more' }, `Angezeigt: ${data.rows.length} von ${num(BigInt(data.total))} – Suchbegriff genauer fassen`) : '');
  }

  function paintEmpty() {
    const ex = (label, text) => h('button', { class: 'btn small-btn', onclick: () => { input.value = text; autosize(); query(); } }, label);
    out.append(h('div', { class: 'mac-empty' },
      h('div', { class: 'muted' }, 'Funktioniert mit allen üblichen Schreibweisen (aa:bb:cc:dd:ee:ff, AA-BB-…, aabb.ccdd.eeff, aabbccddeeff) und erkennt alle Adressen in eingefügten Tabellen, z. B. aus „arp -a“ oder „show mac address-table“.'),
      h('div', { class: 'examples' },
        ex('Einzelne MAC', 'bc:24:11:5e:20:01'),
        ex('OUI-Präfix', '00:0C:29'),
        ex('Hersteller', 'Ubiquiti'),
        ex('ARP-Tabelle', '? (192.168.11.1) at f0:9f:c2:11:22:33 on en0 ifscope [ethernet]\n? (192.168.11.20) at b8:27:eb:aa:bb:cc on en0 ifscope [ethernet]\n? (192.168.11.31) at 3a:7f:11:22:33:44 on en0 ifscope [ethernet]\n? (192.168.11.40) at 52:54:00:12:34:56 on en0 ifscope [ethernet]'))));
  }

  function paint() {
    out.replaceChildren();
    if (!last) return;
    if (last.mode === 'macs') {
      if (last.items.length === 1) paintSingle(last.items[0]);
      else paintList(last.items);
    } else if (last.mode === 'prefix') paintSingle(last.items[0]);
    else if (last.mode === 'vendor') paintVendors(last);
    else paintEmpty();
  }

  async function query() {
    const my = ++seq;
    try {
      const data = await api('POST', '/api/tools/mac', { q: input.value });
      if (my !== seq) return;
      last = data;
      paint();
      paintFoot(data.status);
    } catch (err) {
      if (my !== seq) return;
      out.replaceChildren(h('div', { class: 'kv-error' }, err.message));
    }
  }

  input.addEventListener('input', () => {
    autosize();
    clearTimeout(timer);
    timer = setTimeout(query, 180);
  });

  root.classList.add('net-tool');
  root.append(input, out, foot);
  query();
  setTimeout(() => { autosize(); input.focus(); input.select(); }, 60);
}

// ====================================================================
// IP-Analyse: öffentliche Adressen genauer ansehen (Reverse-DNS, ASN, Standort, RDAP, Blocklisten)
// ====================================================================

const COUNTRY = code => {
  try { return new Intl.DisplayNames(['de'], { type: 'region' }).of(code) || code; } catch { return code; }
};
const dateDe = d => (d ? new Date(d).toLocaleDateString('de-AT') : '');

function renderIpInfo(root, ctx = {}) {
  const input = h('input', { class: 'tool-output mono', placeholder: 'IP-Adresse, z. B. 84.115.10.20 oder 2a02:…', spellcheck: false, autocomplete: 'off' });
  const out = h('div', { class: 'ipinfo-out' });
  let seq = 0;

  const section = (title, rows) => {
    const list = rows.filter(r => r && r[1] !== '' && r[1] !== null && r[1] !== undefined);
    if (!list.length) return null;
    return h('div', { class: 'ipinfo-sec' }, h('div', { class: 'ipinfo-title' }, title),
      h('div', { class: 'kv' }, list.flatMap(([k, v, copy]) => (typeof v === 'string' || typeof v === 'number' ? kvRow(k, String(v), copy) : [h('div', { class: 'kv-key' }, k), h('div', { class: 'kv-val' }, v)]))));
  };

  // Shodan: Stand des letzten Shodan-Scans – ausdrücklich kein Echtzeit-Ergebnis
  const shodanSec = r => {
    const sh = r.shodan;
    const body = !sh
      ? h('div', { class: 'muted small' }, 'Shodan nicht erreichbar.')
      : !sh.known
        ? h('div', { class: 'muted small' }, 'Shodan hat zu dieser Adresse nichts gespeichert – beim letzten Scan war nichts erreichbar (oder die IP ist neu).')
        : h('div', { class: 'kv' },
          h('div', { class: 'kv-key' }, 'Offene Ports'),
          h('div', { class: 'kv-val' }, sh.ports.length ? h('div', { class: 'port-chips' }, sh.ports.map(p => h('span', { class: 'port-chip open', title: 'laut Shodan offen' }, String(p)))) : '–'),
          ...(sh.vulns.length ? [h('div', { class: 'kv-key' }, 'Mögliche Schwachstellen'),
            h('div', { class: 'kv-val' }, h('div', { class: 'port-chips' }, sh.vulns.slice(0, 40).map(v => h('a', { class: 'port-chip vuln', href: `https://cvedb.shodan.io/cve/${v}`, target: '_blank', rel: 'noopener noreferrer', title: 'aus der erkannten Software-Version abgeleitet, nicht geprüft' }, v))))] : []),
          ...(sh.cpes.length ? kvRow('Erkannte Software', sh.cpes.map(c => c.replace(/^cpe:\/[aoh]:/, '').replace(/:/g, ' ')).join('\n')) : []),
          ...(sh.hostnames.length ? kvRow('Hostnamen', sh.hostnames.join('\n')) : []),
          ...(sh.tags.length ? kvRow('Merkmale', sh.tags.join(', ')) : []));
    return h('div', { class: 'ipinfo-sec' },
      h('div', { class: 'ipinfo-title' }, 'Shodan', h('span', { class: 'chip tiny muted' }, 'nicht in Echtzeit')),
      h('p', { class: 'help' }, 'Stand des letzten Shodan-Scans (oft Tage bis Wochen alt, Datum siehe Shodan-Link). Neu geöffnete oder geschlossene Ports erscheinen hier erst nach dem nächsten Scan. Schwachstellen leitet Shodan aus der Software-Version ab – das sind Hinweise, keine Prüfung.'),
      body);
  };

  // Live-Portscan von außen (HackerTarget, häufige TCP-Ports) – auf Knopfdruck, verbraucht ein Tageskontingent
  const scanSec = h('div', { class: 'ipinfo-sec' });
  let scanIp = null;
  const STATE = { open: ['offen', 'open'], closed: ['zu', 'closed'], filtered: ['gefiltert', 'filtered'], noanswer: ['nicht erreichbar', 'closed'] };
  const extraKey = 'leitstand.portscan.extra';
  const viewKey = 'leitstand.portscan.view';
  let portView = (() => { try { return localStorage.getItem(viewKey) || 'safe'; } catch { return 'safe'; } })();
  let extraPorts = (() => { try { return localStorage.getItem(extraKey) || ''; } catch { return ''; } })();
  const parsePorts = text => [...new Set(String(text).split(/[\s,;]+/).map(Number).filter(p => Number.isInteger(p) && p >= 1 && p <= 65535))];
  const paintScan = (state, data) => {
    const shodanPorts = new Set(last?.shodan?.ports || []);
    const head = h('div', { class: 'ipinfo-title' }, 'Portscan von außen', h('span', { class: 'chip tiny good' }, 'live'));
    const extraIn = h('input', { class: 'mono port-extra', value: extraPorts, placeholder: 'weitere Ports, z. B. 2222, 10443' });
    extraIn.addEventListener('change', () => {
      extraPorts = parsePorts(extraIn.value).join(', ');
      extraIn.value = extraPorts;
      try { localStorage.setItem(extraKey, extraPorts); } catch { /* egal */ }
    });
    const controls = label => h('div', { class: 'port-controls' }, ctx.canEdit
      ? [extraIn, h('button', { class: 'btn small-btn', onclick: () => { extraIn.dispatchEvent(new Event('change')); runScan(true); } }, label)]
      : h('button', { class: 'btn small-btn', onclick: () => ctx.login?.() }, 'Anmelden zum Prüfen'));
    if (state === 'idle') return scanSec.replaceChildren(head,
      h('p', { class: 'help' }, 'Prüft jetzt aus dem Internet, welche TCP-Ports sich verbinden lassen: die üblichen Dienste (u. a. SSH, Web, RDP, SMB, Synology, Proxmox, Home Assistant, Plex), dazu die bei Shodan gelisteten und deine weiteren Ports. Über portchecker.io, kostenlos; das Ergebnis bleibt 15 Minuten gemerkt.'),
      controls('Ports jetzt prüfen'));
    if (state === 'busy') return scanSec.replaceChildren(head, h('div', { class: 'muted small' }, 'Prüfe von außen … (dauert einige Sekunden)'));
    if (state === 'error') return scanSec.replaceChildren(head, h('div', { class: 'error-text small' }, data), controls('Nochmal versuchen'));
    const open = data.ports.filter(p => p.state === 'open');
    const shut = data.ports.filter(p => p.state !== 'open');
    const binary = data.states === 'binary';
    const extra = [...shodanPorts].filter(p => !data.ports.some(x => x.port === p));
    // Darstellung (im Browser gemerkt): Ampel = offen rot / zu grün, Schlösser = neutral mit Schloss-Symbol, Nur offene
    const views = [['safe', 'Ampel'], ['locks', 'Schlösser'], ['open', 'Nur offene']];
    const viewSel = h('div', { class: 'seg small' }, views.map(([id, label]) => h('button', {
      class: portView === id ? 'on' : '',
      onclick: () => { portView = id; try { localStorage.setItem(viewKey, id); } catch { /* egal */ } paintScan('done', data); }
    }, label)));
    const stateText = p => (p.state === 'open' ? 'offen – von außen erreichbar' : p.state === 'closed' ? 'zu – lehnt ab' : p.state === 'filtered' ? 'zu – Firewall verwirft' : 'zu – von außen nicht erreichbar');
    const tile = p => h('div', {
      class: `port-tile ${p.state === 'open' ? 'is-open' : 'is-shut'}`,
      title: `${p.port}/${p.proto}${p.service ? ` ${p.service}` : ''} – ${stateText(p)}${shodanPorts.has(p.port) ? ' · bei Shodan als offen gelistet' : ''}`
    }, h('span', { class: 'port-lock' }, svgIcon(p.state === 'open' ? 'unlock' : 'lock')),
    h('span', { class: 'port-num mono' }, String(p.port)),
    h('span', { class: 'port-svc' }, p.service || p.proto));
    const body = portView === 'open'
      ? [open.length ? h('div', { class: 'port-grid' }, open.map(tile)) : null,
        h('div', { class: 'port-shut-list' }, h('span', { class: 'port-lock inline' }, svgIcon('lock')),
          `${shut.length} Ports zu: `, h('span', { class: 'mono' }, shut.map(p => p.port).join(', ')))]
      : [h('div', { class: 'port-grid' }, data.ports.map(tile))];
    scanSec.replaceChildren(...[h('div', { class: 'port-head' }, head, viewSel),
      h('div', { class: 'port-summary' }, open.length
        ? h('span', { class: 'chip bad' }, svgIcon('unlock'), `${open.length} von ${data.ports.length} Ports offen: ${open.map(p => p.port).join(', ')}`)
        : h('span', { class: 'chip good' }, svgIcon('lock'), `alle ${data.ports.length} geprüften Ports sind zu`)),
      h('div', { class: `port-view-${portView}` }, ...body.filter(Boolean)),
      h('div', { class: 'port-legend muted small' },
        h('span', { class: `port-key port-view-${portView}` }, h('span', { class: 'port-lock is-open' }, svgIcon('unlock')), 'offen (von außen erreichbar)'),
        h('span', { class: `port-key port-view-${portView}` }, h('span', { class: 'port-lock is-shut' }, svgIcon('lock')), binary ? 'zu (abgelehnt oder von der Firewall verworfen)' : 'zu / gefiltert'),
        h('span', {}, `geprüft ${new Date(data.at).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })} · ${data.source}`)),
      extra.length ? h('div', { class: 'help' }, `Shodan kennt außerdem: ${extra.join(', ')} – nicht in diesem Test enthalten (z. B. UDP oder außerhalb der Liste).`) : null,
      h('p', { class: 'help' }, 'Geprüft wird nur TCP – UDP-Dienste wie WireGuard (51820) lassen sich so nicht testen.'),
      controls('Neu prüfen')].filter(Boolean));
  };
  const runScan = async fresh => {
    const ip = scanIp;
    paintScan('busy');
    const ports = [...new Set([...(last?.shodan?.ports || []), ...parsePorts(extraPorts)])].join(',');
    try {
      const d = await api('GET', `/api/portscan?ip=${encodeURIComponent(ip)}${ports ? `&ports=${ports}` : ''}${fresh ? '&fresh=1' : ''}`);
      if (ip === scanIp) paintScan('done', d);
    } catch (err) { if (ip === scanIp) paintScan('error', err.message); }
  };
  let last = null;

  const show = r => {
    last = r;
    if (r.public && scanIp !== r.ip) {
      scanIp = r.ip;
      // eigene WAN-IP: gleich prüfen, sonst auf Knopfdruck
      if (ctx.canEdit && (ctx.autoScan || (ctx.ownIp && ctx.ownIp === r.ip))) runScan(false); else paintScan('idle');
    }
    const ext = [
      ['bgp.he.net', `https://bgp.he.net/ip/${r.ip}`], ['AbuseIPDB', `https://www.abuseipdb.com/check/${r.ip}`],
      ['Shodan', `https://www.shodan.io/host/${r.ip}`], ['ipinfo.io', `https://ipinfo.io/${r.ip}`]
    ];
    const n = r.network || {};
    const asn = (n.asns || []).map(a => `AS${a.asn} · ${a.holder}`).join('\n');
    const geo = n.geo ? [n.geo.city, COUNTRY(n.geo.country)].filter(Boolean).join(', ') : '';
    const rd = r.rdap || {};
    const rev = r.reverse || { names: [] };
    const bl = r.blocklists || [];
    const listed = bl.filter(b => b.state === 'listed');
    out.replaceChildren(...[
      h('div', { class: 'ipinfo-head' },
        h('span', { class: 'mono ipinfo-ip' }, r.ip),
        h('span', { class: `chip ${r.public ? '' : 'muted'}` }, `IPv${r.version} · ${r.label}`),
        r.public && bl.length ? (listed.length
          ? h('span', { class: 'chip bad' }, `auf ${listed.length} Blockliste(n)`)
          : bl.some(x => x.state === 'clean')
            ? h('span', { class: 'chip good' }, `auf keiner von ${bl.filter(x => x.state === 'clean').length} geprüften Blocklisten`)
            : h('span', { class: 'chip muted' }, 'Blocklisten nicht prüfbar')) : null),
      section('DNS', [
        ['Reverse-DNS (PTR)', rev.names.join('\n') || '– kein Eintrag –'],
        rev.names.length ? ['Vorwärts bestätigt', rev.confirmed ? 'ja – Name zeigt wieder auf diese IP' : 'nein'] : null]),
      !r.public ? h('p', { class: 'help' }, 'Keine öffentliche Adresse – Registrierung, Standort und Blocklisten gibt es nur für öffentliche IPs.') : null,
      r.public ? section('Netz & Betreiber', [
        ['Autonomes System', asn || '–'],
        ['Präfix (BGP)', n.prefix ? `${n.prefix}${n.announced === false ? ' (nicht announced)' : ''}` : ''],
        ['Netzblock', n.block ? `${n.block.name}${n.block.desc ? ` – ${n.block.desc}` : ''}` : ''],
        ['Standort (ungefähr)', geo],
        ['Abuse-Kontakt', (n.abuse || []).join(', ')]]) : null,
      r.public && r.rdap ? section('Registrierung (RDAP)', [
        ['Netzname', rd.name], ['Kennung', rd.handle], ['Bereich', rd.range], ['CIDR', rd.cidr],
        ['Organisation', rd.org], ['Land', rd.country ? COUNTRY(rd.country) : ''], ['Typ', rd.type],
        ['Registriert', dateDe(rd.registered)], ['Geändert', dateDe(rd.changed)], ['Quelle', rd.source],
        ['Hinweise', rd.remarks?.join('\n') || '']]) : null,
      r.public ? shodanSec(r) : null,
      r.public ? scanSec : null,
      r.public && bl.length ? section('Blocklisten', bl.map(b => [b.name,
        h('span', { class: `bl-state ${b.state}`, title: b.detail || '' }, b.state === 'listed' ? `gelistet ${b.detail}` : b.state === 'clean' ? 'nicht gelistet' : `nicht prüfbar${b.detail ? ` (${b.detail})` : ''}`)])) : null,
      r.errors?.length ? h('div', { class: 'error-text small' }, `Nicht alle Quellen erreichbar: ${r.errors.join(' · ')}`) : null,
      r.public ? h('div', { class: 'ipinfo-links' }, h('span', { class: 'muted small' }, 'Weiter bei:'),
        ext.map(([name, href]) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'btn small-btn' }, name))) : null
    ].filter(Boolean));
  };

  const run = async () => {
    const ip = input.value.trim().replace(/\/\d+$/, '');
    if (!ip) return out.replaceChildren();
    const my = ++seq;
    out.replaceChildren(h('div', { class: 'muted' }, 'Frage Quellen ab …'));
    try {
      const r = await api('GET', `/api/ipinfo?ip=${encodeURIComponent(ip)}`);
      if (my === seq) show(r);
    } catch (err) {
      if (my === seq) out.replaceChildren(h('div', { class: 'error-text' }, err.message));
    }
  };

  const mine = async () => {
    try {
      const r = await fetch('https://api64.ipify.org?format=json', { cache: 'no-store' }).then(x => x.json());
      input.value = r.ip;
    } catch {
      const m = await api('GET', '/api/myip').catch(() => null);
      input.value = m?.clientPublic || m?.server?.v4 || '';
    }
    run();
  };

  input.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  root.append(
    h('div', { class: 'tool-row' }, input,
      h('button', { class: 'btn primary', onclick: run }, 'Analysieren'),
      h('button', { class: 'btn', onclick: mine, title: 'Eigene öffentliche IP einsetzen' }, 'Meine IP')),
    out);
  if (ctx.arg) { input.value = ctx.arg; run(); } else setTimeout(() => input.focus(), 50);
}

// Einzelne Adresse (kein Netz)?
export const looksLikeIp = text => {
  const p = parseAddr(String(text || '').trim());
  return !!p;
};

export const NET_TOOLS = {
  ipinfo: { name: 'IP-Analyse', icon: 'mdi-ip-network-outline', wide: 'xl', render: renderIpInfo },
  subnet: { name: 'Subnetz-Rechner', icon: 'mdi-ip-network', wide: 'xl', render: renderSubnet },
  mac: { name: 'MAC-Hersteller', icon: 'mdi-expansion-card-variant', wide: 'xl', render: renderMac }
};
