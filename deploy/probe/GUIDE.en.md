# Leitstand Probes

A **probe** is a small measuring point at a site: an LXC on Proxmox or any Debian/Ubuntu machine running the Leitstand probe agent. It measures from that site's point of view (ping, DNS, traceroute, HTTP) and reports the results to Leitstand.

- The probe **always** opens the connection itself (HTTPS, outbound). Leitstand never needs to reach the probe – nothing has to be opened inbound at the site.
- All results are stored **on the probe** first (its own small database) and are only deleted once Leitstand has confirmed them. If the line or Leitstand is down, the probe catches up later (default: up to 30 days).
- The agent runs as its own user **without root**; for ping and traceroute the service only gets `CAP_NET_RAW`.

## Set up the first probe

1. In Leitstand: **Network plan › Probes › Setup › Create probe …** – choose name, tenant and site.
2. Leitstand shows two commands with a **one-time code** (valid 24 hours, for one setup only). The first is for the **Proxmox host** (web UI › node › Shell): it creates an unprivileged Debian LXC and sets up the agent in it. The second only sets up the agent, directly on a **Debian/Ubuntu machine** (e.g. Raspberry Pi, VM at the site).
3. Run the command as root. For the LXC the script asks for container ID, IP, VLAN etc. (suggestion in brackets, Enter accepts).
4. After about a minute the probe reports in Leitstand (green dot) and shows its **position in the network**: internal addresses, gateway, DNS servers, public address, provider and approximate location.

Suggestion for the first probe in your own network (same network as ns1/ns2):

```
Container ID: next free · Hostname: probe1 · IP: 192.168.5.60/24 · VLAN: 5
1 CPU · 512 MB · 4 GB · DNS server: 192.168.5.53
```

Without questions (everything given):

```
bash <(curl -fsSL 'https://leitstand.example/probe-install/<CODE>/get.sh') --yes --ctid 160 --hostname probe1 --ip 192.168.5.60/24 --gw 192.168.5.1 --vlan 5
```

## Tests

Under **Probes › Tests** you define what is measured and assign it – to single probes, sites, site groups or all probes (of the tenant).

| Test | measures | Notes |
|---|---|---|
| Ping | round-trip time, packet loss, jitter | e.g. 10 packets per run; thresholds for time and loss |
| DNS | response time of a specific DNS server, response code, answer | the probe asks the server **directly** (not via its own resolver – no cache on the probe). “Measure without cache” asks a random name below the domain: the server really has to resolve |
| HTTP | times for DNS, connect, TLS, first byte, total; status; certificate | optionally expected status and text that must appear |
| Traceroute | path to the target (mtr), loss and time per hop | path changes are shown; interval from 5 minutes |
| SNMP | throughput in/out, utilisation, errors and status per interface of router, firewall, switch | v2c or v3; without a selection all connected interfaces; interval from 1 minute |
| Probe to probe | round-trip time, loss, jitter, reordered packets between two probes (UDP) | the peer only answers signed packets from other probes |
| Speed test | download, upload, idle latency | against speed.cloudflare.com (or your own server); loads the line – measure rarely |

### SNMP: compare the line with the measurements

The probe polls router, firewall or switch at the site via SNMP (interface counters like Cacti). In the history of any other test the **utilisation of an interface can be shown behind it** (“Compare with utilisation”) – so you can see whether bad ping or DNS values coincide with a full line. The dashboard shows under **Links** the most utilised interface per device.

- **On the device** allow read access only, and only for the probe's IP: Cisco e.g. `snmp-server community <community> RO <ACL>` or an SNMPv3 user with `priv`; Palo Alto under *Device › Setup › Operations › SNMP Setup* (and SNMP in the interface's management profile); OPNsense via the **os-net-snmp** plugin (*Services › Net-SNMP*).
- **Credentials** (community, passwords) are stored encrypted by Leitstand, never shown in the browser and only passed to the probe over the encrypted connection. On the probe they never appear on the command line.
- **Probes before agent 1.1** need the package once: `pct exec <CTID> -- apt-get install -y snmp`.
- Without an interface selection the probe takes all **connected** interfaces (at most 64). For switches better list the uplinks, e.g. `Gi1/0/1, Gi1/0/2`.

### Probe to probe

Every probe answers packets from other probes on **UDP 8862** (setup, 0 = off) – only if they are signed with Leitstand's shared key, and at most 200 per second. The answer is never larger than the request.

- In your own network “internal address of the peer” is enough.
- Between sites: via VPN the internal address, otherwise “public address” – then forward UDP 8862 to the probe at the peer's site (ideally restrict the source to the public address of the measuring probe).

### Speed test

Measures download, upload and idle latency against speed.cloudflare.com (or your own server). During the measurement the line is fully loaded; the dialog shows the data volume per day. Default: hourly with 25 MB download and 10 MB upload.

Probes pick up new or changed tests with their next report (default: every minute).

