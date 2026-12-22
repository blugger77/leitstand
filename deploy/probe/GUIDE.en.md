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
| API | any values from a device's JSON or XML response (e.g. containers in Portainer, nodes in Proxmox) | authentication with key, token or password; ready-made templates under “Device profiles” |
| NTP | response time, offset against the probe's clock, stratum, source | optional maximum allowed offset; stratum 16 (not synchronised) counts as failure |
| DHCP | time until the offer (DHCPOFFER), offered address, gateway, DNS, lease | only in the probe's own network; with “Expected DHCP server” any other is reported as a **foreign DHCP server**; no address is requested |
| LDAP | bind and search, also Active Directory | without TLS, LDAPS or StartTLS; anonymous or with a user; filter in simple form `(attr=value)` |
| RADIUS | Access-Request with a test user (PAP, Message-Authenticator), reply signature | the probe must be entered as a client with the shared secret on the RADIUS server; “Expected: reject” only checks that the server answers |
| SMTP | greeting, EHLO, STARTTLS or SSL/TLS, certificate, optional login | no mail is sent |
| Port check (L4) | TCP: connection setup to the port (several attempts, time until accepted); UDP: packet to the port – rejection (ICMP “unreachable”) = closed; plus gateway and target by ping | only checks up to layer 4 – whether the service answers correctly is shown by the L7 tests |

**Templates:** “Tests › From template …” offers example tests (ping gateway, DNS ns1 with and without cache, filter works, website, speed test, SNMP for OPNsense/Cisco/Palo Alto, Portainer, Proxmox, Home Assistant, NTP1/NTP2, DHCP, LDAP/AD, RADIUS, SMTP). Pick one, adjust addresses and credentials, save. Each of your own tests can be cloned with “Copy …” – stored credentials are carried over.

**Test packages:** Several tests can be grouped into a package and assigned to probes, locations or location groups in one step (Probes › Test packages). For values that differ per site there are placeholders: `{gateway}` (the probe's gateway), `{dns1}` and `{dns2}` (the probe's DNS servers) – each probe fills in its own.


**Layers (DNS, HTTP, NTP, LDAP, RADIUS, SMTP):** With “Measure layers” (default: on) the probe additionally pings the local **gateway** on the way to the target and the **target** itself (L3) and times the **TCP connection** to the port (L4); L7 is the actual query. In the chart a strip per layer shows when it was reachable, below it the **time breakdown** stacked (e.g. for HTTP: DNS, TCP setup, TLS, waiting for the first byte, transfer; for DNS: network and processing in the server) – switchable to lines per layer. When a test fails, it says which layer is failing (gateway, L3, L4 or L7). Some targets never answer ping – L3 then stays red although the service works. The time breakdown is available for ranges up to 48 hours; beyond that the chart shows the lines.

**DHCP test:** the probe needs root rights for this (port 68) and only measures the network it is in itself.

### DNS: what do I measure with what?

The probe asks the question itself (own DNS client, without the operating system cache and without search domain) and measures the time until the answer.

| Goal | Name | Type | DNS server | Setting |
|---|---|---|---|---|
| response time of your own resolver | example.com | A | 192.168.5.53 | – |
| real resolution time out to the internet | example.com | A | 192.168.5.53 | Measure without cache |
| own zone is served | my.home | SOA | 192.168.5.53 or .54 | – |
| a record is correct | nas.my.home | A | 192.168.5.53 | Expected: 192.168.5. |
| filter blocks a domain | blocked domain | A | 192.168.5.53 | Expected: NXDOMAIN |
| comparison with public DNS | example.com | A | 1.1.1.1 | – |

- **Expected answer** is part of the answer (e.g. an IP) or a response code: `NXDOMAIN`, `REFUSED`, `SERVFAIL`, `NOERROR`.
- **Blocked names:** if a name is blocked by the filter, ns1 answers NXDOMAIN – a test on it fails although DNS works. Use a name that is surely not blocked for response time; *DNS › Filter › “Why blocked?”* shows whether a name is blocked.
- **Timeout:** wrong IP, port 53 closed in the firewall, or the server does not let the probe ask (*DNS › Server › Settings › “Queries allowed from” / “Recursion allowed from”*).
- **REFUSED:** the probe may not ask the server or it is not responsible for the zone. **SERVFAIL:** forwarder unreachable or DNSSEC error.

### API: values from JSON or XML

The API test calls an address of the device (GET, POST or PUT) and takes single values from the response.

