// Proxmox VE – benötigt ein API-Token (Rechenzentrum → Berechtigungen → API-Token, Rolle PVEAuditor reicht).
export default {
  id: 'proxmox',
  name: 'Proxmox VE',
  description: 'VMs, Container, CPU- und RAM-Auslastung eines Hosts.',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'vms', label: 'VMs (laufend / gesamt)' },
    { key: 'lxc', label: 'LXC (laufend / gesamt)' },
    { key: 'resources.cpu', label: 'CPU' },
    { key: 'resources.mem', label: 'RAM' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Proxmox VE (Datacenter → Permissions)',
    steps: [
      'Users → Add: eigenen Benutzer anlegen, z. B. `leitstand`, Realm „Proxmox VE authentication server“ (`pve`). Ein Passwort ist nicht nötig.',
      'API Tokens → Add: Benutzer wählen, Token-ID z. B. `dashboard`. Das Secret wird nur einmal angezeigt – gleich kopieren.',
      'Permissions → Add → API Token Permission: Path `/`, Token `leitstand@pve!dashboard`, Role **PVEAuditor** (nur lesen), Propagate angehakt.',
      'In Leitstand: Token-ID `leitstand@pve!dashboard` und das Secret eintragen. URL mit Port 8006.'
    ],
    notes: ['Fehlen die Rechte am Pfad `/`, liefert Proxmox keine Fehlermeldung, sondern einfach leere Listen (0 VMs).', 'Bei mehreren Nodes ohne Angabe von „Node“ werden alle zusammengezählt.']
  },
  fields: [
    { key: 'url', label: 'Proxmox-URL', type: 'url', placeholder: 'https://192.168.1.5:8006', help: 'Leer = Link der Kachel' },
    { key: 'tokenId', label: 'Token-ID', type: 'text', required: true, placeholder: 'leitstand@pve!dashboard' },
    { key: 'secret', label: 'Token-Secret', type: 'password', secret: true, required: true },
    { key: 'node', label: 'Node (optional)', type: 'text', placeholder: 'proxmox', help: 'Leer = alle Nodes zusammen' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const res = await requestJson(joinUrl(baseUrl(cfg), '/api2/json/cluster/resources'), {
      headers: { Authorization: `PVEAPIToken=${cfg.tokenId}=${cfg.secret}` },
      insecure: !!cfg.insecure
    });
    const items = (res.data || []).filter(r => !cfg.node || r.node === cfg.node);
    const vms = items.filter(r => r.type === 'qemu' && !r.template);
    const lxc = items.filter(r => r.type === 'lxc' && !r.template);
    const nodes = items.filter(r => r.type === 'node' && r.status === 'online');
    const cpu = nodes.length ? nodes.reduce((s, n) => s + (n.cpu || 0), 0) / nodes.length * 100 : null;
    const mem = nodes.reduce((s, n) => s + (n.mem || 0), 0);
    const maxmem = nodes.reduce((s, n) => s + (n.maxmem || 0), 0);
    const running = list => list.filter(r => r.status === 'running').length;
    return {
      values: [
        { key: 'vms', label: 'VMs', value: `${running(vms)} / ${vms.length}` },
        { key: 'lxc', label: 'LXC', value: `${running(lxc)} / ${lxc.length}` },
        { key: 'resources.cpu', label: 'CPU', value: format.percent(cpu) },
        { key: 'resources.mem', label: 'RAM', value: maxmem ? format.percent(mem / maxmem * 100) : '–' }
      ]
    };
  }
};
