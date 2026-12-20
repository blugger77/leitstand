import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Lädt alle Integrationen aus diesem Ordner.
// Aufbau einer Integration:
//   export default {
//     id: 'name', name: 'Anzeigename', description: '…',
//     fields: [{ key, label, type: 'text'|'url'|'password'|'textarea'|'select'|'checkbox'|'number', secret, required, options, placeholder, help }],
//     metrics: [{ key, label }],      // wählbare Werte (Kachel-Dialog „Angezeigte Werte“)
//     setup: { where, steps: [], notes: [] },  // Einrichtung auf dem Zielsystem (Doku)
//     async fetch(config, ctx) { return { values: [{ key, label, value }] }; }
//   }
// ctx: { request, requestJson, joinUrl, format, baseUrl(config) }

const dir = path.dirname(fileURLToPath(import.meta.url));

export async function loadIntegrations() {
  const map = new Map();
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'index.js').sort();
  for (const file of files) {
    const mod = (await import(pathToFileURL(path.join(dir, file)).href)).default;
    if (!mod?.id || typeof mod.fetch !== 'function') {
      console.warn(`Integration ${file} übersprungen (id oder fetch fehlt)`);
      continue;
    }
    map.set(mod.id, mod);
  }
  return map;
}

export function describe(map) {
  return [...map.values()]
    .map(i => ({ id: i.id, name: i.name, description: i.description || '', fields: i.fields || [], metrics: i.metrics || [], setup: i.setup || null }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
