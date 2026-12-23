# Leitstand Probes

A **probe** is a small measuring point at a site: an LXC on Proxmox or any Debian/Ubuntu machine running the Leitstand probe agent. It measures from that site's point of view – from pinging the gateway to logging in at the domain controller – and reports the results to Leitstand. This guide explains everything in the Probes area: setup, tests, layers, charts, thresholds, baseline, KPIs, data retention and operation.

## Overview: how it fits together

```
Probe (at the site)                              Leitstand
  measures on schedule ──►  own small database  ──HTTPS, outbound──►  stores, evaluates, displays
                            (buffer until ack)   ◄── tests, settings, jobs ──
```

- The probe **always opens the connection itself** (HTTPS, outbound). Leitstand never needs to reach the probe – nothing has to be opened inbound at the site (exception: "probe to probe", see below).
- With every report (default: every minute) the probe fetches the **tests** assigned to it and delivers the **results**. New or changed tests therefore apply after a minute at the latest.
- All results are kept **on the probe** first and only deleted once Leitstand has confirmed them. If the line or Leitstand is down, the probe catches up afterwards (up to 30 days, at most 300 MB).
- Leitstand evaluates every result as it arrives (thresholds, baseline, alert) and condenses it into hourly values.
- The agent runs as its own user **without root**; the service only gets the `CAP_NET_RAW` capability (for ping, traceroute and reading DHCP replies).
- Credentials (SNMP community, API keys, passwords, shared secrets) are stored **encrypted**, never shown in the browser and only handed to the probe over the encrypted connection.

## Setting up the first probe

1. In Leitstand: **Network plan › Probes › Setup › Add probe …** – choose name, tenant and site.
2. Leitstand shows three commands with a **one-time code** (valid 24 hours, one setup only). The first is for the **Proxmox host** (web UI › node › Shell): it creates an unprivileged Debian LXC and installs the agent in it. The second only installs the agent, directly on a **Debian/Ubuntu machine** (e.g. Raspberry Pi, VM at the site). The third starts the probe as a **Docker container** (see below).
3. Run the command as root. For the LXC the script asks for container ID, IP, VLAN etc. (suggestion in square brackets, Enter accepts).
4. After about a minute the probe reports in (green dot) and shows its **position in the network**: internal addresses, gateway, DNS servers, public address, provider and approximate location.

Suggestion for the first probe in your own network (same network as ns1/ns2):

```
Container ID: next free · hostname: probe1 · IP: 192.168.5.60/24 · VLAN: 5
1 CPU · 512 MB · 4 GB · DNS server: 192.168.5.53
```

Without questions (everything given):

```
bash <(curl -fsSL 'https://leitstand.example/probe-install/<CODE>/get.sh') --yes --ctid 160 --hostname probe1 --ip 192.168.5.60/24 --gw 192.168.5.1 --vlan 5
```

### As a Docker container (Opengear, NAS, Docker host)

The image `ghcr.io/blugger77/leitstand-probe` (amd64 and arm64) contains the agent with all tools. It suits devices that are at the site anyway and can run containers: **Opengear Operations Manager** (OM1200/OM2200, x86 with Docker), a NAS or any Docker host. Older Opengear console servers (ACM7000, IM7200, CM7100) have no Docker.

```
docker rm -f leitstand-probe 2>/dev/null
docker run -d --name leitstand-probe --restart unless-stopped \
  --network host --cap-add NET_RAW -v leitstand-probe:/data \
  -e LEITSTAND_URL='https://leitstand.example' -e LEITSTAND_CODE='<CODE>' \
  ghcr.io/blugger77/leitstand-probe:latest
```

- **`--network host`:** the probe measures from the device's network – with its addresses, gateway and DNS servers. In Docker's own network, gateway and DHCP tests would be meaningless.
- **Rights:** the container starts as root, but the agent inside runs as its own user and only gets `CAP_NET_RAW` (ping, traceroute, DHCP test) – like the systemd service in the LXC.
- **Volume `/data`:** key, settings and measurement buffer. It survives recreating the container.
- **Set up again:** in Leitstand "Set up again …" and run the command shown. A **new** code sets the probe up again in the same volume; the same code on the next start changes nothing. If the code has expired, the probe keeps running with its previous setup.
- **Self-signed certificate:** additionally `-e LEITSTAND_INSECURE_PIN=1` (the dialog adds it when the box is ticked).
- **Updating:** with "Update agents automatically" the agent fetches new versions itself; `--restart unless-stopped` restarts it afterwards. A new image (`docker pull …` and run the command again) also brings new tools.
- **State and log:** `docker exec leitstand-probe probe-info` · `docker logs -f leitstand-probe`
- **Time:** in a container the host sets the clock; the probe therefore shows "host" as the source.
- **Private image?** If the package on GitHub is private, first `docker login ghcr.io` with a token with the `read:packages` right. The image contains only the agent, no keys – you can also make the package public (GitHub › Packages › leitstand-probe › Package settings).

On an **Opengear Operations Manager** run the command in the device shell as root or with `sudo`. With Lighthouse the same container can also be distributed centrally to several devices. Preferably only short tests (ping, DNS, HTTP, gateway) and rare speed tests – especially if the device is connected via LTE.

## The "Probes" view

In the sidebar:

| Entry | what you find there |
|---|---|
| **Dashboard** | all probes with state (reporting, CPU, memory, disk, open buffer), problems, overview per site and site group, lines (SNMP) |
| **Alerts** | active and past alerts with start, duration and peak value |
| **Probes** | each probe: position in the network, state, all its tests by layer; grouped by **area** (e.g. Core, Edge), collapsible |
| **Tests** | all tests: create, from template, edit, tick and save as a test package; by layer or as one list (same setting as for the probes) |
| **Test packages** | assign several tests together |
| **Charts** | your own charts from any series, also as sums |
| **Site groups** | group sites, e.g. "all branches" – tests can be assigned to a group |
| **Device profiles** | ready-made values for API and SNMP tests (built-in or your own) |
| **Threshold profiles** | thresholds, alert durations and baseline for many tests at once |
| **Setup** | add probes, public address, retention, automatic agent updates |

**Area and type:** both are managed under *Administration › Areas*: add areas, rename them (the probes follow), delete them (the probes are then listed under "no area"), give them a description and put them in the sidebar order; below, all probes with area and type for direct editing, tick several to assign them together. Individually it also works under probe › Edit …. The *area* groups the probes in the sidebar – e.g. **Core** for big probes in the data centre and **Edge** for small probes out in the field; free text, areas already in use are suggested. Probes without an area are listed under "no area". The *type* (e.g. "LXC (Proxmox)", "Raspberry Pi 4") is shown with an icon in the sidebar and in the "System" tile. Left empty, what the agent detects itself from 1.5.8 applies: container (LXC, Docker), virtual machine (KVM, VMware, Hyper-V …), Raspberry Pi model or the hardware's vendor and model.

The **Short name** button at the top shows sites in the sidebar by their code instead of the full name.

### A probe's page

