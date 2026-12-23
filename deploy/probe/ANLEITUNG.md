# Leitstand Probes

Eine **Probe** ist ein kleiner Messpunkt an einem Standort: ein LXC auf Proxmox oder ein beliebiger Debian/Ubuntu-Rechner mit dem Leitstand Probe-Agent. Sie misst aus Sicht dieses Standorts – vom Ping zum Gateway bis zur Anmeldung am Domänencontroller – und meldet die Ergebnisse an den Leitstand. Diese Anleitung erklärt alles, was es im Bereich Probes gibt: Einrichtung, Tests, Schichten, Diagramme, Grenzwerte, Baseline, Kennzahlen, Datenhaltung und Betrieb.

## Überblick: wie es zusammenspielt

```
Probe (am Standort)                              Leitstand
  misst nach Plan  ──►  eigene kleine Datenbank  ──HTTPS, ausgehend──►  speichert, wertet aus, zeigt an
                        (Puffer bis bestätigt)   ◄── Tests, Einstellungen, Aufträge ──
```

- Die Probe baut die Verbindung **immer selbst** auf (HTTPS, ausgehend). Der Leitstand muss die Probe nie erreichen – am Standort ist eingehend nichts freizugeben (Ausnahme: „Probe zu Probe“, siehe unten).
- Bei jeder Meldung (Standard: jede Minute) holt sich die Probe die **Tests**, die ihr zugewiesen sind, und liefert die **Ergebnisse**. Neue oder geänderte Tests gelten also spätestens nach einer Minute.
- Alle Ergebnisse liegen zuerst **auf der Probe** und werden erst gelöscht, wenn der Leitstand sie bestätigt hat. Fällt die Leitung oder der Leitstand aus, holt die Probe alles nach (bis 30 Tage, höchstens 300 MB).
- Der Leitstand bewertet jedes Ergebnis beim Eintreffen (Grenzwerte, Baseline, Alarm) und verdichtet es zu Stundenwerten.
- Der Agent läuft als eigener Benutzer **ohne root**; der Dienst bekommt nur das Recht `CAP_NET_RAW` (für Ping, Traceroute und das Mitlesen der DHCP-Antworten).
- Zugangsdaten (SNMP-Community, API-Schlüssel, Kennwörter, Shared Secrets) speichert der Leitstand **verschlüsselt**, zeigt sie nie im Browser und gibt sie nur über die verschlüsselte Verbindung an die Probe.

## Erste Probe einrichten

1. Im Leitstand: **Netzplan › Probes › Einrichtung › Probe anlegen …** – Name, Mandant und Standort wählen.
2. Der Leitstand zeigt drei Befehle mit einem **Einmalcode** (24 Stunden gültig, nur für eine Einrichtung). Der erste ist für den **Proxmox-Host** (Weboberfläche › Knoten › Shell): er legt einen unprivilegierten Debian-LXC an und richtet den Agent darin ein. Der zweite richtet nur den Agent ein, direkt auf einem **Debian/Ubuntu-Rechner** (z. B. Raspberry Pi, VM am Standort). Der dritte startet die Probe als **Docker-Container** (siehe unten).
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

### Als Docker-Container (Opengear, NAS, Docker-Host)

Das Image `ghcr.io/blugger77/leitstand-probe` (amd64 und arm64) enthält den Agent mit allen Werkzeugen. Es eignet sich für Geräte, die ohnehin am Standort stehen und Container ausführen können: **Opengear Operations Manager** (OM1200/OM2200, x86 mit Docker), ein NAS oder einen beliebigen Docker-Host. Ältere Opengear-Konsolenserver (ACM7000, IM7200, CM7100) haben kein Docker.

```
docker rm -f leitstand-probe 2>/dev/null
docker run -d --name leitstand-probe --restart unless-stopped \
  --network host --cap-add NET_RAW -v leitstand-probe:/data \
  -e LEITSTAND_URL='https://leitstand.example' -e LEITSTAND_CODE='<CODE>' \
  ghcr.io/blugger77/leitstand-probe:latest
```

- **`--network host`:** Die Probe misst aus dem Netz des Geräts – mit dessen Adressen, Gateway und DNS-Servern. Im Docker-eigenen Netz wären Gateway- und DHCP-Tests sinnlos.
- **Rechte:** Der Container startet als root, der Agent läuft darin aber als eigener Benutzer und bekommt nur `CAP_NET_RAW` (Ping, Traceroute, DHCP-Test) – wie der systemd-Dienst im LXC.
- **Volume `/data`:** Schlüssel, Einstellungen und Messpuffer. Es bleibt beim Neuanlegen des Containers erhalten.
- **Neu einrichten:** Im Leitstand „Neu einrichten …“ und den angezeigten Befehl ausführen. Ein **neuer** Code richtet die Probe im selben Volume neu ein; derselbe Code beim nächsten Start ändert nichts. Ist der Code abgelaufen, läuft die Probe mit der bisherigen Einrichtung weiter.
- **Selbst signiertes Zertifikat:** zusätzlich `-e LEITSTAND_INSECURE_PIN=1` (setzt der Dialog, wenn das Häkchen gesetzt ist).
- **Aktualisieren:** Mit „Agents automatisch aktualisieren“ holt sich der Agent neue Versionen selbst; `--restart unless-stopped` startet ihn danach neu. Ein neues Image (`docker pull …` und den Befehl erneut ausführen) bringt zusätzlich neue Werkzeuge.
- **Zustand und Protokoll:** `docker exec leitstand-probe probe-info` · `docker logs -f leitstand-probe`
- **Uhrzeit:** Im Container stellt der Host die Uhr; die Probe zeigt deshalb „Host“ als Quelle.
- **Image privat?** Ist das Paket auf GitHub privat, vorher `docker login ghcr.io` mit einem Token mit dem Recht `read:packages`. Das Image enthält nur den Agent, keine Schlüssel – man kann das Paket auch öffentlich stellen (GitHub › Packages › leitstand-probe › Package settings).

Auf einem **Opengear Operations Manager** läuft der Befehl in der Shell des Geräts als root bzw. mit `sudo`. Mit Lighthouse lässt sich derselbe Container auch zentral auf mehrere Geräte verteilen. Am besten nur kurze Tests (Ping, DNS, HTTP, Gateway) und Speedtests selten – besonders, wenn das Gerät über LTE angebunden ist.

## Die Ansicht „Probes“

Links in der Seitenleiste:

| Eintrag | was du dort findest |
|---|---|
| **Dashboard** | alle Probes mit Zustand (meldet sich, CPU, Speicher, Platte, offener Puffer), Probleme, Übersicht je Standort und Standortgruppe, Leitungen (SNMP) |
| **Alarme** | aktive und vergangene Alarme mit Beginn, Dauer und Spitzenwert |
| **Probes** | jede Probe einzeln: Position im Netz, Zustand, alle ihre Tests nach Schicht; gegliedert nach **Einsatzbereich** (z. B. Core, Edge), zuklappbar |
| **Tests** | alle Tests: anlegen, aus Vorlage, bearbeiten, ankreuzen und als Testpaket speichern; wahlweise nach Schicht oder als eine Liste (gleiche Einstellung wie bei den Probes) |
| **Testpakete** | mehrere Tests gemeinsam zuweisen |
| **Diagramme** | eigene Diagramme aus beliebigen Messreihen, auch als Summe |
| **Standortgruppen** | Standorte zusammenfassen, z. B. „alle Filialen“ – Tests lassen sich einer Gruppe zuweisen |
| **Geräteprofile** | fertige Werte für API- und SNMP-Tests (mitgeliefert oder eigene) |
| **Grenzwert-Profile** | Grenzwerte, Alarm-Dauer und Baseline für viele Tests auf einmal |
| **Einrichtung** | Probes anlegen, öffentliche Adresse, Aufbewahrung, automatische Agent-Updates |

**Einsatzbereich und Typ:** Verwaltet werden beide unter *Verwaltung › Einsatzbereiche*: Bereiche anlegen, umbenennen (die Probes ziehen mit), löschen (die Probes stehen dann unter „ohne Einsatzbereich“), mit einer Beschreibung versehen und in die Reihenfolge der Seitenleiste bringen; darunter alle Probes mit Einsatzbereich und Typ zum direkten Ändern, mehrere ankreuzen und gemeinsam zuweisen. Einzeln geht es auch unter Probe › Bearbeiten …. Der *Einsatzbereich* gliedert die Probes in der Seitenleiste – z. B. **Core** für große Probes im Rechenzentrum und **Edge** für kleine Probes draußen; frei wählbar, bereits benutzte werden vorgeschlagen. Probes ohne Einsatzbereich stehen unter „ohne Einsatzbereich“. Der *Typ* (z. B. „LXC (Proxmox)“, „Raspberry Pi 4“) steht mit Symbol in der Seitenleiste und in der Kachel „System“. Leer gelassen gilt, was der Agent ab 1.5.8 selbst erkennt: Container (LXC, Docker), virtuelle Maschine (KVM, VMware, Hyper-V …), Raspberry-Pi-Modell oder Hersteller und Modell der Hardware.

Der Knopf **Kurzname** oben zeigt die Standorte in der Seitenleiste mit ihrem Kürzel statt dem vollen Namen.

### Seite einer Probe

- **Position im Netz:** interne Adressen, Gateway, DNS-Server der Probe, öffentliche Adresse, Anbieter, Ort (laut Anbieter). „Position neu ermitteln“ fragt sie sofort neu ab.
- **Zustand:** CPU, Speicher, Platte, Puffer (noch nicht übertragene Messungen), Agent-Version, Uhrzeit.
- **Uhrzeit (ab Agent 1.5.3):** die Uhr der Probe (läuft mit, in ihrer Zeitzone), die **Abweichung zum Leitstand** (Uhr der Probe minus Uhr des Leitstands beim Empfang der Meldung – ab 2 Sekunden gibt es einen Hinweis, weil Messzeiten dann verschoben sind), ob die Uhr synchron ist, die **Zeitquelle** (chrony, systemd-timesyncd oder die Uhr des Hosts) und der **NTP-Server** mit Stratum, Abweichung zum Server und Abfrageabstand. In einem LXC-Container stellt der Host die Uhr – bei Proxmox also auf dem Host NTP einrichten und prüfen; der Container hat keinen eigenen Zeitdienst, darum steht dort „Uhr des Hosts“ ohne NTP-Server.
- **Tests auf dieser Probe**, wie im OSI-Modell von oben nach unten: **L7 – Web und API**, **L7 – Netzdienste**, **L7 – Geräte (SNMP)**, **L4 – Transport** (Port-Checks), **L3 – Netzwerk** (Ping, Traceroute, Probe zu Probe). Jede Schicht ist ein eigener Block mit Zählern für Fehler und Warnungen. „eine Liste“ zeigt alle Tests ohne Gruppen, aber ebenfalls nach Schicht geordnet (L7 oben … L3 unten), innerhalb der Schicht nach der gewählten Spalte.
- Die Tabelle lässt sich nach jeder Spalte **sortieren** und oben **durchsuchen** (Name, Art, Ziel, Fehler). Ein Klick auf einen Test klappt seinen **Verlauf** auf (▸ zu, ▾ offen); der geöffnete Test ist mit Akzentleiste links und getöntem Hintergrund als Block abgesetzt, unten steht „▴ … schließen“, zum nächsten Test gibt es Abstand; darin sind gewählte Zeilen (z. B. ein Interface) neutral grau markiert und die Diagramme leicht hell hinterlegt; „Alle aufklappen“ öffnet alle – zusammen mit der gemeinsamen Zeitlinie (siehe „Diagramme lesen“) lassen sich so mehrere Tests zur selben Zeit vergleichen. Welche Tests aufgeklappt sind, merkt sich der Browser **je Probe** – auch nach dem Neuladen oder einem Wechsel zu einer anderen Probe und zurück.

