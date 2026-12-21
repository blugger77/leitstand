# Leitstand DNS – Installation und Betrieb

Zwei eigene DNS-Server (BIND9) in je einem LXC-Container auf Proxmox, vollständig vom Netzplan verwaltet. **ns1** ist der Primary – dorthin schreibt der Netzplan. **ns2** ist der Secondary und übernimmt Zonen und Einträge automatisch von ns1. Im Container läuft neben BIND der **Leitstand DNS-Agent** (HTTPS, Port 9053). Über ihn verwaltet der Leitstand alles: Zonen, Einträge, Einstellungen, Statistik, Sicherung.

## Überblick

| | ns1 (Primary) | ns2 (Secondary) |
| --- | --- | --- |
| Beispiel-IP | 192.168.5.53/24 | 192.168.5.54/24 |
| Aufgabe | bekommt alle Änderungen vom Leitstand | übernimmt alles von ns1 (NOTIFY, Zonentransfer) |
| Container | Debian 13, 2 CPU, 2 GB (mit großen Filterlisten 3 GB), 4 GB Platte | gleich |

Voraussetzungen:

- Proxmox VE 8 oder neuer, Zugang zur Shell als root (Weboberfläche › Knoten › **Shell**).
- Ein Netz bzw. VLAN für die DNS-Server, aus dem die Container ins Internet kommen (Pakete laden) und das der Leitstand erreicht (Port 9053).
- Zwei freie IP-Adressen. Tipp: zuerst im Netzplan als Adressen ns1/ns2 eintragen.

Es gibt **zwei Installationswege**: Weg A geht direkt aus dem Leitstand (empfohlen), Weg B ist die manuelle Installation mit kopierten Dateien.

## Weg A: aus dem Leitstand (empfohlen)

1. Im Leitstand **Netzplan › DNS › Einrichtung › 1. DNS-Server installieren** öffnen.
2. Werte für ns1 und ns2 eintragen oder prüfen: Container-ID, Hostname, IP mit Präfix, Gateway, Bridge, VLAN, Storage, Debian-Version, Forwarder.
3. **Befehle erzeugen** klicken. Der Leitstand erzeugt einen Download-Link, der eine Stunde gilt, und zeigt zwei Befehle.
4. In der Proxmox-Weboberfläche den Knoten wählen (z. B. `proxmox`) › **Shell**. Den Befehl für **ns1** einfügen und mit Enter starten:

```bash
bash <(curl -fsSLk 'http://leitstand:3000/dns-install/<code>/get.sh') --role primary --yes --ctid 101 --ip 192.168.5.53/24 … --register 'http://leitstand:3000/dns-install/<code>/register'
```

5. Das Skript lädt die Dateien vom Leitstand nach `/root/leitstand-dns`, prüft sie per SHA-256, legt den Container an, installiert BIND9 und den Agenten und trägt ns1 **automatisch im Leitstand ein**.
6. Danach den Befehl für **ns2** einfügen. Den Schlüssel `ns-xfer` holt sich das Skript selbst aus ns1, wenn beide auf demselben Proxmox-Host laufen. Auch ns2 trägt sich selbst im Leitstand ein.
7. Zurück im Leitstand: Die Einrichtung zeigt beide Server als verbunden. Weiter mit den nächsten Schritten (Nameserver, Forwarder, Domains, Zonen).

Hinweise:

- Läuft ns2 auf einem **anderen Proxmox-Host** (z. B. `proxmox2`), den ns2-Befehl dort ausführen. Der Schlüssel `ns-xfer` wird dann abgefragt – anzeigen auf dem Host von ns1: `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info --secrets`.
- Ist der Link abgelaufen, im Leitstand einfach neue Befehle erzeugen.
- Der Leitstand muss vom Proxmox-Host aus unter der Adresse erreichbar sein, unter der du ihn im Browser öffnest. Sonst im Befehl die Adresse anpassen.
- Das Eintragen im Leitstand prüft die Verbindung mit Token und Zertifikat. Klappt es nicht (z. B. weil der Leitstand den Container nicht erreicht), zeigt das Skript die Zugangsdaten an; dann Weg B Schritt 5.

## Weg B: manuell (Dateien kopieren)

