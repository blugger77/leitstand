# Leitstand DNS – BIND9 auf Proxmox (LXC)

Zwei DNS-Server, die der Netzplan im Leitstand vollständig verwaltet:

| Server | Rolle | Aufgabe |
|---|---|---|
| **ns1** (z. B. 192.168.5.53) | Primary | Der Leitstand schreibt hier alle Einträge (Dynamic DNS mit TSIG) und legt Zonen an |
| **ns2** (z. B. 192.168.5.54) | Secondary | Übernimmt Zonen und Einträge automatisch von ns1 (Catalog-Zone, NOTIFY, Zonentransfer mit TSIG) |

Der Netzplan ist die **einzige Wahrheit**: Änderungen direkt in BIND werden im Abgleich als Abweichung gemeldet und beim Übertragen überschrieben.

## Dateien

| Datei | Läuft auf | Zweck |
|---|---|---|
| `ns-install.sh` | Proxmox-Host | legt den Debian-LXC an und ruft darin `ns-setup.sh` auf |
| `ns-setup.sh` | im Container | installiert BIND9 und den Agenten, erzeugt Schlüssel, Token und Zertifikat |
| `ns-agent.py` | im Container | Verwaltungs-Agent (HTTPS-API): Status, Zonen, Einträge, Forwarder, Statistik, Sicherung/Wiederherstellung |
| `ns-update.sh` | Proxmox-Host | neuen Agenten in bestehende Container einspielen (nur nötig von Agent 1.0 auf 1.1, danach im Leitstand) |

Die ausführliche Schritt-für-Schritt-Anleitung (beide Installationswege, Token/Zertifikat wiederherstellen, Fehlersuche) steht in **ANLEITUNG.md** und im Leitstand unter **Netzplan › DNS › Anleitung**.

**Weg A (empfohlen):** Im Leitstand unter **Netzplan › DNS › Einrichtung** die Werte eintragen und „Befehle erzeugen“ – je einen Befehl in der Proxmox-Shell einfügen. Die Dateien kommen direkt vom Leitstand (Link gilt 1 Stunde, SHA-256 geprüft), die Server tragen sich danach selbst ein.

**Weg B (manuell):** Alle Dateien in einen Ordner auf den Proxmox-Host kopieren, z. B. `/root/leitstand-dns/`. Im Leitstand gibt es sie unter **Netzplan › DNS › Einrichtung** zum Herunterladen.

## Installation

### 1. ns1 (Primary) auf `proxmox`

```bash
cd /root/leitstand-dns
bash ns-install.sh --role primary
```

Das Skript fragt Container-ID, Hostname, IP mit Präfix, Gateway, Bridge, VLAN, Storage, Debian-Version, Forwarder und optional die Leitstand-IP ab. In eckigen Klammern steht der Vorschlag: Enter übernimmt ihn, „-“ lässt ein Feld leer.

Vorschläge: `ns1`, `192.168.5.53/24`, Gateway `192.168.5.1`, `vmbr0`, VLAN `5`, Debian 13, Forwarder `192.168.11.91` (pi-hole-2), Secondary `192.168.5.54`.

Am Ende gibt das Skript **einmalig** aus:
- **Agent-URL, Agent-Token und Zertifikat-Fingerabdruck** → im Leitstand eintragen (Netzplan › DNS › Einrichtung)
- **Schlüssel „ns-xfer“** → bei der Einrichtung von ns2 eingeben
- Der TSIG-Schlüssel „leitstand“ bleibt im Container – der Agent nutzt ihn für Zonentransfer und Updates, im Leitstand muss er nicht eingetragen werden.

Später nochmals anzeigen: `pct exec <CTID> -- cat /etc/leitstand-dns/zugangsdaten.json`

### 2. ns2 (Secondary) auf `proxmox2`

Die drei Dateien auch auf `proxmox2` kopieren, dann:

```bash
bash ns-install.sh --role secondary
```

Vorschläge: `ns2`, `192.168.5.54/24`, Primary `192.168.5.53`. Den Schlüssel **ns-xfer** von ns1 eingeben (wird nicht angezeigt). ns2 übernimmt danach automatisch alle Zonen von ns1.

> Liegt das VLAN 5 auf `proxmox2` auf einer anderen Bridge, dort entsprechend angeben.

### Ohne Rückfragen

```bash
bash ns-install.sh --role primary --yes --ip 192.168.5.53/24 --vlan 5
LS_XFER_SECRET='…' bash ns-install.sh --role secondary --yes --ip 192.168.5.54/24 --vlan 5
```

`--dry-run` zeigt nur, was passieren würde.

## Im Leitstand verbinden

**Netzplan › DNS › Einrichtung** führt durch alle Schritte: ns1 und ns2 verbinden, Nameserver und Forwarder festlegen, Domains an Bereich/Netz/Adresse, Zonen anlegen, bestehende Zonendateien übernehmen, prüfen und übertragen.

## Agent aktualisieren

- **Ab Agent 1.1:** im Leitstand unter DNS › Server › Status „Jetzt aktualisieren“ (der Leitstand bringt die passende Version mit).
- **Von 1.0 auf 1.1 (einmalig):** neue `ns-agent.py` und `ns-update.sh` in den Ordner auf dem Proxmox-Host legen und

