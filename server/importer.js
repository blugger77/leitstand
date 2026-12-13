import YAML from 'yaml';
import { transaction } from './db.js';
import { encrypt } from './security.js';

// Übernimmt eine bestehende GetHomepage-Konfiguration (settings.yaml, services.yaml, bookmarks.yaml).
// Widgets werden verschlüsselt als "Altkonfiguration" gespeichert, damit sie später
// automatisch in passende Leitstand-Integrationen umgewandelt werden können.

function parse(text, name) {
  if (!text || !String(text).trim()) return null;
  try { return YAML.parse(text); } catch (err) { throw new Error(`${name}: ${err.message}`); }
}

// [{ "Gruppe": value }] oder { "Gruppe": value } -> [[name, value], …]
function entries(node) {
  if (!node) return [];
  if (Array.isArray(node)) {
    return node.flatMap(item => (item && typeof item === 'object') ? Object.entries(item) : []);
  }
  if (typeof node === 'object') return Object.entries(node);
  return [];
}

const clean = s => String(s ?? '').trim();
const safeUrl = u => (/^https?:\/\//i.test(clean(u)) ? clean(u) : '');

export function importHomepage(db, key, files, { replace = false } = {}) {
  const settings = parse(files.settings, 'settings.yaml') || {};
  const services = parse(files.services, 'services.yaml');
  const bookmarks = parse(files.bookmarks, 'bookmarks.yaml');
  if (!services && !bookmarks) throw new Error('Mindestens services.yaml oder bookmarks.yaml wird benötigt');

  // Layout: Gruppe -> { tab, style, columns } und Reihenfolge
  const layout = new Map();
  const tabOrder = [];
  for (const [name, opts] of entries(settings.layout)) {
    const o = opts || {};
    const tab = clean(o.tab) || null;
    layout.set(clean(name), { tab, style: o.style === 'row' ? 'row' : 'column', columns: Number(o.columns) || 4, order: layout.size });
    if (tab && !tabOrder.includes(tab)) tabOrder.push(tab);
  }
  const tabColumns = settings.fiveColumns ? 5 : 4;

  // Gruppen einsammeln (inkl. Untergruppen, die flach übernommen werden)
  const groups = [];
  const addServiceGroup = (name, list) => {
    const group = { name: clean(name), kind: 'service', items: [] };
    groups.push(group);
    for (const [itemName, value] of entries(list)) {
      if (Array.isArray(value)) addServiceGroup(itemName, value);
      else group.items.push({ name: clean(itemName), ...(value || {}) });
    }
  };
  for (const [name, list] of entries(services)) addServiceGroup(name, list);
  for (const [name, list] of entries(bookmarks)) {
    const items = entries(list).map(([n, v]) => ({ name: clean(n), ...((Array.isArray(v) ? v[0] : v) || {}) }));
    groups.push({ name: clean(name), kind: 'bookmark', items });
  }

  // Reihenfolge wie im Layout, unbekannte Gruppen hinten anstellen
  groups.sort((a, b) => (layout.get(a.name)?.order ?? 1e6) - (layout.get(b.name)?.order ?? 1e6));
  const fallbackTab = tabOrder.length ? 'Weitere' : 'Start';

  const report = { tabs: 0, groups: 0, services: 0, bookmarks: 0, widgets: {} };

  transaction(db, () => {
    if (replace) db.exec('DELETE FROM tabs');
    if (replace) {
      const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      if (settings.title) setSetting.run('title', JSON.stringify(String(settings.title)));
      setSetting.run('newTab', JSON.stringify((settings.target || '_blank') === '_blank'));
    }

    const tabIds = new Map();
    let tabSort = db.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM tabs').get().m + 1;
    const getTab = name => {
      if (tabIds.has(name)) return tabIds.get(name);
      const existing = replace ? null : db.prepare('SELECT id FROM tabs WHERE name = ?').get(name);
      let id = existing?.id;
      if (!id) {
        id = Number(db.prepare('INSERT INTO tabs (name, sort, columns) VALUES (?, ?, ?)').run(name, tabSort++, tabColumns).lastInsertRowid);
        report.tabs++;
      }
      tabIds.set(name, id);
      return id;
    };
    tabOrder.forEach(getTab);

    const insertGroup = db.prepare('INSERT INTO groups (tab_id, name, sort, layout, columns) VALUES (?, ?, ?, ?, ?)');
    const insertTile = db.prepare(`INSERT INTO tiles
      (group_id, kind, name, description, url, icon, new_tab, sort, monitor, monitor_url, insecure, legacy_type, legacy_enc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const groupSort = new Map();

    for (const g of groups) {
      if (!g.items.length) continue;
      const lay = layout.get(g.name) || {};
      const tabId = getTab(lay.tab || fallbackTab);
      const sort = groupSort.get(tabId) ?? db.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM groups WHERE tab_id = ?').get(tabId).m + 1;
      groupSort.set(tabId, sort + 1);
      const groupId = Number(insertGroup.run(tabId, g.name, sort, lay.style || 'column', lay.columns || 4).lastInsertRowid);
      report.groups++;

      g.items.forEach((item, idx) => {
        const url = safeUrl(item.href);
        let monitor = 'none';
        let monitorUrl = '';
        if (item.siteMonitor) { monitor = 'http'; monitorUrl = safeUrl(item.siteMonitor); }
        else if (item.ping) { monitor = 'ping'; monitorUrl = clean(item.ping); }
        const widget = item.widget || (Array.isArray(item.widgets) ? item.widgets[0] : null);
        const legacyType = widget?.type ? clean(widget.type) : null;
        if (legacyType) report.widgets[legacyType] = (report.widgets[legacyType] || 0) + 1;
        // GetHomepage prüft Zertifikate beim siteMonitor nicht – gleiches Verhalten übernehmen
        const newTab = item.target ? (item.target === '_blank' ? 1 : 0) : null;
        insertTile.run(
          groupId, g.kind, item.name || '–', clean(item.description), url, clean(item.icon),
          // GetHomepage prüft Zertifikate beim siteMonitor nicht – gleiches Verhalten übernehmen
          newTab, idx, monitor, monitorUrl, monitor === 'http' ? 1 : 0, legacyType, widget ? encrypt(key, widget) : null
        );
        report[g.kind === 'bookmark' ? 'bookmarks' : 'services']++;
      });
    }
  });

  return report;
}