## Make it reachable from outside (remote sites)

For probes **in your own network** nothing is needed. For probes at other sites Leitstand has to be reachable from the internet – but **only** for the probes:

| Path | used for |
|---|---|
| `/api/probe-agent/` | probe reports (key per probe) |
| `/probe-install/` | setup with the one-time code (only needed during setup) |

Everything else – login, start page, network plan – stays internal. Both paths only know the one-time code or the key of the respective probe (stored in Leitstand only as a hash), limit failed attempts per address (20 in 15 minutes) and reveal nothing else.

### Nginx Proxy Manager

1. **Hosts › Proxy Hosts › Add Proxy Host** – a name only for the probes, e.g. `probes.example.com` (DNS record pointing to your public address).
2. Scheme/Forward hostname/Port: like your Leitstand (e.g. `http`, `192.168.11.11`, `3000`).
3. Enable **Block Common Exploits**; websockets are not needed.
4. Tab **SSL**: request a Let's Encrypt certificate, enable **Force SSL** and **HTTP/2**.
5. Tab **Advanced** – let only the two paths through, reject everything else:

```
if ($request_uri !~ ^/(api/probe-agent/|probe-install/)) { return 404; }
client_max_body_size 16m;
```

6. In Leitstand under **Probes › Setup** enter the public address: `https://probes.example.com` (with port if it is not 443). When setting up a probe at another site, the command then uses this address.

Check from outside (e.g. phone without Wi-Fi):

```
curl -s https://probes.example.com/            # → 404
curl -s https://probes.example.com/api/probe-agent/v1/x   # → {"error":"unbekannt"}
```

### Own port via OPNsense (port forward to Nginx Proxy Manager)

If port 443 is already taken or the probes should get a port of their own – e.g. **8443** from outside to Nginx Proxy Manager at **192.168.5.2**:

1. **OPNsense › Firewall › NAT › Port Forward › Add:** interface WAN, protocol TCP, destination *WAN address*, destination port **8443**, redirect to **192.168.5.2** port **443**. Let OPNsense create the matching firewall rule. Optionally restrict the source to the addresses of your sites.
2. **Nginx Proxy Manager:** proxy host as above (own name, only the two paths, Advanced entry). It keeps listening on 443 – 8443 only exists outside.
3. **Certificate:** Let's Encrypt checks via HTTP on port 80. If that is not open from outside, choose **DNS Challenge** for the certificate in Nginx Proxy Manager (access at the domain's DNS provider) or use an existing wildcard certificate.
4. **Path to Leitstand:** Nginx Proxy Manager must reach Leitstand (e.g. 192.168.11.11 on Leitstand's port) – rule on OPNsense from network 192.168.5.0/24 to this address and port.
5. **In Leitstand** under Probes › Setup enter the public address: `https://probes.example.com:8443` (with port).

When setting up a probe you then choose “in your own network” (directly to Leitstand) or “at another site” (via the public address). The first probe in your own network needs none of this.

### OPNsense

- Port 443 points to Nginx Proxy Manager via port forward (NAT › Port Forward) – usually already in place.
- Optionally: allow only the public addresses of your sites as source in that rule (alias), if they have fixed addresses.
- Leitstand itself gets **no** port forward of its own – only Nginx Proxy Manager talks to it.

### Self-signed certificate (internal only)

If the probes reach Leitstand only through a self-signed certificate, tick “Leitstand has a self-signed certificate” in the setup dialog. The probe remembers the fingerprint during setup and afterwards accepts **only exactly this certificate**. If the certificate is renewed, set the probe up again.

## Operation

- **Status in the container:** `systemctl status leitstand-probe` · log: `journalctl -u leitstand-probe -f`
- **Show:** `runuser -u leitstand-probe -- python3 /opt/leitstand-probe/probe-agent.py info` (Leitstand, buffer, clock, tools)
- **Update the agent:** in Leitstand at the probe “Update agent”. The probe fetches the new version with its next report, verifies the checksum and restarts.
- **Buffer:** the dashboard shows per probe how many measurements have not been transferred yet. After an outage the number goes down by itself.
- **Clock:** measurements need a correct clock. In an LXC it comes from the Proxmox host; “clock not synchronised” means: check NTP on the host or machine.

## Replace or remove a probe

- **Rebuilt:** at the probe “Set up again …” → run the new command. Measurements in Leitstand are kept.
- **Key lost or device stolen:** “Set up again …” with “Revoke current key immediately” – the old probe is rejected at once. Or set the probe to “Disabled”.
- **Remove:** delete the probe in Leitstand (with all measurements), then delete the container on the Proxmox host: `pct stop <CTID> && pct destroy <CTID>`.

## Resources

- Probe: 1 CPU, 512 MB, 4 GB disk are enough for many tests. The buffer is limited to 300 MB; above that the probe discards the oldest measurements.
- Leitstand: single values are kept 14 days (configurable), hourly values about a year.