- **Pick a template** (Portainer, Proxmox VE, OPNsense, Home Assistant) or define it yourself. Under *Probes › Device profiles* you can create your own templates or copy built-in ones.
- **Authentication:** key in a header (e.g. `X-API-Key` for Portainer, `Authorization` with prefix `PVEAPIToken=` for Proxmox), bearer token (Home Assistant), user and password (OPNsense: API key and secret) or key in the URL. The key is stored encrypted and never shown in the browser. Create a read-only key on the device.
- **View response:** “Fetch response from the probe” lets the probe query the device once (it reaches it, Leitstand often does not) and shows the response as a tree. A click creates a value, “+ from all” takes the value from all entries of a list. Alternatively paste an example response.
- **Paths:** `data.cpu` (sub-object), `[0]` (one entry), `[*]` (all), `[?status=online]` or `[?status!=online]` (filter). XML is read like JSON: attributes with `@`, text with `#text`.
- **Values:** number, counter (becomes “per second”) or text; aggregate several matches (sum, average, smallest, largest, count); factor and unit; “divided by” for shares (e.g. memory used ÷ total × 100 = %); warning and error above or below a threshold, for text the allowed values.

### SNMP: own OIDs and device profiles

Besides the interfaces an SNMP test can query own values – single OIDs (get) or whole tables (walk, e.g. CPU per core aggregated). Profiles for Cisco (CPU, memory), Palo Alto (sessions, management and data plane CPU) and net-snmp/OPNsense (CPU, load, memory) are included.

- **Fetch interfaces from the probe** lists all interfaces of the device to tick.
- **Explore OIDs** lets the probe query a subtree (e.g. `1.3.6.1.4.1.9` for Cisco); “+” creates a value, “+ table” aggregates a column.
- **Do not query interfaces** for devices where only your own values matter.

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

## Thresholds, alerts, KPIs, forecast

- **Threshold profiles** (*Probes › Threshold profiles*): warning, error, direction, loss, alert delay and all-clear delay for many tests at once. Fields left empty in the test come from the profile.
- **Alert delay:** the threshold must be violated this long without interruption before an alert is raised – short spikes trigger nothing. **All-clear delay:** everything must be OK again this long before the alert ends – so alerts do not flap.
- **Alerts** (*Probes › Alerts*): active and past alerts with duration and peak. Notification by mail or push does not exist yet.
- **Forecast:** switch on “Forecast” in the history – trend line with spread band into the future, plus “warning in about …”.
- **KPIs:** switch the history to “KPIs” – hourly, daily or weekly maximum (or average, min) with violations and a forecast of the next periods. Hourly values are kept 400 days; with “Keep hourly values only” Leitstand keeps no single values beyond 2 hours for that test.

### Own charts and sums

*Probes › Charts* shows any series together: probe, test and – for SNMP – interface with inbound, outbound, in + out or utilisation, for API/SNMP also own values. Two units get one axis each. Series with the same sum name and the same unit are added – so the ISP interfaces of two devices form one combined curve (sum only at times where all series have a value). Interface values exist for the raw data retention (default 14 days).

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
- **Update the agent:** by default the probes fetch a new version after a Leitstand update themselves (*Setup › Update agents automatically*). Manually: “Update agent” at the probe – while it runs, the probe shows “Update running …”. The probe verifies the checksum, restarts and keeps the previous version: if the new one does not start cleanly three times, it returns to the previous one by itself and does not retry that version automatically (“Try again” in Leitstand).
- **Buffer:** the dashboard shows per probe how many measurements have not been transferred yet. After an outage the number goes down by itself.
- **Clock:** measurements need a correct clock. In an LXC it comes from the Proxmox host; “clock not synchronised” means: check NTP on the host or machine.

## Replace or remove a probe

- **Rebuilt:** at the probe “Set up again …” → run the new command. Measurements in Leitstand are kept.
- **Key lost or device stolen:** “Set up again …” with “Revoke current key immediately” – the old probe is rejected at once. Or set the probe to “Disabled”.
- **Remove:** delete the probe in Leitstand (with all measurements), then delete the container on the Proxmox host: `pct stop <CTID> && pct destroy <CTID>`.

## Resources

- Probe: 1 CPU, 512 MB, 4 GB disk are enough for many tests. The buffer is limited to 300 MB; above that the probe discards the oldest measurements.
- Leitstand: single values are kept 14 days (configurable), hourly values about a year.
