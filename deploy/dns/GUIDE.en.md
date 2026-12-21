# Leitstand DNS – installation and operation

Two DNS servers of your own (BIND9), each in an LXC container on Proxmox, fully managed by the network plan. **ns1** is the primary – that is where the network plan writes. **ns2** is the secondary and takes over zones and records from ns1 automatically. Next to BIND, the container runs the **Leitstand DNS agent** (HTTPS, port 9053). Leitstand manages everything through it: zones, records, settings, statistics, backups.

## Overview

| | ns1 (primary) | ns2 (secondary) |
| --- | --- | --- |
| Example IP | 192.168.5.53/24 | 192.168.5.54/24 |
| Role | receives all changes from Leitstand | takes over everything from ns1 (NOTIFY, zone transfer) |
| Container | Debian 13, 2 CPU, 2 GB (3 GB with large filter lists), 4 GB disk | same |

Requirements:

- Proxmox VE 8 or newer, shell access as root (web interface › node › **Shell**).
- A network or VLAN for the DNS servers from which the containers reach the internet (packages) and which Leitstand can reach (port 9053).
- Two free IP addresses. Tip: enter them in the network plan first as addresses ns1/ns2.

There are **two ways to install**: way A runs directly from Leitstand (recommended), way B is the manual installation with copied files.

## Way A: from Leitstand (recommended)

1. In Leitstand open **Network plan › DNS › Setup › 1. Install DNS servers**.
2. Enter or check the values for ns1 and ns2: container ID, hostname, IP with prefix, gateway, bridge, VLAN, storage, Debian version, forwarders.
3. Click **Create commands**. Leitstand creates a download link valid for one hour and shows two commands.
4. In the Proxmox web interface select the node (e.g. `proxmox`) › **Shell**. Paste the command for **ns1** and press Enter:

```bash
bash <(curl -fsSLk 'http://leitstand:3000/dns-install/<code>/get.sh') --role primary --yes --ctid 101 --ip 192.168.5.53/24 … --register 'http://leitstand:3000/dns-install/<code>/register'
```

5. The script downloads the files from Leitstand to `/root/leitstand-dns`, verifies them with SHA-256, creates the container, installs BIND9 and the agent and **registers ns1 in Leitstand automatically**.
6. Then paste the command for **ns2**. The script fetches the `ns-xfer` key from ns1 itself if both run on the same Proxmox host. ns2 registers itself in Leitstand too.
7. Back in Leitstand: setup shows both servers as connected. Continue with the next steps (name servers, forwarders, domains, zones).

Notes:

- If ns2 runs on **another Proxmox host** (e.g. `proxmox2`), run the ns2 command there. The `ns-xfer` key is then asked for – show it on the host of ns1: `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info --secrets`.
- If the link has expired, simply create new commands in Leitstand.
- The Proxmox host must reach Leitstand at the address you open it with in the browser. Otherwise adjust the address in the command.
- Registering in Leitstand checks the connection with token and certificate. If it fails (e.g. Leitstand cannot reach the container), the script shows the credentials; then way B step 5.

## Way B: manual (copy files)

1. Download the files: in Leitstand under **Network plan › DNS › Setup** (`ns-install.sh`, `ns-setup.sh`, `ns-agent.py`, `ns-update.sh`).
2. Copy them to the Proxmox host, e.g. with WinSCP or from your PC:

```bash
ssh root@proxmox mkdir -p /root/leitstand-dns
scp ns-install.sh ns-setup.sh ns-agent.py ns-update.sh root@proxmox:/root/leitstand-dns/
```

3. Install ns1 (Proxmox shell or SSH). The script asks for all values; the suggestion is in brackets, Enter takes it, “-” leaves a field empty:

```bash
cd /root/leitstand-dns
bash ns-install.sh --role primary
```

4. Install ns2:

```bash
bash ns-install.sh --role secondary
```

5. At the end each script shows **agent URL, agent token and certificate fingerprint**. Enter them in Leitstand under **Network plan › DNS › Setup › Connect ns1** or **Connect ns2**, **Check**, then **Connect**.

Without questions (all values as options):

