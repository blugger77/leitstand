# Leitstand Probes

Eine **Probe** ist ein kleiner Messpunkt an einem Standort: ein LXC auf Proxmox oder ein beliebiger Debian/Ubuntu-Rechner mit dem Leitstand Probe-Agent. Sie misst aus Sicht dieses Standorts (Ping, DNS, Traceroute, HTTP) und meldet die Ergebnisse an den Leitstand.

- Die Probe baut die Verbindung **immer selbst** auf (HTTPS, ausgehend). Der Leitstand muss die Probe nie erreichen – eingehend ist am Standort nichts freizugeben.
- Alle Ergebnisse liegen zuerst **auf der Probe** (eigene kleine Datenbank) und werden erst gelöscht, wenn der Leitstand sie bestätigt hat. Fällt die Leitung oder der Leitstand aus, holt die Probe alles nach (Standard: bis 30 Tage).
- Der Agent läuft als eigener Benutzer **ohne root**; für Ping und Traceroute bekommt der Dienst nur das Recht `CAP_NET_RAW`.

## Erste Probe einrichten

1. Im Leitstand: **Netzplan › Probes › Einrichtung › Probe anlegen …** – Name, Mandant und Standort wählen.
2. Der Leitstand zeigt zwei Befehle mit einem **Einmalcode** (24 Stunden gültig, nur für eine Einrichtung). Der erste ist für den **Proxmox-Host** (Weboberfläche › Knoten › Shell): er legt einen unprivilegierten Debian-LXC an und richtet den Agent darin ein. Der zweite richtet nur den Agent ein, direkt auf einem **Debian/Ubuntu-Rechner** (z. B. Raspberry Pi, VM am Standort).
3. Befehl als root ausführen. Für den LXC fragt das Skript Container-ID, IP, VLAN usw. ab (Vorschlag in eckigen Klammern, Enter übernimmt).
4. Nach etwa einer Minute meldet sich die Probe im Leitstand (grüner Punkt) und zeigt ihre **Position im Netz**: interne Adressen, Gateway, DNS-Server, öffentliche Adresse, Anbieter und ungefähren Ort.

Vorschlag für die erste Probe im eigenen Netz (gleiches Netz wie ns1/ns2):

```
Container-ID: nächste freie · Hostname: probe1 · IP: 192.168.5.60/24 · VLAN: 5
1 CPU · 512 MB · 4 GB · DNS-Server: 192.168.5.53
```

Ohne Abfragen (alles angeben):

```
bash <(curl -fsSL 'https://leitstand.example/probe-install/<CODE>/get.sh') --yes --ctid 160 --hostname probe1 --ip 192.168.5.60/24 --gw 192.168.5.1 --vlan 5
```

## Tests

Unter **Probes › Tests** legst du fest, was gemessen wird, und weist es zu – einzelnen Probes, Standorten, Standortgruppen oder allen Probes (des Mandanten).

| Test | misst | Hinweise |
|---|---|---|
| Ping | Laufzeit (RTT), Paketverlust, Jitter | z. B. 10 Pakete je Messung; Grenzwerte für Laufzeit und Verlust |
| DNS | Antwortzeit eines bestimmten DNS-Servers, Antwortcode, Antwort | die Probe fragt den Server **direkt** (nicht über ihren eigenen Resolver – kein Cache auf der Probe). „Ohne Cache messen“ fragt einen zufälligen Namen unter der Domain: der Server muss wirklich auflösen |
| HTTP | Zeiten für DNS, Verbindung, TLS, erstes Byte, gesamt; Status; Zertifikat | optional erwarteter Status und Text, der vorkommen muss |
| Traceroute | Weg ins Ziel (mtr), Verlust und Zeit je Hop | Wegwechsel werden angezeigt; Abstand ab 5 Minuten |
| SNMP | Durchsatz ein/aus, Auslastung, Fehler und Status je Interface von Router, Firewall, Switch | v2c oder v3; ohne Auswahl alle verbundenen Interfaces; Abstand ab 1 Minute |
| Probe zu Probe | Laufzeit, Verlust, Jitter, vertauschte Pakete zwischen zwei Probes (UDP) | die Gegenstelle antwortet nur auf signierte Pakete anderer Probes |
| Speedtest | Download, Upload, Latenz ohne Last | gegen speed.cloudflare.com (oder eigenen Server); belastet die Leitung – selten messen |

### SNMP: Leitung und Messungen vergleichen

