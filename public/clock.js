// Uhr links oben: schlicht, Flip (Klappzahlen), analog oder analog + Flip.
// mountClock(el, { style, seconds }) baut die Uhr auf und hält sie selbst aktuell;
// zurück kommt eine Funktion zum Abbauen.
import { h } from './ui.js';

const pad = n => String(n).padStart(2, '0');
const dateText = d => d.toLocaleDateString('de-AT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// ---------- Flip ----------
// Eine Ziffer: obere/untere Hälfte stehen fest, zwei Klappen drehen beim Wechsel.
function flipDigit() {
  const half = cls => h('span', { class: `fd-half ${cls}` }, h('span', { class: 'fd-num' }));
  const el = h('span', { class: 'fd' }, half('fd-upper'), half('fd-lower'), half('fd-flap-top'), half('fd-flap-bottom'));
  const [upper, lower, flapTop, flapBottom] = [...el.children].map(c => c.firstChild);
  let value = null;
  return {
    el,
    set(next) {
      if (next === value) return;
      const prev = value ?? next;
      value = next;
      upper.textContent = next;
      lower.textContent = prev;
      flapTop.textContent = prev;
      flapBottom.textContent = next;
      el.classList.remove('flipping');
      void el.offsetWidth; // Animation neu starten
      el.classList.add('flipping');
    },
    finish() { lower.textContent = value; }
  };
}

function mountFlip(container, seconds) {
  const count = seconds ? 6 : 4;
  const digits = Array.from({ length: count }, flipDigit);
  const parts = [];
  digits.forEach((d, i) => {
    if (i > 0 && i % 2 === 0) parts.push(h('span', { class: 'fd-sep' }, ':'));
    parts.push(d.el);
    d.el.addEventListener('animationend', e => { if (e.animationName === 'fd-bottom') d.finish(); });
  });
  container.append(h('div', { class: 'flip-clock' }, parts));
  return now => {
    const text = `${pad(now.getHours())}${pad(now.getMinutes())}${seconds ? pad(now.getSeconds()) : ''}`;
    digits.forEach((d, i) => d.set(text[i]));
  };
}

// ---------- Analog ----------
function mountAnalog(container, seconds) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', 'analog-clock');
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const major = i % 5 === 0;
    return `<line x1="50" y1="${major ? 6 : 7.5}" x2="50" y2="${major ? 13 : 10}" class="${major ? 'tick-major' : 'tick'}" transform="rotate(${i * 6} 50 50)"/>`;
  }).join('');
  svg.innerHTML = `
    <circle cx="50" cy="50" r="47" class="face"/>
    ${ticks}
    <line x1="50" y1="54" x2="50" y2="27" class="hand-hour"/>
    <line x1="50" y1="56" x2="50" y2="15" class="hand-minute"/>
    ${seconds ? '<g class="hand-second"><line x1="50" y1="60" x2="50" y2="11"/><circle cx="50" cy="11" r="1.6"/></g>' : ''}
    <circle cx="50" cy="50" r="2.6" class="hub"/>`;
  container.append(svg);
  const [hour, minute] = [svg.querySelector('.hand-hour'), svg.querySelector('.hand-minute')];
  const second = svg.querySelector('.hand-second');
  let raf = 0;
  const frame = () => {
    const now = new Date();
    const s = now.getSeconds() + now.getMilliseconds() / 1000;
    const m = now.getMinutes() + s / 60;
    const hr = (now.getHours() % 12) + m / 60;
    hour.setAttribute('transform', `rotate(${hr * 30} 50 50)`);
    minute.setAttribute('transform', `rotate(${m * 6} 50 50)`);
    if (second) second.setAttribute('transform', `rotate(${s * 6} 50 50)`); // fließender Sekundenzeiger
    raf = requestAnimationFrame(frame);
  };
  frame();
  return () => cancelAnimationFrame(raf);
}

// ---------- Aufbau ----------
export function mountClock(el, { style = 'both', seconds = false }) {
  el.replaceChildren();
  el.dataset.clock = style;
  const date = h('div', { class: 'clock-date' });
  let tickDigital = null;
  let stopAnalog = null;
  let simple = null;

  if (style === 'analog' || style === 'both') {
    const face = h('div', { class: 'clock-face' });
    el.append(face);
    stopAnalog = mountAnalog(face, seconds);
  }
  const text = h('div', { class: 'clock-text' });
  el.append(text);
  if (style === 'flip' || style === 'both') tickDigital = mountFlip(text, seconds);
  else if (style === 'simple') {
    simple = h('div', { class: 'clock-time' });
    text.append(simple);
  }
  text.append(date);

  let lastDate = '';
  const tick = () => {
    const now = new Date();
    if (tickDigital) tickDigital(now);
    if (simple) simple.textContent = now.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
    const d = dateText(now);
    if (d !== lastDate) { lastDate = d; date.textContent = d; }
  };
  tick();
  const timer = setInterval(tick, 250);
  return () => {
    clearInterval(timer);
    stopAnalog?.();
  };
}
