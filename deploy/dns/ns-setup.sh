#!/usr/bin/env bash
# Leitstand DNS – Einrichtung im Container (Debian 12/13, LXC oder später Docker)
#
# Installiert BIND9 und den Leitstand DNS-Agenten, erzeugt Schlüssel, Token und Zertifikat
# und richtet BIND als Primary (ns1) oder Secondary (ns2) ein.
#
#   Primary:   bash ns-setup.sh --role primary   --hostname ns1 --ip 192.168.5.53 [--secondaries 192.168.5.54]
#   Secondary: LS_XFER_SECRET='…' bash ns-setup.sh --role secondary --hostname ns2 --ip 192.168.5.54 --primary-ip 192.168.5.53
#
# Weitere Optionen: --forwarders 192.168.11.91  --allowed-clients 192.168.21.5  --agent-port 9053
# Der Schlüssel ns-xfer (vom Primary) wird beim Secondary über die Umgebungsvariable LS_XFER_SECRET übergeben,
# damit er nicht in der Prozessliste steht.
set -euo pipefail

ROLE="" HOSTNAME_ARG="" IP="" PRIMARY_IP="" SECONDARIES="" FORWARDERS="" ALLOWED="" AGENT_PORT="9053"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "Fehler: $*" >&2; exit 1; }
info() { echo -e "\e[36m▸\e[0m $*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --role) ROLE="$2"; shift 2 ;;
    --hostname) HOSTNAME_ARG="$2"; shift 2 ;;
    --ip) IP="$2"; shift 2 ;;
    --primary-ip) PRIMARY_IP="$2"; shift 2 ;;
    --secondaries) SECONDARIES="$2"; shift 2 ;;
    --forwarders) FORWARDERS="$2"; shift 2 ;;
    --allowed-clients) ALLOWED="$2"; shift 2 ;;
    --agent-port) AGENT_PORT="$2"; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "Unbekannte Option: $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "bitte als root ausführen"
[[ "$ROLE" == "primary" || "$ROLE" == "secondary" ]] || die "--role primary oder --role secondary angeben"
[[ -n "$HOSTNAME_ARG" ]] || die "--hostname fehlt"
[[ -n "$IP" ]] || die "--ip fehlt"
if [[ "$ROLE" == "secondary" ]]; then
  [[ -n "$PRIMARY_IP" ]] || die "Secondary braucht --primary-ip"
  [[ -n "${LS_XFER_SECRET:-}" ]] || die "Secondary braucht den Schlüssel ns-xfer vom Primary (Umgebungsvariable LS_XFER_SECRET)"
fi
[[ -f "$SRC_DIR/ns-agent.py" ]] || die "ns-agent.py fehlt neben diesem Skript"
if [[ -f /etc/leitstand-dns/settings.json ]]; then
  die "hier ist Leitstand DNS schon eingerichtet (/etc/leitstand-dns) – für eine Neuinstallation den Container neu anlegen"
fi

info "Pakete installieren (BIND9, Werkzeuge, Python) …"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq bind9 bind9-utils bind9-dnsutils python3 openssl ca-certificates curl >/dev/null

info "Agent installieren …"
install -d -m 755 /opt/leitstand-dns
install -m 755 "$SRC_DIR/ns-agent.py" /opt/leitstand-dns/ns-agent.py
install -d -m 750 -o bind -g bind /var/lib/bind/leitstand
install -d -m 700 /var/backups/leitstand-dns

info "BIND einrichten ($ROLE) …"
ARGS=(init --role "$ROLE" --hostname "$HOSTNAME_ARG" --ip "$IP" --agent-port "$AGENT_PORT")
[[ -n "$FORWARDERS" ]] && ARGS+=(--forwarders "$FORWARDERS")
[[ -n "$ALLOWED" ]] && ARGS+=(--allowed-clients "$ALLOWED")
if [[ "$ROLE" == "primary" ]]; then
  [[ -n "$SECONDARIES" ]] && ARGS+=(--secondaries "$SECONDARIES")
else
  ARGS+=(--primary-ip "$PRIMARY_IP" --xfer-secret "$LS_XFER_SECRET")
fi
python3 /opt/leitstand-dns/ns-agent.py "${ARGS[@]}" >/dev/null
unset LS_XFER_SECRET

# Rechte: Schlüssel nur für root und bind lesbar, Zonen für bind beschreibbar (dynamische Updates)
chgrp bind /etc/bind/leitstand /etc/bind/leitstand/*.conf
chmod 750 /etc/bind/leitstand
chmod 640 /etc/bind/leitstand/keys.conf
chmod 644 /etc/bind/leitstand/options.conf /etc/bind/leitstand/zones.conf
chown -R bind:bind /var/lib/bind/leitstand

named-checkconf -z /etc/bind/named.conf >/dev/null || die "BIND-Konfiguration fehlerhaft (named-checkconf)"

info "Dienste starten …"
cat > /etc/systemd/system/leitstand-dns-agent.service <<'UNIT'
[Unit]
Description=Leitstand DNS-Agent (BIND9-Verwaltung)
After=network-online.target named.service
Wants=network-online.target

[Service]
ExecStart=/usr/bin/python3 /opt/leitstand-dns/ns-agent.py serve
Restart=on-failure
RestartSec=5
# braucht root: schreibt /etc/bind, steuert BIND (rndc), startet BIND bei Wiederherstellungen neu
User=root
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q named leitstand-dns-agent
systemctl restart named
systemctl restart leitstand-dns-agent

# kurz warten, bis beides antwortet
for _ in $(seq 1 20); do
  if rndc status >/dev/null 2>&1 && curl -sk "https://127.0.0.1:${AGENT_PORT}/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
rndc status >/dev/null 2>&1 || die "BIND läuft nicht – siehe: journalctl -u named"
curl -sk "https://127.0.0.1:${AGENT_PORT}/api/health" >/dev/null || die "Agent antwortet nicht – siehe: journalctl -u leitstand-dns-agent"

info "Fertig. Zugangsdaten für den Leitstand (nur hier angezeigt, gespeichert in /etc/leitstand-dns/zugangsdaten.json):"
python3 - <<'PY'
import json
d = json.load(open('/etc/leitstand-dns/zugangsdaten.json'))
print()
print(f"  Rolle:              {d['role']} ({d['hostname']}, {d['ip']})")
print(f"  Agent-URL:          {d['agent_url']}")
print(f"  Agent-Token:        {d['agent_token']}")
print(f"  Zertifikat SHA-256: {d['agent_cert_sha256']}")
if d.get('tsig_ns_xfer'):
    print(f"  Schlüssel ns-xfer:  {d['tsig_ns_xfer']['secret']}   (für die Einrichtung von ns2)")
print()
print("  Im Leitstand: Netzplan › DNS › Einrichtung › Server verbinden.")
print("  Später nochmals:  python3 /opt/leitstand-dns/ns-agent.py info   (Token: ns-agent.py token = neues Token)")
print()
PY
