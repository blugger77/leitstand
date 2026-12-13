// Proxmox VE – benötigt ein API-Token (Rechenzentrum → Berechtigungen → API-Token, Rolle PVEAuditor reicht).
export default {
  id: 'proxmox',
  name: 'Proxmox VE',
  description: 'VMs, Container, CPU- und RAM-Auslastung eines Hosts.',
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
        { label: 'VMs', value: `${running(vms)} / ${vms.length}` },
        { label: 'LXC', value: `${running(lxc)} / ${lxc.length}` },
        { label: 'CPU', value: format.percent(cpu) },
        { label: 'RAM', value: maxmem ? format.percent(mem / maxmem * 100) : '–' }
      ]
    };
  }
};
