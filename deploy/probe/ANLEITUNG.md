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
| API | beliebige Werte aus der JSON- oder XML-Antwort eines Geräts (z. B. Container bei Portainer, Knoten bei Proxmox) | Anmeldung per Schlüssel, Token oder Kennwort; fertige Vorlagen unter „Geräteprofile“ |
| NTP | Antwortzeit, Zeitabweichung zur Uhr der Probe, Stratum, Quelle | optional höchste erlaubte Abweichung; Stratum 16 (nicht synchron) gilt als Fehler |
| DHCP | Zeit bis zum Angebot (DHCPOFFER), angebotene Adresse, Gateway, DNS, Lease | nur im Netz der Probe; mit „Erwarteter DHCP-Server“ wird jeder andere als **fremder DHCP-Server** gemeldet; es wird keine Adresse angefordert |
| LDAP | Anmeldung (Bind) und Suche, auch Active Directory | ohne TLS, LDAPS oder StartTLS; anonym oder mit Benutzer; Filter in einfacher Form `(attr=wert)` |
| RADIUS | Access-Request mit Testbenutzer (PAP, Message-Authenticator), Signatur der Antwort | die Probe muss am RADIUS-Server als Client mit dem Shared Secret eingetragen sein; „Erwartet: Ablehnung“ prüft nur, ob der Server antwortet |
| SMTP | Begrüßung, EHLO, STARTTLS bzw. SSL/TLS, Zertifikat, optional Anmeldung | es wird keine Mail verschickt |
| Port-Check (L4) | TCP: Verbindungsaufbau zum Port (mehrere Versuche, Zeit bis zur Annahme); UDP: Paket an den Port – Absage (ICMP „nicht erreichbar“) = geschlossen; dazu Gateway und Ziel per Ping | prüft nur bis Schicht 4 – ob der Dienst richtig antwortet, zeigen die L7-Tests |

**Schichten (DNS, HTTP, NTP, LDAP, RADIUS, SMTP):** Mit „Schichten mitmessen“ (Standard: an) pingt die Probe zusätzlich das lokale **Gateway** auf dem Weg zum Ziel und das **Ziel** selbst (L3) und misst den **TCP-Verbindungsaufbau** zum Port (L4); L7 ist die eigentliche Abfrage. Im Diagramm zeigt ein Streifen je Schicht, wann sie erreichbar war, darunter die **Zeitanteile** gestapelt (z. B. bei HTTP: DNS, TCP-Aufbau, TLS, Warten auf das erste Byte, Übertragung; bei DNS: Netz und Bearbeitung im Server) – umschaltbar auf Linien je Schicht. Schlägt ein Test fehl, steht dabei, an welcher Schicht es hängt (Gateway, L3, L4 oder L7). Manche Ziele beantworten grundsätzlich keinen Ping – dann bleibt L3 rot, obwohl der Dienst läuft. Die Zeitanteile gibt es für Zeiträume bis 48 Stunden; darüber zeigt das Diagramm die Linien.

**DHCP-Test:** Die Probe braucht dafür Root-Rechte (Port 68) und misst nur das Netz, in dem sie selbst steht.

**Vorlagen:** „Tests › Aus Vorlage …“ bietet Beispiel-Tests (Ping Gateway, DNS ns1 mit und ohne Cache, Filter wirkt, Webseite, Speedtest, SNMP für OPNsense/Cisco/Palo Alto, Portainer, Proxmox, Home Assistant, NTP1/NTP2, DHCP, LDAP/AD, RADIUS, SMTP). Vorlage wählen, Adressen und Zugangsdaten anpassen, speichern. Jeder eigene Test lässt sich im Dialog mit „Kopieren …“ klonen – die gespeicherten Zugangsdaten gehen dabei mit.

**Testpakete:** Mehrere Tests lassen sich als Paket zusammenfassen und in einem Schritt Probes, Standorten oder Standortgruppen zuweisen (Probes › Testpakete). Für Werte, die an jedem Standort anders sind, gibt es Platzhalter: `{gateway}` (Gateway der Probe), `{dns1}` und `{dns2}` (DNS-Server der Probe) – jede Probe setzt ihre eigenen ein.


### DNS: was messe ich womit?

Die Probe stellt die Frage selbst (eigener DNS-Client, ohne Cache des Betriebssystems und ohne Suchdomain) und misst die Zeit bis zur Antwort.