- **Position in the network:** internal addresses, gateway, the probe's DNS servers, public address, provider, location (according to the provider). "Determine position again" asks right away.
- **State:** CPU, memory, disk, buffer (measurements not yet transferred), agent version, clock.
- **Time (from agent 1.5.3):** the probe's clock (running, in its time zone), the **offset to Leitstand** (probe clock minus Leitstand clock when the report is received – from 2 seconds there is a hint because measurement times are then shifted), whether the clock is synchronised, the **time source** (chrony, systemd-timesyncd or the host clock) and the **NTP server** with stratum, offset to the server and polling interval. In an LXC container the host sets the clock – with Proxmox set up and check NTP on the host; the container has no time service of its own, so it shows "host clock" without an NTP server.
- **Tests on this probe**, like the OSI model from top to bottom: **L7 – Web and API**, **L7 – Network services**, **L7 – Devices (SNMP)**, **L4 – Transport** (port checks), **L3 – Network** (ping, traceroute, probe to probe). Each layer is its own block with counters for errors and warnings. "one list" shows all tests without groups, but also ordered by layer (L7 at the top … L3 at the bottom), within a layer by the selected column.
- The table can be **sorted** by any column and **searched** at the top (name, type, target, error). Clicking a test opens its **history** (▸ closed, ▾ open); the opened test is set off as a block with an accent bar on the left and a tinted background, at the bottom there is "▴ close …", and there is space before the next test; inside, selected rows (e.g. an interface) are marked neutral grey and the charts have a light background; "Expand all" opens all of them – together with the shared time cursor (see "Reading the charts") you can compare several tests at the same moment. The browser remembers which tests are expanded **per probe** – also after reloading or switching to another probe and back.

## Tests

Under **Probes › Tests** you define what is measured and assign it – to single probes, sites, site groups or all probes (of the tenant).

Each test sits in the **highest OSI layer it checks** – it checks the layers below with it. An HTTP test (L7) only works if the TCP connection (L4) and IP reachability (L3) are fine too.

| Layer | Test | measures | Notes |
|---|---|---|---|
| L7 | HTTP | times for DNS, connect, TLS, first byte, total; status; certificate | optional expected status and text that must appear |
| L7 | API | any values from a device's JSON or XML response (e.g. containers in Portainer, nodes in Proxmox) | authentication with key, token or password; templates under "Device profiles" |
| L7 | Speed test | download, upload, idle latency | against speed.cloudflare.com (or your own server); loads the line – measure rarely |
| L7 | DNS | response time of a specific DNS server, response code, answer | the probe asks the server **directly** (no cache on the probe). "Measure without cache" asks a random name under the domain: the server really has to resolve |
| L7 | NTP | response time, offset against the probe's clock, stratum, source | optional maximum offset; stratum 16 (not synchronised) counts as failure |
| L7 | DHCP | time until the offer (DHCPOFFER), offered address, gateway, DNS, lease | only in the probe's own network; with "Expected DHCP server" any other is reported as a **foreign DHCP server**; no address is requested |
| L7 | LDAP | bind and search, also Active Directory | without TLS, LDAPS or StartTLS; anonymous or with a user; filter in simple form `(attr=value)` |
| L7 | RADIUS | Access-Request with a test user (PAP, Message-Authenticator), reply signature | the probe must be entered as a client with the shared secret on the RADIUS server |
| L7 | SMTP | greeting, EHLO, STARTTLS or SSL/TLS, certificate, optional login | no mail is sent |
| L7 | SSH | login (password or key) until the prompt, optionally a command and its output | the host key is learned the first time; if it changes, the test fails |
| L7 | SNMP | throughput in/out, utilisation, errors and state per interface of router, firewall, switch; own OIDs | v2c or v3; interval from 1 minute |
| L4 | Port check | TCP: connection setup to the port (several attempts, time until accepted); UDP: packet to the port; plus gateway and target by ping | only checks up to layer 4 – whether the service answers correctly is shown by the L7 tests |
| L3 | Ping | round trip (RTT), packet loss, jitter | e.g. 10 packets per measurement; thresholds for round trip and loss |
| L3 | Traceroute | path to the target (mtr), loss and time per hop | path changes are shown; interval from 5 minutes |
| L3 | Probe to probe | round trip, loss, jitter, reordered packets between two probes (UDP) | the peer only answers signed packets of other probes |

**SSH test:** in the test dialog "Check prompt" tests the pattern immediately against a sample line and, with "Check on the probe", against the real login (from agent 1.5.10) – showing the last lines of the session and a suggested pattern. Below is a short copy-and-paste guide: create a dedicated user without admin rights (Debian/Ubuntu, Fedora/RHEL), with password or key, block forwarding and remove the user again.

**Interval:** how often a test runs – ping, DNS, HTTP, API, NTP, port check and probe to probe from 15 s (from agent 1.5.9, older agents measure at most every 30 s), LDAP and RADIUS from 30 s, SNMP, DHCP, SMTP and SSH from 60 s, traceroute from 300 s, speed test from 600 s (10 minutes; from agent 1.5.1 – older agents measure at most every 15 minutes).

**Timing of measurements (from agent 1.5.2):** the probe measures on the clock grid – every 5 minutes means at :00, :05, :10 …, every 30 seconds at :00 and :30. Each test gets a fixed small offset (at most 4 % of the interval, never more than 10 seconds) so that not all tests start in the same second; a probe still runs at most 8 tests at the same time. What is stored is the **start** of the measurement (previously the end – a traceroute or speed test was up to a minute off). If a test runs longer than its interval, the next slot is skipped instead of shifting. Bars in the charts therefore sit exactly on the times (:00, :05 …).

**Assignment:** directly to probes, to sites (all probes there), to site groups or to all probes of the tenant. A test can run on many probes at once; each measures and stores for itself.

### Measure layers

For DNS, HTTP, NTP, LDAP, RADIUS, SMTP and SSH **"Measure layers"** is on by default. With each result the probe additionally measures:

| Layer | what | how |
|---|---|---|
| Gateway | local router on the way to the target | ping (3 packets); the result is shared by all tests for 15 seconds |
| L3 | target reachable by IP | ping to the target (3 packets) |
| L4 | port accepts connections | TCP connection setup to the port (for DNS additionally: did UDP 53 answer) |
| L7 | the service answers correctly | the actual query |

In the history a **layer strip** shows per layer when it was reachable (green = always, yellow = partly, red = never), from **L7 at the top to the gateway at the bottom** – like the OSI model. When a test fails it says **which layer is failing**:

- **Gateway:** even your own router does not answer – problem in your own network (cable, Wi-Fi, VLAN, router).
- **L3:** the target does not answer ping, the gateway does – path, routing or target down. Some targets never answer ping; L3 then stays red although the service works.
- **L4:** the target is reachable, but the port refuses connections – service not running or firewall.
- **L7:** the connection works, but the answer is wrong (status, content, certificate, response code).

### Time breakdown (stacked)

Above the layer strip the history shows the **time breakdown** of a measurement as stacked columns – together they make up the total time:

| Test | parts (bottom to top) |
|---|---|
| HTTP | DNS lookup · L4 TCP setup · TLS · waiting for first byte · transfer |
| DNS, NTP, RADIUS | network (L3 round trip, from the ping) · processing in the server |
| LDAP | L4 TCP setup · bind · search · rest (TLS etc.) |
| SMTP | L4 TCP setup · greeting · EHLO, TLS, login |
| SSH | L4 TCP setup · login until prompt · command |

"as lines per layer" switches to lines (L7 total, L4 TCP setup, L3 ping target, ping gateway). The time breakdown is available for ranges up to 48 hours; beyond that the chart shows the lines.

### DNS: what do I measure how?