```bash
bash ns-install.sh --role primary --yes --ctid 101 --ip 192.168.5.53/24 --gw 192.168.5.1 --vlan 5 --forwarders 192.168.11.91 --secondaries 192.168.5.54
bash ns-install.sh --role secondary --yes --ctid 102 --ip 192.168.5.54/24 --gw 192.168.5.1 --vlan 5 --primary-ip 192.168.5.53
```

`--dry-run` only shows what would happen.

## After installation

In Leitstand **Network plan › DNS › Setup**, in order:

1. **Set name servers** – e.g. `ns1.my.home` 192.168.5.53 and `ns2.my.home` 192.168.5.54. They go into every zone as NS records.
2. **Forwarders** – where internet names go (e.g. Pi-hole 192.168.11.91). Conditional forwarding under Server › Settings.
3. **Domains** – on the space (e.g. `my.home`), differing on the network or address.
4. **Create zones** – from the suggestions (domains and reverse zones of the networks).
5. Optionally **import existing zone files**.
6. **Check and push** – look at the check, push in reconciliation. Once everything fits: Server › Connection › “Push changes immediately”.

Check on the Proxmox host:

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py check
dig @192.168.5.53 nas.my.home
dig @192.168.5.54 nas.my.home      # same answer from ns2
dig @192.168.5.53 google.com       # forwarding to the internet
```

## Show credentials

The credentials stay in the container. Show them (without token):

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info
```

With `--secrets` also the `ns-xfer` key (for setting up a secondary):

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info --secrets
```

The token is stored only as a checksum and cannot be shown again. If lost, create a new one (next section).

## Token lost or new

1. Create a new token – the old one is invalid immediately:

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py token
```

2. In Leitstand **Network plan › DNS › Server › ns1 › Connection**: enter the new token, **Save**.

Until then Leitstand shows “Wrong token” for this server. BIND and name resolution keep running unaffected.

## Certificate and fingerprint

- **Show fingerprint:** `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info`
- **New certificate** (e.g. after an IP change or when it expires – valid for 10 years):

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py cert --ip 192.168.5.53
```

- Then in Leitstand under **Server › Connection** clear the fingerprint field, **Check**, compare the shown fingerprint with the output, **Save**.
- If Leitstand reports “Certificate does not match” although you changed nothing: do not simply accept it – first check that it really is your container answering at that IP.

## Restrict access to the agent

The agent only accepts requests with a valid token. In addition it can be restricted to the Leitstand IP:

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py allow --clients 192.168.11.20
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py allow --clear      # all again (with token)
```

## The ns-xfer key

`ns-xfer` secures zone transfer and NOTIFY between ns1 and ns2. It is created on ns1 and entered on ns2.

- Show: `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info --secrets`
- If ns2 is lost or broken: delete the ns2 container and reinstall (way A or B) – the key comes from ns1 again.

## Update the agent

- **Normal case:** In Leitstand under **DNS › Server › Status** “Update now” appears as soon as Leitstand includes a newer agent version. BIND keeps running.
- **Agent 1.0 (once), without copying files:** in Leitstand under **DNS › Setup › Agent up to date** click “Create command for the Proxmox shell” and paste it into the Proxmox shell. The command finds all containers with the agent itself, downloads the new agent from Leitstand and restarts it:

```bash
bash <(curl -fsSLk 'http://leitstand:3000/dns-install/<code>/get.sh') --update
```

- **Manual:** copy the new `ns-agent.py` and `ns-update.sh` to `/root/leitstand-dns` on the Proxmox host, then:

```bash
cd /root/leitstand-dns
bash ns-update.sh 101 102      # without IDs: all containers found
```

If the new agent does not answer, the script automatically returns to the previous version.

## Backup and restore

- In Leitstand **DNS › Server › Backup**: back up now, automatically (e.g. daily, keep 14), download, restore.
- Backed up are the BIND configuration, all zones (including the changes from the network plan), keys and settings – not token and certificate.
- Restoring backs up first automatically. If the check fails, the server returns to the old state by itself.
- Container completely lost: reinstall (way A or B, same IP), connect in Leitstand or let the script register it again, then restore the latest backup. ns2 then fetches the zones from ns1.

## Leitstand set up again

The DNS servers keep running independently of Leitstand. Reconnect:

1. Per server create a new token (`ns-agent.py token`) and show the fingerprint (`ns-agent.py info`).
2. In Leitstand **DNS › Setup** connect ns1 and ns2.
3. The zones appear automatically. Free records (MX, TXT …) are on the server and can be taken back into the plan in reconciliation under “Only on the server”.

## Filter and query log (agent 1.3 and later)

- Configure in Leitstand under **DNS › Filter** – applies to all own DNS servers.
- Each server loads the block lists itself: the container needs **internet access** (HTTPS) to the list addresses. Stored under `/var/lib/leitstand-dns/blocklists/`, the block zones under `/var/lib/bind/leitstand/*.rpz.leitstand.db`.
- **Memory:** BIND needs about 400 bytes per block-list entry; with “subdomains too” every name counts twice, and during a reload BIND briefly holds the old and the new list at the same time. Rule of thumb: up to 200,000 names 2 GB, above that 3 GB – `pct set 101 --memory 3072` (and 102, works while running). From agent 1.5 the filter page shows the estimated need per server; if free memory is not enough, the agent keeps the old list instead of loading the new one and reports it. The cache is limited to 256 MB (Server › Settings › Memory).
- BIND writes the query log to `/var/log/named/leitstand-queries.log` (3 × 20 MB, rotated); Leitstand fetches it every 15 seconds.
- Check in the container: `dig @127.0.0.1 doubleclick.net` → `NXDOMAIN` with `rpz.leitstand` in the AUTHORITY section means filtered. `rndc status` shows “query logging is ON”.

## Move or remove a server

- **To another Proxmox host:** `pct migrate 102 proxmox2` (cluster) – IP, token and certificate stay the same.
- **New IP:** change it in the container (`pct set 102 --net0 …`), then `ns-agent.py cert --ip <new IP>` and adjust agent URL and fingerprint in Leitstand. For ns2 also adjust the name servers in Leitstand; for ns1 additionally reinstall ns2 (primary IP).
- **Remove:** in Leitstand under Server › Connection › “Remove server”, then on the host `pct stop 102 && pct destroy 102`.

## Troubleshooting

| Message / problem | Solution |
| --- | --- |
| “Connection refused” | agent not running: `pct exec 101 -- systemctl status leitstand-dns-agent` |
| “Timeout” / “Host unreachable” | firewall/VLAN: Leitstand must reach the container on port 9053 |
| “Wrong token” | create a new token (see above) |
| “Certificate does not match” | container reinstalled or new certificate – take over the fingerprint again |
| “Access from this address not allowed” | `ns-agent.py allow --clients <Leitstand IP>` or `--clear` |
| container does not reach deb.debian.org | check gateway, VLAN and DNS of the container: `pct enter 101` |
| ns2 “behind” / “still missing” | usually done within seconds; otherwise `pct exec 102 -- journalctl -u named -n 50` |
| BIND does not start | `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py check` |
| link expired (way A) | create new commands in Leitstand |

Logs:

```bash
pct exec 101 -- journalctl -u named -n 100
pct exec 101 -- journalctl -u leitstand-dns-agent -n 100
```

## Commands in the container

| Command | Purpose |
| --- | --- |
| `ns-agent.py info [--secrets]` | URL, fingerprint, role; with `--secrets` also ns-xfer |
| `ns-agent.py token` | new API token (the old one becomes invalid) |
| `ns-agent.py cert [--ip IP]` | new certificate, new fingerprint |
| `ns-agent.py allow --clients NETWORKS` / `--clear` | agent only for certain addresses |
| `ns-agent.py check` | check configuration, zones with serial number |
| `ns-agent.py render` | regenerate and check the BIND configuration |

Call each with: `pct exec <CTID> -- python3 /opt/leitstand-dns/ns-agent.py …`

## Security

- Never copy tokens and keys into chats, tickets or e-mails – only enter them directly in Leitstand or let the script register them.
- The token allows everything on the DNS server (settings, restoring backups, updating the agent). Leitstand stores it encrypted.
- The download link for way A is valid for one hour. It only allows downloading the installation files and registering servers that answer with a valid token and certificate.
- Queries and recursion are allowed only from private networks by default. Never open port 53 to the internet.