1. Die Dateien herunterladen: im Leitstand unter **Netzplan › DNS › Einrichtung** (`ns-install.sh`, `ns-setup.sh`, `ns-agent.py`, `ns-update.sh`).
2. Auf den Proxmox-Host kopieren, z. B. mit WinSCP oder vom PC aus:

```bash
ssh root@proxmox mkdir -p /root/leitstand-dns
scp ns-install.sh ns-setup.sh ns-agent.py ns-update.sh root@proxmox:/root/leitstand-dns/
```

3. ns1 installieren (in der Proxmox-Shell oder per SSH). Das Skript fragt alle Werte ab; in eckigen Klammern steht der Vorschlag, Enter übernimmt ihn, „-“ lässt ein Feld leer:

```bash
cd /root/leitstand-dns
bash ns-install.sh --role primary
```

4. ns2 installieren:

```bash
bash ns-install.sh --role secondary
```

5. Am Ende zeigt jedes Skript **Agent-URL, Agent-Token und Zertifikat-Fingerabdruck**. Im Leitstand unter **Netzplan › DNS › Einrichtung › ns1 verbinden** bzw. **ns2 verbinden** eintragen, **Prüfen**, dann **Verbinden**.

Ohne Rückfragen (alle Werte als Optionen):

```bash
bash ns-install.sh --role primary --yes --ctid 101 --ip 192.168.5.53/24 --gw 192.168.5.1 --vlan 5 --forwarders 192.168.11.91 --secondaries 192.168.5.54
bash ns-install.sh --role secondary --yes --ctid 102 --ip 192.168.5.54/24 --gw 192.168.5.1 --vlan 5 --primary-ip 192.168.5.53
```

`--dry-run` zeigt nur, was passieren würde.

## Nach der Installation

Im Leitstand **Netzplan › DNS › Einrichtung** der Reihe nach:

1. **Nameserver festlegen** – z. B. `ns1.my.home` 192.168.5.53 und `ns2.my.home` 192.168.5.54. Sie kommen als NS-Einträge in jede Zone.
2. **Forwarder** – wohin Internet-Namen gehen (z. B. Pi-hole 192.168.11.91). Bedingte Weiterleitungen unter Server › Einstellungen.
3. **Domains** – am Bereich (z. B. `my.home`), abweichend am Netz oder an der Adresse.
4. **Zonen anlegen** – aus den Vorschlägen (Domains und Reverse-Zonen der Netze).
5. Optional **bestehende Zonendateien übernehmen**.
6. **Prüfen und übertragen** – Prüfung ansehen, im Abgleich übertragen. Wenn alles passt: Server › Verbindung › „Änderungen sofort übertragen“.

Prüfen auf dem Proxmox-Host:

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py check
dig @192.168.5.53 nas.my.home
dig @192.168.5.54 nas.my.home      # gleiche Antwort von ns2
dig @192.168.5.53 google.com       # Weiterleitung ins Internet
```

## Zugangsdaten anzeigen

Die Zugangsdaten bleiben im Container. Anzeigen (ohne Token):

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info
```

Mit `--secrets` zusätzlich den Schlüssel `ns-xfer` (für die Einrichtung eines Secondary):

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info --secrets
```

Das Token ist nur als Prüfsumme gespeichert und lässt sich nicht mehr anzeigen. Bei Verlust ein neues erzeugen (nächster Abschnitt).

## Token verloren oder neu

1. Neues Token erzeugen – das alte ist sofort ungültig:

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py token
```

2. Im Leitstand **Netzplan › DNS › Server › ns1 › Verbindung**: das neue Token eintragen, **Speichern**.

Bis dahin zeigt der Leitstand bei diesem Server „Token falsch“. BIND und die Namensauflösung laufen davon unberührt weiter.

## Zertifikat und Fingerabdruck