| Ziel | Name | Typ | DNS-Server | Einstellung |
|---|---|---|---|---|
| Antwortzeit des eigenen Resolvers | example.com | A | 192.168.5.53 | – |
| echte Auflösezeit bis ins Internet | example.com | A | 192.168.5.53 | Ohne Cache messen |
| eigene Zone wird ausgeliefert | my.home | SOA | 192.168.5.53 bzw. .54 | – |
| ein Eintrag stimmt | nas.my.home | A | 192.168.5.53 | Erwartet: 192.168.5. |
| Filter sperrt eine Domain | gesperrte Domain | A | 192.168.5.53 | Erwartet: NXDOMAIN |
| Vergleich mit öffentlichem DNS | example.com | A | 1.1.1.1 | – |

- **Erwartete Antwort** ist ein Teil der Antwort (z. B. eine IP) oder ein Antwortcode: `NXDOMAIN`, `REFUSED`, `SERVFAIL`, `NOERROR`.
- **Gesperrte Namen:** Ist ein Name im Filter gesperrt, antwortet ns1 mit NXDOMAIN – ein Test darauf schlägt fehl, obwohl DNS funktioniert. Für die Antwortzeit einen sicher nicht gesperrten Namen nehmen; ob ein Name gesperrt ist, zeigt *DNS › Filter › „Warum gesperrt?“*.
- **Zeitüberschreitung:** IP falsch, Port 53 in der Firewall zu, oder der Server lässt die Probe nicht fragen (*DNS › Server › Einstellungen › „Abfragen erlaubt von“ / „Rekursion erlaubt von“*).
- **REFUSED:** Die Probe darf den Server nicht fragen oder er ist für die Zone nicht zuständig. **SERVFAIL:** Forwarder nicht erreichbar oder DNSSEC-Fehler.

### API: Werte aus JSON oder XML

Der API-Test ruft eine Adresse des Geräts ab (GET, POST oder PUT) und holt einzelne Werte aus der Antwort.

- **Vorlage wählen** (Portainer, Proxmox VE, OPNsense, Home Assistant) oder ohne Vorlage selbst festlegen. Unter *Probes › Geräteprofile* lassen sich eigene Vorlagen anlegen oder mitgelieferte kopieren.
- **Anmeldung:** Schlüssel in einer Kopfzeile (z. B. `X-API-Key` bei Portainer, `Authorization` mit Vorsatz `PVEAPIToken=` bei Proxmox), Bearer-Token (Home Assistant), Benutzer und Kennwort (OPNsense: API-Key und Secret) oder Schlüssel in der Adresse. Der Schlüssel wird verschlüsselt gespeichert und nie im Browser angezeigt. Am Gerät einen eigenen Schlüssel nur mit Leserechten anlegen.
- **Antwort ansehen:** „Antwort von der Probe holen“ lässt die Probe das Gerät einmal abfragen (sie erreicht es, der Leitstand oft nicht) und zeigt die Antwort als Baum. Ein Klick auf einen Wert legt ihn an, „+ aus allen“ nimmt den Wert aus allen Einträgen einer Liste. Alternativ eine Beispiel-Antwort einfügen.
- **Pfade:** `data.cpu` (Unterobjekt), `[0]` (ein Eintrag), `[*]` (alle), `[?status=online]` bzw. `[?status!=online]` (filtern). XML wird wie JSON gelesen: Attribute mit `@`, Text mit `#text`.
- **Werte:** Zahl, Zähler (wird zu „pro Sekunde“) oder Text; mehrere Treffer zusammenfassen (Summe, Durchschnitt, kleinster, größter, Anzahl); Faktor und Einheit; „geteilt durch“ für Anteile (z. B. Speicher belegt ÷ gesamt × 100 = %); Warnung und Fehler über oder unter einem Grenzwert, bei Text die erlaubten Werte.

### SNMP: eigene OIDs und Geräteprofile

Neben den Interfaces kann ein SNMP-Test eigene Werte abfragen – einzelne OIDs (get) oder ganze Tabellen (walk, z. B. CPU je Kern zusammengefasst). Profile für Cisco (CPU, Speicher), Palo Alto (Sitzungen, CPU Management und Datenebene) und net-snmp/OPNsense (CPU, Last, Speicher) sind dabei.

