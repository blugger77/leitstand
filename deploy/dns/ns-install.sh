#!/usr/bin/env bash
# Leitstand DNS – LXC auf Proxmox anlegen (auf dem Proxmox-Host als root ausführen)
#
# Legt einen unprivilegierten Debian-Container an und richtet darin BIND9 samt Leitstand DNS-Agent ein.
# Fehlende Angaben werden abgefragt (in eckigen Klammern der Vorschlag – Enter übernimmt ihn, „-“ lässt das Feld leer).
#
#   ns1 (Primary):   bash ns-install.sh --role primary
#   ns2 (Secondary): bash ns-install.sh --role secondary
#
# Optionen (alle optional, sonst Abfrage):
#   --ctid 153 --hostname ns1 --ip 192.168.5.53/24 --gw 192.168.5.1 --bridge vmbr0 --vlan 5
#   --storage local-lvm --tpl-storage local --disk 4 --cores 1 --memory 512 --debian 13
#   --forwarders 192.168.11.91 --allowed-clients 192.168.21.5 --agent-port 9053
#   --secondaries 192.168.5.54 (Primary)   --primary-ip 192.168.5.53 (Secondary)
#   --yes        keine Rückfragen (Vorschläge übernehmen)
#   --dry-run    nur anzeigen, was passieren würde
#
# Benötigt neben diesem Skript: ns-setup.sh und ns-agent.py
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROLE="" CTID="" HOSTNAME_ARG="" IP="" GW="" BRIDGE="" VLAN="" STORAGE="" TPL_STORAGE="" DISK="" CORES="" MEMORY=""
DEBIAN="" FORWARDERS="" ALLOWED="" AGENT_PORT="" SECONDARIES="" PRIMARY_IP="" YES=0 DRY=0 NAMESERVER=""

die() { echo -e "\e[31mFehler:\e[0m $*" >&2; exit 1; }
info() { echo -e "\e[36m▸\e[0m $*"; }
run() { if [[ $DRY -eq 1 ]]; then echo "  [dry-run] $*"; else "$@"; fi; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --role) ROLE="$2"; shift 2 ;;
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
    --forwarders) FORWARDERS="$2"; shift 2 ;;
    --allowed-clients) ALLOWED="$2"; shift 2 ;;
    --agent-port) AGENT_PORT="$2"; shift 2 ;;
    --secondaries) SECONDARIES="$2"; shift 2 ;;
    --primary-ip) PRIMARY_IP="$2"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "Unbekannte Option: $1" ;;
  esac
done

# Abfrage mit Vorschlag; bei --yes wird der Vorschlag ohne Rückfrage genommen
ask() {
  local var="$1" prompt="$2" def="$3" val
  if [[ -n "${!var}" ]]; then return; fi
  if [[ $YES -eq 1 ]]; then printf -v "$var" '%s' "$def"; return; fi
  read -r -p "$prompt [${def}]: " val
  [[ "$val" == "-" ]] && { printf -v "$var" '%s' ""; return; }   # „-“ = bewusst leer
  printf -v "$var" '%s' "${val:-$def}"
}

[[ $EUID -eq 0 ]] || die "bitte als root auf dem Proxmox-Host ausführen"
if [[ $DRY -eq 0 ]]; then
  command -v pct >/dev/null || die "pct nicht gefunden – das Skript läuft auf dem Proxmox-Host"
  command -v pveam >/dev/null || die "pveam nicht gefunden – das Skript läuft auf dem Proxmox-Host"
fi
for f in ns-setup.sh ns-agent.py; do [[ -f "$SRC_DIR/$f" ]] || die "$f fehlt neben diesem Skript"; done