- **Fingerabdruck anzeigen:** `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info`
- **Neues Zertifikat** (z. B. nach einer IP-Änderung oder wenn es abläuft – es gilt 10 Jahre):

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py cert --ip 192.168.5.53
```

- Danach im Leitstand unter **Server › Verbindung** das Feld Fingerabdruck leeren, **Prüfen**, den angezeigten Fingerabdruck mit der Ausgabe vergleichen, **Speichern**.
- Meldet der Leitstand „Zertifikat passt nicht“, obwohl du nichts geändert hast: nicht einfach übernehmen, sondern zuerst prüfen, ob unter der IP wirklich dein Container antwortet.

## Zugriff auf den Agenten beschränken

Der Agent nimmt nur Anfragen mit gültigem Token an. Zusätzlich lässt er sich auf die Leitstand-IP beschränken:

```bash
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py allow --clients 192.168.11.20
pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py allow --clear      # wieder alle (mit Token)
```

## Schlüssel ns-xfer

`ns-xfer` sichert Zonentransfer und NOTIFY zwischen ns1 und ns2. Er wird bei ns1 erzeugt und bei ns2 eingetragen.

- Anzeigen: `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py info --secrets`
- Ist ns2 verloren oder kaputt: ns2-Container löschen und neu installieren (Weg A oder B) – der Schlüssel kommt wieder von ns1.

## Agent aktualisieren

- **Normalfall:** Im Leitstand unter **DNS › Server › Status** erscheint „Jetzt aktualisieren“, sobald der Leitstand eine neuere Agent-Version mitbringt. BIND läuft dabei weiter.
- **Agent 1.0 (einmalig), ohne Dateien zu kopieren:** im Leitstand unter **DNS › Einrichtung › Agent auf dem neuesten Stand** „Befehl für die Proxmox-Shell erzeugen“ und in der Proxmox-Shell einfügen. Der Befehl findet alle Container mit Agent selbst, lädt den neuen Agenten vom Leitstand und startet ihn neu:

```bash
bash <(curl -fsSLk 'http://leitstand:3000/dns-install/<code>/get.sh') --update
```

- **Manuell:** neue `ns-agent.py` und `ns-update.sh` nach `/root/leitstand-dns` auf den Proxmox-Host kopieren, dann:

```bash
cd /root/leitstand-dns
bash ns-update.sh 101 102      # ohne IDs: alle gefundenen Container
```

Antwortet der neue Agent nicht, geht das Skript automatisch auf die vorherige Version zurück.

## Sicherung und Wiederherstellung

- Im Leitstand **DNS › Server › Sicherung**: jetzt sichern, automatisch (z. B. täglich, 14 behalten), herunterladen, einspielen.
- Gesichert werden BIND-Konfiguration, alle Zonen (inklusive der Änderungen aus dem Netzplan), Schlüssel und Einstellungen – nicht Token und Zertifikat.
- Beim Einspielen wird vorher automatisch gesichert. Schlägt die Prüfung fehl, geht der Server von selbst auf den alten Stand zurück.
- Container komplett verloren: neu installieren (Weg A oder B, gleiche IP), im Leitstand verbinden bzw. das Skript trägt ihn selbst neu ein, dann die letzte Sicherung einspielen. ns2 holt sich die Zonen danach von ns1.

## Leitstand neu aufgesetzt

Die DNS-Server laufen unabhängig vom Leitstand weiter. Neu verbinden:

1. Je Server ein neues Token erzeugen (`ns-agent.py token`) und den Fingerabdruck anzeigen (`ns-agent.py info`).
2. Im Leitstand **DNS › Einrichtung** ns1 und ns2 verbinden.
3. Die Zonen erscheinen automatisch. Freie Einträge (MX, TXT …) stehen auf dem Server und lassen sich im Abgleich unter „Nur auf dem Server“ wieder in den Plan übernehmen.

## Filter und Abfrage-Protokoll (ab Agent 1.3)

- Einstellen im Leitstand unter **DNS › Filter** – gilt für alle eigenen DNS-Server.
- Jeder Server lädt die Blocklisten selbst: der Container braucht **Internet-Zugang** (HTTPS) zu den Listen-Adressen. Gespeichert unter `/var/lib/leitstand-dns/blocklists/`, die Sperrzonen unter `/var/lib/bind/leitstand/*.rpz.leitstand.db`.
- **Arbeitsspeicher:** BIND braucht für die Sperrliste rund 400 Byte je Eintrag; mit „auch Unternamen“ zählt jeder Name doppelt, und beim Neuladen hält BIND die alte und die neue Liste kurz gleichzeitig. Faustregel: bis 200.000 Namen 2 GB, darüber 3 GB – `pct set 101 --memory 3072` (und 102, geht im laufenden Betrieb). Ab Agent 1.5 zeigt der Filter je Server den geschätzten Bedarf; reicht der freie Speicher nicht, baut der Agent die neue Liste nicht ein, behält die alte und meldet es. Der Cache ist auf 256 MB begrenzt (Server › Einstellungen › Speicher).
- Das Abfrage-Protokoll schreibt BIND nach `/var/log/named/leitstand-queries.log` (3 × 20 MB, rotiert); der Leitstand holt es alle 15 Sekunden ab.
- Prüfen im Container: `dig @127.0.0.1 doubleclick.net` → `NXDOMAIN` mit `rpz.leitstand` im Abschnitt AUTHORITY heißt: gefiltert. `rndc status` zeigt „query logging is ON“.

## Server umziehen oder entfernen

- **Auf einen anderen Proxmox-Host:** `pct migrate 102 proxmox2` (Cluster) – IP, Token und Zertifikat bleiben gleich.
- **Neue IP:** im Container ändern (`pct set 102 --net0 …`), dann `ns-agent.py cert --ip <neue IP>` und im Leitstand Agent-URL und Fingerabdruck anpassen. Bei ns2 auch die Nameserver im Leitstand anpassen; bei ns1 zusätzlich ns2 neu installieren (Primary-IP).
- **Entfernen:** im Leitstand unter Server › Verbindung › „Server entfernen“, dann auf dem Host `pct stop 102 && pct destroy 102`.

## Fehlersuche

| Meldung / Problem | Lösung |
| --- | --- |
| „Verbindung abgelehnt“ | Agent läuft nicht: `pct exec 101 -- systemctl status leitstand-dns-agent` |
| „Zeitüberschreitung“ / „Host nicht erreichbar“ | Firewall/VLAN: der Leitstand muss den Container auf Port 9053 erreichen |
| „Token falsch“ | neues Token erzeugen (siehe oben) |
| „Zertifikat passt nicht“ | Container neu installiert oder neues Zertifikat – Fingerabdruck neu übernehmen |
| „Zugriff von dieser Adresse nicht erlaubt“ | `ns-agent.py allow --clients <Leitstand-IP>` oder `--clear` |
| Container erreicht deb.debian.org nicht | Gateway, VLAN und DNS des Containers prüfen: `pct enter 101` |
| ns2 „hinterher“ / „fehlt noch“ | meist nach Sekunden erledigt; sonst `pct exec 102 -- journalctl -u named -n 50` |
| BIND startet nicht | `pct exec 101 -- python3 /opt/leitstand-dns/ns-agent.py check` |
| Link abgelaufen (Weg A) | im Leitstand neue Befehle erzeugen |

Logs:

```bash
pct exec 101 -- journalctl -u named -n 100
pct exec 101 -- journalctl -u leitstand-dns-agent -n 100
```

## Befehle im Container

| Befehl | Wofür |
| --- | --- |
| `ns-agent.py info [--secrets]` | URL, Fingerabdruck, Rolle; mit `--secrets` auch ns-xfer |
| `ns-agent.py token` | neues API-Token (altes wird ungültig) |
| `ns-agent.py cert [--ip IP]` | neues Zertifikat, neuer Fingerabdruck |
| `ns-agent.py allow --clients NETZE` / `--clear` | Agent nur für bestimmte Adressen |
| `ns-agent.py check` | Konfiguration prüfen, Zonen mit Seriennummer |
| `ns-agent.py render` | BIND-Konfiguration neu erzeugen und prüfen |

Aufruf jeweils: `pct exec <CTID> -- python3 /opt/leitstand-dns/ns-agent.py …`

## Sicherheit

- Token und Schlüssel nie in Chats, Tickets oder E-Mails kopieren – nur direkt im Leitstand eintragen bzw. vom Skript eintragen lassen.
- Das Token erlaubt alles am DNS-Server (Einstellungen, Sicherungen einspielen, Agent aktualisieren). Der Leitstand speichert es verschlüsselt.
- Der Download-Link für Weg A gilt eine Stunde. Über ihn lassen sich nur die Installationsdateien laden und Server eintragen, die mit gültigem Token und Zertifikat antworten.
- Abfragen und Rekursion sind standardmäßig nur aus privaten Netzen erlaubt. Port 53 nie ins Internet freigeben.