- **Interfaces von der Probe holen** zeigt alle Interfaces des Geräts zum Ankreuzen.
- **OIDs erkunden** lässt die Probe einen Teilbaum abfragen (z. B. `1.3.6.1.4.1.9` für Cisco); „+“ legt einen Wert an, „+ Tabelle“ fasst eine Spalte zusammen.
- **Keine Interfaces abfragen** für Geräte, bei denen nur die eigenen Werte zählen.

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

## Grenzwerte, Alarme, Kennzahlen, Prognose

- **Grenzwert-Profile** (*Probes › Grenzwert-Profile*): Warnung, Fehler, Richtung, Verlust, Alarm-Dauer und Entwarn-Dauer für viele Tests auf einmal. Im Test leer gelassene Felder kommen aus dem Profil.
- **Alarm-Dauer:** so lange muss ein Grenzwert durchgehend verletzt sein, bevor ein Alarm entsteht – kurze Ausreißer lösen so nichts aus. **Entwarn-Dauer:** so lange muss alles wieder in Ordnung sein, bevor der Alarm endet – so flattert ein Alarm nicht.
- **Alarme** (*Probes › Alarme*): aktive und vergangene Alarme mit Dauer und Spitzenwert. Eine Benachrichtigung per Mail oder Push gibt es noch nicht.
- **Prognose:** im Verlauf „Prognose“ einschalten – Trendlinie mit Schwankungsband in die Zukunft, dazu „Warnung in etwa …“.
- **Kennzahlen:** im Verlauf auf „Kennzahlen“ umschalten – Stunden-, Tages- oder Wochenmaximum (oder Ø, Min) mit Überschreitungen und Prognose der nächsten Perioden. Die Stundenwerte bleiben 400 Tage; mit „Nur Stundenwerte aufbewahren“ speichert der Leitstand für diesen Test keine Einzelwerte über 2 Stunden hinaus.

### Eigene Diagramme und Summen

*Probes › Diagramme* zeigt beliebige Messreihen zusammen: Probe, Test und – bei SNMP – Interface mit eingehend, ausgehend, ein + aus oder Auslastung, bei API/SNMP auch eigene Werte. Zwei Einheiten bekommen je eine Achse. Reihen mit gleichem Summen-Namen und gleicher Einheit werden addiert – so ergeben die ISP-Interfaces zweier Geräte eine gemeinsame Kurve (Summe nur zu Zeitpunkten, an denen alle Reihen einen Wert haben). Interface-Werte gibt es für die Aufbewahrung der Einzelwerte (Standard 14 Tage).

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
- **Agent aktualisieren:** Standardmäßig holen sich die Probes eine neue Version nach einem Leitstand-Update selbst (*Einrichtung › Agents automatisch aktualisieren*). Von Hand: bei der Probe „Agent aktualisieren“ – solange es läuft, zeigt die Probe „Update läuft …“. Die Probe prüft die Prüfsumme, startet neu und hebt die vorherige Version auf: Läuft die neue dreimal nicht sauber an, kehrt sie von selbst zur vorherigen zurück und versucht diese Version nicht automatisch noch einmal („Noch einmal versuchen“ im Leitstand).
- **Puffer:** Das Dashboard zeigt je Probe, wie viele Messungen noch nicht übertragen sind. Nach einem Ausfall sinkt die Zahl von selbst.
- **Uhrzeit:** Messungen brauchen eine richtige Uhr. Im LXC kommt sie vom Proxmox-Host; „Uhrzeit nicht synchron“ heißt: NTP auf dem Host oder Rechner prüfen.

## Probe ersetzen oder entfernen

- **Neu aufgesetzt:** bei der Probe „Neu einrichten …“ → neuen Befehl ausführen. Die Messwerte im Leitstand bleiben.
- **Schlüssel verloren oder Gerät gestohlen:** „Neu einrichten …“ mit „Bisherigen Schlüssel sofort sperren“ – die alte Probe wird sofort abgewiesen. Oder bei der Probe „Gesperrt“ setzen.
- **Entfernen:** Probe im Leitstand löschen (mit allen Messwerten), dann den Container auf dem Proxmox-Host löschen: `pct stop <CTID> && pct destroy <CTID>`.

## Speicherbedarf

- Probe: 1 CPU, 512 MB, 4 GB Platte reichen für viele Tests. Der Puffer ist auf 300 MB begrenzt; darüber verwirft die Probe die ältesten Messungen.
- Leitstand: Einzelwerte bleiben 14 Tage (einstellbar), Stundenwerte gut ein Jahr.
