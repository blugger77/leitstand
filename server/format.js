// Einheitliche Formatierung aller Werte, damit jede Integration gleich aussieht.
const LOCALE = 'de-AT';

export function number(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '–';
  return n.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function percent(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '–';
  return `${number(n, digits)} %`;
}

export function bytes(value, digits = 1) {
  let n = Number(value);
  if (!Number.isFinite(n)) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (Math.abs(n) >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${number(n, i === 0 ? 0 : digits)} ${units[i]}`;
}

export function bitrate(bitsPerSecond, digits = 1) {
  let n = Number(bitsPerSecond);
  if (!Number.isFinite(n)) return '–';
  const units = ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s'];
  let i = 0;
  while (Math.abs(n) >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${number(n, i === 0 ? 0 : digits)} ${units[i]}`;
}

export function duration(seconds) {
  let s = Math.floor(Number(seconds));
  if (!Number.isFinite(s) || s < 0) return '–';
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  if (d > 0) return `${d} T ${h} Std`;
  if (h > 0) return `${h} Std ${m} Min`;
  return `${m} Min`;
}

export function date(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '–';
  return d.toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function apply(format, value) {
  switch ((format || '').trim()) {
    case 'number': return number(value);
    case 'decimal': return number(value, 1);
    case 'percent': return percent(value);
    case 'bytes': return bytes(value);
    case 'bitrate': return bitrate(value);
    case 'duration': return duration(value);
    case 'date': return date(value);
    default: return value === undefined || value === null ? '–' : String(value);
  }
}