Die Probe fragt Router, Firewall oder Switch am Standort per SNMP ab (Interface-Zähler wie Cacti). Im Verlauf jedes anderen Tests lässt sich die **Auslastung eines Interfaces dahinter einblenden** („Vergleichen mit Auslastung“) – so sieht man, ob schlechte Ping- oder DNS-Werte mit einer vollen Leitung zusammenfallen. Das Dashboard zeigt unter **Leitungen** je Gerät das am stärksten ausgelastete Interface.

- **Am Gerät** nur Lesezugriff freigeben und nur für die IP der Probe: Cisco z. B. `snmp-server community <community> RO <ACL>` bzw. ein SNMPv3-Benutzer mit `priv`; Palo Alto unter *Device › Setup › Operations › SNMP Setup* (und SNMP im Management-Profil des Interfaces); OPNsense über das Plugin **os-net-snmp** (*Dienste › Net-SNMP*).
- **Zugangsdaten** (Community, Kennwörter) speichert der Leitstand verschlüsselt, zeigt sie nie im Browser und gibt sie nur über die verschlüsselte Verbindung an die Probe. Auf der Probe stehen sie nie in der Befehlszeile.
- **Probes vor Agent 1.1** brauchen einmal das Paket: `pct exec <CTID> -- apt-get install -y snmp`.
- Ohne Interface-Auswahl nimmt die Probe alle **verbundenen** Interfaces (höchstens 64). Für Switches besser gezielt die Uplinks angeben, z. B. `Gi1/0/1, Gi1/0/2`.

### Probe zu Probe

Jede Probe beantwortet auf **UDP 8862** (Einrichtung, 0 = aus) Pakete anderer Probes – nur, wenn sie mit dem gemeinsamen Schlüssel des Leitstands signiert sind, und höchstens 200 je Sekunde. Die Antwort ist nie größer als die Anfrage.

- Im eigenen Netz reicht „interne Adresse der Gegenstelle“.
- Zwischen Standorten: über VPN die interne Adresse, sonst „öffentliche Adresse“ – dann am Standort der Gegenstelle UDP 8862 per Portweiterleitung auf die Probe freigeben (Quelle am besten auf die öffentliche Adresse der messenden Probe beschränken).

### Speedtest

Misst Download, Upload und Latenz ohne Last gegen speed.cloudflare.com (oder einen eigenen Server). Während der Messung ist die Leitung voll ausgelastet; der Dialog zeigt die Datenmenge pro Tag. Standard: stündlich mit 25 MB Download und 10 MB Upload.

Neue oder geänderte Tests holen sich die Probes mit ihrer nächsten Meldung (Standard: jede Minute).

## Von außen erreichbar machen (Standorte außerhalb)

Für Probes **im eigenen Netz** ist nichts zu tun. Für Probes an anderen Standorten muss der Leitstand aus dem Internet erreichbar sein – aber **nur** für die Probes:

| Pfad | wofür |
|---|---|
| `/api/probe-agent/` | Meldungen der Probes (Schlüssel je Probe) |
| `/probe-install/` | Einrichtung mit dem Einmalcode (nur während der Einrichtung nötig) |

Alles andere – Anmeldung, Startseite, Netzplan – bleibt intern. Beide Pfade kennen nur den Einmalcode bzw. den Schlüssel der jeweiligen Probe (im Leitstand nur als Prüfsumme gespeichert), begrenzen Fehlversuche je Adresse (20 in 15 Minuten) und geben sonst nichts heraus.

### Nginx Proxy Manager

1. **Hosts › Proxy Hosts › Add Proxy Host** – eigener Name nur für die Probes, z. B. `probes.example.com` (DNS-Eintrag auf deine öffentliche Adresse).
2. Scheme/Forward Hostname/Port: wie dein Leitstand (z. B. `http`, `192.168.11.11`, `3000`).
3. **Block Common Exploits** einschalten, Websockets nicht nötig.
4. Reiter **SSL**: Let's Encrypt-Zertifikat anfordern, **Force SSL** und **HTTP/2** an.
5. Reiter **Advanced** – nur die zwei Pfade durchlassen, alles andere abweisen:

```
if ($request_uri !~ ^/(api/probe-agent/|probe-install/)) { return 404; }
client_max_body_size 16m;
```

6. Im Leitstand unter **Probes › Einrichtung** die öffentliche Adresse eintragen: `https://probes.example.com` (mit Port, wenn es nicht 443 ist). Beim Einrichten einer Probe an einem anderen Standort verwendet der Befehl dann diese Adresse.

Prüfen von außen (z. B. Handy ohne WLAN):

```
curl -s https://probes.example.com/            # → 404
curl -s https://probes.example.com/api/probe-agent/v1/x   # → {"error":"unbekannt"}
```

### Eigener Port über OPNsense (Portweiterleitung auf Nginx Proxy Manager)

