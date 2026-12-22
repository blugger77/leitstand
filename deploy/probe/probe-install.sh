#!/usr/bin/env bash
# Leitstand Probe – LXC auf Proxmox anlegen und den Probe-Agent darin einrichten (auf dem Proxmox-Host als root).
#
# Fehlende Angaben werden abgefragt (in eckigen Klammern der Vorschlag – Enter übernimmt ihn, „-“ lässt das Feld leer).
# Normalerweise ruft das Skript der Befehl aus dem Leitstand auf (Netzplan › Probes › Einrichtung).
#
#   bash probe-install.sh --url https://leitstand.example --code <Einmalcode>
#
# Optionen (alle optional, sonst Abfrage):
#   --ctid 160 --hostname probe1 --ip 192.168.5.60/24 --gw 192.168.5.1 --bridge vmbr0 --vlan 5
#   --storage local-lvm --tpl-storage local --disk 4 --cores 1 --memory 512 --debian 13 --nameserver 192.168.5.53
#   --insecure-pin   Leitstand mit selbst signiertem Zertifikat (Fingerabdruck beim Einrichten merken)
#   --yes            keine Rückfragen (Vorschläge übernehmen)
# Benötigt neben diesem Skript: probe-setup.sh und probe-agent.py
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
URL="" CODE="" PIN=0 CTID="" HOSTNAME_ARG="" IP="" GW="" BRIDGE="" VLAN="" STORAGE="" TPL_STORAGE="" DISK="" CORES="" MEMORY="" DEBIAN="" NAMESERVER="" YES=0

die() { echo -e "\e[31mFehler:\e[0m $*" >&2; exit 1; }
info() { echo -e "\e[36m▸\e[0m $*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) URL="$2"; shift 2 ;;
    --code) CODE="$2"; shift 2 ;;
    --insecure-pin) PIN=1; shift ;;
    --ctid) CTID="$2"; shift 2 ;;
    --hostname) HOSTNAME_ARG="$2"; shift 2 ;;
    --ip) IP="$2"; shift 2 ;;
    --gw) GW="$2"; shift 2 ;;
    --bridge) BRIDGE="$2"; shift 2 ;;
    --vlan) VLAN="$2"; shift 2 ;;
    --storage) STORAGE="$2"; shift 2 ;;
    --tpl-storage) TPL_STORAGE="$2"; shift 2 ;;
    --disk) DISK="$2"; shift 2 ;;
    --cores) CORES="$2"; shift 2 ;;
    --memory) MEMORY="$2"; shift 2 ;;
    --debian) DEBIAN="$2"; shift 2 ;;
    --nameserver) NAMESERVER="$2"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "Unbekannte Option: $1" ;;
  esac
done

ask() {
  local var="$1" prompt="$2" def="$3" val
  if [[ "${!var}" == "-" ]]; then printf -v "$var" '%s' ""; return; fi
  if [[ -n "${!var}" ]]; then return; fi
  if [[ $YES -eq 1 ]]; then printf -v "$var" '%s' "$def"; return; fi
  read -r -p "$prompt [${def}]: " val
  [[ "$val" == "-" ]] && { printf -v "$var" '%s' ""; return; }
  printf -v "$var" '%s' "${val:-$def}"
}

[[ $EUID -eq 0 ]] || die "bitte als root auf dem Proxmox-Host ausführen"
command -v pct >/dev/null || die "pct nicht gefunden – das Skript läuft auf dem Proxmox-Host (sonst: probe-setup.sh direkt)"
[[ -n "$URL" && -n "$CODE" ]] || die "--url und --code angeben (Befehl aus dem Leitstand)"
for f in probe-setup.sh probe-agent.py; do [[ -f "$SRC_DIR/$f" ]] || die "$f fehlt neben diesem Skript"; done

