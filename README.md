# Leitstand

Selbst gehostetes Homelab-Dashboard: Kacheln, Tabs und Gruppen werden direkt im Browser bearbeitet, ohne YAML.
Milchglas-Design mit Bild- oder Video-Hintergrund, Status-Überwachung per HTTP/Ping, Integrationen und eingebaute Tools.

## Ordnerstruktur

```
leitstand/
├── .github/workflows/docker.yml
├── Dockerfile
├── docker-compose.yml
├── package.json
├── README.md
├── server/
│   ├── index.js
│   ├── db.js
│   ├── security.js
│   ├── http.js
│   ├── format.js
│   ├── monitor.js
│   ├── importer.js
│   ├── homeassistant.js
│   ├── weather.js
│   └── integrations/
│       ├── index.js
│       ├── json-api.js
│       ├── opnsense.js
│       ├── paperless.js
│       ├── pihole.js
│       ├── plex.js
│       ├── portainer.js
│       ├── proxmox.js
│       ├── sabnzbd.js
│       ├── speedtest-tracker.js
│       ├── synology.js
│       └── unifi.js
└── public/
    ├── index.html
    ├── style.css
    ├── app.js
    ├── ui.js
    ├── tools.js
    ├── nettools.js     (Subnetz-Rechner, MAC-Hersteller)
    ├── ipcore.js       (IP-Rechnung IPv4/IPv6, auch vom Server genutzt)
    ├── ipam/           (Netzplan-Oberfläche, eigenständiges Modul)
    ├── wetter-core.js  (Wetterseite, aus shield-launcher)
    ├── calendar-popup.js (Familienkalender, aus Home Assistant)
    ├── ha-icon.js
    └── weather/        (17 Wetter-Icons, SVG)
```

## Start

GitHub Actions baut bei jedem Push auf `main` das Image `ghcr.io/blugger77/leitstand:latest`.
Auf dem Server wird nur die `docker-compose.yml` benötigt.

1. Einmalig am Server bei GitHub anmelden (privates Image). Dafür einen Personal Access Token
   (classic) nur mit dem Recht `read:packages` anlegen:
   ```
   docker login ghcr.io -u blugger77
   ```
2. In `docker-compose.yml` das `ADMIN_PASSWORD` setzen.
3. Starten:
   ```
   docker compose up -d
   ```
4. Aufrufen: `http://<host>:3000`

Update auf die neueste Version:
```
docker compose pull && docker compose up -d
```

Alle Daten (Datenbank, Schlüssel, Hintergründe) liegen in `./data`. **Diesen Ordner sichern.**
Ohne `data/secret.key` lassen sich gespeicherte API-Keys nicht mehr entschlüsseln.

## Benutzer und Rechte

`ADMIN_PASSWORD` ist das Passwort des eingebauten Benutzers **admin** – Superuser und Notfallzugang
(bleibt immer lokal, auch wenn Microsoft-Anmeldung eingerichtet ist). Alles Weitere unter
**Konto (Knopf unten rechts) → Benutzer & Rechte**.

| Bereich | Rollen |
| --- | --- |
| Leitstand | **Betrachter** (Startseite, Wetter, Kalender, Tools) · **Redakteur** (Kacheln, Layout, Design) · **Admin** (Integrationen samt Zugangsdaten, Home Assistant, Benutzer & Rechte) |
| Netzplan global | **Lesen + Schreiben** für globale Einträge. Lesen hat jeder, der irgendeinen Mandanten sieht (außer bei autarken Mandanten). |
| Netzplan je Mandant | **Lesen** · **Lesen + Schreiben** · **Admin** (Integrationen mit Zugangsdaten, Rechte innerhalb des Mandanten vergeben) |
| Superuser | alles, auch Mandanten anlegen, Zeitmaschine, Protokoll, Microsoft Entra ID |

- Rechte am besten **Gruppen** geben, Benutzer in Gruppen aufnehmen; es gilt das höchste Recht.
  „Was darf …?“ zeigt für einen Benutzer, welche Rechte er woher hat.
- Der Server prüft jede Aktion; der Netzplan liefert nur, was gelesen werden darf.
  Rückgängig/Wiederholen gilt je Benutzer für seine eigenen Bereiche.
- **Kacheln** lassen sich auf Gruppen beschränken („Sichtbar für“); Redakteure sehen immer alle.
- `PUBLIC_VIEW=true` zeigt die Startseite weiterhin ohne Anmeldung (wie ein Betrachter, nur Kacheln ohne Einschränkung);
  der Netzplan ist nie öffentlich.
- **Zwei-Faktor** (Authenticator-App, TOTP) und **angemeldete Geräte** unter Konto.
- **API-Schlüssel** (Konto → API-Schlüssel): `Authorization: Bearer lsk_…`, gelten für einen Bereich und eine Rolle,
  laufen ab und dürfen nie mehr als ihr Besitzer.
