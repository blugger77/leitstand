// Zeitzone aus einer Adresse: Adresse → Koordinaten (Nominatim/OpenStreetMap oder eigener Nominatim-Server)
// → IANA-Zeitzone (offline über @photostructure/tz-lookup). Nur auf Knopfdruck; Ergebnisse werden zwischengespeichert,
// Anfragen an den Dienst höchstens eine pro Sekunde (Nutzungsregeln von Nominatim).
import tzlookup from '@photostructure/tz-lookup';

export function createGeo({ fail, T, logger, isUserError }) {
  const base = (process.env.GEOCODER_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
  const off = /^(0|off|false|no)$/i.test(process.env.GEOCODER || '');
  const cache = new Map();
  let last = 0;
  let chain = Promise.resolve();
  const wait = () => (chain = chain.then(async () => {
    const d = last + 1100 - Date.now();
    if (d > 0) await new Promise(r => setTimeout(r, d));
    last = Date.now();
  }));

  const tzAt = (lat, lon) => { try { return tzlookup(lat, lon); } catch { return ''; } };

  async function timezoneOf(address, lang = 'de') {
    const q = String(address || '').trim().replace(/\s+/g, ' ');
    if (!q) fail(T('Bitte zuerst eine Adresse eintragen'));
    if (q.length > 300) fail(T('Adresse zu lang'));
    if (off) fail(T('Die Adress-Suche ist abgeschaltet (GEOCODER=off)'));
    const key = `${lang}|${q.toLowerCase()}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 86400000) return hit.res;
    await wait();
    const url = `${base}/search?format=jsonv2&limit=5&addressdetails=0&accept-language=${encodeURIComponent(lang)}&q=${encodeURIComponent(q)}`;
    let list;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'Leitstand (Netzplan: Zeitzone zum Standort)', Accept: 'application/json' } });
      if (!r.ok) fail(T('Adress-Suche nicht erreichbar (HTTP {0})', r.status));
      list = await r.json();
    } catch (e) {
      if (isUserError(e)) throw e;
      logger?.warn?.('Adress-Suche:', e?.message || e);
      fail(T('Adress-Suche nicht erreichbar – hat der Leitstand Internetzugang?'));
    }
    const seen = new Set();
    const candidates = (Array.isArray(list) ? list : []).map(x => {
      const lat = Number(x.lat), lon = Number(x.lon);
      return { label: String(x.display_name || '').slice(0, 300), lat, lon, tz: Number.isFinite(lat) && Number.isFinite(lon) ? tzAt(lat, lon) : '' };
    }).filter(c => c.tz && !seen.has(`${c.label}|${c.tz}`) && seen.add(`${c.label}|${c.tz}`));
    const res = { candidates, source: base.replace(/^https?:\/\//, '') };
    cache.set(key, { at: Date.now(), res });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return res;
  }

  return { timezoneOf, source: () => base.replace(/^https?:\/\//, ''), enabled: () => !off };
}
