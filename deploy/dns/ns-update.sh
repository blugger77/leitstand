#!/usr/bin/env bash
# Leitstand DNS-Agent in bestehenden Containern aktualisieren (auf dem Proxmox-Host ausführen).
#
#   bash ns-update.sh 101 102        Container-IDs von ns1 und ns2
#   bash ns-update.sh                ohne Angabe: alle laufenden Container mit Leitstand DNS-Agent
#
# Erwartet die neue ns-agent.py im selben Ordner. Kopiert sie in jeden Container nach /opt/leitstand-dns/,
# startet den Agenten neu und prüft, ob er antwortet. BIND läuft dabei ununterbrochen weiter.
# Ab Agent 1.1 geht das auch direkt im Leitstand (DNS › Server › „Agent aktualisieren“).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT="$DIR/ns-agent.py"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  echo "Aufruf: bash ns-update.sh [<CTID> …]   z. B. bash ns-update.sh 101 102 (ohne Angabe: alle gefundenen)"
  exit 0
fi
command -v pct >/dev/null || { echo "Fehler: pct nicht gefunden – auf dem Proxmox-Host ausführen." >&2; exit 1; }
if [[ $# -eq 0 ]]; then
  for ct in $(pct list 2>/dev/null | awk 'NR>1 && $2=="running" {print $1}'); do
    if pct exec "$ct" -- test -f /opt/leitstand-dns/ns-agent.py 2>/dev/null; then set -- "$@" "$ct"; fi
  done
  [[ $# -gt 0 ]] || { echo "Kein laufender Container mit Leitstand DNS-Agent gefunden – Container-IDs angeben." >&2; exit 1; }
  echo "Gefunden: Container $*"
fi
[[ -f "$AGENT" ]] || { echo "Fehler: $AGENT fehlt." >&2; exit 1; }
NEW=$(sed -n "s/^VERSION = '\([0-9.]*\)'.*/\1/p" "$AGENT")
python3 -m py_compile "$AGENT" 2>/dev/null || { echo "Fehler: $AGENT ist keine gültige Python-Datei." >&2; exit 1; }

rc=0
for ct in "$@"; do
  echo "== Container $ct"
  if ! pct status "$ct" 2>/dev/null | grep -q running; then
    echo "   läuft nicht – übersprungen" >&2; rc=1; continue
  fi
  if ! pct exec "$ct" -- test -f /opt/leitstand-dns/ns-agent.py; then
    echo "   kein Leitstand DNS-Agent installiert – übersprungen" >&2; rc=1; continue
  fi
  OLD=$(pct exec "$ct" -- sed -n "s/^VERSION = '\([0-9.]*\)'.*/\1/p" /opt/leitstand-dns/ns-agent.py || true)
  pct exec "$ct" -- cp /opt/leitstand-dns/ns-agent.py /opt/leitstand-dns/ns-agent.py.vorher
  pct push "$ct" "$AGENT" /opt/leitstand-dns/ns-agent.py --perms 755
  pct exec "$ct" -- systemctl restart leitstand-dns-agent
  ok=""
  for _ in $(seq 1 20); do
    if pct exec "$ct" -- python3 -c "
import json, ssl, sys, urllib.request
c = json.load(open('/etc/leitstand-dns/agent.json'))
ctx = ssl._create_unverified_context()
h = json.load(urllib.request.urlopen(f'https://127.0.0.1:{c[\"port\"]}/api/health', context=ctx, timeout=3))
sys.exit(0 if h.get('agent') == '$NEW' else 1)" 2>/dev/null; then ok=1; break; fi
    sleep 1
  done
  if [[ -n "$ok" ]]; then
    echo "   Agent ${OLD:-?} → $NEW, läuft"
  else
    echo "   Agent antwortet nicht – zurück auf die vorherige Version" >&2
    pct exec "$ct" -- cp /opt/leitstand-dns/ns-agent.py.vorher /opt/leitstand-dns/ns-agent.py
    pct exec "$ct" -- systemctl restart leitstand-dns-agent
    pct exec "$ct" -- systemctl status leitstand-dns-agent --no-pager -n 15 || true
    rc=1
  fi
done
exit $rc