The probe asks the question itself (own DNS client, without the operating system's cache and without search domain) and measures the time until the answer.

| Goal | Name | Type | DNS server | Setting |
|---|---|---|---|---|
| response time of your resolver | example.com | A | 192.168.5.53 | – |
| real resolution time to the internet | example.com | A | 192.168.5.53 | Measure without cache |
| own zone is served | my.home | SOA | 192.168.5.53 or .54 | – |
| a record is right | nas.my.home | A | 192.168.5.53 | Expected: 192.168.5. |
| filter blocks a domain | blocked domain | A | 192.168.5.53 | Expected: NXDOMAIN |
| comparison with public DNS | example.com | A | 1.1.1.1 | – |

- **Expected answer** is part of the answer (e.g. an IP) or a response code: `NXDOMAIN`, `REFUSED`, `SERVFAIL`, `NOERROR`.
- **Blocked names:** if a name is blocked in the filter, ns1 answers NXDOMAIN – a test on it fails although DNS works. For response time use a name that is surely not blocked; whether a name is blocked is shown by *DNS › Filter › "Why blocked?"* or the "Reason" column in the query log.
- **Timeout:** wrong IP, port 53 closed in the firewall, or the server does not let the probe ask (*DNS › Server › Settings › "Queries allowed from" / "Recursion allowed from"*).
- **REFUSED:** the probe may not ask the server or it is not responsible for the zone. **SERVFAIL:** forwarder unreachable or DNSSEC error.

### Port check (L4): TCP or UDP

- **TCP:** the probe sets up a connection to the port several times (default 3) and measures the time until accepted. The value is the average; "failed connections" counts like packet loss for ping (thresholds for it in the test).
- **UDP:** UDP has no connection setup. The probe sends a packet to the port (optionally with your own content, text or `hex:…`):
  - reply → **open**
  - rejection by ICMP "port unreachable" → **closed** (failure)
  - no reply → **open or filtered**; with "Require a reply" this counts as failure. Some services only answer a matching request – then give the matching content.
- Gateway and target are additionally checked by ping, as with "Measure layers".

### NTP

The probe asks the time server directly (SNTP) and computes **round trip** and **offset** against its own clock. Stratum 16 means the server itself is not synchronised (failure). Stratum 0 with a code ("kiss-o'-death") means the server refuses. "Maximum offset" turns a too large offset into a failure. The offset is only as good as the probe's clock – it should be set by NTP itself (in the LXC: by the Proxmox host).

### DHCP

The probe sends a **DHCPDISCOVER** broadcast into its own network and collects the offers for one second. It does **not request an address** (no REQUEST) – the server holds the offer back briefly at most.

- **Expected DHCP server:** any other that answers is reported as a **foreign DHCP server** (failure) – e.g. a router plugged in by mistake. Without it, several servers give a warning.
- **Random MAC address:** asks as an unknown device – shows what a new device gets.
- Only the network the probe is in is measured. Other VLANs need a probe there.
- If a DHCP client on the probe occupies port 68, the probe reads the replies with a packet socket (capability `CAP_NET_RAW`, which it already has).

### LDAP, RADIUS, SMTP

- **LDAP:** connection (without TLS 389, LDAPS 636 or StartTLS), bind (anonymous or with bind DN and password), then a search (base, scope, filter, minimum matches). For Active Directory e.g. bind DN `CN=probe,OU=Services,DC=my,DC=home`, base `DC=my,DC=home`, scope "whole subtree", filter `(sAMAccountName=probe)`, at least 1 match. A separate user just for the probe, without rights, is enough.
- **RADIUS:** Access-Request with a test user (PAP). The probe's IP must be entered as a **client** with this **shared secret** on the RADIUS server – otherwise it silently drops the request (timeout). The reply is checked with the secret; a wrong signature means the secret is wrong. "Expected: reject" only checks that the server answers – without a real password.
- **SMTP:** connection, greeting (220), EHLO, STARTTLS (or SSL/TLS from the start), certificate, optional login. No mail is sent. Certificates expiring in less than 14 days give a warning (also for HTTP and LDAP).

### SSH: login until the prompt

The probe logs in with the SSH program (package `openssh-client`, included for new probes; otherwise `apt-get install -y openssh-client` in the container), waits until the **prompt** appears, optionally sends a **command** and logs out again.

- **Authentication:** password or private key (OpenSSH or PEM format, without passphrase). Both are stored encrypted, never shown in the browser and kept on the probe only for the duration of the measurement in a protected file. Best use a separate user just for the probe, with read rights.
- **Recognising the prompt:** left empty, the probe recognises the usual form – the last line ends with `$`, `#`, `>` or `%` (e.g. `probe@server:~$`, `switch01#`, `admin@fw>`). For a specific device give your own pattern (regular expression) for the last line, e.g. `^switch01#` – then only exactly this prompt counts as success. Control characters (colours) are removed first.
- **Command and output:** e.g. `show version` with "must contain: 17.9" or `uptime`. After the command the probe waits for the prompt again.
- **Host key:** the first time the probe learns the server's key (per test). If it changes later, the test fails – protection against a swapped device. If the device really was replaced, tick "Forget host key" in the test and save.
- **Measured:** TCP setup (L4), the server's identification (e.g. `OpenSSH_9.6`) and the time until the prompt, with a command the time until the answer. Error messages: "login rejected", "no prompt recognised – last: …" (check the pattern), "host key has changed".
- **Sign-in duration:** the time from starting the connection until the prompt appears (key exchange, authentication, shell start) is shown in the details as "signed in after …" and, without a command, is the test's measured value – so the line in the history, thresholds, baseline and KPIs apply to it. With a command the measured value is the total time; "Time breakdown" shows the shares (TCP setup, sign-in until prompt, command). A slow sign-in often has a DNS reason: the server looks up the probe's name (`UseDNS`) – then an entry for the probe in DNS or `UseDNS no` helps.

#### Creating a test user with minimal rights (Linux)

For the SSH test a user **without** sudo and without special groups is enough. Example: user `probe`, the probe has IP `192.168.5.60`.

**1. Create the user**

```
# Debian / Ubuntu
sudo adduser --disabled-password --gecos "Leitstand Probe" probe

# Fedora (likewise RHEL, Rocky, Alma)
sudo useradd -m -c "Leitstand Probe" probe
```

Check that it is in no admin group: `id probe` – neither `sudo` (Debian/Ubuntu) nor `wheel` (Fedora) may appear.

**2a. Login with a key (recommended)**

Create a key pair on your own computer (not on the server, without passphrase):

```
ssh-keygen -t ed25519 -N '' -C leitstand-probe -f probe_key
```

Add the **public** key (`probe_key.pub`) on the server – with restrictions: only from the probe, no forwarding, but with a terminal (the test needs it for the prompt):

```
sudo install -d -m 700 -o probe -g probe /home/probe/.ssh
echo 'restrict,pty,from="192.168.5.60" ssh-ed25519 AAAA…content-of-probe_key.pub… leitstand-probe' | sudo tee /home/probe/.ssh/authorized_keys
sudo chown probe:probe /home/probe/.ssh/authorized_keys && sudo chmod 600 /home/probe/.ssh/authorized_keys
# Fedora/RHEL only (SELinux): set the labels right
sudo restorecon -R /home/probe/.ssh
```

Enter the **private** key (`probe_key`, starts with `-----BEGIN OPENSSH PRIVATE KEY-----`) in the test under "Private key" – directly in Leitstand, don't paste it anywhere else. Afterwards delete `probe_key` on your computer or keep it safe.

**2b. Login with a password**

```
sudo passwd probe
```

If password login is disabled on the server (`PasswordAuthentication no`), allow it only for this user and only from the probe (see step 3).

**3. Restrict the SSH server for this user**

Create `/etc/ssh/sshd_config.d/leitstand-probe.conf`:

```
Match User probe Address 192.168.5.60
    AllowTcpForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTunnel no
    # only needed for password login if it is otherwise off:
    # PasswordAuthentication yes
```

If the server uses `AllowUsers` or `AllowGroups`, add `probe` there. Check and restart:

```
sudo sshd -t
sudo systemctl restart ssh      # Debian / Ubuntu
sudo systemctl restart sshd     # Fedora / RHEL
```

**4. Optionally even tighter**

- Restricted shell – no `cd`, no own program paths: `sudo usermod -s /bin/rbash probe`. That is enough for a command in the test (e.g. `uptime`).
- Firewall: allow SSH only from the probe – `sudo ufw allow from 192.168.5.60 to any port 22 proto tcp` (Ubuntu) or `sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="192.168.5.60" service name="ssh" accept' && sudo firewall-cmd --reload` (Fedora).

**5. Try it** (from your own computer or from the probe):

```
ssh -i probe_key probe@server
```

The prompt must appear, e.g. `probe@server:~$`. This exact form is recognised by the test without a pattern of its own.

**Network devices:** likewise create a separate user with the least rights – e.g. Cisco `username probe privilege 1 secret <password>` (prompt `switch01>`), OPNsense a user without groups and shell access only if really needed, Palo Alto an admin role "Read Only" for the CLI.

### API: values from JSON or XML

The API test fetches an address of the device (GET, POST or PUT) and takes single values from the response.

- **Choose a template** (Portainer, Proxmox VE, OPNsense, Home Assistant) or define it yourself. Under *Probes › Device profiles* you can create your own templates or copy built-in ones.
- **Authentication:** key in a header (e.g. `X-API-Key` for Portainer, `Authorization` with prefix `PVEAPIToken=` for Proxmox), bearer token (Home Assistant), user and password (OPNsense: API key and secret) or key in the URL. Create a dedicated read-only key on the device.
- **Look at the response:** "Fetch response from the probe" lets the probe query the device once (it reaches it, Leitstand often does not) and shows the response as a tree. Clicking a value adds it, "+ from all" takes the value from all entries of a list. Alternatively paste a sample response.
- **Paths:** `data.cpu` (sub-object), `[0]` (one entry), `[*]` (all), `[?status=online]` or `[?status!=online]` (filter). XML is read like JSON: attributes with `@`, text with `#text`.
- **Values:** number, counter (becomes "per second") or text; combine several matches (sum, average, min, max, count); factor and unit; "divided by" for shares (e.g. memory used ÷ total × 100 = %); warning and error above or below a threshold, for text the allowed values.

### SNMP: interfaces, own OIDs, device profiles

The probe queries router, firewall or switch at the site by SNMP (interface counters like Cacti). Besides interfaces an SNMP test can query its own values – single OIDs (get) or whole tables (walk, e.g. CPU per core combined). Profiles for Cisco (CPU, memory), Palo Alto (sessions, CPU management and data plane) and net-snmp/OPNsense (CPU, load, memory) are included.

- **Fetch interfaces from the probe** lists all interfaces of the device to tick. Without a selection the probe takes all **connected** interfaces (at most 64) – for switches better name the uplinks, e.g. `Gi1/0/1, Gi1/0/2`.
- **Explore OIDs** lets the probe walk a subtree (e.g. `1.3.6.1.4.1.9` for Cisco); "+" adds a value, "+ table" combines a column.
- **Changing the selection** (field "Interfaces", name or index): only affects new measurements. Measurements already stored are neither changed nor deleted – the history of an interface no longer queried stays until the raw values expire (default 14 days). The table only shows the interfaces of the last measurement. If you add it again, its history continues with a gap for the time in between; the first value after that is a "first query" (throughput needs two counter readings). A name matches ifName and ifDescr regardless of case, a number matches the ifIndex.
- **Index or name?** History, comparison and charts are tied to the **ifIndex**. Some devices assign it anew after a reboot or reconfiguration (e.g. OPNsense for VLAN, VPN and tunnel interfaces). Then the same index shows a different interface. For such devices use the name instead of the index in the selection – the selection is then right, but the history starts anew at the new index.
- **Own names:** in the field "Own names" you give interfaces a label of your own, e.g. `1 = Internet, igb1 = LAN, Gi1/0/48 = Uplink`. On the left the index or name, on the right the label (at most 40 characters each). The label is shown large in the table, below it the device name and the description from the device (ifAlias). It is also used in the chart title, in "Compare with", under **Lines** and in *Probes › Charts*. It is for display only, so it also applies retroactively to the whole history. Measuring still happens per index. If a description is already maintained on the device, it shows below the name anyway.
- **Bandwidth per interface:** if the port is faster than the line (e.g. 1 Gbit port, contract 300/50), enter the bandwidth: `vtnet5 = 300/50` means **300 Mbit/s incoming, 50 Mbit/s outgoing** (several interfaces separated by commas; a single number applies to both directions). The utilisation chart then shows the share per direction – incoming of 300, outgoing of 50; level and alerts use the higher share. The table shows "Contract 300/50" below the speed. The dashed bandwidth lines in the throughput chart follow the setting "Lines in chart". On the WAN interface **in = download**, out = upload; on an interface towards the LAN side it is the other way round. Because the entry is in the SNMP test of the respective device, every site has its own line – two sites with different contracts need nothing else. The display also calculates older measurements with the entered bandwidth; alerts already raised stay as they were.
- **Throughput chart:** inbound blue, outbound ochre. With **"split above/below"** inbound is above the axis and outbound below, the area up to the axis lightly filled; each half then has its own scale so that a small upload stays readable. The choice applies to all in/out charts (including the speed test) and is remembered in the browser.
- **64-bit counters:** the probe reads ifHCInOctets/ifHCOutOctets and ifHighSpeed (ifXTable). Only if a device has no ifXTable does it use the 32-bit counters – they wrap quickly at high throughput (at 1 Gbit/s after just over 30 seconds); such a wrap gives a gap instead of a wrong value.
- **Data volume:** the interface table shows **Volume in** and **Volume out** per interface for the selected range (e.g. today or last week), the tiles at the top the values of the selected interface. Calculated from throughput × time until the next measurement – this equals the counter increase. Times without measurements (probe off, device unreachable) are not counted; if less than 95 % of the range is covered, it says so ("covers 80 % of the range"). Based on the raw values (default 14 days).
- **Errors and discarded packets:** below the utilisation a small chart per slot – errors (red) and discarded packets (violet), in + out together. Without errors in the range there is just one line.
- **Don't query interfaces** for devices where only your own values matter.
- **On the device** allow read-only access and only for the probe's IP: Cisco e.g. `snmp-server community <community> RO <ACL>` or an SNMPv3 user with `priv`; Palo Alto under *Device › Setup › Operations › SNMP Setup* (and SNMP in the interface's management profile); OPNsense via the plugin **os-net-snmp** (*Services › Net-SNMP*).
- **Compare:** in the history of any other test you can **show the utilisation or throughput of an interface behind it** ("Compare with") – so you see whether bad ping or DNS values coincide with a full line. The dashboard shows under **Lines** the most utilised interface per device.