## Tests

Unter **Probes › Tests** legst du fest, was gemessen wird, und weist es zu – einzelnen Probes, Standorten, Standortgruppen oder allen Probes (des Mandanten).

Jeder Test steht in der **höchsten OSI-Schicht, die er prüft** – er prüft die Schichten darunter mit. Ein HTTP-Test (L7) funktioniert nur, wenn auch die TCP-Verbindung (L4) und die IP-Erreichbarkeit (L3) stimmen.

| Schicht | Test | misst | Hinweise |
|---|---|---|---|
| L7 | HTTP | Zeiten für DNS, Verbindung, TLS, erstes Byte, gesamt; Status; Zertifikat | optional erwarteter Status und Text, der vorkommen muss |
| L7 | API | beliebige Werte aus der JSON- oder XML-Antwort eines Geräts (z. B. Container bei Portainer, Knoten bei Proxmox) | Anmeldung per Schlüssel, Token oder Kennwort; fertige Vorlagen unter „Geräteprofile“ |
| L7 | Speedtest | Download, Upload, Latenz ohne Last | gegen speed.cloudflare.com (oder eigenen Server); belastet die Leitung – selten messen |
| L7 | DNS | Antwortzeit eines bestimmten DNS-Servers, Antwortcode, Antwort | die Probe fragt den Server **direkt** (kein Cache auf der Probe). „Ohne Cache messen“ fragt einen zufälligen Namen unter der Domain: der Server muss wirklich auflösen |
| L7 | NTP | Antwortzeit, Zeitabweichung zur Uhr der Probe, Stratum, Quelle | optional höchste erlaubte Abweichung; Stratum 16 (nicht synchron) gilt als Fehler |
| L7 | DHCP | Zeit bis zum Angebot (DHCPOFFER), angebotene Adresse, Gateway, DNS, Lease | nur im Netz der Probe; mit „Erwarteter DHCP-Server“ wird jeder andere als **fremder DHCP-Server** gemeldet; es wird keine Adresse angefordert |
| L7 | LDAP | Anmeldung (Bind) und Suche, auch Active Directory | ohne TLS, LDAPS oder StartTLS; anonym oder mit Benutzer; Filter in einfacher Form `(attr=wert)` |
| L7 | RADIUS | Access-Request mit Testbenutzer (PAP, Message-Authenticator), Signatur der Antwort | die Probe muss am RADIUS-Server als Client mit dem Shared Secret eingetragen sein |
| L7 | SMTP | Begrüßung, EHLO, STARTTLS bzw. SSL/TLS, Zertifikat, optional Anmeldung | es wird keine Mail verschickt |
| L7 | SSH | Anmeldung (Kennwort oder Schlüssel) bis zur Eingabeaufforderung, optional ein Befehl und dessen Ausgabe | Hostschlüssel wird beim ersten Mal gelernt; ändert er sich, schlägt der Test fehl |
| L7 | SNMP | Durchsatz ein/aus, Auslastung, Fehler und Status je Interface von Router, Firewall, Switch; eigene OIDs | v2c oder v3; Abstand ab 1 Minute |
| L4 | Port-Check | TCP: Verbindungsaufbau zum Port (mehrere Versuche, Zeit bis zur Annahme); UDP: Paket an den Port; dazu Gateway und Ziel per Ping | prüft nur bis Schicht 4 – ob der Dienst richtig antwortet, zeigen die L7-Tests |
| L3 | Ping | Laufzeit (RTT), Paketverlust, Jitter | z. B. 10 Pakete je Messung; Grenzwerte für Laufzeit und Verlust |
| L3 | Traceroute | Weg ins Ziel (mtr), Verlust und Zeit je Hop | Wegwechsel werden angezeigt; Abstand ab 5 Minuten |
| L3 | Probe zu Probe | Laufzeit, Verlust, Jitter, vertauschte Pakete zwischen zwei Probes (UDP) | die Gegenstelle antwortet nur auf signierte Pakete anderer Probes |

**SSH-Test:** Im Test-Dialog prüft „Eingabeaufforderung prüfen“ das Muster sofort an einer Beispielzeile und mit „An der Probe prüfen“ an der echten Anmeldung (ab Agent 1.5.10) – mit den letzten Zeilen der Sitzung und einem Vorschlag für das Muster. Darunter steht eine Kurzanleitung zum Kopieren: eigenen Benutzer ohne Admin-Rechte anlegen (Debian/Ubuntu, Fedora/RHEL), mit Kennwort oder Schlüssel, Weiterleitungen sperren und den Benutzer wieder entfernen.

**Abstand:** wie oft gemessen wird – Ping, DNS, HTTP, API, NTP, Port-Check und Probe zu Probe ab 15 s (ab Agent 1.5.9, ältere Agents messen höchstens alle 30 s), LDAP und RADIUS ab 30 s, SNMP, DHCP, SMTP und SSH ab 60 s, Traceroute ab 300 s, Speedtest ab 600 s (10 Minuten; ab Agent 1.5.1 – ältere Agents messen höchstens alle 15 Minuten).

**Zeitpunkt der Messungen (ab Agent 1.5.2):** Die Probe misst auf dem Raster der Uhr – alle 5 Minuten also um :00, :05, :10 …, alle 30 Sekunden um :00 und :30. Jeder Test bekommt dabei einen festen kleinen Versatz (höchstens 4 % des Abstands, nie mehr als 10 Sekunden), damit nicht alle Tests in derselben Sekunde starten; auf einer Probe laufen trotzdem höchstens 8 Tests gleichzeitig. Gespeichert wird der **Start** der Messung (früher das Ende – ein Traceroute oder Speedtest lag dadurch bis zu einer Minute daneben). Läuft ein Test länger als sein Abstand, entfällt der nächste Termin, statt sich zu verschieben. In den Diagrammen sitzen Balken deshalb genau auf den Zeitpunkten (:00, :05 …).

**Zuweisung:** direkt an Probes, an Standorte (alle Probes dort), an Standortgruppen oder an alle Probes des Mandanten. Ein Test kann gleichzeitig auf vielen Probes laufen; jede misst und speichert für sich.

### Schichten mitmessen

Bei DNS, HTTP, NTP, LDAP, RADIUS, SMTP und SSH ist **„Schichten mitmessen“** standardmäßig an. Die Probe misst dann zu jedem Ergebnis zusätzlich:

| Schicht | was | wie |
|---|---|---|
| Gateway | lokaler Router auf dem Weg zum Ziel | Ping (3 Pakete); das Ergebnis gilt 15 Sekunden für alle Tests |
| L3 | Ziel per IP erreichbar | Ping zum Ziel (3 Pakete) |
| L4 | Port nimmt Verbindungen an | TCP-Verbindungsaufbau zum Port (bei DNS zusätzlich: hat UDP 53 geantwortet) |
| L7 | der Dienst antwortet richtig | die eigentliche Abfrage |

Im Verlauf zeigt ein **Schichten-Streifen** je Schicht, wann sie erreichbar war (grün = immer, gelb = teilweise, rot = nie), von **L7 oben bis Gateway unten** – wie im OSI-Modell. Schlägt ein Test fehl, steht dabei, **an welcher Schicht es hängt**:

- **Gateway:** schon der eigene Router antwortet nicht – Problem im eigenen Netz (Kabel, WLAN, VLAN, Router).
- **L3:** das Ziel antwortet nicht auf Ping, das Gateway schon – Weg, Routing oder Ziel ausgefallen. Manche Ziele beantworten grundsätzlich keinen Ping; dann bleibt L3 rot, obwohl der Dienst läuft.
- **L4:** das Ziel ist erreichbar, aber der Port nimmt keine Verbindung an – Dienst läuft nicht oder Firewall.
- **L7:** Verbindung steht, aber die Antwort stimmt nicht (Status, Inhalt, Zertifikat, Antwortcode).

### Zeitanteile (gestapelt)

Über dem Schichten-Streifen zeigt der Verlauf die **Zeitanteile** einer Messung als gestapelte Säulen – zusammen ergeben sie die Gesamtzeit:

| Test | Anteile (von unten nach oben) |
|---|---|
| HTTP | DNS-Auflösung · L4 TCP-Aufbau · TLS · Warten auf erstes Byte · Übertragung |
| DNS, NTP, RADIUS | Netz (L3-Laufzeit, aus dem Ping) · Bearbeitung im Server |
| LDAP | L4 TCP-Aufbau · Anmeldung · Suche · Rest (TLS u. a.) |
| SMTP | L4 TCP-Aufbau · Begrüßung · EHLO, TLS, Anmeldung |
| SSH | L4 TCP-Aufbau · Anmeldung bis Eingabeaufforderung · Befehl |

„als Linien je Schicht“ schaltet auf Linien um (L7 gesamt, L4 TCP-Aufbau, L3 Ping Ziel, Ping Gateway). Die Zeitanteile gibt es für Zeiträume bis 48 Stunden; darüber zeigt das Diagramm die Linien.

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
- **Gesperrte Namen:** Ist ein Name im Filter gesperrt, antwortet ns1 mit NXDOMAIN – ein Test darauf schlägt fehl, obwohl DNS funktioniert. Für die Antwortzeit einen sicher nicht gesperrten Namen nehmen; ob ein Name gesperrt ist, zeigt *DNS › Filter › „Warum gesperrt?“* oder die Spalte „Grund“ im Abfrage-Log.
- **Zeitüberschreitung:** IP falsch, Port 53 in der Firewall zu, oder der Server lässt die Probe nicht fragen (*DNS › Server › Einstellungen › „Abfragen erlaubt von“ / „Rekursion erlaubt von“*).
- **REFUSED:** Die Probe darf den Server nicht fragen oder er ist für die Zone nicht zuständig. **SERVFAIL:** Forwarder nicht erreichbar oder DNSSEC-Fehler.

### Port-Check (L4): TCP oder UDP