echo
echo "Leitstand DNS – Container für BIND9 anlegen"
echo "────────────────────────────────────────────"
ask ROLE "Rolle (primary = ns1, secondary = ns2)" "primary"
[[ "$ROLE" == "primary" || "$ROLE" == "secondary" ]] || die "Rolle: primary oder secondary"
if [[ "$ROLE" == "primary" ]]; then DEF_HOST="ns1" DEF_IP="192.168.5.53/24"; else DEF_HOST="ns2" DEF_IP="192.168.5.54/24"; fi
NEXTID="$( [[ $DRY -eq 1 ]] && echo 153 || pvesh get /cluster/nextid )"
ask CTID "Container-ID" "$NEXTID"
ask HOSTNAME_ARG "Hostname" "$DEF_HOST"
ask IP "IP-Adresse mit Präfix" "$DEF_IP"
[[ "$IP" == */* ]] || die "IP bitte mit Präfix angeben, z. B. 192.168.5.53/24"
ask GW "Gateway" "$(echo "${IP%/*}" | awk -F. '{print $1"."$2"."$3".1"}')"
ask BRIDGE "Bridge" "vmbr0"
ask VLAN "VLAN-Tag (leer = ohne)" "5"
ask STORAGE "Storage für den Container" "local-lvm"
ask TPL_STORAGE "Storage für Vorlagen" "local"
ask DISK "Plattengröße in GB" "4"
ask CORES "CPU-Kerne" "1"
ask MEMORY "Arbeitsspeicher in MB" "512"
ask DEBIAN "Debian-Version (13 empfohlen, 12 möglich)" "13"
ask NAMESERVER "DNS-Server für den Container selbst (Paketinstallation)" "$GW"
ask FORWARDERS "Weiterleitung für Internet-Namen (Forwarder, leer = Root-Server)" "192.168.11.91"
ask ALLOWED "Wer darf den Agenten aufrufen? (Leitstand-IP/Netz, leer = alle mit Token)" ""
ask AGENT_PORT "Port des Agenten" "9053"
SELF_IP="${IP%/*}"
if [[ "$ROLE" == "primary" ]]; then
  ask SECONDARIES "IP des Secondary ns2 (leer = später im Netzplan)" "192.168.5.54"
else
  ask PRIMARY_IP "IP des Primary ns1" "192.168.5.53"
  if [[ -z "${LS_XFER_SECRET:-}" ]]; then
    if [[ $YES -eq 1 ]]; then die "Secondary mit --yes: Schlüssel ns-xfer über die Umgebungsvariable LS_XFER_SECRET übergeben"; fi
    read -r -s -p "Schlüssel ns-xfer vom Primary (wird nicht angezeigt): " LS_XFER_SECRET; echo
    [[ -n "$LS_XFER_SECRET" ]] || die "ohne Schlüssel ns-xfer kann der Secondary keine Zonen übernehmen"
  fi
fi

NET0="name=eth0,bridge=${BRIDGE},ip=${IP},gw=${GW}"
[[ -n "$VLAN" ]] && NET0+=",tag=${VLAN}"

echo
info "Zusammenfassung: CT ${CTID} · ${HOSTNAME_ARG} · ${IP} über ${GW} · ${BRIDGE}${VLAN:+ VLAN ${VLAN}} · Debian ${DEBIAN} · ${CORES} CPU / ${MEMORY} MB / ${DISK} GB auf ${STORAGE}"
if [[ $YES -eq 0 && $DRY -eq 0 ]]; then
  read -r -p "Anlegen? [j/N] " ok
  [[ "$ok" =~ ^[jJyY]$ ]] || die "abgebrochen"
fi

# --- Vorlage suchen bzw. laden
info "Debian-${DEBIAN}-Vorlage suchen …"
if [[ $DRY -eq 1 ]]; then
  TEMPLATE="debian-${DEBIAN}-standard_${DEBIAN}.0-1_amd64.tar.zst"
else
  pveam update >/dev/null 2>&1 || true
  TEMPLATE="$(pveam available --section system 2>/dev/null | awk '{print $2}' | grep -E "^debian-${DEBIAN}-standard_" | sort -V | tail -1 || true)"
  if [[ -z "$TEMPLATE" && "$DEBIAN" == "13" ]]; then
    info "Debian 13 nicht verfügbar – nehme Debian 12"
    DEBIAN=12
    TEMPLATE="$(pveam available --section system 2>/dev/null | awk '{print $2}' | grep -E '^debian-12-standard_' | sort -V | tail -1 || true)"
  fi
  [[ -n "$TEMPLATE" ]] || die "keine Debian-Vorlage gefunden (pveam available --section system)"
  if ! pveam list "$TPL_STORAGE" 2>/dev/null | grep -q "$TEMPLATE"; then
    info "Vorlage $TEMPLATE herunterladen …"
    pveam download "$TPL_STORAGE" "$TEMPLATE" >/dev/null
  fi
fi

# --- Container anlegen
info "Container ${CTID} anlegen …"
if [[ $DRY -eq 0 ]] && pct status "$CTID" >/dev/null 2>&1; then die "Container ${CTID} gibt es schon"; fi
run pct create "$CTID" "${TPL_STORAGE}:vztmpl/${TEMPLATE}" \
  --hostname "$HOSTNAME_ARG" --cores "$CORES" --memory "$MEMORY" --swap 256 \
  --rootfs "${STORAGE}:${DISK}" --net0 "$NET0" --nameserver "$NAMESERVER" \
  --unprivileged 1 --features nesting=1 --onboot 1 --tags "dns;leitstand" \
  --description "Leitstand DNS (${ROLE}) – BIND9 mit Leitstand DNS-Agent"
run pct start "$CTID"

info "Warten, bis der Container das Netz erreicht …"
if [[ $DRY -eq 0 ]]; then
  for _ in $(seq 1 60); do
    if pct exec "$CTID" -- bash -c "getent hosts deb.debian.org >/dev/null 2>&1"; then break; fi
    sleep 2
  done
  pct exec "$CTID" -- bash -c "getent hosts deb.debian.org >/dev/null 2>&1" || die "Container erreicht deb.debian.org nicht – Gateway/VLAN/DNS prüfen (pct enter ${CTID})"
fi

# --- Einrichtung im Container
info "BIND9 und Agent im Container einrichten …"
run pct exec "$CTID" -- mkdir -p /root/leitstand-dns
run pct push "$CTID" "$SRC_DIR/ns-setup.sh" /root/leitstand-dns/ns-setup.sh --perms 755
run pct push "$CTID" "$SRC_DIR/ns-agent.py" /root/leitstand-dns/ns-agent.py --perms 755
SETUP=(bash /root/leitstand-dns/ns-setup.sh --role "$ROLE" --hostname "$HOSTNAME_ARG" --ip "$SELF_IP" --agent-port "$AGENT_PORT")
[[ -n "$FORWARDERS" ]] && SETUP+=(--forwarders "$FORWARDERS")
[[ -n "$ALLOWED" ]] && SETUP+=(--allowed-clients "$ALLOWED")
if [[ "$ROLE" == "primary" ]]; then
  [[ -n "$SECONDARIES" ]] && SETUP+=(--secondaries "$SECONDARIES")
  run pct exec "$CTID" -- "${SETUP[@]}"
else
  SETUP+=(--primary-ip "$PRIMARY_IP")
  if [[ $DRY -eq 1 ]]; then
    echo "  [dry-run] pct exec $CTID -- env LS_XFER_SECRET=*** ${SETUP[*]}"
  else
    pct exec "$CTID" -- env "LS_XFER_SECRET=${LS_XFER_SECRET}" "${SETUP[@]}"
  fi
fi
unset LS_XFER_SECRET

echo
info "Container ${CTID} (${HOSTNAME_ARG}, ${SELF_IP}) ist eingerichtet."
if [[ "$ROLE" == "primary" ]]; then
  echo "  Nächster Schritt: ns2 anlegen – mit derselben Datei: bash ns-install.sh --role secondary"
  echo "  Den Schlüssel ns-xfer (siehe oben) dabei eingeben."
fi
echo "  Die Werte oben im Leitstand eintragen (Netzplan → Abgleich → DNS (BIND9) anbinden …)."
echo "  Später nochmals anzeigen: pct exec ${CTID} -- cat /etc/leitstand-dns/zugangsdaten.json"