- **Microsoft Entra ID**: App-Registrierung mit Umleitungs-URI `https://<leitstand>/api/auth/entra/callback`,
  Gruppenanspruch aktivieren; in Leitstand bei einer Gruppe die Entra-Object-ID eintragen. Benutzer werden bei
  der ersten Anmeldung angelegt, ihre Gruppen bei jeder Anmeldung aus Entra übernommen. Leitstand muss dafür
  per HTTPS erreichbar sein (z. B. Nginx Proxy Manager).
- Benutzer, Gruppen, Sitzungen und das Anmelde-Protokoll liegen in `data/iam.db` (Passwörter als scrypt-Hash,
  Zwei-Faktor-Schlüssel und Entra-Geheimnis verschlüsselt).

## Bedienung

- **Stift unten rechts** → Anmelden → Bearbeitungsmodus (ab Rolle Redakteur)
- Kacheln, Gruppen und Tabs per **Drag & Drop** verschieben
- Kachel anklicken (im Bearbeitungsmodus) → Name, Link, Icon, Überwachung, Integration, **Zusatzlinks**
  (bis zu 8 weitere Ziele, z. B. Admin-Seite oder Unterseiten – erscheinen als kleine Knöpfe in der Kachel,
  einzeln überwachbar mit eigenem Status-Punkt; Strg-/Mittelklick öffnet im neuen Tab)
- Tab bearbeiten (Stift am Tab) → Name, Spalten, **eigene Farbe** (wie global, Akzentfarbe aus der Palette oder eigene Farbe),
  **Farbton** (färbt Karten und Hintergrund leicht ein; „wie global“ = Wert aus dem Design) und **eigener Hintergrund**
  (Bild oder Video; „Wie global“ = Design-Hintergrund bzw. Diashow), **Effekt beim Darüberfahren** über den Tab-Knopf.
  Farbe und Farbton blenden beim Tab-Wechsel weich über; jeder Tab-Knopf zeigt seine eigene Farbe.
- Nach einem Update lädt sich die Seite selbst neu (Prüfung jede Minute; im Bearbeitungsmodus oder bei offenem Fenster erst danach).
- **Design**: Akzentfarbe, Hintergrund (Bild/MP4/WebM hochladen), Abdunklung, Milchglas, Deckkraft, Schatten, Wetter-Ort
- **Import**: `settings.yaml`, `services.yaml`, `bookmarks.yaml` aus GetHomepage. Widgets werden verschlüsselt gemerkt
  und – wo es eine passende Integration gibt – samt Zugangsdaten automatisch übernommen.
  Für frühere Importe: Import → „Gemerkte Widgets übernehmen“. Werte mit `{{HOMEPAGE_VAR_…}}` müssen in der Kachel eingetragen werden.
- **Home Assistant**: Bearbeitungsleiste → „Home Assistant“ → Adresse und Long-Lived Access Token (verschlüsselt gespeichert).
- **Netzplan-Import** (CSV, Excel, XML – u. a. EasyIP und Micetro-Reports): Zuordnung je Spalte, Werte-Entscheidungen,
  **Import-Profile** (Zuordnung je Spaltenname speichern, beim nächsten Import automatisch angewendet, neue/fehlende Spalten markiert),
  eigene Felder direkt aus einer Spalte anlegen (Typ inkl. Datum + Uhrzeit, sichtbar oder nur einblendbar),
  Standorte als Objekte (Name + Kürzel, Erben vom Elternnetz). Netzplan oben rechts: **Vollbild**, wird gemerkt.
- **Schnell-Eingabe**: Gruppe anlegen → Inhalt „Schnell-Eingabe (Werkzeuge)“. Großes Eingabefeld über die volle Breite:
  IP, Netz, MAC oder Hostname einfügen → Leitstand erkennt die Art und bietet passende Aktionen an
  (IP analysieren, Ports prüfen, Subnetz, Hersteller, Auflösen, im Netzplan suchen, Websuche); Enter = erste Aktion.
  Darunter ein frisches Passwort zum Kopieren.
- **Gruppe bearbeiten** → „Darstellung der Kacheln“ (wie im Design / Liste / Karten / nur Symbole) gilt nur für diese Gruppe;
  „Eingebaute Tools und externe Links unterscheiden“: Tools mit gefüllter Fläche, externe Links mit Rahmen und ↗.
- **Kalender**: Gruppe anlegen → Inhalt „Kalender (Home Assistant)“ → Kalender auswählen und Farben vergeben.
  Beginnt links immer mit heute (rückt um Mitternacht weiter), zeigt eine oder zwei Wochen; Wochenende getönt.
- **Suche**: einfach lostippen, Pfeiltasten und Enter. Ohne Treffer → Websuche.

## Icons