echo
echo "Leitstand Probe – Container anlegen"
echo "────────────────────────────────────"
ask CTID "Container-ID" "$(pvesh get /cluster/nextid)"
ask HOSTNAME_ARG "Hostname" "probe1"
ask IP "IP-Adresse mit Präfix (oder dhcp)" "192.168.5.60/24"
if [[ "$IP" != "dhcp" ]]; then
  [[ "$IP" == */* ]] || die "IP bitte mit Präfix angeben, z. B. 192.168.5.60/24"
  ask GW "Gateway" "$(echo "${IP%/*}" | awk -F. '{print $1"."$2"."$3".1"}')"
fi
ask BRIDGE "Bridge" "vmbr0"
ask VLAN "VLAN-Tag (leer = ohne)" "5"
ask STORAGE "Storage für den Container" "local-lvm"
ask TPL_STORAGE "Storage für Vorlagen" "local"
ask DISK "Plattengröße in GB" "4"
ask CORES "CPU-Kerne" "1"
ask MEMORY "Arbeitsspeicher in MB" "512"
ask DEBIAN "Debian-Version (13 empfohlen, 12 möglich)" "13"
ask NAMESERVER "DNS-Server für den Container" "192.168.5.53"

if [[ "$IP" == "dhcp" ]]; then NET0="name=eth0,bridge=${BRIDGE},ip=dhcp"; else NET0="name=eth0,bridge=${BRIDGE},ip=${IP},gw=${GW}"; fi
[[ -n "$VLAN" ]] && NET0+=",tag=${VLAN}"

echo
info "Zusammenfassung: CT ${CTID} · ${HOSTNAME_ARG} · ${IP}${GW:+ über ${GW}} · ${BRIDGE}${VLAN:+ VLAN ${VLAN}} · Debian ${DEBIAN} · ${CORES} CPU / ${MEMORY} MB / ${DISK} GB auf ${STORAGE}"
if [[ $YES -eq 0 ]]; then
  read -r -p "Anlegen? [j/N] " ok
  [[ "$ok" =~ ^[jJyY]$ ]] || die "abgebrochen"
fi

info "Debian-${DEBIAN}-Vorlage suchen …"
pveam update >/dev/null 2>&1 || true
TEMPLATE="$(pveam available --section system 2>/dev/null | awk '{print $2}' | grep -E "^debian-${DEBIAN}-standard_" | sort -V | tail -1 || true)"
if [[ -z "$TEMPLATE" && "$DEBIAN" == "13" ]]; then
  info "Debian 13 nicht verfügbar – nehme Debian 12"
  TEMPLATE="$(pveam available --section system 2>/dev/null | awk '{print $2}' | grep -E '^debian-12-standard_' | sort -V | tail -1 || true)"
fi
[[ -n "$TEMPLATE" ]] || die "keine Debian-Vorlage gefunden (pveam available --section system)"
if ! pveam list "$TPL_STORAGE" 2>/dev/null | grep -q "$TEMPLATE"; then
  info "Vorlage $TEMPLATE herunterladen …"
  pveam download "$TPL_STORAGE" "$TEMPLATE" >/dev/null
fi

info "Container ${CTID} anlegen …"
pct status "$CTID" >/dev/null 2>&1 && die "Container ${CTID} gibt es schon"
pct create "$CTID" "${TPL_STORAGE}:vztmpl/${TEMPLATE}" \
  --hostname "$HOSTNAME_ARG" --cores "$CORES" --memory "$MEMORY" --swap 256 \
  --rootfs "${STORAGE}:${DISK}" --net0 "$NET0" ${NAMESERVER:+--nameserver "$NAMESERVER"} \
  --unprivileged 1 --features nesting=1 --onboot 1 --tags "probe;leitstand" \
  --description "Leitstand Probe – Messpunkt mit Leitstand Probe-Agent"
pct start "$CTID"

info "Warten, bis der Container das Netz erreicht …"
for _ in $(seq 1 60); do
  if pct exec "$CTID" -- bash -c "getent hosts deb.debian.org >/dev/null 2>&1"; then break; fi
  sleep 2
done
pct exec "$CTID" -- bash -c "getent hosts deb.debian.org >/dev/null 2>&1" || die "Container erreicht deb.debian.org nicht – Gateway/VLAN/DNS prüfen (pct enter ${CTID})"

info "Agent im Container einrichten …"
pct exec "$CTID" -- mkdir -p /root/leitstand-probe
pct push "$CTID" "$SRC_DIR/probe-setup.sh" /root/leitstand-probe/probe-setup.sh --perms 755
pct push "$CTID" "$SRC_DIR/probe-agent.py" /root/leitstand-probe/probe-agent.py --perms 755
SETUP=(bash /root/leitstand-probe/probe-setup.sh --url "$URL" --code "$CODE")
[[ $PIN -eq 1 ]] && SETUP+=(--insecure-pin)
pct exec "$CTID" -- "${SETUP[@]}"

echo
info "Container ${CTID} (${HOSTNAME_ARG}) ist eingerichtet – die Probe meldet sich im Leitstand (Netzplan › Probes)."
echo "  Protokoll: pct exec ${CTID} -- journalctl -u leitstand-probe -f"
