// Proxmox VE als Quelle für das Geräte-Monitoring: Hosts (Nodes), VMs und LXC-Container mit Zustand und Auslastung.
// Nur lesen: API-Token mit der Rolle PVEAuditor am Pfad „/“ – kein Root-Zugang, kein SSH.
// Liefert keine Adressen für den Abgleich (keine Quellen), nur Geräte (devices()).
export const NAME = 'Proxmox VE';
export const DESCRIPTION = 'Proxmox VE: Hosts, VMs und Container für das Geräte-Monitoring';
export const SOURCES = {};
export const FIELDS = [
  { key: 'url', label: 'Proxmox-Adresse (mit Port 8006)', placeholder: 'https://192.168.1.5:8006', required: true },
  { key: 'tokenId', label: 'Token-ID', placeholder: 'leitstand@pve!monitor', required: true },
  { key: 'secret', label: 'Token-Secret', secret: true },
  { key: 'insecure', label: 'Zertifikat nicht prüfen (selbst signiert)', type: 'checkbox' }
];
export const HINT = 'Proxmox: Datacenter → Permissions → API Tokens. Eigenen Benutzer (z. B. leitstand@pve) mit Token anlegen und am Pfad „/“ die Rolle PVEAuditor (nur lesen) geben, Propagate an. Ohne Rechte am Pfad „/“ liefert Proxmox leere Listen.';

export function validate(cfg) {
  if (!cfg.tokenId || !cfg.secret) return 'Token-ID und Token-Secret angeben';
  if (!/^[^@\s]+@[^!\s]+![^\s]+$/.test(String(cfg.tokenId))) return 'Token-ID im Format benutzer@realm!token';
  return '';
}

const clean = v => String(v ?? '').trim().slice(0, 120);
const num = v => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
const pct = (a, b) => (num(a) !== null && num(b) ? Math.round((a / b) * 1000) / 10 : null);

export function createClient(cfg, { request }) {
  if (!cfg?.url) throw new Error('URL fehlt');
  const base = String(cfg.url).replace(/\/+$/, '');
  const headers = { Authorization: `PVEAPIToken=${cfg.tokenId}=${cfg.secret}` };
  async function get(path) {
    const res = await request(`${base}/api2/json${path}`, { headers, insecure: !!cfg.insecure, timeout: 20000, maxBytes: 20_000_000 });
    if (res.status === 401) throw new Error('Token abgelehnt – Token-ID und Secret prüfen');
    if (res.status === 403) throw new Error('Keine Rechte – Rolle PVEAuditor am Pfad „/“ geben');
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    return res.json()?.data;
  }
  return {
    async devices() {
      const [res, status, ver] = await Promise.all([get('/cluster/resources'), get('/cluster/status').catch(() => []), get('/version').catch(() => null)]);
      const list = Array.isArray(res) ? res : [];
      const ips = new Map((Array.isArray(status) ? status : []).filter(x => x.type === 'node').map(x => [x.name, String(x.ip || '')]));
      const items = [];
      for (const r of list) {
        if (r.type === 'node') {
          items.push({
            key: `node/${r.node}`, mac: '', name: clean(r.node), kind: 'host', vendor: 'Proxmox', model: 'Proxmox VE', serial: '',
            ip: ips.get(r.node) || '', firmware: ver?.version ? `PVE ${ver.version}` : '', update: '',
            online: r.status === 'online', state: r.status === 'online' ? 1 : 0, uptime: num(r.uptime), cpu: r.cpu !== undefined ? Math.round(r.cpu * 1000) / 10 : null,
            mem: pct(r.mem, r.maxmem), temp: null, clients: null, ports: [], lldp: [], parent: '', parent_port: null,
            extra: { maxcpu: num(r.maxcpu), maxmem: num(r.maxmem), disk: pct(r.disk, r.maxdisk) }
          });
        } else if ((r.type === 'qemu' || r.type === 'lxc') && !r.template) {
          items.push({
            key: `${r.type}/${r.vmid}`, mac: '', name: clean(r.name || `${r.type} ${r.vmid}`), kind: r.type === 'qemu' ? 'vm' : 'lxc', vendor: 'Proxmox', model: r.type === 'qemu' ? 'VM' : 'LXC', serial: '',
            ip: '', firmware: '', update: '', online: r.status === 'running', state: r.status === 'running' ? 1 : 0, uptime: num(r.uptime),
            cpu: r.cpu !== undefined ? Math.round(r.cpu * 1000) / 10 : null, mem: pct(r.mem, r.maxmem), temp: null, clients: null, ports: [], lldp: [],
            parent: `node/${r.node}`, parent_port: null, extra: { vmid: num(r.vmid), status: String(r.status || ''), maxmem: num(r.maxmem), tags: String(r.tags || '').slice(0, 120) }
          });
        }
      }
      return { items, note: `${items.filter(i => i.kind === 'host').length} Hosts, ${items.filter(i => i.kind !== 'host').length} VMs/LXC` };
    }
  };
}