### Probe to probe

Every probe answers packets of other probes on **UDP 8862** (Setup, 0 = off) – only if they are signed with Leitstand's shared key, and at most 200 per second. The reply is never larger than the request.

- In your own network "internal address of the peer" is enough.
- Between sites: over VPN the internal address, otherwise "public address" – then forward UDP 8862 to the probe at the peer's site (best restrict the source to the public address of the measuring probe).

### Smoke ping

Like [SmokePing](https://oss.oetiker.ch/smokeping/): each measurement sends many pings to the target – default **20 pings 1 s apart, every 5 minutes** (packets × spacing at most 240 s). The probe sends all round-trip times; per section Leitstand shows their **spread as “smoke”** in three shades of grey (min–max, 10–90 %, 25–75 %) and the **median as a line**, coloured by loss: green without loss, blue up to 5 %, yellow up to 20 %, red above. Wide smoke means the round-trip times fluctuate strongly (congestion, Wi-Fi, buffers) even though the average looks normal. Outages show as a red area. The scale follows the typical 90 % value; single peaks above are cut off (note in the legend).

Thresholds apply to the median, loss as for ping. Templates: “Smoke ping internet” (1.1.1.1) and “Smoke ping gateway” (`{gateway}`). The smoke needs the single values – after their retention (default 14 days) the chart shows min/median/max of the hourly values. Needs agent 1.5.7 (arrives by itself with “Update agents automatically”); with an older agent the probe shows a note at the test.

### Speed test

Measures download, upload and idle latency against speed.cloudflare.com (or your own server). During the measurement the line is fully loaded; the dialog shows the data volume per day. Default: hourly with 25 MB download and 10 MB upload. Thresholds apply downwards here ("warning below 50 Mbit/s").

## Templates, copying, test packages

- **List of tests:** search field (name, target, probe, site, template), filter by **kind** (chips with counts, several selectable) and by state (all, on, off) – the filter is remembered. Columns can be sorted. **Runs on** shows up to three assignments; with more, or with sites/groups, the link opens the full list including the probes the test really runs on. **Origin** shows the template or the original of a copy. **On** switches directly in the list, the copy icon at the end of the row clones the test.
- **From template …** (under Tests): example tests to clone, with tabs by OSI layer – **L3 network** (reachability), **L4 transport** (port check), **L7 application** with the sub-tabs **Infrastructure** (DNS, time, DHCP, LDAP, RADIUS, SSH, mail) and **Web and services** – plus **Internet and cloud** and **Interfaces** (SNMP, API), and a search. The tiles explain what the test checks exactly and what it is for (e.g. for the DNS templates the difference between cache, real resolution, own zone and filter). Pick a template, adjust addresses and credentials, save. "← Back to templates" returns from the test dialog to the selection.
- **Test dialog:** split into sections – general, measurement, thresholds and alert, baseline and retention, runs on; the bar at the top jumps to a section. The selection under "Runs on" only shows probes, sites and groups of the chosen tenant (and global ones), each with a search field.
- **Copy …:** every test of your own can be cloned (copy icon in the list or in the dialog) – stored credentials are carried over.
- **Compare and align:** tick two or more tests **of the same kind** › "Compare …". The settings stand side by side, differences are highlighted ("differences only"). Pick one test as the reference, tick the rows and "Align …" – the chosen settings go to the other tests. **Individual values** (target, server, address, query name, user, interfaces) are shown but never copied; credentials are neither shown nor copied; name, assignment and on/off stay per test.
- **Origin:** the column "Origin" shows which template a test was created from or which test it was copied from – just a note, e.g. to find tests from the same template via the search. It does not affect measuring. In the test dialog under "General" it can be deleted with "remove", for several tests at once via "Edit …" › Origin › remove.
- **Edit together:** tick two or more tests › "Edit …". Only settings all selected tests have are offered – for different kinds only the common ones (interval, retention, enabled, alarm/all-clear after …). Differing values are **red** with "multiple values" and a list of who has which value; left empty, each test keeps its value. Every changed setting has **Reset**. Individual values (target, server, name …), assignment, test packages and credentials stay untouched.
- **Delete:** tick tests (the checkbox in the header selects all shown) › "Delete …". The confirmation shows per test where it still runs or is used (probes, test packages, charts, dashboards) and then warns with "Delete anyway".
- **Results on all probes:** the chart icon in a test's row – or tick several tests › "Results" (e.g. kind filter NTP, tick all) – shows a shared chart and per probe the state, last value, Ø/min/max, loss and success rate in the period. Clicking a row opens the test on that probe.
- **Test packages** (*Probes › Test packages*): a package is a **container of references** to tests – e.g. "Standard site" with ping to the gateway, DNS ns1/ns2, NTP and DHCP. You assign the package to probes, sites or site groups in one step; its tests then run there **in addition**. A changed package assignment applies immediately to all its tests.
  - **One test, one definition:** the test itself stays as it is – with its settings, measurements and its **own assignment**. It runs wherever it is assigned itself, plus wherever one of its packages is assigned; still only once per probe even via several paths. A test can be in **several packages**; a change to the test applies everywhere.
  - **Adding:** tick under Tests › "Save as test package" or "Add to package", in the package "Add tests …" or "New test in package …", or in the test dialog under "Runs on › Test packages".
  - **Take out** only removes the reference – the test keeps running where it is assigned itself or via other packages.
  - Tick tests in the package (all at the top) and **turn them on or off**, **take them out** or **delete** them together (deletes the test completely, from other packages too). "Add tests …" has a search and a kind filter (remembered). "Assign and edit …" lists the package's tests.
  - **Delete:** only the package (the tests stay; the confirmation names tests that will then run nowhere) or "Delete with tests" – this only deletes tests that run solely via this package; tests with their own assignment or in other packages stay.
  - In the **test list**, "Runs on" shows the own assignment and the packages; the link opens the breakdown "Assigned directly", "Via test packages" and the probes the test thus runs on. The filter "unassigned" finds tests assigned neither themselves nor via a package.
  - **Migration:** previously the package created copies whose assignment came from the package. On the first start of this version they become references – without their own assignment, so they keep running exactly where they ran; measurements are kept.
- **Placeholders** for values that differ per site: `{gateway}` (the probe's gateway), `{dns1}` and `{dns2}` (the probe's DNS servers). Each probe fills in its own values – "ping `{gateway}`" pings the local gateway at every site. In the test dialog, **Target** and **DNS server** have quick-select buttons ("Gateway of the probe", "DNS server of the probe", "2nd DNS server of the probe"); an address you type overrides them. On a probe's page the filled-in value is shown, e.g. "192.168.5.1 (Gateway of the probe)". The values come from the probe's **position in the network** (gateway from the default route, DNS servers from `/etc/resolv.conf`). The templates "Ping gateway", "Ping DNS server of the probe" and "DNS server of the probe" already use them.

### Targets on the internet and in the cloud

Under "From template …" › **Internet and cloud** there are ready-made targets you can measure deliberately:

| Target | Test | what it shows |
|---|---|---|
| `https://dynamodb.eu-central-1.amazonaws.com/ping` | HTTP, must contain "healthy" | round trip to the AWS region Frankfurt; for other regions replace the name (e.g. `eu-west-1`) |
| `https://one.one.one.one/cdn-cgi/trace` | HTTP, must contain "colo=" | which Cloudflare data centre answers (line `colo=VIE` etc.) – shows whether the path into the CDN is right |
| `https://www.gstatic.com/generate_204` | HTTP, status 204 | the internet check of Android/Chrome |
| `http://www.msftconnecttest.com/connecttest.txt` | HTTP, must contain "Microsoft Connect Test" | the internet check of Windows |
| `https://login.microsoftonline.com/` | HTTP, status 200 or 302 | sign-in page of Microsoft 365 / Entra ID |
| `at.pool.ntp.org` | NTP | public time server for comparison with your own |
| `9.9.9.9`, `1.1.1.1`, `8.8.8.8` | DNS | public resolvers for comparison with your own |

For **Azure** one usually measures against blob storage in a region (TCP 443 or HTTPS to a storage account of your own), for **Google Cloud** against a small service in the region – most reliably with a small endpoint of your own in the region you actually use.

## Reading the charts

- **Range:** 6 h, 24 h, 7 days, 30 days. Up to 48 hours the history shows intervals of 1 minute (6 h), 5 minutes (24 h) or 15 minutes (48 h), beyond that hours (up to 14 days) or 6 hours.
- **Day / week …:** next to the range buttons a fixed range in local time: **Today** (0–24 h, the rest of the day stays empty), **Yesterday** and each day up to 9 days back (with weekday), **This week** and **Last week** (each from Monday). It applies to all open charts of the probe, including the data volume. A day shows 5-minute slots, a week hours. A forecast is only available for ranges up to now.
- **Time axis:** labels depending on the range (e.g. every hour), fine guide lines in between; on the axis long ticks at the labels, medium ones every half hour, short ones every 5 minutes.
- **Date on the axis:** for ranges over 24 hours hour marks include the date ("22.12. 06:00"), midnight and day marks show weekday and date ("Tue 22.12.").
- **Shared time cursor:** the mouse shows a dashed line at the same time in **all open charts** at once; a click pins it, another click releases it.
- **Tooltip:** the time at the top, below one line per value with a **colour mark like the line or bar**, label and value, where useful a total and a note (e.g. "5 of 5 successful"). The order matches the chart: for stacked columns the top part first, for lines the highest value at the top, for the layer strip L7 at the top down to the gateway.
- **Colours per layer** – the same everywhere: **gateway grey**, **L3 blue**, **L4 ochre**, **L7 green** (parts within the application in shades of green). A test's line has its layer's colour: ping blue, port check ochre, DNS/HTTP green. States (fine, partly, down) are green, yellow and red.
- **Failures** tint the time slot reddish across the full height – stronger if all measurements in the slot failed, lighter if only some did. The legend then shows “failed”, plus a red mark at the bottom edge. If the last measurement failed, the message is shown above the chart, for DHCP with the most common reasons (service off on the interface, DHCP relay missing, UDP 67/68 filtered).
- **Bars instead of a line** for DHCP (measures rarely): one bar per measurement, as wide as the interval between measurements. The **speed test** is a line chart: download and upload as lines above the axis, a dot at every measurement; the latency is in the tile above.
- **Bar width:** depending on the space per measurement, additionally capped by range – up to 6 h at most 14 px, 24 h 10 px, 7 days 6 px, 30 days 4 px; there is always some space in between.
- **Bars** (DHCP, errors/discarded) are square and slightly transparent, with a gradient from the axis (pale) to the top (strong).
- **Ping and probe to probe:** three lines – **average** (bold), **maximum** (dashed) and **minimum** (thin). Up to 48 hours min and max are the fastest and slowest single packet in the slot, beyond that min and max of the hourly averages. "Best/worst value" at the top are also the fastest and slowest packet.
- **Layers:** as slightly transparent areas per layer with a fine line as separator (largest layer at the back); the time breakdown up to 6 hours as stacked bars per measurement, beyond that as stacked areas – for DNS as two lines (network and processing in the server) so they can be compared directly. The "Layers" strip shows continuous bands with fine dark lines between the measurement slots; a slot is red as soon as one measurement in it failed – also at 24 h or 7 days where a slot combines several measurements (the rate is in the tooltip).
- **Time breakdown without ping:** for DNS, NTP and RADIUS "network" is the ping round trip to the target and "processing in the server" the rest. If the target does not answer ping (some servers drop ICMP), the time cannot be split – it is then shown grey as "total" instead of missing. This is common with `pool.ntp.org`: every measurement asks a different server from the pool, and some of them do not answer ping (L3 red in the layers strip, L7 green). For an even measurement use a fixed server (e.g. your own or `time.cloudflare.com`).
- **Traceroute – hops per measurement:** below the history one narrow stacked bar per measurement, **first hop at the bottom**. The total height is the round trip to the last hop, each segment shows what this hop adds (at least 2 pixels so every hop is visible – exact values are in the tooltip). **Green by hop position:** the first hop dark, each further one lighter up to almost white – the steps spread evenly over the number of hops so they are as large as possible; the same colours as colour marks in the hop table and in the path changes. **Loss** from 5 % tints the segment yellow to red (fully red from 50 %), grey = does not answer ("*"). Mouse on a segment: hop number, IP, round trip, increase, loss; above the bar all hops of that measurement. **Important:** loss at an intermediate hop is often just the router throttling its answers (ICMP rate limit) – it is real if it persists to the destination. Available up to 48 hours (from the raw values).
- **Traceroute from 24 hours:** instead of bars stacked areas in the same colours (dark first hop to light last); loss from 5 % lies as a yellow to red piece on top at the affected measurement. Up to 6 hours it stays bars per measurement.
- **Follow a hop:** mouse on a green area – this hop is highlighted across the whole range, the others fade back; at the same time it is marked in the hop table and in the path changes. Conversely the mouse on a table row or an IP in the path changes highlights the hop in the chart.
- **Path changes:** the hops of each path with their colour mark; what changed compared with the path before is highlighted (tooltip: "here the path differs").
- **ASN and provider:** in the hop table the ASN and provider per hop (e.g. `AS8447 · A1 Telekom Austria AG · AT`), in the path changes in the IP's tooltip. Leitstand looks this up at Team Cymru's public DNS service (`origin.asn.cymru.com`) and remembers it for a week. If the address is in the **network plan**, host name and network (name and CIDR, the smallest matching network) come from there – internal hops thus show their name instead of just "private network"; only spaces you may see count. Private networks, CGNAT (100.64.0.0/10) and reserved networks are recognised without a lookup at Team Cymru. Needs DNS resolution to the internet on the Leitstand host.
- **Thresholds** appear as a dashed line when they are near the values.
- **Baseline:** a light band (normal up to 95 %) with a dashed line for the normal value (see "Baseline").
- **Forecast:** switch on "Forecast" – see "KPIs and forecast".
- **Compare with:** show utilisation or throughput of an SNMP interface behind it (right axis).
- Additionally per test where it fits: packet loss per interval (ping, probe to probe), failed connections (port check), time to first byte (HTTP), time offset (NTP), offers (DHCP), hops and path changes (traceroute).

### Your own charts and sums

*Probes › Charts* shows any series together: probe, test and – for SNMP – interface with in, out, in + out or utilisation, for API/SNMP also your own values. Two units get one axis each. **Sums:** below the series "Build sum …", give it a name (e.g. "internet total") and tick the series – the sum then shows as a formula ("Σ internet total = 1 + 2"), with "Edit" and "Dissolve". Only series of the same unit are added – so the ISP interfaces of two devices give one combined curve (sum only at times when all series have a value). Interface values are available for the retention of single values (default 14 days).

### Dashboards

*Probes › Dashboards* combines tiles on one page. You create a dashboard **once**; at the top you choose the **scope** – global (all probes), a site group or a site – and the period. The last chosen scope is remembered per dashboard; “Scope when opening” sets the start.

| Tile | shows |
|---|---|
| **Chart from test** | a test on all probes in scope that run it – one line per probe, as a **sum** (e.g. traffic of all lines) or as an **average** (e.g. ping of all sites). Probes without values in the period are listed below the chart. Smoke ping on exactly one probe shows as a smoke chart. |
| **fixed chart** | a chart from *Charts* – always with its own series, regardless of scope |
| **KPI** | one number: per probe the last value, average, minimum or maximum in the period, then combined over the probes (average, sum, smallest, largest value); for the main value coloured by the test's thresholds |
| **State of the tests** | tests in scope by state (OK, warning, error, no value), the problems – a click leads to the probe – and the probes with status |

Width per tile: ¼, ½, ¾ or full width; order with the arrows. Because “Chart from test” takes the probes from the scope only when viewing, the same dashboard fits every site and the whole company – new probes join by themselves.

## Thresholds and alerts

Every result gets a **level** as it arrives: fine, warning or error.

- **Error** whenever the measurement fails (no answer, wrong status, wrong answer …).
- **Warning/error from:** fixed threshold in the test's unit (ms, %, Mbit/s). **Direction:** alert when the value is above (usual) or below (speed test).
- **Loss:** for ping and probe to probe the packet loss, for the port check the failed connections (default: warning from 1 %, error from 20 %).
- **Certificate:** expiring in less than 14 days gives a warning (HTTP, LDAP, SMTP).
- **API and SNMP values:** thresholds per value in the test; for SNMP also the interface utilisation (default 80 % / 95 %).
- **Lines in the chart:** selectable per test (or in the threshold profile) – the default is **none**; otherwise automatic, warning, error or both. "Automatic" shows the warning if it is close to the values. Explicitly chosen lines are always in view, even far above the values. In SNMP throughput there is a separate line per direction (percent of the entered bandwidth, otherwise the port speed); "automatic" only shows them there with an entered bandwidth.
- **Baseline:** additionally the deviation from the normal value for this hour (see next section). The worse level applies.

**Alert duration** and **clear duration** (in minutes):

- An **alert** only starts when a threshold has been violated **continuously** for that long – short spikes trigger nothing. 0 = immediately.
- It only **ends** when everything has been fine for that long – so an alert does not flap. 0 = immediately.
- If the error threshold is violated during a warning alert, the alert rises to "error".
- The test shows what is going on: "threshold violated since … – alert if it lasts …" or "alert (error) since … – fine again since …, clear after …".

**Threshold profiles** (*Probes › Threshold profiles*): warning, error, direction, loss, alert and clear duration and baseline for many tests at once. Fields left empty in the test come from the profile, filled ones override it. Some profiles come built-in (e.g. for LAN, WAN, internet) and can be adjusted.

**Alerts** (*Probes › Alerts*): active and past alerts with start, end, duration, level and peak value (400 days). Notification by mail or push does not exist yet.

## Baseline: checking against the normal value

Fixed thresholds fit poorly when "normal" differs by time of day – there is more going on at 9 am than at 3 am – or when a value is very small (0.3 ms). The **baseline** learns from past measurements what is **normal for this hour** and checks every new value against it.

### What is stored

From the single values of a period Leitstand computes **per hour of the day** (local time, default Europe/Vienna, changeable with `TZ` in the container):

| Figure | meaning |
|---|---|
| **Normal value** | median – half of the measurements were faster, half slower |
| **95 %** | 95th percentile – 95 of 100 measurements were faster |
| **Spread** | normal variation (MAD × 1.4826 – robust against single outliers) |
| **Values** | how many measurements went in |

- **Failed measurements** are not counted.
- If an hour has fewer than 5 values, the value over the whole period applies to it.
- At least **20 successful measurements** are needed.
- **Weekdays separately** (useful from 7 days): Monday 9 am is checked against Monday 9 am, Sunday against Sunday.
- Tests with "Keep hourly values only" have no single values – the baseline then comes from the hourly averages (coarser).
- **API and SNMP tests** have no baseline (thresholds per value apply there).

### Period

| Variant | when | notes |
|---|---|---|
| **rolling – last 14 days** *(default, recommended)* | always current, no upkeep | recomputed hourly; at most as far back as single values are kept (default 14 days). Slow degradation moves into the normal value – that is what the forecast is for |
| **snapshot – the last 24 hours** | "this is how it was yesterday when everything worked" | narrow basis: one outlier or a weekend distorts it |
| **snapshot – the last 7 days** | weekly pattern, optionally weekdays separately | good fixed reference, e.g. set again after a change |
| **snapshot – custom period** | deliberately take a quiet week | up to 31 days, only within the retention of single values |

A snapshot applies **per probe and test**, stays stored until you set it again or delete it, and is still there when the single values have long been deleted.

### Checked against whom

- **This probe itself** *(default, recommended):* every probe has its own "normal" – the DSL branch is not measured against the fibre site.
- **Reference probe:** the normal values come from another probe for the same test – e.g. "this is how fast DNS is at headquarters", and the branches are checked against it. The test must also run on the reference probe.

### How the deviation is measured

| Method | calculation | default | for |
|---|---|---|---|
| **Spread** *(default, recommended)* | (value − normal) ÷ spread | warning from 3 ×, error from 5 × | robust even for very small values; takes into account how much the value normally varies. The spread is at least 5 % of the normal value or 0.02 |
| **Percent** | (value − normal) ÷ normal × 100 | warning from 50 %, error from 100 % | easy to grasp ("twice as slow as usual"), but sensitive for very small values |

The test's direction counts: usually "slower than normal", for the speed test "less than normal". The baseline comes **in addition** to fixed thresholds – the worse level applies. Alert and clear durations apply as for fixed thresholds. The alert text names the deviation, e.g. "+4.2 × spread compared with the baseline (0.4 ms)".

### Setting it up

1. **Switch on:** in the test dialog under **Baseline** "Check against baseline: yes" – or in the **threshold profile**, then it applies to all tests with this profile (in the test "as in the threshold profile"). There also choose source, period, method, limits and "weekdays separately". Empty limits = default.
2. **Set a snapshot** (only with "fixed snapshot"): in the test's history on the probe **"Baseline …"** › choose period › "Set snapshot". Pick a period when everything was normal.
3. **View:** "Baseline …" shows which baseline currently applies (period, number of values) and a profile per hour (line = normal value, bar = up to 95 %).

### Display

- In the history the baseline lies as a **light band** (normal up to 95 %) with a **dashed line** (normal value) behind the values – per hour as a step, also where there is no measurement right now.
- The **tooltip** shows "Baseline (normal) … · 95 % …".
- Below the history's header it says which baseline applies and how far the last value deviates, e.g. "Baseline: rolling, last 14 days · 264 values · last value +0.4 × spread compared with normal 0.3 ms". If a snapshot is missing or there are too few values yet, it says so there.

### Recommendation

- For most tests: **own probe, rolling, spread 3 / 5** – that is the default.
- After a change (new line, new server): let it run for a week, then set a **7-day snapshot** if you want to check deliberately against the new state.
- For sites with very different operation on weekdays and weekends: **weekdays separately**.
- Still set fixed thresholds for what must never happen (e.g. "error from 200 ms") – the baseline detects deviations from the usual, the fixed threshold the absolutely unacceptable.

## KPIs and forecast

### Hiding measurement errors and outliers

A single wrong value (e.g. 48 ms while 0.3 ms is usually measured – because the probe was briefly busy) distorts maximum, KPIs and baseline. Such measurements can be **hidden**:

- **In the chart:** right-click on the spot → "Hide as measurement error" hides the measurements of that slot (one minute at 6 h, five minutes at 24 h).
- **"Outliers …"** in the test header: shows **suggestions** for the selected range – values that deviate very far from the usual (calculated robustly: more than 8 times the spread around the median and in addition at least twice as large, or for speed tests a third as small). Tick them, "Hide selected". Below are the measurements hidden so far with "show again".
- **What happens:** the measurement stays stored and is only marked. History, hourly values (recalculated for that hour), KPIs, baseline and data volume are calculated without it. Alerts that were already raised stay in the list.
- Only possible as long as the raw values are retained (default 14 days); not for API and SNMP tests.

- **KPIs:** switch the history to "KPIs" – per hour, day or week the **maximum**, **average** or **minimum**, with threshold violations and the forecast of the next periods. They are based on the **hourly values** (400 days); days and weeks start by your browser's local time.
- **What for?** The history shows *what is happening right now*; the KPIs show *how things develop over weeks*: is the round trip to the cloud getting worse week by week? How often was a day above the threshold (e.g. "3 of 30 days" as a simple availability or SLA figure for a report)? When would a threshold be reached at the current trend? For an incident today the history is the right tool.
- **Only meaningful with data:** one period is one bar. With "Day" it takes a few days, with "Week" a few weeks, before you can compare anything – until then a hint is shown, and "Hour" is the right choice to start with. The chart always shows at least 24 hours, 14 days or 12 weeks, so a first bar doesn't fill the whole width. "Above threshold 0 / 1" means: of 1 period, 0 were above warning or error.
- **Forecast in the history:** switch on "Forecast" – a **trend line** from the values of the selected range (linear regression), extended 30 % of the range into the future, with a spread band (± spread). Below it "trend … per day" and, if a threshold is in sight, "warning in about …" or "error in about …". With few values the forecast is uncertain (it says so).
- Forecast and baseline complement each other: the forecast shows a **slow degradation** over days, the baseline a **sudden deviation** from the usual.

## Data: what is kept for how long?

| What | where | how long |
|---|---|---|
| results not yet at Leitstand | on the probe (buffer) | until confirmed, at most 30 days or 300 MB (oldest go first) |
| **single values** (every measurement with all details) | Leitstand | **14 days** (Setup: 2–60 days) |
| **hourly values** (per hour: count, successful, min, avg, max; per layer reached and times; API/SNMP per value) | Leitstand | **400 days** |
| baseline snapshots | Leitstand | until set again or deleted |
| alerts | Leitstand | 400 days |
| probe state (CPU, memory, disk) | Leitstand | like single values |

The hourly values are not computed at the end of the hour: **every incoming measurement immediately updates the row of its hour** (count +1, sum, min, max). The current hour is therefore always up to date as far as it has been measured; when the hour is over its row is complete and the next hour starts with a new row. Measurements that arrive late after an outage still land in the right hour.

**"Keep hourly values only"** (in the test under "Thresholds and alert"): single values are only kept for **2 hours**, after that there are only the hourly values. That saves space for tests where the hourly history is enough (e.g. speed test, long-term ping). Consequences:

- In the history, times older than 2 hours only have hourly intervals (6 h and 24 h then show hours).
- A short spike only appears as the hour's maximum.
- There is no time breakdown; the baseline comes from the hourly averages.
- Alerts are not affected – they are checked as each measurement arrives.

KPIs, forecast over long ranges and "7 days"/"30 days" in the history always come from the hourly values; 6 h and 24 h from the single values (except with "hourly values only").

**Space:** probe: 1 CPU, 512 MB, 4 GB disk are enough for many tests. Leitstand: a test every 30 s produces 2,880 single values a day (every 15 s twice as many); with 14 days of retention that is about 40,000 rows per test and probe, the hourly values only 24 rows a day.

## Making it reachable from outside (sites elsewhere)

For probes **in your own network** nothing needs to be done. For probes at other sites Leitstand must be reachable from the internet – but **only** for the probes:

| Path | for |
|---|---|
| `/api/probe-agent/` | reports of the probes (key per probe) |
| `/probe-install/` | setup with the one-time code (only needed during setup) |

Everything else – login, start page, network plan – stays internal. Both paths only know the one-time code or the key of the respective probe (stored in Leitstand only as a checksum), limit failed attempts per address (20 in 15 minutes) and give nothing else away.

### Nginx Proxy Manager

1. **Hosts › Proxy Hosts › Add Proxy Host** – a separate name only for the probes, e.g. `probes.example.com` (DNS record pointing to your public address).
2. Scheme/forward hostname/port: as your Leitstand (e.g. `http`, `192.168.11.11`, `3000`).
3. Switch on **Block Common Exploits**, websockets not needed.
4. Tab **SSL**: request a Let's Encrypt certificate, **Force SSL** and **HTTP/2** on.
5. Tab **Advanced** – only let the two paths through, reject everything else:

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

If port 443 is already taken or the probes should get their own port – e.g. **8443** from outside to Nginx Proxy Manager at **192.168.5.2**:

1. **OPNsense › Firewall › NAT › Port Forward › Add:** interface WAN, protocol TCP, destination *WAN address*, destination port **8443**, redirect to **192.168.5.2** port **443**. Let OPNsense create the matching firewall rule. Optionally restrict the source to your sites' addresses.
2. **Nginx Proxy Manager:** proxy host as above (own name, only the two paths, Advanced entry). It keeps listening on 443 – 8443 only exists outside.
3. **Certificate:** Let's Encrypt checks via HTTP on port 80. If that is not open from outside, choose **DNS Challenge** for the certificate in Nginx Proxy Manager (access at the domain's DNS provider) or use an existing wildcard certificate.
4. **Path to Leitstand:** Nginx Proxy Manager must reach Leitstand (e.g. 192.168.11.11 with Leitstand's port) – rule on OPNsense from 192.168.5.0/24 to that address and port.
5. **In Leitstand** under Probes › Setup enter the public address: `https://probes.example.com:8443` (with port).

When setting up a probe you then choose "in my own network" (directly to Leitstand) or "at another site" (via the public address). The first probe in your own network needs none of this.

### OPNsense

- Port 443 points to Nginx Proxy Manager by port forward (NAT › Port Forward) – usually already there.
- Additionally possible: in the forward allow only your sites' public addresses as source (alias), if they have fixed addresses.
- Leitstand itself gets **no** forward of its own – only Nginx Proxy Manager talks to it.

### Self-signed certificate (internal only)

If the probes only reach Leitstand through a self-signed certificate, tick "Leitstand has a self-signed certificate" in the setup dialog. The probe remembers the fingerprint during setup and afterwards accepts **only exactly this certificate**. If the certificate is renewed, set the probe up again.

## Operation

- **State in the container:** `systemctl status leitstand-probe` · log: `journalctl -u leitstand-probe -f`
- **Show:** `runuser -u leitstand-probe -- python3 /opt/leitstand-probe/probe-agent.py info` (Leitstand, buffer, clock, tools)
- **Update the agent:** by default probes fetch a new version themselves after a Leitstand update (*Setup › Update agents automatically*). Manually: "Update agent" on the probe – while it runs, the probe shows "Updating …" (also in the sidebar). The probe checks the checksum, restarts and keeps the previous version: if the new one fails to start cleanly three times, it returns to the previous one by itself and does not retry this version automatically ("Try again" in Leitstand).
- **Buffer:** the dashboard shows per probe how many measurements have not been transferred yet. After an outage the number falls by itself.
- **Clock:** measurements need a correct clock. In the LXC it comes from the Proxmox host; "clock not synchronised" means: check NTP on the host or machine.
- **Jobs:** "Fetch response from the probe", "Fetch interfaces", "Explore OIDs" and the DNS tool "from probe …" send the probe a job. While someone sends jobs in Leitstand, the probe reports every 3 seconds instead of every minute (for at most 15 minutes).

## Replacing or removing a probe

- **Reset measurements …** (on the probe, after confirmation): deletes all measurements of this probe – raw and hourly values, last state, health, alerts and baselines. Tests, thresholds and setup remain. On its next report the probe also discards its buffer up to that time (from agent 1.5.4) and forgets the SNMP counter readings; older values that still arrive are no longer accepted by Leitstand. So everything starts cleanly from 0 – e.g. after setting up or after changes at the site.
- **Reinstalled:** "Set up again …" on the probe → run the new command. The measurements in Leitstand remain.
- **Key lost or device stolen:** "Set up again …" with "Revoke the current key immediately" – the old probe is rejected at once. Or set the probe to "Disabled".
- **Remove:** delete the probe in Leitstand (with all measurements), then delete the container on the Proxmox host: `pct stop <CTID> && pct destroy <CTID>`.

## Troubleshooting

| Message | meaning and what to do |
|---|---|
| probe does not report (grey dot) | container off, no connection to Leitstand (public address, Nginx Proxy Manager, firewall) or key revoked. In the container `journalctl -u leitstand-probe -f` |
| "Name or service not known" | the probe cannot resolve the target's name – check the probe's DNS servers (position in the network), possibly blocked in the DNS filter |
| "no answer (timeout)" for DNS | wrong IP, port 53 closed or the probe may not ask the server |
| failure at layer gateway | problem in the probe's own network |
| failure at layer L3 | target not reachable by ping – routing, target down or ping blocked |
| failure at layer L4 | port closed – service not running or firewall |
| failure at layer L7 | service answers wrongly – status, content, login, certificate |
| RADIUS: "no answer" | the probe is not entered as a client on the RADIUS server or the shared secret is wrong |
| DHCP: "foreign DHCP server" | another DHCP server answers in the network – its address is in the table of offers |
| NTP: "stratum 16" | the time server itself is not synchronised |
| SSH: "no prompt recognised" | the last line does not match the pattern – adjust the pattern (the last line is in the message) |
| SSH: "host key has changed" | another device at the address or reinstalled – if intended, "Forget host key" |
| baseline: "too few measurements yet" | at least 20 successful measurements in the period needed – wait a little |
| baseline: "no snapshot yet" | period "fixed snapshot" chosen but none set yet – "Baseline …" in the history |
| "update does not start" | new agent version does not start – the probe returned to the previous one; look at the log in the container |
