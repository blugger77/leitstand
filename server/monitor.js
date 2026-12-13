import { execFile } from 'node:child_process';
import { request } from './http.js';

// Erreichbarkeitsprüfung per HTTP oder Ping.
// Ergebnis: { state: 'up' | 'down', ms, detail }

export async function checkHttp(url, insecure) {
  try {
    const res = await request(url, { method: 'GET', timeout: 6000, insecure, maxBytes: 200_000 });
    // 401/403 heißt: Dienst antwortet, verlangt nur Anmeldung -> erreichbar
    const up = res.status < 400 || res.status === 401 || res.status === 403;
    return { state: up ? 'up' : 'down', ms: res.ms, detail: `HTTP ${res.status}` };
  } catch (err) {
    return { state: 'down', ms: null, detail: err.message };
  }
}

const HOST_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9.\-:]*$/;

export function hostFromTarget(target) {
  if (!target) return '';
  try { return new URL(target).hostname; } catch { return String(target).trim(); }
}

export function checkPing(target) {
  const host = hostFromTarget(target);
  if (!HOST_PATTERN.test(host)) return Promise.resolve({ state: 'down', ms: null, detail: 'Ungültiger Host' });
  return new Promise(resolve => {
    execFile('ping', ['-c', '1', '-W', '2', host], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve({ state: 'down', ms: null, detail: 'Keine Antwort' });
      const match = /time[=<]\s*([\d.]+)\s*ms/i.exec(stdout);
      const ms = match ? Math.round(Number(match[1])) : null;
      resolve({ state: 'up', ms, detail: 'Ping' });
    });
  });
}

export function checkTile(tile) {
  const target = tile.monitor_url || tile.url;
  if (!target) return Promise.resolve({ state: 'down', ms: null, detail: 'Kein Ziel angegeben' });
  if (tile.monitor === 'ping') return checkPing(target);
  return checkHttp(target, !!tile.insecure);
}