**Eigene Icons** liegen in `./data/icons` (Unterordner erlaubt). Am einfachsten im Bearbeitungsmodus:
Kachel öffnen → „Eigene Icons“ → **Ordner** hochladen (z. B. den bisherigen `icons`-Ordner von GetHomepage).
Alternativ die Dateien direkt nach `./data/icons` kopieren.

Eigene Icons haben Vorrang: Steht bei einer Kachel `adguard.png` und es gibt `data/icons/adguard.png`,
wird das eigene Icon verwendet. Pfade aus GetHomepage wie `/icons/adguard.png` funktionieren unverändert.

Weitere Möglichkeiten:
- Name aus den Dashboard-Icons: `proxmox`, `plex.png`, `pi-hole`
- Material Design Icons: `mdi-router-wireless`
- Simple Icons: `si-ubiquiti`
- Eigene URL: `https://…/icon.png`

## Design

Bearbeitungsmodus → **Design** (Änderungen sind sofort dahinter sichtbar, erst „Speichern“ übernimmt sie):

- **Farbe & Hintergrund:** Akzentfarbe, Farbton auf Karten und Hintergrund (Standard für alle Tabs), Bild/Video, Abdunklung, Unschärfe, Sättigung, Diashow (wechselt zufällig durch alle hochgeladenen Hintergründe)
- **Layout:** Seitenbreite (begrenzt, breit, ganze Bildschirmbreite), Spalten wie im Tab oder automatisch die Breite füllend,
  **Kacheln ausrichten** (frei / Zeilen angleichen – die n-te Kachel nebeneinanderliegender Gruppen gleich hoch, Namen und Werte auf einer Linie / alle gleich hoch),
  Gruppen einer Zeile gleich hoch, Mindestbreite, Abstand, Milchglas, Deckkraft, Schatten
- **Kacheln:** Darstellung (Liste – optional mit feinen Trennlinien –, Karten, nur Symbole), Ecken, Effekt beim Darüberfahren, Größe, Größe der Icons (eigener Regler), Beschreibung an/aus
- **Schrift & Uhr:** Größe der Oberfläche, dunkler Schriftrand für helle Hintergründe; Uhr schlicht, Flip (Klappzahlen), analog oder analog + Flip, mit/ohne Sekunden, Größe;
  **LAN/WAN-IP** unter der Uhr (intern = Adresse, mit der Leitstand den Browser sieht – hinter einem Reverse-Proxy im LAN aus `X-Forwarded-For`;
  öffentlich = vom Browser über api64.ipify.org ermittelt, zeigt also auch ein VPN; ist der Dienst gesperrt, die öffentliche IP des Servers). Klick auf WAN öffnet die IP-Analyse.
- **Tab-Wechsel:** Tab-Knopf beim Darüberfahren (keiner, aufhellen, in Tab-Farbe, unterstreichen, anheben, leuchten – Standard, je Tab änderbar), Hintergrund sofort / überblenden / überblenden mit Zoom, Kacheln sofort / einblenden / seitlich schieben / von unten / zoomen – jeweils mit einstellbarer Dauer
- **Profile:** aktuelles Aussehen unter einem Namen speichern, laden, überschreiben, löschen
- **Allgemein:** Titel, Links im neuen Tab, Wetter-Ort, Vorhersage 3/4/5 Tage, Websuche

## Wetter

**Widget in der Kopfzeile:** Ist Home Assistant verbunden und die Wetterseite aktiv, kommen Temperatur
(Wetterstation), Zustand und Vorhersage aus HA. Sonst – oder wenn HA nicht antwortet – von Open-Meteo
(Ort und Koordinaten unter **Design**).

**Wetterseite:** Klick aufs Widget öffnet Übersicht, Messwerte und Sonne als Vollbild
(Pfeiltasten wechseln die Seite, Esc schließt). Es läuft `public/wetter-core.js` – eine unveränderte Kopie aus
`shield-launcher/app/src/main/assets/www/wetter-core.js`, also derselbe Code wie am TV und Tablet.
Bei Änderungen dort die Datei hierher kopieren.

Die Entitäten stellst du unter **Home Assistant → Wetterseite einrichten** ein (voreingestellt wie in der
weather-page-card, mit Prüfung gegen HA). Der Server gibt nur diese Entitäten und nur die nötigen Aufrufe
(Statistik, Vorhersage) weiter – der Rest von Home Assistant bleibt vom Browser aus unerreichbar.

Die Symbole sind die eigenen animierten HA-Wetter-Icons in `public/weather/`
(Dateinamen = Home-Assistant-Zustände, nachts werden `*-night.svg` bevorzugt).

## Integrationen

**Was auf den Zielsystemen einzurichten ist** (Benutzer, Token, Rechte), steht in Leitstand selbst:
Bearbeitungsleiste → **Integrationen einrichten** (alle Anleitungen) bzw. im Kachel-Dialog unter
„Einrichtung auf dem Zielsystem“. Die Texte liegen bei der jeweiligen Integration (`setup` in `server/integrations/*.js`).