```bash
bash ns-update.sh 101 102     # Container-IDs von ns1 und ns2
```

BIND läuft dabei weiter; antwortet der neue Agent nicht, geht das Skript auf die vorherige Version zurück. Beim ersten Start erzeugt der neue Agent die BIND-Konfiguration einmal neu (z. B. darf der Agent den eigenen Server jetzt immer über localhost fragen).

## Prüfen

```bash
pct exec <CTID> -- rndc status
pct exec <CTID> -- systemctl status named leitstand-dns-agent
dig @192.168.5.53 catalog.leitstand SOA     # nur lokal/mit Schlüssel – von außen: REFUSED ist richtig
dig @192.168.5.53 google.com                # Weiterleitung ins Internet
```

## Wie es zusammenspielt

- **Einträge** (A, AAAA, PTR, CNAME, MX, TXT, SRV …): Der Leitstand schickt die Änderungen an den Agenten, der sie als dynamische Updates (RFC 2136, `nsupdate`) mit dem TSIG-Schlüssel `leitstand` an BIND gibt. BIND zählt die Seriennummer hoch und benachrichtigt ns2.
- **Zonen**: Der Leitstand legt sie über den Agenten auf ns1 an. ns1 trägt sie in die Catalog-Zone `catalog.leitstand` ein, und ns2 richtet sie daraufhin selbst ein. NS-Einträge und Glue kommen aus den Nameserver-Einstellungen; ändern sie sich, gleicht der Agent alle Zonen an.
- **Lesen/Abgleich**: Zonentransfer (AXFR, `dig`) durch den Agenten mit dem Schlüssel `leitstand`.
- **Bedingte Weiterleitung**: Weiterleitungszonen (`type forward`) je Domain, Modus `only` oder `first`.
- **Statistik**: Der Agent liest den BIND-Statistikkanal (nur lokal) und liefert eine Zusammenfassung: Anfragen, Antwortcodes, Typen, Anfragen je Zone.
- **Sicherung**: Der Agent schreibt offene Änderungen in die Zonendateien (`rndc sync`) und packt `/etc/bind`, `/var/lib/bind` und die Einstellungen als `.tar.gz`. Token, Agent-Schlüssel und Zertifikat gehören nicht dazu.
- **Wiederherstellung**: Zuerst wird der aktuelle Stand gesichert (`/var/backups/leitstand-dns/vor-wiederherstellung-…`). Dann wird eingespielt und mit `named-checkconf -z` geprüft, danach startet BIND neu. Bei einem Fehler wird automatisch der vorherige Stand wiederhergestellt. Die Seriennummern werden angehoben, damit ns2 nachzieht.

## Agent-API (für den Leitstand)

HTTPS auf Port 9053 mit selbst signiertem Zertifikat (der Leitstand prüft den Fingerabdruck), Kopfzeile `Authorization: Bearer <Token>`.

| Methode | Pfad | |
|---|---|---|
| GET | `/api/health` | ohne Token – lebt der Agent? |
| GET | `/api/status` | Rolle, BIND-Version, läuft?, Zonen mit Seriennummer |
| GET/PUT | `/api/settings` | Forwarder, Weiterleitungszonen, erlaubte Netze, Nameserver, Secondaries |
| GET/POST | `/api/zones` | Zonen auflisten/anlegen (nur Primary) |
| GET | `/api/zones/<name>/records` | alle Einträge der Zone (AXFR) |
| POST | `/api/zones/<name>/update` | `{ delete: [...], add: [...] }` – Einträge ändern (RFC 2136, geprüft) |
| POST | `/api/agent-update` | neue Agent-Version einspielen und neu starten |
| DELETE | `/api/zones/<name>` | Zone entfernen (Dateien in den Papierkorb, `?purge=1` löscht) |
| GET | `/api/stats` | Statistik (`?raw=1` = vollständige BIND-Daten) |
| GET | `/api/check` | `named-checkconf -z` |
| GET | `/api/backup` | Sicherung als `.tar.gz` |
| POST | `/api/restore` | Sicherung einspielen (geprüft, mit automatischem Rückweg) |

Neues Token erzeugen: `pct exec <CTID> -- python3 /opt/leitstand-dns/ns-agent.py token`

## Sicherheit

- Schlüssel und Token nicht in Chats oder Tickets kopieren, nur direkt im Leitstand eintragen.
- Das Token erlaubt alles am DNS-Server (Einstellungen, Sicherungen einspielen, Agent aktualisieren) – wie ein Administrator-Zugang behandeln. Der Leitstand speichert es verschlüsselt.
- `--allowed-clients <Leitstand-IP>` beschränkt den Agenten zusätzlich auf den Leitstand.
- Zonentransfers nur mit Schlüssel (`ns-xfer` zwischen den Servern, `leitstand` für den Leitstand), dynamische Updates nur mit dem Schlüssel `leitstand`.
- Rekursive Abfragen standardmäßig nur aus privaten Netzen (10/8, 172.16/12, 192.168/16).
