#!/usr/bin/env bash
# Leitstand Probe – Agent auf diesem Debian/Ubuntu-Rechner (oder im LXC) einrichten. Als root ausführen.
#
#   bash probe-setup.sh --url https://leitstand.example --code <Einmalcode aus dem Leitstand>
#
# Optionen:
#   --insecure-pin   Leitstand hat ein selbst signiertes Zertifikat: beim Einrichten den Fingerabdruck merken
#                    und danach nur noch genau dieses Zertifikat annehmen
#   --no-apt         keine Pakete installieren (schon vorhanden)
#
# Der Agent läuft als eigener Benutzer „leitstand-probe“ ohne root; für Ping/Traceroute bekommt der Dienst nur
# das Recht CAP_NET_RAW. Er baut die Verbindung zum Leitstand selbst auf – eingehend ist nichts nötig.
# Benötigt neben diesem Skript: probe-agent.py
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
URL="" CODE="" PIN=0 APT=1
die() { echo -e "\e[31mFehler:\e[0m $*" >&2; exit 1; }
info() { echo -e "\e[36m▸\e[0m $*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) URL="$2"; shift 2 ;;
    --code) CODE="$2"; shift 2 ;;
    --insecure-pin) PIN=1; shift ;;
    --no-apt) APT=0; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "Unbekannte Option: $1" ;;
  esac
done
[[ $EUID -eq 0 ]] || die "bitte als root ausführen"
[[ -n "$URL" && -n "$CODE" ]] || die "--url und --code angeben (Befehl aus dem Leitstand: Netzplan › Probes › Einrichtung)"
[[ -f "$SRC_DIR/probe-agent.py" ]] || die "probe-agent.py fehlt neben diesem Skript"

if [[ $APT -eq 1 ]]; then
  info "Pakete installieren (Python, Ping, mtr, traceroute, SNMP) …"
  export DEBIAN_FRONTEND=noninteractive
  # frischer Container: Sprache des Proxmox-Hosts (z. B. en_US.UTF-8) gibt es dort nicht – Warnungen vermeiden
  export LANG=C.UTF-8 LC_ALL=C.UTF-8
  apt-get update -qq
  apt-get install -y -qq python3 iputils-ping mtr-tiny traceroute iproute2 ca-certificates curl snmp openssh-client >/dev/null
  # Uhrzeit ist für Messungen wichtig: im Container kommt sie vom Host, sonst per NTP
  if ! systemd-detect-virt -cq 2>/dev/null; then
    apt-get install -y -qq systemd-timesyncd >/dev/null 2>&1 || apt-get install -y -qq chrony >/dev/null 2>&1 || true
  fi
fi

info "Benutzer und Ordner anlegen …"
id leitstand-probe >/dev/null 2>&1 || useradd --system --home-dir /var/lib/leitstand-probe --shell /usr/sbin/nologin leitstand-probe
install -d -o leitstand-probe -g leitstand-probe -m 0755 /opt/leitstand-probe
install -d -o leitstand-probe -g leitstand-probe -m 0700 /etc/leitstand-probe /var/lib/leitstand-probe
install -o leitstand-probe -g leitstand-probe -m 0755 "$SRC_DIR/probe-agent.py" /opt/leitstand-probe/probe-agent.py

info "Beim Leitstand eintragen …"
ENROLL=(python3 /opt/leitstand-probe/probe-agent.py enroll --url "$URL" --code "$CODE")
[[ $PIN -eq 1 ]] && ENROLL+=(--insecure-pin)
runuser -u leitstand-probe -- "${ENROLL[@]}" || die "Eintragen fehlgeschlagen – Code abgelaufen? Im Leitstand neu erzeugen."

info "Dienst einrichten …"
cat > /etc/systemd/system/leitstand-probe.service <<'UNIT'
[Unit]
Description=Leitstand Probe-Agent
After=network-online.target
Wants=network-online.target

[Service]
User=leitstand-probe
Group=leitstand-probe
ExecStart=/usr/bin/python3 /opt/leitstand-probe/probe-agent.py run
Restart=always
RestartSec=5
# nur das Recht für Ping/Traceroute, sonst nichts
AmbientCapabilities=CAP_NET_RAW
CapabilityBoundingSet=CAP_NET_RAW
NoNewPrivileges=yes
ProtectSystem=full
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now leitstand-probe.service >/dev/null
sleep 3
systemctl is-active --quiet leitstand-probe.service || { journalctl -u leitstand-probe -n 20 --no-pager; die "Dienst läuft nicht"; }
info "Fertig – die Probe meldet sich im Leitstand (Netzplan › Probes)."
echo "  Zustand: systemctl status leitstand-probe · Protokoll: journalctl -u leitstand-probe -f"
echo "  Anzeigen: runuser -u leitstand-probe -- python3 /opt/leitstand-probe/probe-agent.py info"
