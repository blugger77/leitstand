// „Netz anpingen“ und „Erreichbarkeit prüfen“ als Quelle für den Abgleich.
// Wird nicht abgefragt: Die Ergebnisse der Pings landen als Beobachtungen in einer eigenen Integration je Bereich
// und erscheinen dort als Befunde (in Benutzung, aber nicht im Plan / im Plan frei).
export const NAME = 'Ping';
export const HIDDEN = true;
export const DESCRIPTION = 'Ergebnisse von „Netz anpingen“ und „Erreichbarkeit prüfen“';
export const SOURCES = {
  ping: { name: 'Ping', label: 'Ping', help: 'Wird nicht abgefragt – Ergebnisse kommen von „Netz anpingen“ und „Erreichbarkeit prüfen“', short: 'Ping', type: 'addresses', attrs: ['hostname', 'status'], usage: true, passive: true, defaults: { every: 0, mode: 'observe' } }
};
export const FIELDS = [];
export const HINT = '';
export function createClient() {
  return { async ping() { return { items: [] }; } };
}