- **TCP:** Die Probe baut mehrmals (Standard 3) eine Verbindung zum Port auf und misst die Zeit bis zur Annahme. Der Wert ist der Durchschnitt; „Fehlgeschlagene Verbindungen“ zählt wie der Paketverlust beim Ping (Grenzwerte dafür im Test).
- **UDP:** UDP kennt keinen Verbindungsaufbau. Die Probe schickt ein Paket an den Port (optional mit eigenem Inhalt, Text oder `hex:…`):
  - Antwort → **offen**
  - Absage per ICMP „Port nicht erreichbar“ → **geschlossen** (Fehler)
  - keine Antwort → **offen oder gefiltert**; mit „Antwort verlangen“ zählt das als Fehler. Manche Dienste antworten nur auf eine passende Anfrage – dann den passenden Inhalt mitgeben.
- Gateway und Ziel werden wie bei „Schichten mitmessen“ zusätzlich per Ping geprüft.

### NTP

Die Probe fragt den Zeitserver direkt (SNTP) und rechnet **Laufzeit** und **Zeitabweichung** zu ihrer eigenen Uhr aus. Stratum 16 heißt: der Server ist selbst nicht synchron (Fehler). Stratum 0 mit Kennung („Kiss-o'-Death“) heißt: der Server verweigert. „Höchste Abweichung“ macht aus einer zu großen Abweichung einen Fehler. Die Abweichung ist nur so gut wie die Uhr der Probe – sie sollte selbst per NTP gestellt sein (im LXC: vom Proxmox-Host).

### DHCP

Die Probe schickt ein **DHCPDISCOVER** als Broadcast in ihr eigenes Netz und sammelt eine Sekunde lang die Angebote ein. Sie fordert **keine Adresse an** (kein REQUEST) – der Server hält das Angebot höchstens kurz zurück.

- **Erwarteter DHCP-Server:** jeder andere, der antwortet, wird als **fremder DHCP-Server** gemeldet (Fehler) – z. B. ein versehentlich angeschlossener Router. Ohne Angabe gibt es bei mehreren Servern eine Warnung.
- **Zufällige MAC-Adresse:** fragt als unbekanntes Gerät – zeigt, was ein neues Gerät bekommt.
- Gemessen wird nur das Netz, in dem die Probe steht. Für andere VLANs braucht es dort eine Probe.
- Läuft auf der Probe ein eigener DHCP-Client, der Port 68 belegt, liest die Probe die Antworten mit einem Paket-Socket mit (Recht `CAP_NET_RAW`, das sie schon hat).

### LDAP, RADIUS, SMTP

- **LDAP:** Verbindung (ohne TLS 389, LDAPS 636 oder StartTLS), Anmeldung (Bind – anonym oder mit Bind-DN und Kennwort), dann eine Suche (Basis, Bereich, Filter, mindestens Treffer). Für Active Directory z. B. Bind-DN `CN=probe,OU=Dienste,DC=my,DC=home`, Basis `DC=my,DC=home`, Bereich „ganzer Teilbaum“, Filter `(sAMAccountName=probe)`, mindestens 1 Treffer. Ein eigener Benutzer nur für die Probe, ohne Rechte, reicht.
- **RADIUS:** Access-Request mit Testbenutzer (PAP). Am RADIUS-Server muss die IP der Probe als **Client** mit diesem **Shared Secret** eingetragen sein – sonst verwirft er die Anfrage still (Zeitüberschreitung). Die Antwort wird mit dem Secret geprüft; eine falsche Signatur heißt: Secret stimmt nicht. „Erwartet: Ablehnung“ prüft nur, ob der Server antwortet – ohne echtes Kennwort.
- **SMTP:** Verbindung, Begrüßung (220), EHLO, STARTTLS (oder SSL/TLS ab Verbindungsbeginn), Zertifikat, optional Anmeldung. Es wird keine Mail verschickt. Zertifikate, die in weniger als 14 Tagen ablaufen, ergeben eine Warnung (auch bei HTTP und LDAP).

### SSH: Anmeldung bis zur Eingabeaufforderung

Die Probe meldet sich mit dem SSH-Programm an (Paket `openssh-client`, bei neuen Probes dabei; sonst `apt-get install -y openssh-client` im Container), wartet, bis die **Eingabeaufforderung** kommt, schickt optional einen **Befehl** und meldet sich wieder ab.

- **Anmeldung:** Kennwort oder privater Schlüssel (OpenSSH- oder PEM-Format, ohne Passphrase). Beides wird verschlüsselt gespeichert, nie im Browser angezeigt und auf der Probe nur für die Dauer der Messung in einer geschützten Datei abgelegt. Am besten ein eigener Benutzer nur für die Probe, mit Leserechten.
- **Eingabeaufforderung erkennen:** Leer gelassen erkennt die Probe die übliche Form – die letzte Zeile endet mit `$`, `#`, `>` oder `%` (z. B. `probe@server:~$`, `switch01#`, `admin@fw>`). Für ein bestimmtes Gerät ein eigenes Muster (regulärer Ausdruck) für die letzte Zeile, z. B. `^switch01#` – dann zählt nur genau diese Aufforderung als Erfolg. Steuerzeichen (Farben) werden vorher entfernt.
- **Befehl und Ausgabe:** z. B. `show version` mit „muss enthalten: 17.9“ oder `uptime`. Die Probe wartet nach dem Befehl wieder auf die Eingabeaufforderung.
- **Hostschlüssel:** Beim ersten Mal lernt die Probe den Schlüssel des Servers (je Test). Ändert er sich später, schlägt der Test fehl – Schutz vor einem vertauschten Gerät. Wurde das Gerät wirklich ersetzt, im Test „Hostschlüssel vergessen“ anhaken und speichern.
- **Gemessen:** TCP-Aufbau (L4), die Kennung des Servers (z. B. `OpenSSH_9.6`) und die Zeit bis zur Eingabeaufforderung, mit Befehl die Zeit bis zur Antwort. Fehlermeldungen: „Anmeldung abgelehnt“, „keine Eingabeaufforderung erkannt – zuletzt: …“ (Muster prüfen), „Hostschlüssel hat sich geändert“.
- **Anmeldedauer:** Die Zeit vom Start der Verbindung bis die Eingabeaufforderung erscheint (Schlüsseltausch, Anmeldung, Start der Shell) steht in den Details als „angemeldet in …“ und ist ohne Befehl der Messwert des Tests – also auch die Linie im Verlauf, Grenzwerte, Baseline und Kennzahlen gelten dafür. Mit Befehl ist der Messwert die Gesamtzeit; die Anteile zeigt „Zeitanteile“ (TCP-Aufbau, Anmeldung bis Eingabeaufforderung, Befehl). Eine langsame Anmeldung hat oft einen DNS-Grund: der Server schlägt den Namen der Probe nach (`UseDNS`) – dann hilft ein Eintrag für die Probe im DNS oder `UseDNS no`.

#### Test-Benutzer mit minimalen Rechten anlegen (Linux)

Für den SSH-Test reicht ein Benutzer **ohne** sudo und ohne besondere Gruppen. Beispiel: Benutzer `probe`, die Probe hat die IP `192.168.5.60`.

**1. Benutzer anlegen**

```
# Debian / Ubuntu
sudo adduser --disabled-password --gecos "Leitstand Probe" probe

# Fedora (RHEL, Rocky, Alma ebenso)
sudo useradd -m -c "Leitstand Probe" probe
```

Prüfen, dass er in keiner Admin-Gruppe ist: `id probe` – es darf weder `sudo` (Debian/Ubuntu) noch `wheel` (Fedora) dabei sein.

**2a. Anmeldung mit Schlüssel (empfohlen)**

Schlüsselpaar auf deinem eigenen Rechner erzeugen (nicht auf dem Server, ohne Passphrase):

```
ssh-keygen -t ed25519 -N '' -C leitstand-probe -f probe_key
```

Den **öffentlichen** Schlüssel (`probe_key.pub`) auf dem Server eintragen – mit Einschränkungen: nur von der Probe, keine Weiterleitungen, aber mit Terminal (das braucht der Test für die Eingabeaufforderung):

```
sudo install -d -m 700 -o probe -g probe /home/probe/.ssh
echo 'restrict,pty,from="192.168.5.60" ssh-ed25519 AAAA…inhalt-von-probe_key.pub… leitstand-probe' | sudo tee /home/probe/.ssh/authorized_keys
sudo chown probe:probe /home/probe/.ssh/authorized_keys && sudo chmod 600 /home/probe/.ssh/authorized_keys
# nur Fedora/RHEL (SELinux): Kennzeichnung richtig setzen
sudo restorecon -R /home/probe/.ssh
```

Den **privaten** Schlüssel (`probe_key`, beginnt mit `-----BEGIN OPENSSH PRIVATE KEY-----`) trägst du im Test unter „Privater Schlüssel“ ein – direkt im Leitstand, nirgends sonst hineinkopieren. Danach `probe_key` auf deinem Rechner löschen oder sicher verwahren.

**2b. Anmeldung mit Kennwort**

```
sudo passwd probe
```

Ist auf dem Server die Kennwort-Anmeldung abgeschaltet (`PasswordAuthentication no`), sie nur für diesen Benutzer und nur von der Probe erlauben (siehe Schritt 3).

**3. SSH-Server für diesen Benutzer einschränken**

Datei `/etc/ssh/sshd_config.d/leitstand-probe.conf` anlegen:

```
Match User probe Address 192.168.5.60
    AllowTcpForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTunnel no
    # nur für Kennwort-Anmeldung nötig, wenn sie sonst aus ist:
    # PasswordAuthentication yes
```

Nutzt der Server `AllowUsers` oder `AllowGroups`, dort `probe` ergänzen. Prüfen und neu starten:

```
sudo sshd -t
sudo systemctl restart ssh      # Debian / Ubuntu
sudo systemctl restart sshd     # Fedora / RHEL
```

**4. Optional noch enger**

- Eingeschränkte Shell – kein `cd`, keine eigenen Programmpfade: `sudo usermod -s /bin/rbash probe`. Für einen Befehl im Test (z. B. `uptime`) reicht das.
- Firewall: SSH nur von der Probe zulassen – `sudo ufw allow from 192.168.5.60 to any port 22 proto tcp` (Ubuntu) bzw. `sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="192.168.5.60" service name="ssh" accept' && sudo firewall-cmd --reload` (Fedora).

**5. Ausprobieren** (vom eigenen Rechner bzw. von der Probe):

```
ssh -i probe_key probe@server
```

Es muss die Eingabeaufforderung kommen, z. B. `probe@server:~$`. Genau diese Form erkennt der Test ohne eigenes Muster.

**Netzwerkgeräte:** ebenfalls einen eigenen Benutzer mit den kleinsten Rechten anlegen – z. B. Cisco `username probe privilege 1 secret <kennwort>` (Eingabeaufforderung `switch01>`), OPNsense ein Benutzer ohne Gruppen mit Shell-Zugriff nur, wenn wirklich nötig, Palo Alto eine Admin-Rolle „Read Only“ für CLI.

### API: Werte aus JSON oder XML

Der API-Test ruft eine Adresse des Geräts ab (GET, POST oder PUT) und holt einzelne Werte aus der Antwort.

- **Vorlage wählen** (Portainer, Proxmox VE, OPNsense, Home Assistant) oder ohne Vorlage selbst festlegen. Unter *Probes › Geräteprofile* lassen sich eigene Vorlagen anlegen oder mitgelieferte kopieren.
- **Anmeldung:** Schlüssel in einer Kopfzeile (z. B. `X-API-Key` bei Portainer, `Authorization` mit Vorsatz `PVEAPIToken=` bei Proxmox), Bearer-Token (Home Assistant), Benutzer und Kennwort (OPNsense: API-Key und Secret) oder Schlüssel in der Adresse. Am Gerät einen eigenen Schlüssel nur mit Leserechten anlegen.
- **Antwort ansehen:** „Antwort von der Probe holen“ lässt die Probe das Gerät einmal abfragen (sie erreicht es, der Leitstand oft nicht) und zeigt die Antwort als Baum. Ein Klick auf einen Wert legt ihn an, „+ aus allen“ nimmt den Wert aus allen Einträgen einer Liste. Alternativ eine Beispiel-Antwort einfügen.
- **Pfade:** `data.cpu` (Unterobjekt), `[0]` (ein Eintrag), `[*]` (alle), `[?status=online]` bzw. `[?status!=online]` (filtern). XML wird wie JSON gelesen: Attribute mit `@`, Text mit `#text`.
- **Werte:** Zahl, Zähler (wird zu „pro Sekunde“) oder Text; mehrere Treffer zusammenfassen (Summe, Durchschnitt, kleinster, größter, Anzahl); Faktor und Einheit; „geteilt durch“ für Anteile (z. B. Speicher belegt ÷ gesamt × 100 = %); Warnung und Fehler über oder unter einem Grenzwert, bei Text die erlaubten Werte.

### SNMP: Interfaces, eigene OIDs, Geräteprofile

Die Probe fragt Router, Firewall oder Switch am Standort per SNMP ab (Interface-Zähler wie Cacti). Neben den Interfaces kann ein SNMP-Test eigene Werte abfragen – einzelne OIDs (get) oder ganze Tabellen (walk, z. B. CPU je Kern zusammengefasst). Profile für Cisco (CPU, Speicher), Palo Alto (Sitzungen, CPU Management und Datenebene) und net-snmp/OPNsense (CPU, Last, Speicher) sind dabei.

- **Interfaces von der Probe holen** zeigt alle Interfaces des Geräts zum Ankreuzen. Ohne Auswahl nimmt die Probe alle **verbundenen** Interfaces (höchstens 64) – für Switches besser gezielt die Uplinks angeben, z. B. `Gi1/0/1, Gi1/0/2`.
- **OIDs erkunden** lässt die Probe einen Teilbaum abfragen (z. B. `1.3.6.1.4.1.9` für Cisco); „+“ legt einen Wert an, „+ Tabelle“ fasst eine Spalte zusammen.
- **Auswahl ändern** (Feld „Interfaces“, Name oder Index): wirkt nur auf neue Messungen. Bereits gespeicherte Messungen werden nicht verändert oder gelöscht – der Verlauf eines Interfaces, das nicht mehr abgefragt wird, bleibt erhalten, bis die Einzelwerte ablaufen (Standard 14 Tage). Die Tabelle zeigt nur die Interfaces der letzten Messung. Nimmt man es wieder auf, geht sein Verlauf weiter, mit einer Lücke für die Zeit dazwischen; der erste Wert danach ist eine „erste Abfrage“ (Durchsatz braucht zwei Zählerstände). Der Name passt ohne Rücksicht auf Groß- und Kleinschreibung auf ifName und ifDescr, die Zahl auf den ifIndex.
- **Index oder Name?** Verlauf, Vergleich und Diagramme hängen am **ifIndex**. Manche Geräte vergeben den nach einem Neustart oder Umbau neu (z. B. OPNsense bei VLAN-, VPN- und Tunnel-Interfaces). Dann zeigt derselbe Index ein anderes Interface. Bei solchen Geräten in der Auswahl den Namen statt des Index angeben – die Auswahl stimmt dann, der Verlauf beginnt beim neuen Index aber neu.
- **Eigene Namen:** Im Feld „Eigene Namen“ gibt man Interfaces eine eigene Bezeichnung, z. B. `1 = Internet, igb1 = LAN, Gi1/0/48 = Uplink`. Links steht Index oder Name, rechts die Bezeichnung (je höchstens 40 Zeichen). Die Bezeichnung steht in der Tabelle groß, darunter der Gerätename und die Beschreibung vom Gerät (ifAlias). Sie gilt auch im Diagramm-Titel, bei „Vergleichen mit“, unter **Leitungen** und in *Probes › Diagramme*. Sie dient nur der Anzeige, wirkt also auch rückwirkend auf den ganzen Verlauf. Gemessen wird weiter je Index. Ist am Gerät schon eine Beschreibung gepflegt, steht sie ohnehin unter dem Namen.
- **Bandbreite je Interface:** Ist der Port schneller als die Leitung (z. B. 1-Gbit-Port, Vertrag 300/50), trägt man die Bandbreite ein: `vtnet5 = 300/50` heißt **300 Mbit/s eingehend, 50 Mbit/s ausgehend** (mehrere Interfaces mit Komma; eine Zahl allein gilt für beide Richtungen). Das Auslastungs-Diagramm zeigt dann je Richtung den Anteil – eingehend von 300, ausgehend von 50; Stufe und Alarm rechnen mit dem höheren Anteil. In der Tabelle steht „Vertrag 300/50“ unter der Geschwindigkeit. Die gestrichelten Bandbreiten-Linien im Durchsatz-Diagramm folgen der Einstellung „Linien im Diagramm“. Beim WAN-Interface ist **ein = Download**, aus = Upload; bei einem Interface zur LAN-Seite ist es umgekehrt. Weil der Eintrag im SNMP-Test des jeweiligen Geräts steht, hat jeder Standort seine eigene Leitung – zwei Standorte mit verschiedenen Verträgen brauchen nichts weiter. Die Anzeige rechnet auch ältere Messungen mit der eingetragenen Bandbreite; schon ausgelöste Alarme bleiben, wie sie waren.
- **Durchsatz-Diagramm:** eingehend blau, ausgehend ocker. Mit **„getrennt oben/unten“** steht eingehend über der Achse und ausgehend darunter, die Fläche bis zur Achse leicht gefüllt; jede Hälfte hat dann ihre eigene Skala, damit auch ein kleiner Upload lesbar bleibt. Die Wahl gilt für alle Ein/Aus-Diagramme (auch den Speedtest) und bleibt im Browser gespeichert.
- **64-Bit-Zähler:** Die Probe liest ifHCInOctets/ifHCOutOctets und ifHighSpeed (ifXTable). Nur wenn ein Gerät die ifXTable nicht hat, nimmt sie die 32-Bit-Zähler – die laufen bei hohem Durchsatz schnell über (bei 1 Gbit/s nach gut 30 Sekunden); ein solcher Überlauf ergibt eine Lücke statt eines falschen Werts.
- **Datenvolumen:** In der Interface-Tabelle stehen je Interface **Volumen ein** und **Volumen aus** für den gewählten Zeitraum (z. B. heute oder letzte Woche), oben in den Kacheln die Werte des gewählten Interfaces. Berechnet aus Durchsatz × Zeit bis zur nächsten Messung – das entspricht dem Zuwachs der Zähler. Zeiten ohne Messung (Probe aus, Gerät nicht erreichbar) zählen nicht mit; ist weniger als 95 % des Zeitraums erfasst, steht das dabei („erfasst 80 % des Zeitraums“). Grundlage sind die Einzelwerte (Standard 14 Tage).
- **Fehler und Verworfene:** unter der Auslastung ein kleines Diagramm je Abschnitt – Fehler (rot) und verworfene Pakete (violett), ein + aus zusammen. Ohne Fehler im Zeitraum steht nur eine Zeile.
- **Keine Interfaces abfragen** für Geräte, bei denen nur die eigenen Werte zählen.
- **Am Gerät** nur Lesezugriff freigeben und nur für die IP der Probe: Cisco z. B. `snmp-server community <community> RO <ACL>` bzw. ein SNMPv3-Benutzer mit `priv`; Palo Alto unter *Device › Setup › Operations › SNMP Setup* (und SNMP im Management-Profil des Interfaces); OPNsense über das Plugin **os-net-snmp** (*Dienste › Net-SNMP*).
- **Vergleichen:** Im Verlauf jedes anderen Tests lässt sich die **Auslastung oder der Durchsatz eines Interfaces dahinter einblenden** („Vergleichen mit“) – so sieht man, ob schlechte Ping- oder DNS-Werte mit einer vollen Leitung zusammenfallen. Das Dashboard zeigt unter **Leitungen** je Gerät das am stärksten ausgelastete Interface.

### Probe zu Probe

Jede Probe beantwortet auf **UDP 8862** (Einrichtung, 0 = aus) Pakete anderer Probes – nur, wenn sie mit dem gemeinsamen Schlüssel des Leitstands signiert sind, und höchstens 200 je Sekunde. Die Antwort ist nie größer als die Anfrage.

- Im eigenen Netz reicht „interne Adresse der Gegenstelle“.
- Zwischen Standorten: über VPN die interne Adresse, sonst „öffentliche Adresse“ – dann am Standort der Gegenstelle UDP 8862 per Portweiterleitung auf die Probe freigeben (Quelle am besten auf die öffentliche Adresse der messenden Probe beschränken).

### Smoke-Ping

Wie [SmokePing](https://oss.oetiker.ch/smokeping/): Je Messung gehen viele Pings an das Ziel – Standard **20 Pings im Abstand von 1 s, alle 5 Minuten** (Pakete × Abstand höchstens 240 s). Die Probe schickt alle Laufzeiten mit; der Leitstand zeigt daraus je Abschnitt die **Streuung als „Rauch“** in drei Grautönen (Min–Max, 10–90 %, 25–75 %) und den **Median als Linie**, eingefärbt nach Verlust: grün ohne Verlust, blau bis 5 %, gelb bis 20 %, rot darüber. Ein breiter Rauch heißt: die Laufzeiten schwanken stark (Überlast, WLAN, Puffer), obwohl der Durchschnitt unauffällig ist. Ausfälle stehen als rote Fläche im Bild. Die Skala richtet sich nach dem typischen 90-%-Wert; einzelne Spitzen darüber werden abgeschnitten (Hinweis in der Legende).

Grenzwerte gelten für den Median, Verlust wie beim Ping. Vorlagen: „Smoke-Ping Internet“ (1.1.1.1) und „Smoke-Ping Gateway“ (`{gateway}`). Der Rauch braucht die Einzelwerte – nach deren Aufbewahrung (Standard 14 Tage) zeigt das Diagramm Min/Median/Max der Stundenwerte. Braucht Agent 1.5.7 (kommt mit „Agents automatisch aktualisieren“ von selbst); mit einem älteren Agent zeigt die Probe beim Test einen Hinweis.

### Speedtest

Misst Download, Upload und Latenz ohne Last gegen speed.cloudflare.com (oder einen eigenen Server). Während der Messung ist die Leitung voll ausgelastet; der Dialog zeigt die Datenmenge pro Tag. Standard: stündlich mit 25 MB Download und 10 MB Upload. Grenzwerte gelten hier nach unten („Warnung unter 50 Mbit/s“).

## Vorlagen, Kopieren, Testpakete

- **Liste der Tests:** Suchfeld (Name, Ziel, Probe, Standort, Vorlage), Filter nach **Art** (Chips mit Anzahl, mehrere wählbar) und nach Zustand (alle, eingeschaltet, ausgeschaltet) – der Filter bleibt gemerkt. Spalten lassen sich sortieren. **Läuft auf** zeigt bis zu drei Zuweisungen; bei mehr oder bei Standorten/Gruppen öffnet der Link die ganze Liste samt der Probes, auf denen der Test damit wirklich läuft. **Herkunft** zeigt die Vorlage bzw. das Original einer Kopie. **Eingeschaltet** schaltet direkt in der Liste um, das Kopier-Symbol am Zeilenende klont den Test.
- **Aus Vorlage …** (unter Tests): Beispiel-Tests zum Klonen, mit Reitern nach OSI-Schicht – **L3 Netzwerk** (Erreichbarkeit), **L4 Transport** (Port-Check), **L7 Anwendung** mit den Unterreitern **Infrastruktur** (DNS, Zeit, DHCP, LDAP, RADIUS, SSH, Mail) und **Web und Dienste** – dazu **Internet und Cloud** und **Schnittstellen** (SNMP, API), und einer Suche. Die Kacheln erklären, was der Test genau prüft und wofür er gedacht ist (z. B. bei den DNS-Vorlagen den Unterschied zwischen Cache, echter Auflösung, eigener Zone und Filter). Vorlage wählen, Adressen und Zugangsdaten anpassen, speichern. „← Zurück zu den Vorlagen“ führt aus dem Test-Dialog zurück zur Auswahl.
- **Test-Dialog:** in Bereiche gegliedert – Allgemein, Messung, Grenzwerte und Alarm, Baseline und Aufbewahrung, Läuft auf; die Leiste oben springt zum Bereich. Die Auswahl unter „Läuft auf“ zeigt nur Probes, Standorte und Gruppen des gewählten Mandanten (und globale) und hat je ein Suchfeld.
- **Kopieren …:** jeder eigene Test lässt sich klonen (Kopier-Symbol in der Liste oder im Dialog) – die gespeicherten Zugangsdaten gehen dabei mit.
- **Vergleichen und angleichen:** zwei oder mehr Tests **derselben Art** ankreuzen › „Vergleichen …“. Die Einstellungen stehen nebeneinander, Unterschiede sind hervorgehoben („nur Unterschiede“). Einen Test als Vorlage wählen, die Zeilen ankreuzen und „Angleichen …“ – die gewählten Einstellungen gehen auf die anderen Tests über. **Individuelle Werte** (Ziel, Server, Adresse, Name der Abfrage, Benutzer, Interfaces) werden gezeigt, aber nie übertragen; Zugangsdaten weder gezeigt noch übertragen; Name, Zuweisung und Eingeschaltet bleiben je Test.
- **Herkunft:** Die Spalte „Herkunft“ zeigt, aus welcher Vorlage ein Test angelegt oder von welchem Test er kopiert wurde – ein reiner Hinweis, z. B. um Tests aus derselben Vorlage per Suche zu finden. Am Messen ändert er nichts. Im Test-Dialog unter „Allgemein“ lässt er sich mit „entfernen“ löschen, für mehrere Tests auf einmal über „Bearbeiten …“ › Herkunft › entfernen.
- **Gemeinsam bearbeiten:** zwei oder mehr Tests ankreuzen › „Bearbeiten …“. Angeboten werden nur Einstellungen, die alle gewählten Tests haben – bei verschiedenen Arten nur die gemeinsamen (Abstand, Aufbewahrung, Eingeschaltet, Alarm/Entwarnung nach …). Unterschiedliche Werte sind **rot** mit „mehrere Werte“ und der Aufzählung, wer welchen Wert hat; leer gelassen behält jeder Test seinen Wert. Jede geänderte Einstellung hat **Zurücksetzen**. Individuelle Werte (Ziel, Server, Name …), Zuweisung, Testpakete und Zugangsdaten bleiben unberührt.
- **Löschen:** Tests ankreuzen (das Häkchen im Kopf wählt alle angezeigten) › „Löschen …“. Die Rückfrage zeigt je Test, wo er noch läuft bzw. verwendet wird (Probes, Testpakete, Diagramme, Dashboards) und warnt dann mit „Trotzdem löschen“.
- **Ergebnisse auf allen Probes:** das Diagramm-Symbol in der Zeile eines Tests – oder mehrere Tests ankreuzen › „Ergebnisse“ (z. B. Art-Filter NTP, alle ankreuzen) – zeigt ein gemeinsames Diagramm und je Probe Zustand, letzten Wert, Ø/Min/Max, Verlust und Erfolgsquote im Zeitraum. Ein Klick auf eine Zeile öffnet den Test auf dieser Probe.
- **Testpakete** (*Probes › Testpakete*): ein Paket ist ein **Container mit Verweisen** auf Tests – z. B. „Standard-Standort“ mit Ping zum Gateway, DNS ns1/ns2, NTP und DHCP. Das Paket weist du in einem Schritt Probes, Standorten oder Standortgruppen zu; seine Tests laufen dann **zusätzlich** dort. Eine geänderte Zuweisung des Pakets gilt sofort für alle seine Tests.
  - **Ein Test, eine Definition:** Der Test selbst bleibt, wie er ist – mit seinen Einstellungen, Messwerten und seiner **eigenen Zuweisung**. Er läuft überall, wo er selbst zugewiesen ist, plus überall, wo eines seiner Pakete zugewiesen ist; über mehrere Wege trotzdem nur einmal je Probe. Ein Test kann in **mehreren Paketen** stecken; eine Änderung am Test gilt überall.
  - **Hinzufügen:** unter Tests ankreuzen › „Als Testpaket speichern“ bzw. „Zu Paket hinzufügen“, im Paket „Tests hinzufügen …“ oder „Neuer Test im Paket …“, oder im Test-Dialog unter „Läuft auf › Testpakete“.
  - **Herausnehmen** entfernt nur den Verweis – der Test läuft weiter, wo er selbst oder über andere Pakete zugewiesen ist.
  - Tests im Paket ankreuzen (oben alle) und gemeinsam **ein- oder ausschalten**, **herausnehmen** oder **löschen** (löscht den Test ganz, auch aus anderen Paketen). „Tests hinzufügen …“ hat Suche und Art-Filter (gemerkt). „Zuweisen und bearbeiten …“ zeigt die Tests des Pakets.
  - **Löschen:** nur das Paket (die Tests bleiben; die Rückfrage nennt Tests, die danach nirgends mehr laufen) oder „Mit Tests löschen“ – das löscht nur Tests, die allein über dieses Paket laufen; Tests mit eigener Zuweisung oder in anderen Paketen bleiben.
  - In der **Testliste** zeigt „Läuft auf“ die eigene Zuweisung und die Pakete; der Link öffnet die Aufstellung „Direkt zugewiesen“, „Über Testpakete“ und die Probes, auf denen der Test damit läuft. Der Filter „ohne Zuweisung“ findet Tests, die weder selbst noch über ein Paket zugewiesen sind.
  - **Umstellung:** Früher legte das Paket Kopien an, deren Zuweisung vom Paket kam. Beim ersten Start dieser Version werden daraus Verweise – ohne eigene Zuweisung, sie laufen also genau dort weiter, wo sie liefen; Messwerte bleiben.
- **Platzhalter** für Werte, die an jedem Standort anders sind: `{gateway}` (Gateway der Probe), `{dns1}` und `{dns2}` (DNS-Server der Probe). Jede Probe setzt ihre eigenen Werte ein – „Ping auf `{gateway}`“ pingt an jedem Standort das dortige Gateway. Im Test-Dialog stehen unter **Ziel** bzw. **DNS-Server** Knöpfe zur Schnellwahl („Gateway der Probe“, „DNS-Server der Probe“, „2. DNS-Server der Probe“); eine eingetippte Adresse überschreibt das. Auf der Seite einer Probe steht dann der eingesetzte Wert, z. B. „192.168.5.1 (Gateway der Probe)“. Die Werte kommen aus der **Position im Netz** der Probe (Gateway laut Standardroute, DNS-Server aus `/etc/resolv.conf`). Die Vorlagen „Ping Gateway“, „Ping DNS-Server der Probe“ und „DNS-Server der Probe“ nutzen sie schon.

### Ziele im Internet und in der Cloud

Unter „Aus Vorlage …“ › **Internet und Cloud** gibt es fertige Ziele, die man bewusst messen kann:

| Ziel | Test | was es zeigt |
|---|---|---|
| `https://dynamodb.eu-central-1.amazonaws.com/ping` | HTTP, muss „healthy“ enthalten | Laufzeit zur AWS-Region Frankfurt; für andere Regionen den Namen ersetzen (z. B. `eu-west-1`) |
| `https://one.one.one.one/cdn-cgi/trace` | HTTP, muss „colo=“ enthalten | welches Cloudflare-Rechenzentrum antwortet (Zeile `colo=VIE` usw.) – zeigt, ob der Weg ins CDN stimmt |
| `https://www.gstatic.com/generate_204` | HTTP, Status 204 | die Internet-Prüfung von Android/Chrome |
| `http://www.msftconnecttest.com/connecttest.txt` | HTTP, muss „Microsoft Connect Test“ enthalten | die Internet-Prüfung von Windows |
| `https://login.microsoftonline.com/` | HTTP, Status 200 oder 302 | Anmeldeseite von Microsoft 365 / Entra ID |
| `at.pool.ntp.org` | NTP | öffentlicher Zeitserver zum Vergleich mit den eigenen |
| `9.9.9.9`, `1.1.1.1`, `8.8.8.8` | DNS | öffentliche Resolver zum Vergleich mit dem eigenen |

Für **Azure** misst man üblicherweise gegen Blob-Storage einer Region (TCP 443 bzw. HTTPS auf ein eigenes Speicherkonto), für **Google Cloud** gegen einen kleinen Dienst in der Region – am verlässlichsten mit einem eigenen kleinen Endpunkt in der Region, die man wirklich nutzt.

## Diagramme lesen

- **Zeitraum:** 6 h, 24 h, 7 Tage, 30 Tage. Bis 48 Stunden zeigt der Verlauf Abschnitte von 1 Minute (6 h), 5 Minuten (24 h) bzw. 15 Minuten (48 h), darüber Stunden (bis 14 Tage) bzw. 6 Stunden.
- **Tag / Woche …:** neben den Zeitraum-Knöpfen ein fester Zeitraum in Ortszeit: **Heute** (0–24 Uhr, der Rest des Tages bleibt leer), **Gestern** und jeder Tag bis 9 Tage zurück (mit Wochentag), **Diese Woche** und **Letzte Woche** (jeweils ab Montag). Gilt für alle offenen Diagramme der Probe, auch für das Datenvolumen. Ein Tag zeigt 5-Minuten-Abschnitte, eine Woche Stunden. Prognose gibt es nur für Zeiträume bis jetzt.
- **Zeitachse:** Beschriftung je nach Zeitraum (z. B. jede Stunde), feine Hilfslinien dazwischen; an der Achse lange Striche bei den Beschriftungen, mittlere je halbe Stunde, kurze je 5 Minuten.
- **Datum an der Achse:** bei Zeiträumen über 24 Stunden steht bei Stundenmarken das Datum dabei („22.12. 06:00“), um Mitternacht und bei Tagesmarken Wochentag und Datum („Di 22.12.“).
- **Gemeinsame Zeitlinie:** Die Maus zeigt eine gestrichelte Linie zur selben Zeit in **allen offenen Diagrammen** gleichzeitig; Klick hält sie fest, erneuter Klick löst sie.
- **Tooltip:** oben die Zeit, darunter eine Zeile je Wert mit **Farbmarke wie die Linie bzw. der Balken**, Bezeichnung und Wert, bei Bedarf eine Summe und ein Hinweis (z. B. „5 von 5 erfolgreich“). Die Reihenfolge entspricht dem Diagramm: bei gestapelten Säulen der oberste Anteil zuerst, bei Linien der höchste Wert oben, beim Schichten-Streifen L7 oben bis Gateway unten.
- **Farben je Schicht** – überall gleich: **Gateway grau**, **L3 blau**, **L4 ocker**, **L7 grün** (Anteile innerhalb der Anwendung in Grün-Abstufungen). Die Linie eines Tests hat die Farbe seiner Schicht: Ping blau, Port-Check ocker, DNS/HTTP grün. Zustände (in Ordnung, teilweise, ausgefallen) sind grün, gelb und rot.
- **Fehlschläge** färben den Zeitabschnitt über die ganze Höhe rötlich – kräftiger, wenn in dem Abschnitt alle Messungen fehlschlugen, heller, wenn nur einzelne. In der Legende steht dann „fehlgeschlagen“, am unteren Rand zusätzlich eine rote Marke. Schlägt die letzte Messung fehl, steht die Meldung über dem Diagramm, bei DHCP mit den häufigsten Gründen (Dienst auf dem Interface aus, DHCP-Relay fehlt, UDP 67/68 gefiltert).
- **Balken statt Linie** bei DHCP (misst selten): je Messung ein Balken, so breit wie der Abstand der Messungen. Der **Speedtest** ist ein Liniendiagramm: Download und Upload als Linien über der Achse, an jeder Messung ein Punkt; die Latenz steht in der Kachel darüber.
- **Balkenbreite:** je nach Platz je Messung, zusätzlich nach Zeitraum gedeckelt – bis 6 h höchstens 14 px, 24 h 10 px, 7 Tage 6 px, 30 Tage 4 px; dazwischen bleibt immer etwas Abstand.
- **Balken** (DHCP, Fehler/Verworfen) sind eckig und leicht durchsichtig, mit einem Verlauf von der Achse (blass) zur Spitze (kräftig).
- **Ping und Probe zu Probe:** drei Linien – **Durchschnitt** (kräftig), **Maximum** (gestrichelt) und **Minimum** (dünn). Bis 48 Stunden sind Min und Max das schnellste bzw. langsamste einzelne Paket im Abschnitt, darüber Min und Max der Durchschnitte je Stunde. „Bester/Schlechtester Wert“ oben sind ebenfalls schnellstes und langsamstes Paket.
- **Schichten:** als leicht durchsichtige Flächen je Schicht mit feiner Linie als Trennung (größte Schicht hinten); die Zeitanteile bis 6 Stunden als gestapelte Balken je Messung, darüber als gestapelte Flächen – bei DNS als zwei Linien (Netz und Bearbeitung im Server), damit sie sich direkt vergleichen lassen. Der Streifen „Schichten“ zeigt durchgehende Bänder mit feinen dunklen Linien zwischen den Messabschnitten; ein Abschnitt ist rot, sobald darin eine Messung fehlgeschlagen ist – auch bei 24 h oder 7 Tagen, wo ein Abschnitt mehrere Messungen zusammenfasst (die Quote steht im Tooltip).
- **Zeitanteile ohne Ping:** Bei DNS, NTP und RADIUS ist „Netz“ die Ping-Laufzeit zum Ziel und „Bearbeitung im Server“ der Rest. Antwortet das Ziel nicht auf Ping (manche Server verwerfen ICMP), lässt sich die Zeit nicht aufteilen – sie steht dann grau als „gesamt“ da, statt zu fehlen. Bei `pool.ntp.org` ist das häufig: jede Messung fragt einen anderen Server aus dem Pool, und manche davon beantworten Ping nicht (L3 im Schichten-Streifen dann rot, L7 grün). Für eine gleichmäßige Messung einen festen Server nehmen (z. B. den eigenen oder `time.cloudflare.com`).
- **Traceroute – Hops je Messung:** unter dem Verlauf je Messung ein schmaler gestapelter Balken, **unten der erste Hop**. Die Gesamthöhe ist die Laufzeit bis zum letzten Hop, jedes Segment zeigt, was an diesem Hop dazukommt (mindestens 2 Pixel, damit jeder Hop zu sehen ist – die genauen Werte stehen im Tooltip). **Grün nach Hop-Position:** der erste Hop dunkel, jeder weitere heller bis fast weiß – die Stufen gleichmäßig über die Zahl der Hops verteilt, damit sie so groß wie möglich sind; dieselben Farben als Farbmarke in der Hop-Tabelle und bei den Wegwechseln. **Verlust** ab 5 % färbt das Segment gelb bis rot (ab 50 % ganz rot), grau = antwortet nicht („*“). Maus auf einem Segment: Hop-Nummer, IP, Laufzeit, Zuwachs, Verlust; über dem Balken alle Hops dieser Messung. **Wichtig:** Verlust an einem Zwischen-Hop ist oft nur die gedrosselte Antwort des Routers (ICMP-Rate-Limit) – echt ist er, wenn er bis zum Ziel bleibt. Verfügbar bis 48 Stunden (aus den Einzelwerten).
- **Traceroute ab 24 Stunden:** statt Balken gestapelte Flächen in denselben Farben (dunkel erster Hop bis hell letzter); Verlust ab 5 % liegt als gelbes bis rotes Stück an der betroffenen Messung darüber. Bis 6 Stunden bleiben es Balken je Messung.
- **Einen Hop verfolgen:** Maus auf einen Grünbereich – dieser Hop wird über den ganzen Zeitraum hervorgehoben, die anderen treten zurück; gleichzeitig ist er in der Hop-Tabelle und bei den Wegwechseln markiert. Umgekehrt hebt die Maus auf einer Tabellenzeile oder einer IP bei den Wegwechseln den Hop im Diagramm hervor.
- **Wegwechsel:** je Weg die Hops mit ihrer Farbmarke; was sich gegenüber dem Weg davor geändert hat, ist hervorgehoben (Tooltip: „hier weicht der Weg ab“).
- **ASN und Anbieter:** in der Hop-Tabelle je Hop die ASN und der Anbieter (z. B. `AS8447 · A1 Telekom Austria AG · AT`), bei den Wegwechseln im Tooltip der IP. Der Leitstand schlägt das beim öffentlichen DNS-Dienst von Team Cymru nach (`origin.asn.cymru.com`) und merkt es sich eine Woche. Steht die Adresse im **Netzplan**, kommen Hostname und Netz (Name und CIDR, das kleinste passende Netz) von dort – interne Hops zeigen so ihren Namen statt nur „privates Netz“; es zählen nur Bereiche, die du sehen darfst. Private Netze, CGNAT (100.64.0.0/10) und reservierte Netze werden ohne Abfrage bei Team Cymru erkannt. Braucht DNS-Auflösung ins Internet auf dem Leitstand-Host.
- **Grenzwerte** stehen als gestrichelte Linie im Diagramm, wenn sie in der Nähe der Werte liegen.
- **Baseline:** heller Band-Bereich (normal bis 95 %) mit gestrichelter Linie für den Normalwert (siehe „Baseline“).
- **Prognose:** „Prognose“ einschalten – siehe „Kennzahlen und Prognose“.
- **Vergleichen mit:** Auslastung oder Durchsatz eines SNMP-Interfaces dahinter einblenden (rechte Achse).
- Pro Test zusätzlich, wo es passt: Paketverlust je Abschnitt (Ping, Probe zu Probe), fehlgeschlagene Verbindungen (Port-Check), Zeit bis zum ersten Byte (HTTP), Zeitabweichung (NTP), Angebote (DHCP), Hops und Wegwechsel (Traceroute).

### Eigene Diagramme und Summen

*Probes › Diagramme* zeigt beliebige Messreihen zusammen: Probe, Test und – bei SNMP – Interface mit eingehend, ausgehend, ein + aus oder Auslastung, bei API/SNMP auch eigene Werte. Zwei Einheiten bekommen je eine Achse. **Summen:** unter den Messreihen „Summe bilden …“, Namen vergeben (z. B. „Internet gesamt“) und die Reihen ankreuzen – die Summe steht dann als Formel da („Σ Internet gesamt = 1 + 2“), mit „Bearbeiten“ und „Auflösen“. Addiert werden nur Reihen gleicher Einheit – so ergeben die ISP-Interfaces zweier Geräte eine gemeinsame Kurve (Summe nur zu Zeitpunkten, an denen alle Reihen einen Wert haben). Interface-Werte gibt es für die Aufbewahrung der Einzelwerte (Standard 14 Tage).

### Dashboards

*Probes › Dashboards* fasst Kacheln zu einer Seite zusammen. Ein Dashboard legst du **einmal** an; oben wählst du den **Bereich** – global (alle Probes), eine Standortgruppe oder ein Standort – und den Zeitraum. Der zuletzt gewählte Bereich bleibt je Dashboard gemerkt; „Bereich beim Öffnen“ legt den Start fest.

| Kachel | zeigt |
|---|---|
| **Diagramm aus Test** | einen Test auf allen Probes im Bereich, die ihn ausführen – je Probe eine Linie, als **Summe** (z. B. Verkehr aller Leitungen) oder als **Durchschnitt** (z. B. Ping aller Standorte). Probes ohne Werte im Zeitraum stehen unter dem Diagramm. Smoke-Ping auf genau einer Probe erscheint als Rauch-Diagramm. |
| **festes Diagramm** | ein Diagramm aus *Diagramme* – immer mit seinen eigenen Reihen, unabhängig vom Bereich |
| **Kennzahl** | eine Zahl: je Probe letzter Wert, Durchschnitt, Minimum oder Maximum im Zeitraum, dann über die Probes zusammengefasst (Durchschnitt, Summe, kleinster, größter Wert); beim Hauptwert gefärbt nach den Grenzwerten des Tests |
| **Zustand der Tests** | Tests im Bereich nach Zustand (in Ordnung, Warnung, Fehler, ohne Wert), die Probleme – Klick führt zur Probe – und die Probes mit Status |

Breite je Kachel: ¼, ½, ¾ oder ganze Breite; Reihenfolge mit den Pfeilen. Weil „Diagramm aus Test“ die Probes erst beim Ansehen aus dem Bereich nimmt, passt dasselbe Dashboard für jeden Standort und für die ganze Firma – neue Probes kommen von selbst dazu.

## Grenzwerte und Alarme

Jedes Ergebnis bekommt beim Eintreffen eine **Stufe**: in Ordnung, Warnung oder Fehler.

- **Fehler** ist immer, wenn die Messung fehlschlägt (keine Antwort, falscher Status, falsche Antwort …).
- **Warnung/Fehler ab:** fester Grenzwert in der Einheit des Tests (ms, %, Mbit/s). **Richtung:** Alarm, wenn der Wert darüber liegt (üblich) oder darunter (Speedtest).
- **Verlust:** bei Ping und Probe zu Probe der Paketverlust, beim Port-Check die fehlgeschlagenen Verbindungen (Standard: Warnung ab 1 %, Fehler ab 20 %).
- **Zertifikat:** läuft es in weniger als 14 Tagen ab, gibt es eine Warnung (HTTP, LDAP, SMTP).
- **API- und SNMP-Werte:** Grenzwerte je Wert im Test; bei SNMP zusätzlich die Interface-Auslastung (Standard 80 % / 95 %).
- **Linien im Diagramm:** je Test (oder im Grenzwert-Profil) wählbar – Standard ist **keine**; sonst automatisch, Warnung, Fehler oder beide. „Automatisch“ zeigt die Warnung, wenn sie in der Nähe der Werte liegt. Ausdrücklich gewählte Linien stehen immer im Bild, auch weit über den Werten. Beim SNMP-Durchsatz gibt es je Richtung eine eigene Linie (Prozent der eingetragenen Bandbreite, sonst der Port-Geschwindigkeit); „automatisch“ zeigt sie dort nur mit eingetragener Bandbreite.
- **Baseline:** zusätzlich die Abweichung vom Normalwert dieser Stunde (siehe nächster Abschnitt). Es gilt die schlechtere Stufe.

**Alarm-Dauer** und **Entwarn-Dauer** (in Minuten):

- Ein **Alarm** entsteht erst, wenn ein Grenzwert so lange **durchgehend** verletzt ist – kurze Ausreißer lösen nichts aus. 0 = sofort.
- Er **endet** erst, wenn alles so lange wieder in Ordnung ist – so flattert ein Alarm nicht. 0 = sofort.
- Wird während eines Warn-Alarms der Fehler-Grenzwert verletzt, steigt der Alarm auf „Fehler“.
- Beim Test steht, was gerade läuft: „Grenzwert verletzt seit … – Alarm, wenn es … anhält“ bzw. „Alarm (Fehler) seit … – wieder in Ordnung seit …, Entwarnung nach …“.

**Grenzwert-Profile** (*Probes › Grenzwert-Profile*): Warnung, Fehler, Richtung, Verlust, Alarm- und Entwarn-Dauer und Baseline für viele Tests auf einmal. Im Test leer gelassene Felder kommen aus dem Profil, ausgefüllte überschreiben es. Mitgeliefert sind einige Profile (z. B. für LAN, WAN, Internet), die du anpassen kannst.

**Alarme** (*Probes › Alarme*): aktive und vergangene Alarme mit Beginn, Ende, Dauer, Stufe und Spitzenwert (400 Tage). Eine Benachrichtigung per Mail oder Push gibt es noch nicht.

## Baseline: gegen den Normalwert prüfen

Feste Grenzwerte passen schlecht, wenn „normal“ je nach Tageszeit anders aussieht – um 9 Uhr ist mehr los als um 3 Uhr – oder wenn ein Wert sehr klein ist (0,3 ms). Die **Baseline** lernt aus vergangenen Messungen, was **für diese Stunde normal** ist, und prüft jeden neuen Wert dagegen.

### Was gespeichert wird

Aus den Einzelwerten eines Zeitraums berechnet der Leitstand **je Stunde des Tages** (Ortszeit, Standard Europe/Vienna, über `TZ` im Container änderbar):

| Kennzahl | Bedeutung |
|---|---|
| **Normalwert** | Median – die Hälfte der Messungen war schneller, die Hälfte langsamer |
| **95 %** | 95-%-Perzentil – 95 von 100 Messungen waren schneller |
| **Streuung** | normale Schwankung (MAD × 1,4826 – robust gegen einzelne Ausreißer) |
| **Werte** | wie viele Messungen eingeflossen sind |

- **Fehlgeschlagene Messungen** zählen nicht mit.
- Hat eine Stunde weniger als 5 Werte, gilt für sie der Wert über den ganzen Zeitraum.
- Mindestens **20 erfolgreiche Messungen** sind nötig.
- **Wochentage getrennt** (ab 7 Tagen sinnvoll): Montag 9 Uhr wird gegen Montag 9 Uhr geprüft, Sonntag gegen Sonntag.
- Tests mit „Nur Stundenwerte aufbewahren“ haben keine Einzelwerte – die Baseline kommt dann aus den Stunden-Durchschnitten (grober).
- Für **API- und SNMP-Tests** gibt es keine Baseline (dort gelten die Grenzwerte je Wert).

### Zeitraum

| Variante | wann | Hinweise |
|---|---|---|
| **mitlaufend – letzte 14 Tage** *(Standard, empfohlen)* | immer aktuell, ohne Pflege | stündlich neu berechnet; höchstens so weit zurück, wie Einzelwerte aufbewahrt werden (Standard 14 Tage). Langsame Verschlechterungen wandern mit in den Normalwert – dafür ist die Prognose da |
| **Schnappschuss – die letzten 24 Stunden** | „so war es gestern, als alles lief“ | schmale Grundlage: ein Ausreißer oder ein Wochenende verfälscht sie |
| **Schnappschuss – die letzten 7 Tage** | Wochenmuster, wahlweise Wochentage getrennt | gute feste Referenz, z. B. nach einem Umbau neu setzen |
| **Schnappschuss – eigener Zeitraum** | gezielt eine ruhige Woche nehmen | bis 31 Tage, nur innerhalb der Aufbewahrung der Einzelwerte |

Ein Schnappschuss gilt **je Probe und Test**, bleibt gespeichert, bis du ihn neu setzt oder löschst, und ist auch dann noch da, wenn die Einzelwerte längst gelöscht sind.

### Gegen wen geprüft wird

- **Diese Probe selbst** *(Standard, empfohlen):* jede Probe hat ihr eigenes „normal“ – die Filiale mit DSL wird nicht am Glasfaser-Standort gemessen.
- **Referenz-Probe:** die Normalwerte kommen von einer anderen Probe für denselben Test – z. B. „so schnell ist DNS am Hauptstandort“, und die Außenstellen werden dagegen geprüft. Der Test muss dafür auch auf der Referenz-Probe laufen.

### Wie die Abweichung gemessen wird

| Methode | Rechnung | Standard | wofür |
|---|---|---|---|
| **Streuung** *(Standard, empfohlen)* | (Wert − Normalwert) ÷ Streuung | Warnung ab 3 ×, Fehler ab 5 × | robust auch bei sehr kleinen Werten; berücksichtigt, wie stark der Wert normalerweise schwankt. Als Streuung gilt mindestens 5 % des Normalwerts bzw. 0,02 |
| **Prozent** | (Wert − Normalwert) ÷ Normalwert × 100 | Warnung ab 50 %, Fehler ab 100 % | leicht verständlich („doppelt so langsam wie sonst“), aber empfindlich bei sehr kleinen Werten |

Es zählt die Richtung des Tests: normalerweise „langsamer als normal“, beim Speedtest „weniger als normal“. Die Baseline kommt **zusätzlich** zu den festen Grenzwerten – es gilt die schlechtere Stufe. Alarm- und Entwarn-Dauer gelten wie bei festen Grenzwerten. Der Alarmtext nennt die Abweichung, z. B. „+4,2 × Streuung gegenüber der Baseline (0,4 ms)“.

### Einrichten

1. **Einschalten:** im Test-Dialog unter **Baseline** „Gegen Baseline prüfen: ja“ – oder im **Grenzwert-Profil**, dann gilt es für alle Tests mit diesem Profil (im Test „wie im Grenzwert-Profil“). Dort auch Quelle, Zeitraum, Methode, Grenzen und „Wochentage getrennt“ wählen. Leere Grenzen = Standard.
2. **Schnappschuss setzen** (nur bei „fester Schnappschuss“): im Verlauf des Tests auf der Probe **„Baseline …“** › Zeitraum wählen › „Schnappschuss setzen“. Nimm einen Zeitraum, in dem alles normal lief.
3. **Ansehen:** „Baseline …“ zeigt, welche Baseline gerade gilt (Zeitraum, Anzahl Werte) und ein Profil je Stunde (Strich = Normalwert, Balken = bis 95 %).

### Anzeige

- Im Verlauf liegt die Baseline als **heller Bereich** (Normalwert bis 95 %) mit **gestrichelter Linie** (Normalwert) hinter den Werten – je Stunde als Stufe, auch dort, wo gerade keine Messung ist.
- Der **Tooltip** zeigt „Baseline (normal) … · 95 % …“.
- Unter dem Kopf des Verlaufs steht, welche Baseline gilt und wie weit der letzte Wert abweicht, z. B. „Baseline: mitlaufend, letzte 14 Tage · 264 Werte · letzter Wert +0,4 × Streuung gegenüber normal 0,3 ms“. Fehlt ein Schnappschuss oder gibt es noch zu wenige Werte, steht das dort.

### Empfehlung

- Für die meisten Tests: **eigene Probe, mitlaufend, Streuung 3 / 5** – das ist die Voreinstellung.
- Nach einem Umbau (neue Leitung, neuer Server): eine Woche laufen lassen, dann einen **7-Tage-Schnappschuss** setzen, wenn du gezielt gegen den neuen Stand prüfen willst.
- Bei Standorten mit sehr unterschiedlichem Betrieb an Werktagen und am Wochenende: **Wochentage getrennt**.
- Feste Grenzwerte trotzdem setzen für das, was nie passieren darf (z. B. „Fehler ab 200 ms“) – die Baseline erkennt Abweichungen vom Gewohnten, der feste Grenzwert das absolut Unzumutbare.

## Kennzahlen und Prognose

### Messfehler und Ausreißer ausblenden

Ein einzelner falscher Wert (z. B. 48 ms, während sonst 0,3 ms gemessen werden – weil die Probe kurz ausgelastet war) verzerrt Maximum, Kennzahlen und Baseline. Solche Messungen lassen sich **ausblenden**:

- **Im Diagramm:** Rechtsklick auf die Stelle → „Als Messfehler ausblenden“ blendet die Messungen dieses Abschnitts aus (bei 6 h eine Minute, bei 24 h fünf Minuten).
- **„Ausreißer …“** im Kopf des Tests: zeigt für den gewählten Zeitraum **Vorschläge** – Werte, die sehr weit vom Üblichen abweichen (robust gerechnet: mehr als die 8-fache Streuung um den Median und dazu mindestens doppelt so groß bzw. bei Speedtests ein Drittel so klein). Anhaken, „Ausgewählte ausblenden“. Darunter stehen die bisher ausgeblendeten Messungen mit „wieder einblenden“.
- **Was passiert:** Die Messung bleibt gespeichert und ist nur markiert. Verlauf, Stundenwerte (werden für die Stunde neu gerechnet), Kennzahlen, Baseline und Datenvolumen rechnen ohne sie. Alarme, die schon ausgelöst wurden, bleiben in der Liste.
- Geht nur, solange die Einzelwerte noch aufbewahrt sind (Standard 14 Tage); bei API- und SNMP-Tests nicht.

- **Kennzahlen:** im Verlauf auf „Kennzahlen“ umschalten – je Stunde, Tag oder Woche das **Maximum**, den **Durchschnitt** oder das **Minimum**, mit Überschreitungen der Grenzwerte und der Prognose der nächsten Perioden. Grundlage sind die **Stundenwerte** (400 Tage); Tage und Wochen beginnen nach der Ortszeit deines Browsers.
- **Wofür?** Der Verlauf zeigt, *was gerade passiert*; die Kennzahlen zeigen, *wie es sich über Wochen entwickelt*: Wird die Laufzeit zur Cloud Woche für Woche schlechter? Wie oft lag ein Tag über dem Grenzwert (z. B. „3 von 30 Tagen“ als einfache Verfügbarkeits- oder SLA-Zahl für einen Bericht)? Wann würde ein Grenzwert beim jetzigen Trend erreicht? Für eine Störung von heute ist der Verlauf das richtige Werkzeug.
- **Erst mit Daten sinnvoll:** Eine Periode ist ein Balken. Mit „Tag“ braucht es ein paar Tage, mit „Woche“ ein paar Wochen, bevor man etwas vergleichen kann – vorher steht ein Hinweis da, und für den Anfang ist „Stunde“ die richtige Wahl. Das Diagramm zeigt immer mindestens 24 Stunden, 14 Tage bzw. 12 Wochen, damit ein erster Balken nicht die ganze Breite füllt. „Über Grenzwert 0 / 1“ heißt: von 1 Periode lag 0 über Warnung oder Fehler.
- **Prognose im Verlauf:** „Prognose“ einschalten – eine **Trendgerade** aus den Werten des gewählten Zeitraums (lineare Regression), um 30 % des Zeitraums in die Zukunft verlängert, mit Schwankungsband (± Streuung). Darunter „Trend … je Tag“ und, wenn ein Grenzwert in Sicht ist, „Warnung in etwa …“ bzw. „Fehler in etwa …“. Mit wenigen Werten ist die Prognose unsicher (steht dabei).
- Prognose und Baseline ergänzen sich: die Prognose zeigt eine **langsame Verschlechterung** über Tage, die Baseline eine **plötzliche Abweichung** vom Gewohnten.

## Daten: was wird wie lange aufbewahrt?

| Was | wo | wie lange |
|---|---|---|
| Ergebnisse, die noch nicht beim Leitstand sind | auf der Probe (Puffer) | bis bestätigt, höchstens 30 Tage bzw. 300 MB (älteste fallen zuerst weg) |
| **Einzelwerte** (jede Messung mit allen Details) | Leitstand | **14 Tage** (Einrichtung: 2–60 Tage) |
| **Stundenwerte** (je Stunde: Anzahl, erfolgreich, Min, Ø, Max; je Schicht erreicht und Zeiten; API/SNMP je Wert) | Leitstand | **400 Tage** |
| Baseline-Schnappschüsse | Leitstand | bis neu gesetzt oder gelöscht |
| Alarme | Leitstand | 400 Tage |
| Zustand der Probe (CPU, Speicher, Platte) | Leitstand | wie die Einzelwerte |

Die Stundenwerte werden nicht erst am Ende der Stunde berechnet: **jede eintreffende Messung aktualisiert sofort die Zeile ihrer Stunde** (Anzahl +1, Summe, Minimum, Maximum). Die laufende Stunde ist also immer auf dem Stand, so weit bisher gemessen wurde; ist die Stunde vorbei, ist ihre Zeile vollständig, und die nächste Stunde beginnt mit einer neuen Zeile. Kommen Messungen nach einem Ausfall verspätet an, landen sie trotzdem in der richtigen Stunde.

**„Nur Stundenwerte aufbewahren“** (im Test unter „Grenzwerte und Alarm“): Einzelwerte bleiben nur **2 Stunden**, danach gibt es nur die Stundenwerte. Das spart Platz bei Tests, bei denen der Stundenverlauf reicht (z. B. Speedtest, Langzeit-Ping). Folgen:

- Im Verlauf gibt es für die Zeit älter als 2 Stunden nur Stunden-Abschnitte (6 h und 24 h zeigen dann Stunden).
- Ein kurzer Ausreißer taucht nur als Maximum der Stunde auf.
- Zeitanteile gibt es nicht; die Baseline kommt aus den Stunden-Durchschnitten.
- Alarme sind nicht betroffen – sie werden beim Eintreffen jeder Messung geprüft.

Kennzahlen, Prognose über lange Zeiträume und „7 Tage“/„30 Tage“ im Verlauf kommen immer aus den Stundenwerten; 6 h und 24 h aus den Einzelwerten (außer bei „Nur Stundenwerte“).

**Speicherbedarf:** Probe: 1 CPU, 512 MB, 4 GB Platte reichen für viele Tests. Leitstand: ein Test alle 30 s erzeugt 2.880 Einzelwerte am Tag (alle 15 s doppelt so viele); bei 14 Tagen Aufbewahrung sind das rund 40.000 Zeilen je Test und Probe, die Stundenwerte dagegen nur 24 Zeilen am Tag.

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
- **Agent aktualisieren:** Standardmäßig holen sich die Probes eine neue Version nach einem Leitstand-Update selbst (*Einrichtung › Agents automatisch aktualisieren*). Von Hand: bei der Probe „Agent aktualisieren“ – solange es läuft, zeigt die Probe „Update läuft …“ (auch in der Seitenleiste). Die Probe prüft die Prüfsumme, startet neu und hebt die vorherige Version auf: Läuft die neue dreimal nicht sauber an, kehrt sie von selbst zur vorherigen zurück und versucht diese Version nicht automatisch noch einmal („Noch einmal versuchen“ im Leitstand).
- **Puffer:** Das Dashboard zeigt je Probe, wie viele Messungen noch nicht übertragen sind. Nach einem Ausfall sinkt die Zahl von selbst.
- **Uhrzeit:** Messungen brauchen eine richtige Uhr. Im LXC kommt sie vom Proxmox-Host; „Uhrzeit nicht synchron“ heißt: NTP auf dem Host oder Rechner prüfen.
- **Aufträge:** „Antwort von der Probe holen“, „Interfaces holen“, „OIDs erkunden“ und das DNS-Werkzeug „von Probe …“ schicken der Probe einen Auftrag. Solange jemand im Leitstand Aufträge stellt, meldet sich die Probe alle 3 Sekunden statt jede Minute (höchstens 15 Minuten lang).

## Probe ersetzen oder entfernen

- **Messwerte zurücksetzen …** (bei der Probe, nach Bestätigung): löscht alle Messwerte dieser Probe – Einzel- und Stundenwerte, letzten Stand, Zustand, Alarme und Baselines. Tests, Grenzwerte und Einrichtung bleiben. Die Probe verwirft beim nächsten Melden auch ihren Puffer bis zu diesem Zeitpunkt (ab Agent 1.5.4) und vergisst die SNMP-Zählerstände; ältere Werte, die trotzdem noch ankommen, nimmt der Leitstand nicht mehr an. So beginnt alles sauber bei 0 – z. B. nach dem Einrichten oder nach einem Umbau am Standort.
- **Neu aufgesetzt:** bei der Probe „Neu einrichten …“ → neuen Befehl ausführen. Die Messwerte im Leitstand bleiben.
- **Schlüssel verloren oder Gerät gestohlen:** „Neu einrichten …“ mit „Bisherigen Schlüssel sofort sperren“ – die alte Probe wird sofort abgewiesen. Oder bei der Probe „Gesperrt“ setzen.
- **Entfernen:** Probe im Leitstand löschen (mit allen Messwerten), dann den Container auf dem Proxmox-Host löschen: `pct stop <CTID> && pct destroy <CTID>`.

## Fehlersuche

| Meldung | Bedeutung und was tun |
|---|---|
| Probe meldet sich nicht (grauer Punkt) | Container aus, keine Verbindung zum Leitstand (öffentliche Adresse, Nginx Proxy Manager, Firewall) oder Schlüssel gesperrt. Im Container `journalctl -u leitstand-probe -f` |
| „Name or service not known“ | die Probe kann den Namen des Ziels nicht auflösen – DNS-Server der Probe prüfen (Position im Netz), ggf. gesperrt im DNS-Filter |
| „keine Antwort (Zeitüberschreitung)“ bei DNS | IP falsch, Port 53 zu oder die Probe darf den Server nicht fragen |
| Fehler auf Schicht Gateway | Problem im eigenen Netz der Probe |
| Fehler auf Schicht L3 | Ziel nicht per Ping erreichbar – Routing, Ziel aus oder Ping gesperrt |
| Fehler auf Schicht L4 | Port zu – Dienst läuft nicht oder Firewall |
| Fehler auf Schicht L7 | Dienst antwortet falsch – Status, Inhalt, Anmeldung, Zertifikat |
| RADIUS: „keine Antwort“ | Probe ist am RADIUS-Server nicht als Client eingetragen oder das Shared Secret stimmt nicht |
| DHCP: „fremder DHCP-Server“ | im Netz antwortet ein weiterer DHCP-Server – Adresse steht in der Tabelle der Angebote |
| NTP: „Stratum 16“ | der Zeitserver ist selbst nicht synchron |
| SSH: „keine Eingabeaufforderung erkannt“ | die letzte Zeile passt nicht zum Muster – Muster anpassen (die letzte Zeile steht in der Meldung) |
| SSH: „Hostschlüssel hat sich geändert“ | anderes Gerät unter der Adresse oder neu installiert – wenn gewollt, „Hostschlüssel vergessen“ |
| Baseline: „noch zu wenige Messwerte“ | mindestens 20 erfolgreiche Messungen im Zeitraum nötig – etwas warten |
| Baseline: „noch kein Schnappschuss“ | Zeitraum „fester Schnappschuss“ gewählt, aber noch keiner gesetzt – „Baseline …“ im Verlauf |
| „Update läuft nicht an“ | neue Agent-Version startet nicht – die Probe ist zur vorherigen zurückgekehrt; Protokoll im Container ansehen |
