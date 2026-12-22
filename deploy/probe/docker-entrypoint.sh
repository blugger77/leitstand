#!/usr/bin/env bash
# Leitstand Probe im Docker-Container – einrichten (beim ersten Start oder mit neuem Code) und Agent starten.
#
# Umgebungsvariablen:
#   LEITSTAND_URL            Adresse des Leitstands (aus dem Befehl im Leitstand)
#   LEITSTAND_CODE           Einmalcode für die Einrichtung; ein neuer Code richtet die Probe neu ein
#   LEITSTAND_INSECURE_PIN   1 = Leitstand mit selbst signiertem Zertifikat: Fingerabdruck beim Einrichten merken
#   LEITSTAND_CERT_SHA256    Fingerabdruck des Zertifikats direkt angeben (statt INSECURE_PIN)
#
# Befehle:  run (Standard) · info (Zustand anzeigen, auch als „probe-info“) · version
set -euo pipefail

DATA="${LEITSTAND_PROBE_DATA:-/data}"
AGENT=/opt/leitstand-probe/probe-agent.py
U=leitstand-probe
CONF="$DATA/agent.json"
MARK="$DATA/.enroll-code"   # Prüfsumme des zuletzt verwendeten Codes – derselbe Code richtet nicht zweimal ein

log() { echo "[leitstand-probe] $*"; }

# wie der systemd-Dienst: eigener Benutzer, nur CAP_NET_RAW, keine weiteren Rechte
AS_PROBE=(setpriv --reuid "$U" --regid "$U" --init-groups
  --inh-caps=-all,+net_raw --ambient-caps=-all,+net_raw --bounding-set=-all,+net_raw
  --no-new-privs --)

cmd="${1:-run}"
[[ "$(basename "$0")" == "probe-info" ]] && cmd=info

[[ $EUID -eq 0 ]] || { log "Container muss als root starten (der Agent selbst läuft danach ohne root)"; exit 1; }
install -d -m 0700 "$DATA"
chown -R "$U:$U" "$DATA"

case "$cmd" in
  info) exec "${AS_PROBE[@]}" python3 "$AGENT" info ;;
  version) exec python3 "$AGENT" version ;;
  run) ;;
  *) exec "$@" ;;
esac

# Einrichten: beim ersten Start oder wenn ein neuer Code gesetzt ist („Neu einrichten …“ im Leitstand)
if [[ -n "${LEITSTAND_CODE:-}" ]]; then
  sum="$(printf '%s' "$LEITSTAND_CODE" | sha256sum | cut -c1-64)"
  if [[ ! -f "$CONF" || "$(cat "$MARK" 2>/dev/null || true)" != "$sum" ]]; then
    [[ -n "${LEITSTAND_URL:-}" ]] || { log "LEITSTAND_URL fehlt"; sleep 60; exit 1; }
    args=(enroll --url "$LEITSTAND_URL" --code "$LEITSTAND_CODE")
    [[ "${LEITSTAND_INSECURE_PIN:-0}" == "1" ]] && args+=(--insecure-pin)
    [[ -n "${LEITSTAND_CERT_SHA256:-}" ]] && args+=(--cert-sha256 "$LEITSTAND_CERT_SHA256")
    log "Beim Leitstand eintragen …"
    if "${AS_PROBE[@]}" python3 "$AGENT" "${args[@]}"; then
      printf '%s\n' "$sum" > "$MARK"
    elif [[ -f "$CONF" ]]; then
      # Code abgelaufen oder schon verbraucht: mit der bisherigen Einrichtung weiterlaufen, nicht bei jedem Start neu versuchen
      printf '%s\n' "$sum" > "$MARK"
      log "Neu einrichten fehlgeschlagen – die Probe läuft mit der bisherigen Einrichtung weiter"
    else
      # nicht im Takt neu versuchen: der Leitstand sperrt Adressen nach mehreren Fehlversuchen
      log "Eintragen fehlgeschlagen – Code abgelaufen? Im Leitstand neu erzeugen und den Container mit dem neuen Code starten."
      sleep 60
      exit 1
    fi
    chown "$U:$U" "$MARK"
  fi
fi

if [[ ! -f "$CONF" ]]; then
  log "Noch nicht eingerichtet: LEITSTAND_URL und LEITSTAND_CODE setzen (Befehl aus dem Leitstand, Netzplan › Probes)"
  sleep 60
  exit 1
fi

# Ende mit Code 3 = Agent hat sich aktualisiert: Docker startet den Container über --restart neu
exec "${AS_PROBE[@]}" python3 "$AGENT" run