**Angezeigte Werte:** je Kachel wählbar (höchstens 6, nichts gewählt = alle) – wie `fields` bei GetHomepage, mit denselben Schlüsseln
(z. B. Portainer `running`, `stopped`, `total`). Beim Import aus GetHomepage werden `fields` übernommen, auch für früher importierte Kacheln.

| Integration | Zugang |
|---|---|
| OPNsense | API-Key + Secret |
| Pi-hole | v5: API-Token, v6: App-Passwort |
| UniFi Network | lokaler Benutzer (UniFi OS oder klassischer Controller) |
| Proxmox VE | API-Token (PVEAuditor reicht) |
| Synology DSM | Benutzer ohne 2FA, für Volumes mit Adminrechten |
| Plex | X-Plex-Token |
| Portainer | Access Token (Umgebung über die ID; bei Edge-Agents zählt Leitstand über Portainers eigenen Stand) |
| Paperless-ngx | API-Token (empfohlen) oder Benutzer + Passwort – ohne Zwei-Faktor; bei Fehlern steht die Antwort von Paperless in der Meldung |
| SABnzbd | API-Key |
| Speedtest Tracker | API-Token (ab v1) |
| Eigene JSON-API | frei konfigurierbar |

## Familienkalender

Der Familienkalender aus Home Assistant („Kalender Familie“) läuft unverändert als `public/calendar-popup.js`
(Kopie der HA-Ressource `/local/calendar-popup.js`; bei Änderungen dort die Datei hierher kopieren).
`public/ha-icon.js` ersetzt das HA-Element `<ha-icon>`.

Einrichten: **Home Assistant → Familienkalender einrichten** → Kalender wählen.
Öffnen: Knopf **„Familie“** in einer Kalendergruppe oder als Kachel (Typ „Tool“ → Familienkalender).

- Lesen geht ohne Anmeldung, **Anlegen, Ändern und Löschen nur angemeldet** (sonst ist der Kalender schreibgeschützt).
- Der Server reicht nur Termine dieses einen Kalenders und die Wettervorhersage weiter.
- Die Erinnerungsfenster (sensor.kalender_erinnerung) bleiben dem Tablet und TV vorbehalten.

## Netzwerk-Tools

Erreichbar als Kachel (Typ „Tool“) oder direkt über die Suche: Eine Adresse oder ein Netz (`10.20.30.40/22`)
öffnet den Subnetz-Rechner, eine MAC-Adresse oder ein OUI-Präfix die Hersteller-Suche.

- **Subnetz-Rechner** (IPv4 + IPv6): Netz, Maske, Wildcard, Broadcast, Hostbereich, Klasse/Adresstyp,
  Reverse-Zone, Binär-/Hex-Darstellung, „Adresse im Netz?“, Blättern zum Nachbarnetz, Aufteilen in kleinere Netze.
  Eingaben: `/24`, `255.255.255.0`, Wildcard `0.0.0.255`. Pfeiltasten ↑/↓ im Eingabefeld ändern das Präfix.
  Reiter **Zusammenfassen** (Routen-Aggregation, auch Bereiche `a - b`) und **Maskentabelle**.
- **MAC-Hersteller**: alle Schreibweisen, auch ganze `arp -a`- oder `show mac address-table`-Ausgaben;
  erkennt MA-L/MA-M/MA-S, lokal verwaltete (zufällige) Adressen, Multicast, VRRP/HSRP, Docker, KVM;
  Suche nach Herstellername liefert dessen Präfixe.
  Die Herstellerliste (Wireshark/IEEE) ist im Image enthalten und wird täglich nach `/data/oui.tsv`
  aktualisiert (abschalten mit `OUI_AUTO_UPDATE=false`), angemeldet auch per Knopf „Aktualisieren“.