Wenn Port 443 schon belegt ist oder die Probes einen eigenen Port bekommen sollen – z. B. von außen **8443** auf den Nginx Proxy Manager in **192.168.5.2**:

1. **OPNsense › Firewall › NAT › Port Forward › Hinzufügen:** Interface WAN, Protokoll TCP, Ziel *WAN address*, Zielport **8443**, Weiterleiten an **192.168.5.2** Port **443**. Die passende Firewall-Regel lässt OPNsense automatisch anlegen. Quelle optional auf die Adressen deiner Standorte beschränken.
2. **Nginx Proxy Manager:** Proxy-Host wie oben (eigener Name, nur die zwei Pfade, Advanced-Eintrag). Er hört weiter auf 443 – die 8443 gibt es nur außen.
3. **Zertifikat:** Let's Encrypt prüft per HTTP über Port 80. Ist der nicht nach außen offen, im Nginx Proxy Manager beim Zertifikat **DNS Challenge** wählen (Zugang beim DNS-Anbieter der Domain) oder ein vorhandenes Wildcard-Zertifikat nehmen.
4. **Weg zum Leitstand:** Der Nginx Proxy Manager muss den Leitstand erreichen (z. B. 192.168.11.11 mit dem Port des Leitstands) – Regel auf der OPNsense vom Netz 192.168.5.0/24 zu dieser Adresse und diesem Port.
5. **Im Leitstand** unter Probes › Einrichtung als öffentliche Adresse eintragen: `https://probes.example.com:8443` (mit Port).

Beim Einrichten einer Probe wählst du dann „im eigenen Netz“ (direkt zum Leitstand) oder „an einem anderen Standort“ (über die öffentliche Adresse). Die erste Probe im eigenen Netz braucht nichts davon.

### OPNsense

- Port 443 zeigt per Portweiterleitung (NAT › Port Forward) auf den Nginx Proxy Manager – meist schon vorhanden.
- Zusätzlich möglich: in der Weiterleitung als Quelle nur die öffentlichen Adressen deiner Standorte zulassen (Alias), wenn sie feste Adressen haben.
- Der Leitstand selbst bekommt **keine** eigene Freigabe – nur Nginx Proxy Manager spricht mit ihm.

### Selbst signiertes Zertifikat (nur intern)

Erreichen die Probes den Leitstand nur über ein selbst signiertes Zertifikat, im Einrichtungsdialog „Leitstand hat ein selbst signiertes Zertifikat“ anhaken. Die Probe merkt sich beim Einrichten den Fingerabdruck und nimmt danach **nur noch genau dieses Zertifikat** an. Wird das Zertifikat erneuert, die Probe neu einrichten.

## Betrieb

- **Zustand im Container:** `systemctl status leitstand-probe` · Protokoll: `journalctl -u leitstand-probe -f`
- **Anzeigen:** `runuser -u leitstand-probe -- python3 /opt/leitstand-probe/probe-agent.py info` (Leitstand, Puffer, Uhrzeit, Werkzeuge)
- **Agent aktualisieren:** im Leitstand bei der Probe „Agent aktualisieren“. Die Probe holt die neue Version mit ihrer nächsten Meldung, prüft die Prüfsumme und startet neu.
- **Puffer:** Das Dashboard zeigt je Probe, wie viele Messungen noch nicht übertragen sind. Nach einem Ausfall sinkt die Zahl von selbst.
- **Uhrzeit:** Messungen brauchen eine richtige Uhr. Im LXC kommt sie vom Proxmox-Host; „Uhrzeit nicht synchron“ heißt: NTP auf dem Host oder Rechner prüfen.

## Probe ersetzen oder entfernen

- **Neu aufgesetzt:** bei der Probe „Neu einrichten …“ → neuen Befehl ausführen. Die Messwerte im Leitstand bleiben.
- **Schlüssel verloren oder Gerät gestohlen:** „Neu einrichten …“ mit „Bisherigen Schlüssel sofort sperren“ – die alte Probe wird sofort abgewiesen. Oder bei der Probe „Gesperrt“ setzen.
- **Entfernen:** Probe im Leitstand löschen (mit allen Messwerten), dann den Container auf dem Proxmox-Host löschen: `pct stop <CTID> && pct destroy <CTID>`.

## Speicherbedarf

- Probe: 1 CPU, 512 MB, 4 GB Platte reichen für viele Tests. Der Puffer ist auf 300 MB begrenzt; darüber verwirft die Probe die ältesten Messungen.
- Leitstand: Einzelwerte bleiben 14 Tage (einstellbar), Stundenwerte gut ein Jahr.