- **IP-Analyse**: einzelne Adresse in die Suche tippen → „IP … analysieren“, oder Klick auf die WAN-IP unter der Uhr.
  Adresstyp (privat, CGNAT, öffentlich …), Reverse-DNS mit Vorwärts-Bestätigung, ASN/Betreiber, BGP-Präfix, ungefährer Standort
  und Abuse-Kontakt (RIPEstat), Registrierung (RDAP beim zuständigen RIR), DNS-Blocklisten (Spamhaus, SpamCop, Barracuda, DroneBL, PSBL –
  mit Gegenprobe, ob die Liste vom Server aus überhaupt abfragbar ist), Links zu bgp.he.net, AbuseIPDB, Shodan, ipinfo.io.
  **Shodan** (InternetDB, ohne Schlüssel): offene Ports, erkannte Software, mögliche CVEs, Hostnamen – Stand des letzten Shodan-Scans, **nicht in Echtzeit**.
  **Portscan von außen** (live, ab Rolle Redakteur): über [portchecker.io](https://portchecker.io) (Open Source, kostenlos, ohne Schlüssel, nur IPv4/TCP).
  Geprüft werden übliche Dienste (SSH, Web, RDP, SMB, Synology, Proxmox, Home Assistant, Plex …), die bei Shodan gelisteten Ports und
  eigene weitere Ports; je Port offenes oder geschlossenes Schloss. Darstellung umschaltbar (im Browser gemerkt):
  **Ampel** (offen rot, zu grün), **Schlösser** (neutral) oder **Nur offene** (geschlossene als Liste). Ergebnis 15 Minuten gemerkt.
  Optional mit Umgebungsvariable `HACKERTARGET_API_KEY` (bezahlte HackerTarget-Mitgliedschaft) stattdessen Nmap mit Unterscheidung zu/gefiltert.
  Die eigene WAN-IP (Klick unter der Uhr) wird beim Öffnen gleich geprüft, andere Adressen auf Knopfdruck.
  Der Server braucht dafür Internet (stat.ripe.net, rdap.org und die RIR-Server).

## Netzplan (IPAM)

Netze planen und dokumentieren wie in EasyIP: links der aufklappbare Baum (Bereich › IPv4/IPv6 › Netze),
rechts Details, Unternetze mit freien Lücken und Adressen samt Belegungsraster.
Öffnen als Kachel (Typ „Tool“ → Netzplan) oder über die Suche („10.0.0.0/8 im Netzplan suchen“).
**Nur angemeldet sichtbar** – auch wenn `PUBLIC_VIEW` die Startseite öffentlich macht.

- **Mandanten** (z. B. Firma A, Privat, Produktion) fassen Bereiche zusammen – im Baum Mandant › Bereich › IPv4/IPv6 › Netze; optional
  - Mandanten **autark** (keine globalen Einträge) und „Globale Einträge zuordnen“ mit Vorschlag nach Verwendung
  - Mandanten-Ansicht oben: alle Ansichten zeigen nur den gewählten Mandanten plus globale Einträge („Global“ zeigt alles)
  - Standorte, VLAN-Gruppen, ASNs, AD-Sites, VRFs, Zonen, eigene Felder und Vorlagen: pro Mandant oder global (`tenant_id`, leer = global); VLANs eigener Mandant bzw. der ihrer Gruppe;
    der Server prüft, dass nur eigene oder globale Einträge verwendet werden, und listet beim Verschieben eines Bereichs unpassende Zuordnungen
- **Bereiche** = eigenständige Adressräume (wie „Autonomous Network“), Netze dürfen sich zwischen Bereichen überschneiden
- **Netz anlegen**, **Aufteilen** (alle / ausgewählte / eingegebene Unternetze, jede Zeile wird geprüft),
  **Freie Bereiche anlegen** (Lücken als Netze erfassen), **Zusammenführen** (mit „Unternetze behalten“)
- **Löschen**: nur das Netz (Unternetze rücken nach oben), nur die Unternetze oder alles samt Adressen
- **Unternetze löschen …** (Rechtsklick): Adressen darin ins übrige Netz übernehmen oder mitlöschen
- **Netz anlegen** in einem Netz auch gleich als mehrere Unternetze (wie Aufteilen); beim Aufteilen gemeinsame Angaben für alle neuen Netze
  (Name mit `{n}`, VLAN-ID mit Schrittweite, VLAN-Name, Standort, Zone, VRF)
- **Tabellen**: Filter (Text, Status, Ping, DNS – immer über alle Einträge), Sortieren per Klick auf den Spaltenkopf (IP-Adressen numerisch),
  Seiten ab einstellbarer Größe (Standard 4 096 = /20), fixierte Spaltenköpfe, Sprung nach oben/unten, aktive Zeile hervorgehoben,
  Pfeiltasten auch im Bearbeitungsmodus
- **Direkt in der Tabelle bearbeiten** – Netze (Name, VLAN-ID, VLAN-Name, Standort) und Adressen (Hostname, MAC, Beschreibung) gleich:
  Klick ins Feld; Enter = nächste Zeile, Tab = nächstes Feld, Esc = abbrechen; Status per Auswahlfeld. Spaltenbreiten bleiben fest.
- **Mehrfachauswahl** (Häkchen, Umschalt+Klick für Bereiche): Die Leiste zeigt gemeinsame Werte, bei abweichenden „unterschiedlich“;
  gespeichert werden nur geänderte Felder. Platzhalter: `{n}` laufende Nummer, `{n+100}`, `{o3}`/`{o4}` drittes/viertes Oktett
  (z. B. VLAN-ID = `{o3}`, Hostname = `host-{o4}`), `{net}` Netz bzw. Adresse. Netze lassen sich auch zusammenführen, beides löschen.
- **Strg+C / Strg+V**: Zeile anklicken, Strg+C kopiert ihre Attribute; Strg+V fügt in die angeklickte Zeile oder alle angehakten ein –
  vorher wählt man, welche Attribute übernommen werden (die Auswahl wird gemerkt). Auch per Rechtsklick.
- **Zusammenführen** auch von einem einzelnen Netz aus (z. B. 10.0.4.0 → mit 10.0.5.0 zu 10.0.4.0/23); im Dialog Klick = Startnetz, Umschalt+Klick = Bereich
- Attribute: Name, Beschreibung, Status (Frei/Geplant/Reserviert/Zugewiesen), VLAN-ID/-Name, Standort/Interface, Gateway
- **Adressen**: einzeln, als Bereich, alle fehlenden oder als Liste; Hostname, MAC, Status (Belegt/Reserviert/DHCP); „Nächste freie Adresse“
- Suche nach Adresse (zeigt das umschließende Netz), Netz, Name, VLAN; Kontextmenü (Rechtsklick), Tastatur ↑↓←→, F2, Entf, Einfg
- **Suche**: Der Baum bleibt vollständig; Treffer werden aufgeklappt und markiert, Enter springt zum nächsten (Umschalt+Enter zurück).
  Eine Adresse (z. B. `10.0.8.81`) springt direkt zum Netz, in dem sie liegt.
- **Rückgängig / Wiederholen** (Strg+Z / Strg+Y, beliebig viele Schritte) für jede Aktion – auch Löschen, Import, Vorlagen.
- **Zeitmaschine**: Stand mit Namen sichern und jederzeit dorthin zurückkehren (selbst wieder rückgängig machbar);
  vor der ersten Änderung des Tages wird automatisch gesichert. „Bis hierher zurück“ in der Liste der letzten Aktionen.
- **Struktur kopieren**: Netz im Baum anklicken, Strg+C, gleich großes Netz anklicken, Strg+V – überträgt die Unternetze,
  wahlweise mit Attributen und IP-Adressen (ohne MAC).
- **Vorlagen** (Menü „Vorlagen“): Ein Netz „Als Vorlage speichern“ legt es im Bereich „Vorlagen“ ab; dort wird es wie jedes Netz bearbeitet.
  Texte dürfen Variablen enthalten (`<hostname>SW01RB`) und Platzhalter (`{o3}`, `{o4}`, `{net}`). „Vorlage anwenden“ auf ein gleich großes Netz
  legt Unternetze und Adressen an; die Variablenwerte (z. B. `hostname = ESMADES` → `ESMADESSW01RB`) stehen am Zielnetz.
  Jede Änderung an Vorlage oder Variablen wirkt sofort auf alle verknüpften Netze. Gesteuert werden nur Felder, die die Vorlage ausfüllt.
  Auch die **VLAN-ID** darf in Vorlagen ein Muster sein: `<vlan>`, `<basis>+10`, `{o3}` – beim Anwenden wird daraus eine Zahl (1–4094);
  ergibt sich keine gültige ID, erscheint ein Hinweis (Meldung und Protokoll), das VLAN-Feld bleibt dann leer.
- **VLANs** (oben „VLANs“): VLAN-Gruppen (z. B. je Standort oder Switch-Domäne – dieselbe ID darf es in mehreren Gruppen geben),
  VLANs einzeln oder als Bereich anlegen („100-110, 200“, Name mit `{vid}`). Die Spalte **Verwendung** zeigt, in wie vielen und
  welchen Netzen eine VLAN-ID eingetragen ist (Klick öffnet das Netz); VLAN-IDs aus Netzen, die nirgends erfasst sind, stehen
  am Ende der Liste mit „Erfassen“. Abweichende VLAN-Namen in Netzen werden markiert.
- **VLAN-Gruppe, ASN und AD-Site je Netz/Bereich**: Bereiche und Netze bekommen eine VLAN-Gruppe, ein ASN und eine AD-Site (Bereich bearbeiten, Netz bearbeiten,
  direkt in der Tabelle oder für viele Netze in der Sammelleiste). Ohne eigenen Wert **erbt** ein Netz vom übergeordneten Netz bzw.
  vom Bereich – geerbte Werte stehen blass mit ↑, die Info-Felder zeigen, woher sie kommen. Die VLAN-Verwendung zählt dadurch nur Netze
  der passenden Gruppe (Netze ohne Gruppe zählen überall), „nicht erfasst“ gilt je Gruppe. Die Gruppe zeigt, wo sie zugeordnet ist.
  Im Baum zeigen kleine Marken **VLAN / ASN / Site**, wo ein Wert gesetzt ist; farbig = überschreibt einen geerbten Wert.
- **AD-Sites** (oben „AD-Sites“): Active-Directory-Sites pflegen und wie VLAN-Gruppe/ASN Netzen oder Bereichen zuordnen (mit Vererbung).
  Übersicht, welche Netze zu welcher Site gehören und wie viele Netze noch keine Site haben; **PowerShell …** erzeugt ein Skript,
  das die Subnetze per `New-/Set-ADReplicationSubnet` ins AD bringt (jeweils das Netz, an dem eine Site beginnt).
- **Standorte**: Name, Kürzel, Adresse, Kontakt; bündeln VLAN-Gruppe, ASN und AD-Site. Netze/Adressen: erben, ein Standort,
  **mehrere Standorte** (Linknetz, Anycast) oder **kein Standort** (Transit). Kürzel als Marke im Baum.
- **VRFs** mit RD/RT, Zuordnung mit Vererbung und **Überschneidungsprüfung** (gleiche Adressen in verschiedenen Bereichen im selben VRF).
- **Attribute** (eigene Felder, eigene Ansicht): Text, Zahl, Datum, Auswahl; für Netze und/oder Adressen, optional vererbt –
  als Spalten, in Dialogen, Bearbeitungszeile, Kopieren/Einfügen und Suche. Zeigt die Verwendung; befüllte Felder lassen sich nur mit
  vollständiger Bereinigung löschen, „Bereinigen“ entfernt alle Werte und behält das Feld.
- **Sicherheitszonen** (Ansicht „Zonen“): Name, Farbe, Stufe, Beschreibung; ein Netz gehört keiner oder genau einer Zone an (nicht vererbt).
- **Farbthemen** (gedämpft) und kompakte Darstellung unter Daten → Einstellungen.
- **Mehrfach bearbeiten** über eine Bearbeitungszeile direkt über den Spalten; Felder ausgeblendeter Spalten unter „Mehr …“.
- **Leitlinien** im Baum (ein-/ausschaltbar) zeigen, wo ein Netzbereich beginnt und endet.
- **Abgleich** (Ansicht „Abgleich“) mit drei Integrationen des Netzplans:
  - **OPNsense**: DHCP-Leases (Dnsmasq/Kea/ISC), ARP, NDP und Interface-Netze (API-Key + Secret).
  - **UniFi**: verbundene Clients (Name/Alias, Hostname, MAC), feste IPs und Netze/VLANs (API-Key oder lokaler Benutzer).
  - **DNS**: Hostnamen per Reverse-Lookup (PTR) gegen einen oder zwei DNS-Server, wahlweise ohne Domain und mit großem Anfangsbuchstaben.
  Je Quelle Intervall und Modus („nur melden“, „Neues übernehmen“, „Neues + überschreiben“). **Vorrang** je Bereich und Attribut
  über alle Integrationen (z. B. UniFi vor OPNsense, „Manuell“ als Grenze). Jeder übernommene Wert zeigt seine Herkunft
  (Marke DHCP/ARP/NDP/UniFi/DNS). Übernahmen sind rückgängig machbar; beim Entfernen einer Integration „Daten behalten“ oder
  „aufräumen“. Zugangsdaten verschlüsselt, Abfrage vom Server.
- **DHCP** (Ansicht „DHCP“): Scopes je Netz (Pools, Gateway, DNS, Domain, Lease, Warnschwelle) mit Vorschlag aus dem Netz,
  Reservierungen als Eigenschaft der Adresse (Marke RES, „RES +“, Mehrfachauswahl, im Pool: behalten oder verschieben),
  Auslastung aus den Leases (jetzt, stündliche Höchstwerte ein Jahr lang, Top/Über Schwelle/Ausnahmen, Grafik je Scope).
  Übertragen zu **Kea auf OPNsense** nur auf Knopfdruck mit Vorschau (Schalter „DHCP mit Kea verwalten“ in der OPNsense-Integration),
  Übernahme von ISC DHCPv4 aus der config.xml (nur die DHCP-Teile, im Browser gelesen). DHCP-Server sind Treiber
  (`server/ipam/dhcp/`) – weitere wie Microsoft DHCP lassen sich ergänzen.
- **Zeitpläne** für Ping/DNS-Prüfungen und Abtasten, laufen auf dem Server.
- **Hilfe** (Knopf „Hilfe“ oder F1): komplette Anleitung als Popup, öffnet passend zur aktuellen Ansicht.
  Dieselbe Anleitung liegt in [`public/ipam/HILFE.md`](public/ipam/HILFE.md).
- **ASNs** (oben „ASNs“): AS-Nummern (auch `AS65001` oder asdot `1.10`) mit Typ (öffentlich/privat/reserviert), Status, **Stages P/Q/D**
  (Mehrfachauswahl, Filter) und Beziehungen – **Transit** (AS liegt hinter einem Upstream, auch mehrere Upstreams) und **Peering**
  (beliebig viele Peers). Kreise werden verhindert. Dieselbe AS-Nummer darf mehrfach vorkommen (z. B. Meraki-Areas, am Namen unterschieden).
  Im Plan per Ziehen/Klick verbinden; jede Verbindung trägt Protokoll, gelernte Routen und Filter ein-/ausgehend (Backbone-Planung).
  In der Liste Upstreams/Peers als Komma-Liste mit Prüfung; Suche im Plan.
  Der **Plan** zeichnet die Hierarchie automatisch: Upstreams oben, die ASNs dahinter darunter, Peerings gestrichelt; Klick auf ein AS
  zeigt Upstreams, Dahinterliegende und Peers samt Hinzufügen/Entfernen, Doppelklick bearbeitet. Daneben die **Liste** zum direkten Bearbeiten.
  Plan, Seitenleiste und Liste zeigen außerdem, welche Netze bzw. Bereiche einem AS zugeordnet sind (Klick öffnet das Netz).
- **Ping und Reverse-DNS** („Prüfen“, „Netz scannen …“): laufen auf dem Server, auf dem Leitstand läuft – also aus dessen Netz,
  nicht aus dem Browser. Ergebnis und Zeitpunkt stehen bei der Adresse (Spalten „Ping“, „DNS (aufgelöst)“). Der Scan tastet ein Netz
  bis /20 ab und kann gefundene Adressen eintragen. Im Docker-Container braucht `ping` die Standard-Berechtigung NET_RAW (ist bei Docker
  voreingestellt); für DNS wird der im Container eingetragene DNS-Server gefragt.
- **Spalten und Info-Felder anpassen**: Spaltenköpfe bzw. Info-Felder per Ziehen umsortieren; „Spalten anpassen“ (Symbol neben den Reitern)
  bzw. das Zahnrad im Info-Kasten zum Ein-/Ausblenden. Gespeichert pro Browser.
- **CSV-Import** (auch EasyIP-Export: „Subnet“, „Subnet Mask“, „Subnet Type“, „Comment“, „Vlan ID“ …), **CSV-Export**, **Protokoll** aller Änderungen (Menü „Daten“)

Aufbau – bewusst vom Rest getrennt, damit man es später herauslösen kann:

| Teil | Ort | Kopplung an Leitstand |
|---|---|---|
| Server | `server/ipam/` (eigener Router, eigene Datenbank `/data/ipam.db`; `store.js` Daten, `journal.js` Rückgängig/Zeitmaschine, `templates.js` Vorlagen, `checks.js` Ping/DNS, `tenancy.js` Mandanten-Regeln, `registry.js` Mandanten/Zonen/VLANs/ASNs/AD-Sites/Standorte/VRFs/Felder, `extras.js` Standort-Zuordnung/Zone/eigene Felder, `sync/` Integrationen + Zeitpläne, `dhcp/` DHCP-Scopes, Auslastung und Server-Treiber) | `createIpamModule({ dataDir, secrets, http })` + eine Zeile `app.use('/api/ipam', requireAuth, …)`; `secrets` (verschlüsseln) und `http` (requestJson) stellt der Gastgeber bereit |
| Oberfläche | `public/ipam/` (`ipam.js` Netze, `registry-ui.js` Verwaltungen, `sync-ui.js` Abgleich, `dhcp-ui.js` DHCP, `help.js` + `HILFE.md` Anleitung, eigenes Stylesheet, wird erst bei Bedarf geladen) | bekommt nur `h, api, toast, openModal, confirmDialog, icon, svgIcon, copyText` |
| Rechnen | `public/ipcore.js` | gemeinsam mit dem Subnetz-Rechner |

## Überwachung

- **HTTP**: Antwort unter 400 sowie 401/403 gilt als erreichbar. Für selbst signierte Zertifikate „Zertifikat nicht prüfen“ aktivieren.
- **Ping**: ICMP-Ping auf den Host (Docker erlaubt das standardmäßig).
- **Zusatzlinks**: mit „überwachen“ per HTTP geprüft (Zertifikatseinstellung der Kachel gilt mit).

## Eigene Integration hinzufügen

Neue Datei in `server/integrations/`, pushen und Image aktualisieren – sie erscheint automatisch in der Auswahl:

```js
export default {
  id: 'beispiel',
  name: 'Beispiel',
  description: 'Was sie anzeigt',
  fields: [
    { key: 'url', label: 'URL', type: 'url', help: 'Leer = Link der Kachel' },
    { key: 'apiKey', label: 'API-Key', type: 'password', secret: true, required: true },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const data = await requestJson(joinUrl(baseUrl(cfg), '/api/status'), {
      headers: { 'X-Api-Key': cfg.apiKey },
      insecure: !!cfg.insecure
    });
    return { values: [{ label: 'Wert', value: format.number(data.count) }] };
  }
};
```

Felder mit `secret: true` werden verschlüsselt gespeichert und nie an den Browser zurückgegeben.
