# Netzplan – Anleitung

Der Netzplan ist das Netzwerk-Werkzeug im Leitstand: IP-Adressmanagement (Netze, Adressen, VLANs, VRFs, ASNs, AD-Sites, Standorte), DHCP und DNS, Geräte, Rack-Doku und Pläne, Monitoring (Geräte und Probes) und der Abgleich mit dem, was im Netz wirklich los ist (OPNsense, UniFi, Proxmox). Wer was darf, regelt das IAM unter Verwaltung. Er ist nur nach der Anmeldung sichtbar.

## So hängt alles zusammen

Der Netzplan ist **ein** Datenmodell mit mehreren Blickwinkeln. Jedes Ding gibt es genau einmal; die Ansichten zeigen es nur aus ihrer Richtung.

```
Mandant ── Bereich ── Netz ── Adresse ──(MAC)── Gerät (CMDB)
                        │                         ├── Standort
                        └── VLAN, VRF, Zone       ├── Rack-Einbau ── Ports ── Gegenstelle
                                                  └── Health ◄── Quellen (UniFi, Proxmox)
                                                         ▲  ◄── Geräte-Tests (Probe am Standort)
                                                         │
Probes ── Tests ─┬─ Dienst-Tests (Internet, DNS, Web) ───┼──► gemeinsame Alarmliste
                 └─ Geräte-Tests ── gehören zu Gerät ────┘
Geräteprofil ───── Bündel aus Tests (Ping, SNMP, API) mit Messprofilen
IAM ─────────────── Netzplan global → Mandant → Bereich (Vererbung, Überschreibung)
Sicherheitsnetz ─── Rückgängig · Zeitmaschine · Protokoll · Accounting-Log
```

- **Mandant** – trennt Kunden oder Lebensbereiche (Firma, Privat …). Gewählt wird er rechts oben; er gilt im ganzen Tool: IPAM, DHCP, DNS, Geräte, Standorte, Racks, Pläne, Monitoring und Abgleich zeigen nur ihn (und, wenn nicht autark, die globalen Einträge).
- **Bereich** – ein eigener Adressraum in einem Mandanten (oder global). Netze dürfen sich zwischen Bereichen überschneiden. Rechte lassen sich bis auf den Bereich herunter vergeben.
- **Netz und Adresse** – das IPAM. Eine Adresse kann zu einem **Gerät** gehören (über die MAC).
- **Gerät (CMDB)** – der **eine Stammsatz** für ein Ding im Netz (im ITIL-Sinn ein Configuration Item): Name (wird Hostname und DNS-Name aller seiner Adressen), MACs, Standort, Hersteller, Modell, Seriennummer, Lebenszyklus. Dasselbe Gerät ist im **Rack** eingebaut (Einbau → „Gerät“) und hat im **Monitoring** einen **Gesundheitszustand**. Es gibt keine zweite Geräteliste.
- **Standort** – kommt beim Gerät aus drei Quellen, in dieser Reihenfolge: am Gerät eingetragen → vom Rack, in dem es steckt → Standard der Monitoring-Quelle. Netze erben Standort, VLAN-Gruppe, ASN und AD-Site vom übergeordneten Netz.
- **Rack-Doku** – zeigt, wo ein Gerät steckt und was an welchem Port hängt (Patchfeld ↔ Switch, Steckdose ↔ Gerät). Mit dem Monitoring sieht man dort den **echten Link** je Port.
- **Integrationen** – Verbindungen zu Fremdsystemen, eingerichtet einmal unter **Abgleich › Integrationen** (Adresse, Zugangsdaten verschlüsselt, Bereich). Der **Abgleich** vergleicht damit den Plan mit der Wirklichkeit; das **Geräte-Monitoring** liest daraus den Zustand der Geräte. Zugangsdaten verlassen nie den Server.
- **Monitoring** – zwei Fragen: **Wie geht es dem Gerät?** (*Monitoring › Geräte* – Health aus UniFi, Proxmox und den Geräte-Tests der Probes) und **Funktioniert der Dienst aus Sicht der Benutzer?** (*Monitoring › Probes* – Dienst-Tests). Gemessen wird nie vom Leitstand-Server aus, sondern von der **Probe am Standort** (dort ist das Gerät erreichbar) oder über das zentrale System (Controller). Beide melden in **eine gemeinsame Alarmliste**.
- **IAM** – wer was darf, unter **Verwaltung › IAM**. Rechte vererben sich von „Netzplan global“ über den Mandanten bis zum Bereich; ein Eintrag beim Bereich überschreibt das Geerbte.
- **Sicherheitsnetz** – jede Änderung ist eine Aktion mit Namen: **Rückgängig/Wiederholen**, die **Zeitmaschine** sichert ganze Stände, das **Protokoll** und das **Accounting-Log** zeigen, wer was wann getan hat. Messwerte und Alarme laufen nicht über das Journal – die schreibt das System selbst.

## Rückgängig und Zeitmaschine

- **Rückgängig/Wiederholen (Strg+Z / Strg+Y)** gilt für alle Bereiche: IPAM, DHCP, DNS-Einträge und -Zonen, Geräte, Standorte – und jetzt auch **Racks und Einbauten**, **Pläne**, die **Monitoring-Konfiguration** (Probes, Tests, Pakete, Gruppen, Bereiche, Boards, Diagramme, Schwellwerte, Stummschaltungen, Basislinien), **Abgleich** (Integrationen, Zeitpläne, ignorierte Abweichungen), das **Geräte-Monitoring** (Quellen, Zuordnungen, übernommene Geräte, Stummschaltungen) und **Import-Profile**. Der Knopf nennt die Aktion, z. B. „Rack gelöscht: Home Rack“.
- **Zeitmaschine** sichert dieselben Daten. Ausgenommen sind Probe-Registrierungen, Monitoring-Einstellungen und Zugangsdaten von Integrationen – ein alter Stand würde sonst Schlüssel zurückdrehen und eingerichtete Probes aussperren (Rückgängig geht für sie trotzdem). Ältere Stände ohne Rack- oder Monitoring-Daten lassen diese beim Zurückspringen unverändert.
- **Zeitmaschine bedienen:** „Stand sichern“ merkt sich den kompletten Plan unter einem Namen; zurückspringen sichert vorher automatisch den aktuellen Stand. Täglich entsteht ein automatischer Stand (die letzten 30 bleiben). Die Zeitmaschine zeigt auch die letzten Änderungen; der Knopf daneben geht bis vor diese Änderung zurück.
- Nicht dazu gehören Messwerte, Alarm-Zustände und Statistiken – die schreibt das System laufend selbst. Benutzer, Gruppen und Rechte (IAM) liegen in einer eigenen Datenbank mit eigenem Audit-Protokoll; sie springen mit der Zeitmaschine nicht zurück.

## Navigation

- **Bereiche oben:** IPAM · DHCP · DNS | Infrastruktur · Monitoring | Pläne – rechts abgesetzt der **Abgleich** (betrifft mehrere Bereiche, mit Zahl offener Punkte).
- **Unterleiste:** zeigt die Ansichten des aktiven Bereichs – IPAM: Netze, VLANs, VRFs, ASNs, Zonen, AD-Sites; Infrastruktur: Standorte, Racks, CMDB; Pläne: Diagramme; Monitoring: Geräte, Probes (synthetisch); Verwaltung: IAM, Daten, Attribute. Jeder Bereich merkt sich die zuletzt benutzte Ansicht.
- **Tastenkürzel:** Alt+1 … Alt+6 wechseln die Bereiche, Alt+7 öffnet den Abgleich, Alt+8 die Verwaltung.
- **Mandant:** Links oben steht, in welchem Mandanten du bist (Global oder Name, „+ global“ / „autark“ / „nur Lesen“). Gewechselt wird rechts oben – über die Auswahl oder im Benutzer-Menü; das gilt für das ganze Tool. Angelegt, bearbeitet, gelöscht und mit globalen Einträgen versorgt werden Mandanten unter **Verwaltung › IAM**. Im IPAM-Baum hängen die Netzbereiche weiter unter ihrem Mandanten.
- **Benutzer (rechts oben):** zeigt, als wer du angemeldet bist und deine Rolle (z. B. „Superuser“, „Privat: lesen“). Das Menü: **Meine Rechte …** (was du wo darfst), Mandant wechseln, **Ansicht als Benutzer oder Rolle …** (nur Superuser), **Benutzer und Rechte …**, **Abmelden**.
- **Verwaltung (rechts oben):** **IAM** (Mandanten, Benutzer, Gruppen, Rechte), **Daten** (Import, Export, Datenpflege, Zeitmaschine, Protokoll, Einstellungen) und **Attribute** (eigene Felder).
- **Schnellsprung (Strg+K):** Netz, Gerät, Standort, VLAN, Rack oder Ansicht eintippen, mit ↑/↓ wählen, Enter springt hin.
- **Schmale Fenster:** Die Unterleiste wird zum Aufklappmenü am Bereich (▾).

## Überblick

Die Kopfzeile hat zwei Zeilen: oben links der **Mandant** (Global oder ein Mandant, mit Marke „alles“, „+ global“ bzw. „autark“) und die **Ansichten** (Netze · Verwaltung · Attribute und Abgleich), rechts Sprache, **Vollbild** (der Netzplan merkt sich die Wahl und öffnet beim nächsten Mal wieder im Vollbild; im Vollbild schließt **Esc** nur Dialoge und Menüs, **Esc lange gedrückt halten** oder der Knopf beendet das Vollbild – in Chrome/Edge über HTTPS bzw. localhost, andere Browser beenden bei Esc sofort das Vollbild) und Schließen (nur über das X – Esc schließt den Netzplan nicht). Darunter die **Aktionen** der aktuellen Ansicht samt Rückgängig, Vorlagen, Zeitmaschine und Hilfe. Import, Export und Datenpflege stehen unter **Verwaltung › Daten**.

Die Ansichten:

| Ansicht | Wofür |
| --- | --- |
| **IPAM** | Baum aller Netze links, Details und Tabellen rechts – hier passiert das meiste |
| **DHCP** | Scopes, Pools, Reservierungen, Auslastung und Abgleich mit Kea |
| **DNS** | Eigene BIND-Server (ns1/ns2): Einrichtung, Zonen, Einträge, Prüfung, Abgleich, Abfragen, Filter (Blocklisten), Statistik, Sicherung |
| **Standorte** | Standorte mit Adresse/Kontakt; bündeln VLAN-Gruppe, ASN und AD-Site |
| **VLANs** | VLAN-Gruppen und VLAN-IDs, mit Verwendung in den Netzen |
| **ASNs** | Autonome Systeme mit Upstreams, Peerings und grafischem Plan |
| **AD-Sites** | Active-Directory-Sites und welche Netze dazugehören |
| **VRFs** | Routing-Instanzen mit RD/RT und Prüfung auf Überschneidungen |
| **Zonen** | Sicherheitszonen (z. B. DMZ, Intern, Management) und welche Netze dazugehören |
| **CMDB** (Infrastruktur) | Der Stammsatz je Gerät: Name, MACs, Standort, Hersteller, Modell, Seriennummer, Lebenszyklus, Adressen, Überwachung |
| **Racks** | Racks mit Einbauten, Ports, Verkabelung und Strom – mit Live-Status aus dem Monitoring |
| **Monitoring › Geräte** | Zustand der Geräte aus UniFi und Proxmox: online, Ports, PoE, Firmware, Auslastung, Alarme |
| **Monitoring › Probes** | Synthetische Tests von Standorten aus: Ping, DNS, HTTP, DHCP, Speedtest … mit Verläufen und Alarmen |
| **Abgleich** | Integrationen (OPNsense, UniFi, Proxmox, DNS, Ping), Abweichungen zwischen Plan und Wirklichkeit, Zeitpläne |
| **Verwaltung › IAM** | Mandanten, Benutzer, Gruppen und Rechte (Baum mit Vererbung), Ansicht als Benutzer oder Rolle |
| **Verwaltung** | IAM · Import / Export · Datenpflege · Attribute · Sichern und Verlauf (Zeitmaschine, Protokoll) · Einstellungen – je ein eigener Reiter |
| **Verwaltung › Attribute** | Eigene Felder für Netze und Adressen, mit Verwendung und Bereinigung |

Die Daten sind so gegliedert:

- **Mandant** (optional) – fasst Bereiche zusammen, z. B. „Firma A“, „Firma B“, „Privat“, „Produktion“, „Entwicklung“.
- **Bereich** – ein eigenständiger Adressraum (z. B. „Firma“, „Zuhause“, „Labor“). Netze dürfen sich zwischen Bereichen überschneiden.
- **Netz** – ein Präfix wie `10.20.0.0/16`. Netze liegen ineinander: `10.20.4.0/24` ist automatisch ein Unternetz von `10.20.0.0/16`.
- **Adresse** – eine einzelne IP mit Hostname, MAC, Beschreibung und Status.

Fast alles geht auf drei Wegen: über die **Knopfleiste oben**, per **Rechtsklick** (Kontextmenü) oder mit der **Tastatur**. Jede Aktion öffnet ein Fenster, das zeigt, was passieren wird – erst „Speichern“ oder „Übernehmen“ ändert etwas. Und alles lässt sich **rückgängig** machen (Strg+Z).

**Sprache:** oben neben dem Titel zwischen **EN** und **DE** umschalten. Die Wahl gilt pro Browser; beim ersten Start ist Englisch eingestellt. Das Datenmodell (Felder, Status-Werte, API) ist immer englisch.

## Erste Schritte

1. **Bereich anlegen** – Knopf „Bereich“. Beim ersten Start gibt es schon einen ersten Bereich.
2. **Netz anlegen** – Bereich oder Netz im Baum markieren, dann „Netz anlegen“ (oder Taste **Einfg**). Während der Eingabe zeigt das Fenster, wo das Netz hingehört, wie viele Hosts es hat und ob es schon existiert.
3. **Aufteilen** – das Netz markieren, „Aufteilen“, Zielgröße wählen (z. B. /20 in 16 × /24).
4. **Beschriften** – in der Tabelle rechts einfach auf Name, VLAN oder Standort klicken und tippen.
5. **Adressen eintragen** – ein kleines Netz markieren, „Adressen hinzufügen“.

Tipp: Vorhandene Pläne aus Excel oder EasyIP kommen über **Verwaltung › Import / Export › Import (CSV/Excel/XML)** herein.

## Mandanten und Bereiche

- **Mandant anlegen** – Knopf „Mandant“ oben. Im Baum steht der Mandant ganz oben, seine Bereiche darunter.
- Unter einem Mandanten z. B. einen Bereich für alle **privaten** und einen für alle **öffentlichen** Adressen anlegen.
- **Bereich zuordnen:** Bereich bearbeiten → „Mandant“. Ein neuer Bereich, der bei markiertem Mandanten angelegt wird, gehört gleich dazu.
- Bereiche ohne Mandant stehen im Baum darunter – Mandanten sind kein Muss.
- **Privat und öffentlich getrennt:** Bereich bearbeiten → „Private und öffentliche Netze getrennt anzeigen“ (oder Rechtsklick auf den Bereich). Der Baum zeigt dann je Adressfamilie zwei Äste: **IPv4 · privat** (RFC 1918, CGNAT 100.64/10, Link-Local, Loopback; bei IPv6 ULA fc00::/7 und Link-Local) und **IPv4 · öffentlich**. Maßgeblich ist das oberste Netz eines Astes – seine Unternetze bleiben beisammen. Die Einstellung gilt je Bereich für alle Benutzer.
- **Mandant löschen:** wahlweise nur den Mandanten (die Bereiche bleiben, ohne Mandant) oder samt allen Bereichen, Netzen und Adressen.

**Mandanten-Ansicht:** Oben neben der Sprache wählst du **Global** (alles) oder einen Mandanten. Mit einem Mandanten zeigen alle Ansichten – Baum, Standorte, VLANs, ASNs (auch der Plan), AD-Sites, VRFs, Zonen, Attribute, Vorlagen und Abgleich – nur dessen Einträge und die **globalen**.

**Global oder pro Mandant:** Standorte, VLAN-Gruppen (mit ihren VLANs), ASNs, AD-Sites, VRFs, Zonen, eigene Felder und Vorlagen haben einen Mandanten – oder keinen, dann sind sie **global** für alle (z. B. ein Rechenzentrum, das mehrere Firmen nutzen, oder öffentliche Upstream-ASNs wie AS3320). Einstellbar im jeweiligen Dialog oder in der Spalte „Mandant“. Neue Einträge bekommen den Mandanten der aktuellen Ansicht.

- Ein Netz von Firma A kann nur Einträge von Firma A oder globale verwenden – die Auswahlfelder bieten auch nur diese an. Bereiche ohne Mandant verwenden nur globale Einträge.
- Ein Eintrag lässt sich nur dann einem Mandanten zuordnen, wenn ihn keine anderen Mandanten verwenden – sonst steht in der Meldung, wer ihn noch nutzt.
- ASNs verschiedener Mandanten lassen sich nicht verbinden; globale ASNs (Upstreams) mit allen.
- **Bereich verschieben** (Bereich bearbeiten → Mandant): Passen Zuordnungen darin nicht zum neuen Mandanten, zeigt der Netzplan die Liste und entfernt sie auf Wunsch. Rückgängig ist möglich.
- Ohne VRF zählen Überschneidungen nur innerhalb eines Mandanten – zwei Firmen dürfen dieselben privaten Netze haben.
- **VLANs** haben einen eigenen Mandanten; in einer VLAN-Gruppe mit Mandant gilt deren Mandant.
- Im ASN-Plan steht unten in jedem AS, zu welchem Mandanten es gehört bzw. „global“.
- **Autark** (Mandant bearbeiten): Der Mandant verwaltet alles selbst – er sieht und verwendet keine globalen Einträge, seine ASNs verbinden sich nur mit eigenen. Einschalten geht erst, wenn er keine globalen Einträge mehr verwendet.
- **Mandantentrennung im Server:** Der oben gewählte Mandant wirkt wie eingeschränkte Rechte – auch für Superuser. Der Server liefert dann nur noch dessen Inhalte (IPAM, DHCP, DNS, Geräte, Racks, Pläne, Probes, Tests, Pakete, Dashboards, Diagramme, Profile, Einsatzbereiche, Alarme, Monitoring) und nimmt Änderungen nur für ihn an; globale Einträge sind dort nur lesbar, bei autarken Mandanten gar nicht sichtbar. Für Änderungen an globalen Einträgen oben auf **Global** wechseln. Mandanten anlegen und löschen bleibt dem Superuser auch im Mandanten erlaubt.
- **Globales Lesen über Mandanten:** Wer kein eigenes Recht auf „Netzplan global“ hat, liest globale Einträge nur, wenn er in mindestens einem **nicht autarken** Mandanten Rechte hat. Wer nur in autarken Mandanten Rechte hat, sieht nichts Globales.
- **Globale Einträge zuordnen** umfasst auch Racks, Pläne, Probes, Tests, Testpakete, Mess-, Geräte- und Grenzwert-Profile, Dashboards, Diagramme, Standortgruppen, Einsatzbereiche, DNS-Server und DNS-Zonen – so landen ältere Einträge ohne Mandant beim richtigen (autarken) Mandanten. Mitgelieferte Mess- und Geräteprofile bleiben für alle sichtbar.
- **DNS-Server** gehören einem Mandanten oder sind gemeinsame Infrastruktur (Server bearbeiten › Mandant). Gehören alle DNS-Server einem Mandanten, verwaltet er auch Filter, Abfrage-Log, Proxy und Import.
- **Globale Einträge zuordnen …** (Daten-Menü oder beim Mandanten): Liste aller globalen Einträge mit „Verwendet von“. Wird ein Eintrag nur von einem Mandanten verwendet, ist dieser vorgeschlagen; „Alle Vorschläge übernehmen“ erledigt das in einem Schritt. Einträge mehrerer Mandanten bleiben global.
- Eine **Integration** (Abgleich) schreibt in einen Bereich und gehört damit zu dessen Mandanten.

## Baum und Suche

- **Aufklappen/Zuklappen** mit dem Pfeil links oder Doppelklick auf die Zeile.
- **Andere Äste zuklappen:** Rechtsklick auf ein Netz (oder „privat“/„öffentlich“, IPv4/IPv6) → „Andere Äste zuklappen“. Im selben Bereich bleibt nur der Weg zu diesem Ast offen – samt dem, was darunter aufgeklappt ist; andere Bereiche bleiben, wie sie sind.
- Die **Zahl im Kästchen** ist das Präfix (/24). Die Farbe zeigt den Status: frei, geplant, reserviert, zugewiesen. Ein gestrichelter Rahmen bedeutet: Netz hat Unternetze.
- Rechts in der Zeile stehen kleine Marken: der **Standort** (Kürzel bzw. „Transit“), **VLAN**, **ASN**, **Site**, **VRF** und die **Sicherheitszone** (in ihrer Farbe). Sie zeigen, wo etwas gesetzt ist – es gilt für alles darunter. Eine **farbige** Marke heißt: Hier wird ein geerbter Wert **überschrieben**. Den Wert zeigt der Tooltip.
- **Marken ein-/ausblenden:** Rechtsklick im Baum → „Zonen im Baum aus-/einblenden“ bzw. „Standorte im Baum aus-/einblenden“ (auch unter Einstellungen). Standard: eingeblendet; die Wahl gilt pro Browser.
- **IPv6 ausblenden:** Einstellungen → „IPv6 im Baum anzeigen“ abhaken. Die IPv6-Netze bleiben erhalten, nur ihr Ast im Baum entfällt – und mit ihm die Ebene „IPv4“: Die Netze stehen direkt unter dem Bereich (bei getrennter Darstellung unter „Privat“ und „Öffentlich“).
- **Leitlinien:** Der Knopf neben der Suche blendet gestrichelte Linien ein bzw. aus. Sie zeigen, wo ein Netzbereich beginnt und endet. Die Einstellung gilt pro Browser.
- **Suche** (Strg+F): Adresse, Netz, Name, VLAN, Standort … Gesucht wird mit **Enter** (beim Tippen bleibt der Baum ruhig – auch bei sehr vielen Netzen). Der Baum bleibt vollständig, Treffer werden hervorgehoben. **Enter** (nochmals) springt zum nächsten Treffer, **Umschalt+Enter** zum vorherigen. Eine Adresse wie `10.0.8.81` findet das Netz, in dem sie liegt.

| Taste im Baum | Wirkung |
| --- | --- |
| ↑ ↓ | vorherige/nächste Zeile |
| → ← | aufklappen/zuklappen bzw. zum übergeordneten Netz |
| Einfg | Netz anlegen |
| F2 | bearbeiten |
| Entf | löschen (mit Auswahl, was genau) |
| Strg+C / Strg+V | Struktur kopieren / einfügen (siehe „Kopieren und Einfügen“) |

## Netze bearbeiten

- **Direkt in der Tabelle:** Auf eine Zelle (Name, VLAN-ID, VLAN-Name, eigene Felder …) klicken und tippen. Die Zeile, in der du arbeitest, ist hervorgehoben. **Enter** oder **↓** speichert und geht eine Zeile nach unten, **↑** nach oben, **Tab** oder **→** (am Textende) zum nächsten Feld, **Umschalt+Tab** oder **←** (am Textanfang) zum vorherigen, **Esc** verwirft. Status, Standort, Zone, VLAN-Gruppe, ASN, AD-Site und VRF werden direkt in der Zeile ausgewählt.
- **Vollständig:** „Bearbeiten“ (F2) öffnet alle Felder samt Beschreibung und Gateway.
- **Rechtsklick** auf eine Zeile zeigt alle Aktionen für dieses Netz.
- Die **Info-Felder** oben (Netzmaske, Wildcard, Broadcast, Hex …) lassen sich anklicken, um den Wert zu kopieren.

### Aufteilen, Zusammenführen, Aufräumen

- **Aufteilen** – in alle Netze einer Größe, nur in ausgewählte oder in eigene Zeilen (z. B. `10.0.4.0/23` und `10.0.6.0/24`). Ungültiges wird sofort angezeigt. Unter **Gemeinsame Angaben** lassen sich Name (mit `{n}` für die laufende Nummer, z. B. `Office-{n}`), Beschreibung, VLAN-ID mit Schrittweite (110, 120, 130 …), VLAN-Name, Standort, Zone und VRF gleich für alle neuen Netze setzen.
- **Netz anlegen** in einem markierten Netz bietet unter **Art** dieselben Möglichkeiten: ein einzelnes Netz oder gleich mehrere Unternetze (alle einer Größe, ausgewählte, eingegebene).
- **Freie Bereiche anlegen** – füllt Lücken zwischen vorhandenen Unternetzen mit möglichst großen Netzen auf. Lücken stehen in der Tabelle auch als „nicht angelegt“ mit Knopf „Anlegen“.
- **Zusammenführen** – benachbarte Unternetze zu einem größeren Netz zusammenfassen. Startnetz und Größe wählen; was darin liegt, bleibt als Unternetz erhalten. Geht auch von einem einzelnen Netz aus (z. B. `10.0.4.0` → mit `10.0.5.0` zu /23).
- **Übergeordnetes Netz entfernen** – das Netz verschwindet, seine Unternetze rücken eine Ebene nach oben.
- **Unternetze löschen …** (Rechtsklick auf ein Netz mit Unternetzen) – löscht alle Unternetze. Die Adressen darin werden entweder **ins Netz übernommen** (sie bleiben mit allen Angaben erhalten) oder **mitgelöscht**.
- **Löschen** – fragt nach: nur das Netz (Inhalt bleibt), nur die Unternetze oder alles samt Adressen. Auch in der Netz-Tabelle lassen sich ausgewählte Netze löschen. Die Rückfrage zeigt, was dazugehört: den **DHCP-Scope** (standardmäßig mit gelöscht, im Plan rückgängig machbar, auf dem DHCP-Server beim nächsten Übertragen) und eine **Reverse-Zone**, die kein anderes Netz mehr braucht (nur auf Wunsch – wird sofort auf dem DNS-Server gelöscht und ist nicht rückgängig zu machen). A-/PTR-Einträge der gelöschten Adressen verschwinden beim nächsten DNS-Übertragen.
- **Beim Anlegen** bietet das Fenster unter **DNS und DHCP** an, die fehlende **Reverse-Zone** gleich mit anzulegen (sonst bekommen die Adressen keine PTR-Einträge) und – wenn für den Bereich ein DHCP-Server verwaltet wird – einen **DHCP-Scope** mit dem größten freien Block als Pool. Die Felder unter **Eigene Felder** richten sich nach dem Mandanten des gewählten Bereichs; zur Auswahl stehen nur Bereiche der aktuellen Mandanten-Ansicht.

## Adressen

- **Adressen hinzufügen:** alle fehlenden, einen Bereich von … bis oder einzelne aus einer Liste. Vorausgewählt ist „Alle Adressen, die noch nicht eingetragen sind“ – änderbar unter Einstellungen → „„Adressen hinzufügen“: Vorauswahl“.
- **Belegungsraster:** nutzt die ganze Breite und ist nach logischen Blöcken gegliedert – je /28 (16 Adressen) ein Block, an /26-Grenzen ein größerer Abstand. Wie viele Kästchen in eine Zeile passen, richtet sich nach der Breite. Die **Füllung** zeigt den Status (grün belegt, graublau DHCP, violett reserviert, leer frei), **Rahmen und Muster** kommen hinzu und kombinieren sich damit – z. B. grün + schraffiert = belegte Adresse im DHCP-Pool, ockerfarbener Rahmen auf grün = belegte Adresse mit DHCP-Reservierung. Rechts in der Legende öffnet **? DHCP** eine kurze Erklärung mit Beispiel-Kästchen: was Füllung, Band und Rahmen bedeuten, typische Kombinationen, warum „belegt“ nicht „online“ heißt und warum eine Reservierung keine IP schützt. **DHCP-Darstellung** (Einstellungen → „Belegungsraster: DHCP-Darstellung“): Standard ist der **DHCP-Pool als gelbes Band** unter den Kästchen und die **Reservierung als oranger Rahmen** – Band + oranger Rahmen = Reservierung im Pool. Alternativ wie bisher: Pool schraffiert, Reservierung ockerfarben umrandet. Markierungen (die Legende über dem Raster zeigt nur die, die im Netz vorkommen): **blaue Umrandung** = Gateway, **ockerfarbene Umrandung** = DHCP-Reservierung, **schraffiert** = DHCP-Pool, **dunkel** = Netz-/Broadcast-Adresse des Netzes (nicht nutzbar), **grüne Ecke oben links** bzw. **rote Ecke unten rechts** = Netz- bzw. Broadcast-Adresse jedes /28-Blocks – also die Adressen, die beim weiteren Aufteilen nicht nutzbar wären. Beim Darüberfahren öffnet sich ein Infofenster: Adresse und Status, Hostname, MAC (mit Hersteller), Beschreibung, DNS, Rolle im Netz, Gateway, DHCP-Pool bzw. -Reservierung sowie der /28- und /26-Block mit Netz, Broadcast und Host-Bereich und welche Rolle die Adresse darin hätte.
- Solange ein Netz **keine Adressen** hat, entfallen Belegungsleiste, Belegungsraster und die Zeilen für Netz- und Broadcast-Adresse – es steht nur „Noch keine Adressen eingetragen“.
- **Status:** **Belegt**, **DHCP**, **Reserviert** oder **Frei**. „Frei“ heißt: der Eintrag bleibt (Hostname, MAC, Notizen), die Adresse zählt aber als frei – im Raster als leeres Kästchen mit Punkt. Eine Adresse ganz ohne Eintrag ist ebenfalls frei. Im Abgleich setzt **Als frei markieren** (lange nicht gesehen) diesen Status; auf Wunsch automatisch (Einstellungen der Integration), aber nur, wenn der Status aus dem Abgleich stammt.
- **Belegung in Prozent:** Über der Liste zeigt eine Leiste, wie viel belegt, DHCP, reserviert und frei ist (in % und Anzahl).
- **Belegungsraster:** jedes Kästchen ist eine Adresse; Farbe = Status. Die Spaltenzahl passt sich der Bildschirmbreite an. Klick auf ein freies Kästchen öffnet „Adresse anlegen“ mit dieser Adresse, Klick auf ein belegtes bearbeitet sie. Das Raster-Symbol rechts über der Liste blendet es ein bzw. aus.
- **Netz- und Broadcast-Adresse:** Bei IPv4 bis /30 sind sie normalerweise nicht nutzbar. Sie stehen trotzdem in der Liste (gesperrt). Mit **Nutzbar machen …** (oder Netz bearbeiten → „Netz- und Broadcast-Adresse nutzbar“) werden sie zu normalen Adressen – z. B. für NAT-Pools. **/31** (Punkt-zu-Punkt, RFC 3021) und **/32** nutzen immer alle Adressen.
- **Web-Link:** Im Dialog einer Adresse (Klick auf die IP) unter „Web-Link neben der IP“ **https** oder **http** wählen, optional mit Port. Neben der IP erscheint dann eine Marke wie `https:8443`; ein Klick öffnet `https://<IP>:8443/` in einem neuen Fenster (IPv6 automatisch in eckigen Klammern). Für mehrere Adressen auf einmal: Zeilen markieren › **Web-Link …**.
- **Nächste freie Adresse** (Rechtsklick auf ein Netz) legt die erste freie Adresse an.
- **Adressen löschen …** (Rechtsklick auf ein Netz) entfernt Adress-Einträge, das Netz bleibt: nur leere Einträge (ohne Hostname, MAC, Beschreibung, eigene Felder), nur Einträge mit Status „Frei“ oder alle. Rückgängig machbar.
- Hostname, MAC und Beschreibung werden wie bei Netzen **direkt in der Zeile** bearbeitet.
- Hinter der MAC steht der **Hersteller** (aus der täglich aktualisierten OUI-Liste); „zufällig/lokal“ heißt: lokal vergebene MAC, meist die private WLAN-Adresse eines Handys oder Laptops.
- **MAC suchen** – oben im Baum, in „Alle Spalten durchsuchen“ oder im Filter der Spalte MAC – geht in jeder Schreibweise: `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff`, `aabb.ccdd.eeff` oder `aabbccddeeff`, auch nur ein Teil. Die Baumsuche findet außerdem Hostnamen, Beschreibungen und Hersteller und öffnet die Adressliste des passenden Netzes.

### Erreichbarkeit und DNS

- **Erreichbarkeit prüfen** schickt einen Ping und eine DNS-Abfrage (A und PTR) – **immer vom Leitstand-Server aus**, nicht vom eigenen PC.
- Ergebnis in der Spalte **Ping** (online/offline mit Antwortzeit); die Rückwärtsprüfung (PTR) steht in der Spalte **DNS-Name** – passt der PTR nicht zum Namen, zeigt sie „PTR ≠“. Der Filter **PTR** (mit/ohne Name) grenzt die Liste danach ein.
- **Netz anpingen** pingt alle Adressen eines Netzes (bis /20). Antwortende Adressen, die nicht im Plan stehen oder dort frei sind, werden zu **Befunden im Abgleich** (Quelle „Ping“); auf Wunsch gleich eintragen.
- **Ping …** (Rechtsklick auf eine Adresse) öffnet einen Dauer-Ping vom Leitstand-Server: Latenz über die Zeit (die letzten 120 Pakete), Paketverlust, Min/Ø/Max und Jitter; Intervall 1, 2 oder 5 Sekunden, Pause und Zurücksetzen. Jedes Ergebnis steht auch in der Spalte **Ping**; antwortet die Adresse, zählt das als „zuletzt gesehen“.
- **Bereinigen …** (Rechtsklick, auch für mehrere markierte Adressen) macht eine Adresse wieder frei, ohne sie zu löschen: Status Frei, Hostname, MAC, weitere Namen, Web-Link, Geräte-Zuordnung, DHCP-Reservierung, Prüfergebnisse und Herkunft werden geleert; auf Wunsch auch Beschreibung, Standort und Attribute. **Löschen** entfernt die Adresse dagegen ganz aus dem Plan.
- **Woher und wann:** Die Hinweise über Hostname, MAC, Beschreibung, Status, Ping und „Zuletzt gesehen“ zeigen die Quelle (von Hand bzw. Integration und Quelle) und wann der Wert kam.

## Mehrere Zeilen auf einmal

- Zeilen über die **Kästchen links** auswählen (Umschalt-Klick wählt einen Bereich).
- Direkt unter den Spaltenköpfen erscheint eine **Bearbeitungszeile**: Jedes Feld steht genau über seiner Spalte. Steht dort „**Unterschiedliche Werte**“, bleiben die Werte unverändert, solange das Feld leer bleibt. Was du einträgst, gilt für alle ausgewählten Zeilen – dann **Übernehmen** (oder Enter).
- Felder, deren Spalte ausgeblendet ist, findest du unter **Mehr …** in der Leiste darüber. Dort stehen auch Zusammenführen, Prüfen und Löschen.
- `-` leert ein Feld bei allen. Platzhalter nummerieren automatisch:

| Platzhalter | Ergebnis |
| --- | --- |
| `{n}` | laufende Nummer 1, 2, 3 … |
| `{n+100}` | 101, 102, 103 … |
| `{o3}`, `{o4}` | drittes bzw. viertes Oktett der Adresse |
| `{net}` | das Netz bzw. die Adresse selbst |

Beispiel: VLAN-ID `{o3}` auf `10.0.8.0`, `10.0.9.0`, `10.0.10.0` ergibt 8, 9, 10.

## Tabellen: filtern, sortieren, blättern

- **Spaltenfilter:** Unter jedem Spaltenkopf steht ein Filterfeld nur für diese Spalte. Mehrere Spaltenfilter gelten gemeinsam (und). `Text` = enthält, `=Text` = genau, `!Text` = enthält nicht, `-` = leer, `*` = nicht leer. Esc leert das Feld. In der Spalte **Status** wählst du per Häkchen mehrere Werte, z. B. Belegt + Reserviert ohne DHCP.
- **Filtern:** Über jeder größeren Tabelle steht außerdem eine Filterzeile – Text (sucht in allen Spalten), Status-Knöpfe (z. B. nur „Belegt“) und bei Adressen **Ping** (online/offline/ungeprüft) und **DNS** (mit/ohne Namen). Filter wirken immer auf **alle** Einträge, nicht nur auf die sichtbare Seite. „Alle auswählen“ wählt nur die gefilterten Zeilen – so lassen sich z. B. alle belegten Adressen, die auf Ping antworten, gezielt gemeinsam ändern.
- **Sortieren:** Klick auf einen Spaltenkopf sortiert aufsteigend, noch ein Klick absteigend, ein dritter hebt die Sortierung auf. Adressen und Netze werden numerisch richtig sortiert (`10.0.0.9` vor `10.0.0.10`), Texte natürlich (`SW2` vor `SW10`). Leere Werte stehen immer am Ende.
- **Seiten:** Sehr große Listen werden auf Seiten verteilt (Standard: bis 4 096 Einträge – ein /20 – auf einer Seite). Die Grenze steht unter **Einstellungen**.
- Die **Spaltenköpfe bleiben stehen**, wenn du scrollst – auch die Bearbeitungszeile für mehrere Zeilen. Die Knöpfe **↑ ↓** unten rechts springen ganz nach oben bzw. unten.
- Die Spalten richten sich nach ihrem Inhalt – nichts wird umgebrochen oder abgeschnitten. Reicht der Platz nicht, lässt sich die Ansicht waagrecht scrollen.
- **Auswahlfelder mit Suche:** Lange Listen (Standort, Zone, VLAN-Gruppe, ASN, AD-Site, VRF, Mandant) öffnen sich mit einem Suchfeld – lostippen filtert live (mehrere Wörter möglich), ↑/↓ und Enter wählen, Esc schließt. Auch per Tastatur: Feld fokussieren und einfach lostippen.
- **Spaltenbreite von Hand:** den rechten Rand eines Spaltenkopfs ziehen. Zu langer Inhalt endet dann mit „…“, beim Darüberfahren steht der volle Text. Bleibt rechts Platz frei, füllt ihn die rechteste Spalte – die Tabelle schließt immer bündig ab. **Doppelklick** auf den Rand (oder Rechtsklick → „Breite automatisch“) hebt die eigene Breite wieder auf; „Alle Breiten automatisch“ gilt für die ganze Tabelle. Für **alle** Tabellen auf einmal: **Einstellungen → „Alle Spaltenbreiten zurücksetzen“**; „Zurücksetzen“ im Spalten-Dialog setzt Reihenfolge, Sichtbarkeit und Breiten der jeweiligen Tabelle zurück.
- **Spaltengruppen:** Rechtsklick auf einen Spaltenkopf → „Neue Gruppe mit dieser Spalte …“ bzw. „Zu Gruppe … hinzufügen“, oder „Gruppen verwalten …“ (auch im Spalten-Dialog). Die Spalten einer Gruppe stehen nebeneinander, darüber steht der Gruppenname mit **▾/▸** zum Zu- und Aufklappen – wie in Excel. Zugeklappt bleibt eine Sammelspalte, die die Werte der Gruppe kurz zeigt (voller Inhalt beim Darüberfahren). Volltextsuche, Spaltenfilter (auch auf der Sammelspalte) und Sortieren funktionieren weiter. Gruppen und Breiten werden je Tabellenart in diesem Browser gemerkt.

## Kopieren und Einfügen

- **Attribute (Tabelle):** Zeile anklicken, **Strg+C**, Zielzeile(n) anklicken oder auswählen, **Strg+V**. Ein Fenster fragt, welche Felder übernommen werden (z. B. nur Status und VLAN).
- **Struktur (Baum):** Netz im Baum markieren, **Strg+C**, ein gleich großes Netz markieren, **Strg+V**. Die ganze Unternetz-Aufteilung wird übertragen, wahlweise mit allen Attributen und Adressen (Adressen werden passend verschoben).

## Vererbung: Standort, VLAN-Gruppe, ASN, AD-Site, VRF

Diese Zuordnungen werden **vererbt**:

1. Hat ein Netz selbst einen Wert, gilt dieser – auch für alle Unternetze darunter.
2. Hat es einen **Standort**, kommen VLAN-Gruppe, ASN und AD-Site von diesem Standort.
3. Sonst gilt, was das nächste übergeordnete Netz hat (eigener Wert oder dessen Standort).
4. Zuletzt der Bereich (Bereich → Bearbeiten).

So reicht es meist, am Standort-Netz (z. B. dem /20) den **Standort** zu setzen. Einzelne Unternetze **überschreiben** bei Bedarf – entweder einen einzelnen Wert (z. B. nur das ASN) oder den Standort.

- In der Tabelle stehen **geerbte** Werte blass mit **↑**, **überschriebene** farbig. Die Auswahl „erben“ entfernt den eigenen Wert wieder.
- Die Info-Felder zeigen die Herkunft, z. B. „Madrid-HQ (von 10.0.0.0/20)“.
- Im Baum markieren die Marken **Standort / VLAN / ASN / Site / VRF**, wo ein Wert beginnt bzw. überschrieben wird.
- Eigene Felder mit „Vererben“ funktionieren genauso.

## Standorte

Ein Standort ist ein Ort mit Name, Kürzel, Adresse und Kontakt – und bündelt **VLAN-Gruppe, ASN und AD-Site**. Ein Netz bekommt dann nur noch „Standort Madrid“, die drei Werte folgen automatisch.

- In der Übersicht stehen je Standort die ersten Netze (Standard: 3, einstellbar unter **Einstellungen → Netze je Zeile in Übersichten**). **„+ … weitere“** öffnet alle Netze des Standorts als Liste: suchen (Netz, Name, VLAN, Beschreibung, eigene Felder), nach Bereich und Status filtern, nach Spalten sortieren, Klick springt zum Netz. Dasselbe gilt für Zonen, VRFs, AD-Sites, ASNs und VLAN-Gruppen.

Netze müssen keinem Standort gehören. Für jedes Netz (und jede Adresse) wählst du:

| Auswahl | Bedeutung |
| --- | --- |
| **erben** | wie das übergeordnete Netz bzw. der Bereich |
| **ein Standort** | gilt für dieses Netz und alles darunter |
| **mehrere Standorte …** | Linknetz zwischen Standorten oder **Anycast**-Adresse, die an mehreren Standorten genutzt wird |
| **kein Standort (Transit)** | bewusst keinem Standort zugeordnet, z. B. Transitnetz zum Provider – gibt auch keine Standort-Werte weiter |

- Die Übersicht „Standorte“ zeigt je Standort die zugeordneten Netze und für wie viele Netze er gilt, oben außerdem Netze an mehreren Standorten, Transit-Netze und Netze ganz ohne Zuordnung.
- Anycast: Adresse öffnen (Klick auf die Adresse) → Standort → „mehrere Standorte …“.

## VRFs

- **VRF anlegen** mit Name, Route Distinguisher (z. B. `65000:10`) und Route-Targets für Import/Export.
- Zuordnen im Netz oder Bereich unter **VRF** (wird vererbt).
- **Überschneidungen:** Netze aus verschiedenen Bereichen, die sich im selben VRF überlappen, werden gezählt und aufgelistet (Klick auf die Zahl). „Global“ sind Netze ohne VRF – hier zeigt sich, welche Bereiche eigentlich eigene VRFs bräuchten.

## Sicherheitszonen

- In der Ansicht **Zonen** werden Sicherheitszonen angelegt: Name, Farbe, Stufe (z. B. untrusted, trusted, restricted) und Beschreibung.
- Ein Netz gehört **keiner oder genau einer** Zone an – Spalte „Zone“ in der Netz-Tabelle, im Netz-Dialog, in der Bearbeitungszeile oder beim Aufteilen. Zonen werden **nicht** vererbt.
- Die Tabelle zeigt je Zone die ersten Netze und **„+ … weitere“** – die vollständige, durchsuchbare Liste der Netze der Zone; oben steht, wie viele Netze noch ohne Zone sind.
- Wird eine Zone gelöscht, sind ihre Netze danach keiner Zone zugeordnet (rückgängig machbar).

## Eigene Felder

In der Ansicht **Attribute** (auch über **Daten → Attribute …**) werden zusätzliche Felder verwaltet, z. B. Verantwortlich, Ticket, Kostenstelle. Die Tabelle zeigt je Feld Typ, Geltung, API-Schlüssel und **wie oft es befüllt ist**.

- Typ: Text, Zahl, Datum, **Datum + Uhrzeit** (JJJJ-MM-TT HH:MM:SS) oder Auswahl (feste Werte).
- Gilt für Netze, Adressen oder beides – und global oder für einen Mandanten (Spalte **Mandant**). Beim Import neu angelegte Felder gehören dem Mandanten des Zielbereichs.
- **Vererben:** Unternetze und Adressen übernehmen den Wert, solange sie keinen eigenen haben (blass mit ↑).
- **Spalte sichtbar / einblendbar:** sichtbare Felder erscheinen standardmäßig als Tabellenspalte, einblendbare erst über „Spalten wählen“ (z. B. selten gebrauchte Micetro-Attribute).
- Eigene Felder erscheinen als Spalten (ein-/ausblendbar), in den Dialogen, in der Bearbeitungszeile, beim Kopieren/Einfügen und in der Suche.
- **Bereinigen …** entfernt alle Werte eines Felds, das Feld bleibt.
- **Mehrere Felder auf einmal:** links Häkchen setzen (oben alle). Die Leiste darüber ändert Mandant, „Gilt für“, Spalte und Vererbung für alle markierten, bereinigt oder löscht sie – befüllte Felder samt Werten. Alles in einem Schritt rückgängig machbar.
- **Löschen:** Ein Feld, das noch irgendwo befüllt ist, lässt sich nicht einfach löschen. Es geht nur zusammen mit einer vollständigen Bereinigung – zur Bestätigung wird der Feldname eingegeben. Alles ist rückgängig machbar.

## Vorlagen und Variablen

Eine Vorlage ist ein fertig geplantes Netz – mit Unternetzen und IP-Plan – das du auf andere gleich große Netze anwendest.

1. Ein geplantes Netz markieren → **Vorlagen → Als Vorlage speichern**. Die Kopie liegt im Bereich „Vorlagen“.
2. In der Vorlage Texte durch **Variablen** ersetzen, z. B. Hostname `<hostname>SW01RB`, VLAN-ID `<vlan>` oder `<vlan>+10`.
3. Zielnetz markieren → **Vorlagen → Vorlage anwenden**, Variablen ausfüllen (z. B. `hostname = ESMADES`, `vlan = 200`).

Ergebnis: Hostname `ESMADESSW01RB`, VLANs 200 und 210.

- Jede spätere Änderung an der Vorlage oder an den Variablen wirkt **sofort auf alle verknüpften Netze**.
- Gesteuert werden nur Felder, die die Vorlage ausfüllt – eigene Einträge im Zielnetz bleiben.
- Außer Variablen gehen `{o3}`, `{o4}` (auch `{o3+100}`) und `{net}`.
- `{name}` setzt den Namen des Netzes ein, auf das die Vorlage angewendet ist, `{parent}` den Namen des Netzes darüber. Beispiel: Zielnetz 10.168.0.0/20 heißt „XXYYYZZ“, in der Vorlage steht als Name `{name}_LAN_NET` → `XXYYYZZ_LAN_NET`. Ändert sich der Name später, ziehen alle Unternetze automatisch nach. Das geht auch als Variablenwert, z. B. `hostname = {name}`.
- Eine VLAN-ID muss am Ende zwischen 1 und 4094 liegen, sonst gibt es einen Hinweis und das Feld bleibt leer.
- **Lösen** trennt ein Netz von der Vorlage (wahlweise mit oder ohne die erzeugten Einträge).

## VLANs

- **VLAN-Gruppen** (links) sind eigene VLAN-Bereiche, z. B. je Standort oder Switch-Domäne. Dieselbe ID darf in mehreren Gruppen vorkommen. Rechtsklick auf eine Gruppe: bearbeiten oder löschen.
- **VLANs anlegen** – einzeln oder als Bereich: `100-110, 200`. Der Name darf `{vid}` enthalten, z. B. `VLAN{vid}`.
- **Verwendung** zeigt, wie oft und in welchen Netzen die VLAN-ID eingetragen ist; Klick öffnet das Netz. Gezählt werden Netze, deren (geerbte) VLAN-Gruppe passt; Netze ohne Gruppe zählen überall.
- Steht eine VLAN-ID in Netzen, ist in deren Gruppe aber nicht erfasst, erscheint sie unten als **„nicht erfasst“** mit Knopf **Erfassen**.
- Weicht der VLAN-Name in einem Netz vom erfassten Namen ab, ist die Zahl gelb markiert.

Die ASN-Ansicht hilft bei der Backbone-Planung: welches AS hinter welchem liegt, wer mit wem peert und **was wo gefiltert bzw. geroutet** wird.

- **ASN anlegen** – als `65001`, `AS65001` oder asdot `1.10`. Der Typ (öffentlich, privat, reserviert) wird erkannt.
- **Dieselbe Nummer mehrfach:** z. B. Cisco-Meraki-Areas mit gleichem ASN. Erlaubt – die Einträge werden dann am **Namen** unterschieden und als „mehrfach“ markiert.
- **Stages:** P (Produktion), Q (Qualitätssicherung), D (Entwicklung) – Mehrfachauswahl per Klick auf die Buchstaben, im Dialog, in der Liste oder im Seitenbereich. Die Knöpfe **P Q D** oben blenden nur ASNs dieser Stages ein.
- **Verbindungen:** **Transit** = ein AS liegt hinter einem Upstream (mehrere Upstreams möglich), **Peering** = gleichrangig – ein AS kann beliebig viele Peers haben (z. B. 123 mit 234 und 345). Kreise in der Upstream-Kette werden verhindert.
- **Verbinden im Plan:** Mit der Maus über ein AS fahren, am **Punkt** unten ziehen und auf einem anderen AS loslassen – oder den Punkt anklicken und danach das Ziel. Dann die Art wählen (A hinter B, B hinter A oder Peering). Esc bricht ab.
- **Routing und Filter:** Klick auf eine Verbindung (oder ✎ im Seitenbereich) – Protokoll (eBGP, iBGP, statisch, OSPF), **gelernte Routen** (volle Tabelle, nur Default, Teil-Tabelle, Kundennetze) und **Filter** eingehend/ausgehend (Prefix-Liste, Route-Map). Im Plan steht das als Beschriftung an der Linie, z. B. „eBGP · Default · ⛉“ (⛉ = Filter gesetzt).
- **Liste:** In den Spalten **Upstreams** und **Peers** einfach klicken und die AS-Nummern mit Komma eintragen, z. B. `3320, 1299`. Mehrfach vergebene ASNs als `65100:Name`. Unbekannte Nummern, Doppelte ohne Namen oder Verbindungen mit sich selbst werden schon beim Tippen gemeldet.
- **Anordnung im Plan:** Upstreams stehen oben, die ASNs dahinter darunter. Peerings innerhalb einer Ebene liegen beisammen – zwei nebeneinander, ab drei als Dreieck bzw. Vieleck. Linien führen immer um andere ASNs herum. Ein AS lässt sich am Kasten **verschieben** (für alle gespeichert, Rückgängig möglich); **Automatisch anordnen** setzt verschobene ASNs zurück.
- **Suche:** Im Plan hebt das Suchfeld passende ASNs hervor (Enter wählt den ersten Treffer), in der Liste filtert die Filterzeile.
- **Klick** auf ein AS zeigt rechts Upstreams, Dahinterliegende, Peers (mit Routing/Filter) und zugeordnete Netze. **Doppelklick** bearbeitet das AS.
- Netze bekommen ihr ASN im Netz oder Bereich (siehe „Vererbung“).

## AD-Sites

- **AD-Site anlegen** – Name wie im Active Directory (Buchstaben, Ziffern, Bindestrich), dazu Beschreibung und Standort.
- Zuordnen im Netz oder Bereich unter **AD-Site** – Unternetze erben (siehe „Vererbung“).
- Die Tabelle zeigt je Site die zugeordneten Netze und für wie viele Netze sie insgesamt gilt. Oben steht, wie viele Netze noch **ohne Site** sind.
- **PowerShell …** erzeugt ein Skript, das die Subnetze im AD anlegt oder aktualisiert (`New-/Set-ADReplicationSubnet`). Exportiert wird jeweils das Netz, an dem eine Site beginnt – das AD wählt selbst das genaueste Subnetz. Die Sites müssen im AD bereits existieren.

## Geräte

Unter **Infrastruktur › CMDB** (Configuration Management Database; jeder Eintrag ist im ITIL-Sinn ein Configuration Item, CI). Ein Gerät (z. B. „iPhone Benjamin“) hat einen **eindeutigen Namen** im Bereich, eine Art, einen Besitzer, eine oder mehrere **MACs** (z. B. eine je WLAN) sowie **Standort, Hersteller, Modell und Seriennummer**. Alle Adressen des Geräts tragen seinen Namen als Hostname und damit als DNS-Namen – egal in welchem Netz.

- **Infrastruktur, Endgeräte, Alle:** Der Umschalter über der Liste trennt nach Art. Infrastruktur sind Netzwerkgeräte, Server, VMs/Container, Kameras und Drucker; Endgeräte sind Handys, Tablets, Laptops, PCs, TVs und Smart Home. Geräte ohne Art stehen unter „Alle“.
- **Health-Punkt:** Vor dem Namen zeigt ein Punkt den Gesundheitszustand aus dem Monitoring (grün OK, gelb Warnung, rot kritisch, gestrichelt unbekannt, leerer Kreis nicht überwacht). Bei Infrastruktur-Geräten erscheint er immer, bei Endgeräten nur, wenn sie überwacht werden.
- **Lebenszyklus (Status):** *in Betrieb*, *Lager* oder *ausgemustert* (im ITIL-Sinn der Lifecycle eines CI). Lager und ausgemustert erzeugen keine Alarme – auch die Geräte-Tests der Probes laufen dann stumm weiter. Beim **Ausmustern** fragt der Leitstand, was mit den verknüpften Tests passiert: **behalten** (messen weiter, ohne Alarme), **pausieren** oder **löschen**; das ist ein einziger Rückgängig-Schritt. Ausmustern markiert auch den Rack-Einbau als ausgemustert (Port-Alarme entfallen), wieder in Betrieb nimmt das zurück. Ausgemusterte sind ausgeblendet („ausgemusterte zeigen“).
- **Nicht mehr gemeldet:** Ist ein Gerät mit einer Monitoring-Quelle verknüpft und meldet die Quelle es länger als 7 Tage nicht mehr (z. B. AP aus UniFi entfernt), erscheint es oben unter „Nicht mehr gemeldet – bitte entscheiden“: **Ausmustern**, **Ins Lager**, **Behalten** (bis es wieder gemeldet wird) oder **Löschen**. Gelöscht wird nie automatisch; die Zahl steht am Bereich „Infrastruktur“. Alles lässt sich rückgängig machen.
- **Mehrere Geräte gemeinsam bearbeiten:** Geräte links ankreuzen → in der Leiste **Bearbeiten …** – Standort, Art, Status, Besitzer, Beschreibung, Hersteller, Modell und „DNS folgt der IP“ für alle auf einmal (z. B. vier aus Home Assistant übernommene Geräte dem Standort Home zuweisen). Felder mit unterschiedlichen Werten sind rot markiert und zeigen die Werte mit Anzahl; unverändert behält jedes Gerät seinen Wert. Jede Änderung hat **Zurücksetzen**, gespeichert wird in einem Rückgängig-Schritt.
- **Mehrere Geräte auf einmal:** Geräte links ankreuzen → in der Leiste **Überwachung einrichten …** → ein Geräteprofil für alle (z. B. „Nur Erreichbarkeit“ für Shellys). Die Adresse kommt je Gerät aus der CMDB, die Probe vom Standort des Geräts (oder eine gewählte).
- **Überwachung** (im Dialog *Bearbeiten*): zeigt die **Geräte-Tests** der Probes, die zu diesem Gerät gehören, mit ihrem Zustand. **Überwachung einrichten …** legt sie aus einem **Geräteprofil** an (siehe *Monitoring › Geräte*), **Vorhandenen Test verknüpfen …** hängt einen bestehenden Test an (Tests auf eine Adresse des Geräts stehen oben, mit ★), **Lösen** macht daraus wieder einen eigenständigen Dienst-Test.

Das Gerät ist der **eine Stammsatz**: Derselbe Eintrag wird im Rack-Einbau gewählt (dann zeigt das Rack, wo es steckt), mit dem Geräte-Monitoring verknüpft (dann gibt es Zustand und Ports) und von Geräte-Tests der Probes gemessen. Adressen sind dafür nicht nötig – ein Gerät darf ganz ohne IP in der CMDB stehen. Bleibt der Standort am Gerät leer, gilt der des Racks, sonst der Standard der Monitoring-Quelle.

- **Anlegen:** „Gerät anlegen …“, aus den **Vorschlägen** (Adressen mit gleichem Namen oder gleicher MAC) oder im IPAM Adressen markieren › **Zu Gerät …**. Die MACs der Adressen kommen zum Gerät.
- **Automatisch zuordnen:** Taucht eine MAC des Geräts auf einer anderen Adresse auf (Abgleich oder von Hand), gehört die Adresse sofort zum Gerät und bekommt seinen Namen.
- **Name ändern nur am Gerät:** Im IPAM zeigt der Hostname ein Geräte-Kärtchen; der Name ist dort gesperrt. Umbenennen im Gerät ändert alle Adressen (DNS zieht mit). **Vom Gerät lösen** gibt die Adresse wieder frei, der Name bleibt.
- **Alte Adressen freigeben:** Wird das Gerät seit der Frist (Standard 24 Stunden, 1 Stunde – 30 Tage) nicht mehr auf einer **dynamischen** Adresse gesehen, aber woanders neuer (gleiche IP-Familie), wird die alte Adresse frei; der DNS-Eintrag geht mit. Freigegeben werden nur Adressen, die einem **Gerät** zugeordnet sind und deren Status DHCP ist oder aus dem Abgleich stammt; **Reservierungen**, Gateways der Netze, von Hand gepflegte und nie beobachtete Adressen bleiben immer (gleiche MAC allein reicht nicht – Router und Server haben oft in mehreren VLANs dieselbe MAC). „Jetzt bereinigen“ zeigt, was fällig ist. Alles steht in der Zeitmaschine und im Accounting-Log und lässt sich rückgängig machen.
- **Reste an freien Adressen:** Ist eine dynamische Adresse schon frei (Lease abgelaufen), trägt aber noch MAC, Namen oder Gerät, und das Gerät wurde inzwischen auf einer anderen Adresse gesehen, räumt der Leitstand diese Reste sofort weg – auch ohne eingeschaltete Bereinigung.
- **Handys:** „Private WLAN-Adresse“ für die eigenen WLANs auf **„Fest“** stellen, sonst wechselt die MAC.
- **Mandanten:** Geräte gehören zu einem Bereich und damit zu dessen Mandanten. Man sieht nur die Geräte, Vorschläge und Bereinigungen der Bereiche, die man lesen darf, und folgt der Mandantenauswahl oben. Anlegen, Zuordnen, Lösen und die Frist der Bereinigung (je Bereich) brauchen Schreibrechte im Bereich. Eine MAC wird nur innerhalb desselben Bereichs zugeordnet – nie über Mandanten hinweg. Vorlagen-Bereiche haben keine Geräte.

## Abgleich: OPNsense, UniFi, Proxmox, DNS, Ping

Der Netzplan ist **führend**. Integrationen zeigen, was im Netz wirklich los ist, und prüfen, ob die Zielsysteme zum Plan passen. Abgefragt wird **vom Leitstand-Server**, nicht vom Browser. Die Befunde je Integration sind nach Aufgabe gruppiert:

| Aufgabe | Befunde | Aktion |
|---|---|---|
| **Entdecken** | in Benutzung, nicht im Plan · Netz fehlt im Plan · gesehen, aber kein passendes Netz | in den Plan / so lassen |
| **Anreichern** | MAC/Hostname fehlt · im Plan frei, aber in Benutzung (nur wenn beim letzten Abruf gemeldet) · Gerät hat jetzt eine andere IP · lange nicht gesehen | in den Plan / so lassen |
| **Prüfen** | MAC/Hostname weicht ab · VLAN/Gateway des Netzes · anderes Präfix · Reservierung nur im Zielsystem / fehlt dort / andere MAC · Gerät nutzt seine Reservierung nicht · Name und feste IP in UniFi | in den Plan, ins Zielsystem schreiben (UniFi) / so lassen |

- **Neueste Beobachtung gilt:** Liefern mehrere Quellen einen Wert, zählt die jüngste (ARP von vor 2 Minuten schlägt einen Lease von gestern).
- **Von Hand eingetragene Werte** ersetzt der Abgleich nie automatisch – nur auf Klick. Stammt ein Wert aus einer älteren Beobachtung, zeigt die Spalte Quelle „älter: …“, sonst „von Hand“.
- **So lassen** blendet einen Befund aus (lässt sich über „„So lassen“ zeigen“ wieder einblenden). Mehrere auf einmal über die Kästchen.
- Jede Übernahme – auch die automatische – ist ein eigener Eintrag im Rückgängig-Verlauf und im Accounting-Log.

### Einrichten

1. **Abgleich → Integrationen → OPNsense/UniFi/DNS anbinden …**
2. Zugangsdaten eintragen, **Verbindung testen** zeigt je Quelle, ob und wie viel geliefert wird. Zugangsdaten werden verschlüsselt gespeichert und nie an den Browser geschickt.
3. Bereich wählen und je Quelle **Betriebsart** und **Intervall** festlegen:

| Betriebsart | Was passiert |
|---|---|
| **Aus** | wird nicht abgefragt |
| **Beobachten** | meldet Befunde, ändert nichts |
| **Automatisch** | übernimmt zusätzlich Sicheres: neue Adressen und Netze, fehlende MAC/Hostnamen, umgezogene Leases; bestehende Werte nur, wenn sie aus einer älteren Beobachtung stammen |

- **Intervall:** nur manuell, alle 30 Sekunden bis täglich. Die Ansicht aktualisiert sich von selbst, sobald sich etwas geändert hat.
- Ins Zielsystem geschrieben wird **nie automatisch**, nur auf Klick.

### OPNsense

| Quelle | Inhalt |
| --- | --- |
| DHCP-Leases | Dnsmasq, Kea oder ISC – was auf der Firewall läuft |
| ARP-Tabelle / NDP-Tabelle | IPv4- bzw. IPv6-Geräte, mit denen die Firewall gesprochen hat |
| DHCP-Reservierungen | Kea-Reservierungen bzw. Dnsmasq-Hosts – Vergleich mit den Reservierungen im Plan |
| Interface-Netze | Netze, VLAN-Tags und Gateways der Firewall-Interfaces |

Der API-Benutzer braucht nur Leserechte. **Reservierung fehlt im Zielsystem** wird nur gemeldet, wenn der Netzplan Kea nicht selbst verwaltet – sonst zeigt das DHCP › Offene Abweichungen.

### UniFi

Dieselbe Integration speist auch das **Geräte-Monitoring** (Switches, Access Points, Gateways mit Ports, PoE, LLDP) – einschalten unter *Monitoring › Geräte › Quellen …*. Ein selbst gehosteter Network-Controller (z. B. im Docker) wird über die klassische Anmeldung mit einem lokalen Benutzer erkannt; zum Lesen genügt die Rolle „Nur ansehen“.

Adresse der UniFi-Konsole (z. B. `https://192.168.1.1`) und **API-Key** (UniFi OS → Einstellungen → Control Plane → Integrationen) – oder ein lokaler Benutzer (ohne Zwei-Faktor). Site leer = `default`.

| Quelle | Inhalt |
| --- | --- |
| Verbundene Clients | Geräte im LAN/WLAN mit Name (Alias), Hostname und MAC – zeigt „in Benutzung“ |
| Feste IPs | bekannte Clients mit fester IP-Zuweisung, auch wenn offline |
| Netze | Netze, VLANs und ob UniFi dort DHCP macht |

Die Befunde **Name in UniFi fehlt/weicht ab** und **Feste IP in UniFi fehlt/weicht ab** (Gruppe „Prüfen“) zeigen immer, wo UniFi nicht zum Plan passt – taucht ein Gerät dort nicht auf, ist es in UniFi richtig eingetragen. Mit **„Namen und feste IPs aus dem Netzplan in UniFi schreiben dürfen“** (braucht Administrator-Rechte) bekommen sie den Knopf **In UniFi schreiben**: Der Name kommt aus dem Plan (bei Geräten der Gerätename), die feste IP aus der Reservierung im Plan – nur in UniFi-Netzen, in denen UniFi DHCP macht. **Feste IP nur in UniFi** lässt sich als Reservierung in den Plan übernehmen oder in UniFi entfernen.

**Filter** (bei jeder Integration): **Nur private Adressen übernehmen** ignoriert öffentliche IPs; **Diese Netze/Interfaces ignorieren** lässt ganze UniFi-Netze bzw. OPNsense-Interfaces aus.

### Proxmox VE

Für das **Geräte-Monitoring**: Hosts, VMs und LXC-Container mit Zustand, CPU, RAM und Laufzeit. Proxmox liefert keine Adressen für den Abgleich. Einrichten: in Proxmox unter *Datacenter → Permissions → API Tokens* einen eigenen Benutzer (z. B. `leitstand@pve`) mit Token anlegen und am Pfad `/` die Rolle **PVEAuditor** (nur lesen, Propagate an) geben. Im Netzplan Adresse mit Port 8006, Token-ID (`benutzer@realm!token`) und Secret eintragen. Kein Root-Zugang, kein SSH. Ohne Rechte am Pfad `/` liefert Proxmox leere Listen.

### DNS

Ein oder zwei DNS-Server (IP, optional mit Port wie `192.168.1.1:5353`). Für jede **eingetragene** Adresse des Bereichs wird der Name per Reverse-Lookup (PTR) nachgeschlagen. Optionen: **Domain abschneiden** und **ersten Buchstaben groß**. DNS liefert nur Hostnamen – es legt keine Adressen an und ändert keinen Status.

### Ping

Die Integration **Ping** legt der Netzplan je Bereich selbst an. Sie wird nicht abgefragt: Ihre Beobachtungen kommen von **Netz anpingen** und **Erreichbarkeit prüfen** (auch aus Zeitplänen). Antwortet eine Adresse, die nicht im Plan steht oder dort frei ist, erscheint sie hier als Befund.

### Dynamisches DNS

Geräte mit **„DNS folgt der aktuellen IP“** bekommen A/AAAA und PTR nur für die Adresse, unter der sie zuletzt gesehen wurden (je IP-Familie). Die übrigen Adressen des Geräts fallen aus dem DNS-Plan und werden beim Übertragen entfernt – bei Zonen mit „automatisch“ sofort nach dem nächsten Abruf. Ohne jede Beobachtung bleiben alle Adressen im DNS.

### Herkunft und Entfernen

- Neben Hostname, MAC und Status steht eine kleine Marke (**DHCP**, **ARP**, **NDP**, **UniFi**, **Ping**, bei Netzen **IF**), wenn der Wert aus dem Abgleich stammt – Tooltip mit Datum. Ohne Marke ist der Wert von Hand eingetragen; änderst du einen Wert selbst, gilt er als von Hand.
- **Herkunft zuordnen …** ordnet Werte, die genau dem entsprechen, was die Quellen gerade melden, ihrer Quelle zu – danach folgen sie bei „Automatisch“ deren Änderungen.
- **Entfernen** einer Integration fragt: **Daten behalten** oder **Aufräumen** (von ihr angelegte, nicht geänderte Adressen und Netze entfernen). Beides lässt sich rückgängig machen.

### Zeitpläne

**Abgleich → Zeitpläne** (oder Rechtsklick auf ein Netz → „Regelmäßig prüfen …“):

- **Erreichbarkeit prüfen:** Ping und DNS für alle eingetragenen Adressen oder ausgewählte Netze.
- **Netze anpingen:** alle Adressen ausgewählter Netze pingen – Gefundenes wird zum Befund (Ping) oder optional gleich eingetragen.
- Intervall von 15 Minuten bis wöchentlich, jederzeit „Jetzt“ ausführen. Läuft auf dem Server weiter, auch wenn kein Browser offen ist.

## DHCP

**Seitenleiste:** Die Scopes stehen als Baum – nach **Standort** (wie das Netz im IPAM) und **Gruppe**, auf- und zuklappbar (gemerkt); ab 13 Scopes mit Suchfeld. Die Trennleiste zur Ansicht lässt sich ziehen (Doppelklick passt an) – wie in DNS, Probes und Abgleich.

Ansicht **DHCP** (oben neben „IPAM“). Der Netzplan ist führend: Scopes und Reservierungen werden hier gepflegt und auf Knopfdruck zum DHCP-Server übertragen – nie automatisch, immer mit Vorschau. Netze ohne Scope sehen aus wie bisher.

### Dashboard

Die DHCP-Ansicht öffnet mit dem **Dashboard** (links oben; darunter „Scopes“ und abgesetzt „Verwaltung“ mit den Servern und dem ISC-Import):

- **Plan und Abgleich:** Scopes, aktuelle Belegung, Scopes über der Warnschwelle, nicht übertragene Änderungen – ein Klick öffnet die passende Liste.
- **Server:** je DHCP-Server, ob Kea läuft, offene Abweichungen, letzter Vergleich und CPU, Arbeitsspeicher und Platte der Firewall mit Verlauf (alle 5 Minuten). Dafür braucht der API-Benutzer in OPNsense zusätzlich die Rechte „Diagnostics“ (System, Aktivität); fehlen sie, bleiben nur diese Werte leer.
- **Auslastung:** die vollsten Scopes (höchste Spitze der letzten 24 h) – Klick öffnet den Scope mit seinem Verlauf.
- **Leases und Geräte:** aktive Leases, unbekannte Geräte (MAC weder an einer Adresse noch an einem Gerät im Plan), zufällige MAC-Adressen, neu aufgetauchte Geräte und Reservierungen, die seit 30 Tagen nicht gesehen wurden.

### Scope anlegen

- Rechtsklick auf ein IPv4-Netz → **DHCP-Scope anlegen …** (oder in der DHCP-Ansicht „Scope anlegen …“).
- Vorgeschlagen werden Name, Gateway (aus dem Netz bzw. erste Adresse) und als Pool der größte freie zusammenhängende Block – alles anpassbar.
- Mehrere Pools, DNS-Server, Domain, Lease-Zeit, Warnschwelle und „voll ist normal“ (kleine Pools, die immer voll sind, warnen nicht).
- Geprüft wird: Gateway und Pools im Netz, Gateway nicht im Pool, Pools ohne Überschneidung; Warnung, wenn fest eingetragene Adressen im Pool liegen.
- **DHCP-Server**: Server, zu dem der Scope übertragen wird (oder „nur im Plan“).

Im Netz zeigt ein **DHCP-Kasten** Pool, Belegung („37/101 · 37 % · Spitze 24 h 52 %“) und Reservierungen; im Raster ist der Pool schraffiert, reservierte Adressen haben einen Rahmen.

### Reservierungen

Eine Reservierung ist eine Eigenschaft der Adresse (IP + MAC + Hostname), Marke **RES** (orange) in der Adressliste. Adressen im DHCP-Pool tragen die Marke **POOL** (gelb) – dieselben Farben wie im Raster (Rahmen bzw. Band).

- Beim Darüberfahren **RES +** neben der Adresse, Rechtsklick → **Als DHCP-Reservierung …**, markierte Zeilen → **Reservieren …**, im Adress-Dialog das Häkchen „DHCP-Reservierung“ oder im Abgleich bei einer Abweichung **Reservieren**.
- Ohne MAC nicht möglich. Der Dialog bietet: **diese Adresse** (die jetzige IP), **auf diese Adresse:** (fixe IP selbst eintragen, mit Prüfung auf Netz, Gateway und Belegung) und – wenn die IP im dynamischen Pool liegt – **auf freie Adresse außerhalb des Pools** (nächste freie, auch für mehrere auf einmal).
- Warnung bei lokal vergebenen (zufälligen) MACs – Handys/Laptops wechseln sie oft je WLAN.
- Status „DHCP“ bleibt für dynamische Leases.

### Auslastung

Aus den DHCP-Leases des Abgleichs (OPNsense „DHCP-Leases“, z. B. jede Minute): aktuelle Belegung je Pool, dazu der höchste Wert je Stunde – ein Jahr lang. Belegt heißt: dynamisch vergebene Leases **plus Reservierungen im Pool** – eine reservierte Adresse ist für andere Geräte gesperrt, auch wenn ihr Gerät gerade aus ist. Auslastung, Spitzen und Warnschwelle beziehen sich auf diese Summe; die Grafiken zeigen den reservierten Anteil unten in Violett. Reservierungen außerhalb des Pools belasten den Pool nicht und zählen nicht mit. Übersicht mit Kennzahlen, Suche, sortierbaren Spalten (Jetzt, Spitze 24 h / 7 Tage / gesamt, Verlauf der letzten 24 h als Säulen) und Filtern **Top 10**, **Über Schwelle**, **Nicht übertragen** und **Ausnahmen**; die Scopes stehen auch links in der Leiste. Im Scope oben links die **Konfiguration** (Name, Gruppe, Pool, Größe, Gateway, DNS, Domain, Lease-Zeit mit dem Standard der Firewall, Warnschwelle, Server – jeder Wert per Klick änderbar), rechts daneben die Auslastung (jetzt und Spitzen). Darunter über die ganze Breite die letzten 15 Tage als Balken je Stunde (Farbe nach Warnschwelle; Mausrad zoomt, Ziehen verschiebt, Umschalt+Ziehen wählt einen Bereich, Doppelklick setzt zurück) und das letzte Jahr als Balken je Tag – Klick auf einen Tag zeigt ihn oben stündlich.

**Live-Ping:** Im Scope werden die Reservierungen beim Öffnen und danach alle 30 Sekunden vom Leitstand-Server angepingt (Spalten „Erreichbar“ und „Zuletzt gesehen“ über DHCP/ARP/UniFi). Das Ergebnis wird gespeichert und steht damit auch bei den Netzen in der Spalte „Ping“. Mit dem Schalter „Live-Ping“ lässt es sich ab- und wieder einschalten (Standard: ein, je Browser gemerkt).

**Mehrere Scopes gemeinsam ändern:** In der Übersicht Scopes anhaken (Kopfzeile: alle angezeigten) und **Gemeinsam ändern …**: Lease-Zeit, Domain, DNS, Warnschwelle, Server oder Gruppe für alle markierten setzen – nur angehakte Felder ändern sich, eine Aktion, rückgängig machbar. **Gruppen** (z. B. „IoT“, „Kunden“) vergibst du im Scope, im Scope-Dialog oder gemeinsam; sie erscheinen als Filter in der Übersicht und gliedern die Scopes in der Seitenleiste. So änderst du z. B. die Lease-Zeit aller IoT-Netze: Filter „Gruppe IoT“ → alle anhaken → Gemeinsam ändern.

### DHCP-Server (Kea auf OPNsense)

- In der OPNsense-Integration (Abgleich → Einstellungen) **DHCP mit Kea verwalten** einschalten. Der API-Benutzer braucht dafür Schreibrechte auf „Services: Kea DHCP“.
- Links erscheint der Server: Vergleich Plan ↔ Kea. **Plan → Server**: anlegen/ändern auswählen und **übertragen** (danach lädt Kea neu). **Nur auf dem Server**: so lassen, in den Plan übernehmen oder auf dem Server löschen.
- Optionen (Router, DNS, Domain) kommen aus dem Plan; die automatische Übernahme der Firewall-Werte wird für übertragene Scopes abgeschaltet.
- **Interfaces werden mitgeschaltet:** Kea vergibt nur auf den Interfaces Adressen, die in *Dienste › Kea DHCP › Kea DHCPv4 › Allgemein* gewählt sind. Beim Übertragen eines neuen Scopes nimmt der Netzplan das Interface dazu, dessen Adresse im Netz des Scopes liegt (z. B. Scope 192.168.20.0/24 → Interface mit 192.168.20.1/24). Wird ein Scope gelöscht, nimmt er das Interface wieder heraus, wenn dort kein anderer Scope mehr liegt. Andere Interfaces lässt er, wie sie sind. Liegt kein Interface im Netz (z. B. ein Netz hinter einem DHCP-Relay), ordnet man es selbst zu – das steht dann in der Meldung nach dem Übertragen. Kea selbst wird nicht eingeschaltet, wenn er auf der Firewall aus ist (dort könnte noch ISC oder Dnsmasq auf denselben Interfaces laufen); auch das steht in der Meldung. Dafür braucht der API-Benutzer zusätzlich Leserechte auf „Status: Interfaces“.
- Weitere DHCP-Server (z. B. Microsoft DHCP) können später als eigene Treiber dazukommen.

### Offene Abweichungen

Der Netzplan vergleicht im Hintergrund regelmäßig (alle 5 Minuten und kurz nach jeder Änderung) mit dem DHCP-Server. Offene Abweichungen zeigt ein **Punkt mit Anzahl** oben bei „DHCP“ und links beim Server. Offen ist: was im Plan geändert, aber noch nicht übertragen ist, und was nur auf dem Server steht und noch nicht entschieden ist. Entscheiden heißt: übertragen, in den Plan übernehmen, auf dem Server löschen oder **so lassen (merken)** – danach zählt es nicht mehr; „so gelassen“ lässt sich jederzeit wieder auf „offen“ stellen. Wurde ein übertragener Scope direkt auf der Firewall geändert, zeigt er **weicht ab**. Mit „sofort übertragen“ stellt der Netzplan solche Abweichungen bei der nächsten Änderung selbst richtig (er ist führend).

### Sofort übertragen

In der OPNsense-Integration zusätzlich **DHCP-Änderungen sofort übertragen** einschalten: Jede Änderung an Scopes und Reservierungen (auch Rückgängig) geht wenige Sekunden nach dem Speichern ohne Vorschau zur Firewall. Ein im Plan gelöschter Scope wird auch auf Kea gelöscht; Scopes, die es nur auf der Firewall gibt, bleiben unberührt. Ergebnis und Fehler stehen in der Server-Ansicht.

### Gerät hat jetzt eine andere IP

Eine MAC gehört je Netz zu einer IP. Hat ein Gerät die Adresse gewechselt (z. B. nach einer neuen Reservierung), meldet der Abgleich den alten Eintrag als **Gerät hat jetzt eine andere IP**. Maßgeblich ist die Adresse, unter der das Gerät gerade gesehen wird – eine Reservierung vor ARP vor dem jüngsten Lease. **Bereinigen** gibt den alten Eintrag frei (ohne MAC/Hostname) bzw. löscht ihn, wenn ihn der Abgleich angelegt hat. Automatisch passiert das, wenn die Quelle auf „Neues übernehmen“ steht, der alte Eintrag aus dem Abgleich stammt (z. B. Status DHCP) und die neue Reservierung schon benutzt wird. Der alte Lease legt den Eintrag danach nicht wieder an.

### Von ISC DHCPv4 zu Kea

1. **DHCP → Aus OPNsense (ISC) übernehmen**: die unverschlüsselte config.xml (System › Konfiguration › Sicherungen) auswählen. Der Browser liest nur die DHCP-Teile und schickt nur diese – die Datei wird nicht gespeichert, Passwörter und Zertifikate verlassen den Browser nicht.
2. Vorschau prüfen und übernehmen: Scopes und statische Zuordnungen (als Reservierungen), fehlende Netze optional anlegen. Rückgängig möglich.
3. Beim Server Interface für Interface übertragen.
4. In OPNsense je Interface ISC aus- und Kea einschalten. Wenn alles läuft, das ISC-Plugin entfernen.

## DNS (BIND9)

Zwei eigene DNS-Server (BIND9 in je einem LXC-Container auf Proxmox), die der Netzplan vollständig verwaltet. **ns1** ist der Primary – dorthin schreibt der Netzplan. **ns2** ist der Secondary und übernimmt Zonen und Einträge automatisch von ns1 (Catalog-Zone, NOTIFY, Zonentransfer mit TSIG). Der Netzplan spricht nur mit dem **Leitstand DNS-Agenten** im Container (HTTPS, Port 9053, Token und festgenageltes Zertifikat) – Port 53 muss der Leitstand nicht erreichen.

### Einrichten

**DNS › Einrichtung** führt Schritt für Schritt durch: installieren – **Weg A** direkt aus dem Leitstand (Werte eintragen, „Befehle erzeugen“, je einen Befehl in der Proxmox-Shell einfügen; die Server tragen sich danach selbst ein) oder **Weg B** manuell (Dateien herunterladen, auf den Host kopieren, `bash ns-install.sh --role primary` bzw. `--role secondary`) → ns1 und ns2 mit Agent-URL, Token und Fingerabdruck verbinden → Nameserver festlegen (z. B. ns1.my.home 192.168.5.53, ns2.my.home 192.168.5.54) → Forwarder (z. B. Pi-hole) → Domains → Zonen anlegen → optional bestehende Zonendateien übernehmen → prüfen und übertragen. Erledigte Schritte sind abgehakt. **DNS › Anleitung** beschreibt alles ausführlich: beide Installationswege, Zugangsdaten anzeigen, Token verloren, neues Zertifikat, Schlüssel ns-xfer, Agent aktualisieren, Sicherung, Neuinstallation, Umzug und Fehlersuche.

### Domains und Namen

- **Vererbung:** Bereich → Netz (gilt auch für alle Unternetze) → Adresse; die genaueste Angabe gewinnt. Am Bereich z. B. `my.home`, am Netz 192.168.13.0/24 `k8s.my.home`, an einer Adresse eine ganz andere Domain. `-` heißt: ab hier keine DNS-Einträge.
- **Name:** Hostname + Domain, z. B. `nas` → `nas.my.home`. Großbuchstaben, Umlaute und Leerzeichen werden angepasst („Mein PC“ → `mein-pc`). Ein Hostname mit Punkt am Ende ist schon vollständig.
- **Weitere Namen** (Adresse bearbeiten oder Spalte „Weitere Namen“): werden zu CNAMEs auf den Namen der Adresse, z. B. `portainer, kestra` an docker1.
- Spalte **DNS-Name** zeigt den Zustand: ✓ steht so im DNS, ○ (brauner Ring) noch nicht übertragen – übertragen im Abgleich, ✓ gedämpft: steht im DNS, nur die TTL weicht ab, ! Fehler (siehe Prüfung), – keine Zone oder Status „Frei“ (freie Adressen bekommen keinen DNS-Eintrag), ? noch nicht verglichen. Fehlt nur ein Teil (z. B. der PTR), steht das im Hinweis. Die Legende zeigt auch der Spaltenkopf. Übertragen geht auch direkt hier: **↑** in der Zeile (erscheint beim Darüberfahren) oder **DNS übertragen** bei markierten Adressen – das schreibt A/AAAA, PTR und weitere Namen dieser Adressen. Bekommt eine Adresse keinen Eintrag mehr (Status „Frei“, Hostname gelöscht), steht aber noch einer im DNS, zeigt die Spalte **! noch im DNS** – **✕** entfernt ihn (auch über „DNS übertragen“ bei markierten). **Übertragen bei Bedarf oder automatisch** stellst du im Abgleich für alle Zonen ein; je Zone (Zone öffnen) kannst du davon abweichen: „wie Server“, „bei Bedarf“ oder „automatisch“. **+N** neben dem Namen: so viele weitere Namen zeigen auf diese Adresse – weitere Namen (CNAME), freie Einträge (CNAME auf den Namen oder A/AAAA mit der IP) und Einträge, die nur auf dem Server stehen; die Liste steht im Hinweis. Nach „Prüfen“ zeigt ein Hinweis wie `→ 192.168.5.2`, wenn der Name über den gewählten DNS-Server auf eine andere IP auflöst (z. B. durch einen Wildcard-Eintrag).
- **Namensauflösung** (Einstellungen oder DNS › Übersicht): gegen welchen DNS-Server „Erreichbarkeit prüfen“ und „Netz anpingen“ auflösen – Container-DNS, eigene ns1/ns2 oder eingetragene IPs (auch `IP:Port`).
- Aus jeder Adresse mit Hostname entsteht ein **A/AAAA**-Eintrag und – wenn es die Reverse-Zone gibt – ein **PTR**. Spalte **DNS-Name** in der Adress-Tabelle zeigt den Namen, wie er im DNS steht; Spalte **DNS-Domain** in der Netz-Tabelle (einblendbar) die Domain je Netz.

### Abfragen und Filter (wie Pi-hole)

- **Abfrage-Log:** Zeitraum wie im Dashboard (Standard: letzte 7 Tage, eigene Zeiträume, verschieben, Live). Für Auswertungen über Stunden und Tage summiert der Leitstand die Abfragen je Stunde vor – 7 Tage laden dadurch in einem Bruchteil der Zeit (beim ersten Start nach dem Update wird im Hintergrund aufsummiert). Beim automatischen Aktualisieren werden nur die Bereiche neu gezeichnet, die sich geändert haben.

- **DNS › Filter:** Blocklisten (Werbung, Tracker, Schadseiten) direkt in ns1/ns2 – du brauchst kein Pi-hole mehr. Vorgeschlagene Listen (StevenBlack, HaGeZi, OISD) oder eigene Adressen (hosts-Format, reine Domainlisten oder Adblock `||name^`). Gesperrte Namen antworten mit „gibt es nicht“ (NXDOMAIN, empfohlen) oder 0.0.0.0. Dazu **eigene Sperrliste**, **immer erlaubt** (gilt vor allen Listen) und **Clients ohne Filter** (IPs/Netze). Jeder Server lädt die Listen selbst (täglich oder wie eingestellt; braucht Internet-Zugang aus dem Container). „Warum gesperrt?“ zeigt, welche Liste einen Namen sperrt. **Pausieren** für 10, 30 oder 60 Minuten (Filter oder Abfrage-Log › Geblockt) – danach schalten ns1/ns2 den Filter von selbst wieder ein, auch wenn der Leitstand nicht läuft. Technisch: BIND Response Policy Zones (RPZ).
- **DNS › Filter › Ausnahmen:** *Immer erlaubt*, *Eigene Sperrliste* und *Clients ohne Filter* als Tabellen mit Suche, Kommentar je Eintrag, Datum und Treffern der letzten 24 Stunden; mehrere ankreuzen und entfernen, „Mehrere …“ zum Einfügen ganzer Listen. Bei Clients steht dabei, was der Netzplan über die IP weiß (Hostname, FQDN, Gerät). Clients lassen sich **auf Zeit** ungefiltert schalten (30 Minuten bis 24 Stunden), danach filtert der Leitstand sie von selbst wieder. Änderungen wirken sofort.
- **DNS › Client-Profil:** für eine IP alle gefragten Namen mit Anzahl, Typen und Zustand – *geblockt*, *wäre geblockt* (steht auf einer Liste, wurde aber durchgelassen, weil der Client gerade ungefiltert ist) oder *erlaubt* – und je Name „erlauben“ bzw. „sperren“. **Lernmodus**, z. B. wenn Alexa auf einem Sonos mit Filter nicht mehr geht: Client für 30 Minuten ohne Filter schalten, Alexa benutzen, dann unter „wäre geblockt“ genau die Namen erlauben, die das Gerät braucht, und „Wieder filtern“. Hinweis: Erlaubt wird ein Name für alle Clients – Ausnahmen nur für einzelne Clients kann BIND mit RPZ nicht abbilden.
- **Abfrage-Log › Letzte Abfragen:** Suche nach Name und Client-IP mit Enter (lädt nicht beim Tippen). Rechtsklick auf Client, Name oder Typ öffnet ein Menü: nur diesen Client/Namen/Typ zeigen, Client-Profil, immer erlauben, sperren, Client ohne Filter (Lernmodus). Dasselbe Menü haben die Ranglisten unter „Top-DNS“ und „Geblockt“.
- **DNS › Abfrage-Log** mit drei Tabs: **Top-DNS** (Kennzahlen, Verlauf, Typen als Leiste, Ranglisten der Clients, Namen und Sperren), **Geblockt** (Verlauf je gesperrtem Namen, geblockte Namen, Geräte mit den meisten Sperren) und **Letzte Abfragen** (erlaubt grün, geblockt rot; Filter nach Name, Antwort und mehreren Typen – bleiben gemerkt; gesucht wird nach einer kurzen Tipp-Pause oder mit Enter). In Top-DNS und Geblockt zeigt ein Klick auf einen Client oder Namen die ganze Seite nur für diesen (Fokus, ✕ hebt ihn auf); beim Darüberfahren: **Liste** (in „Letzte Abfragen“), **ausblenden** (Client aus der Statistik nehmen, z. B. den Leitstand selbst – je Browser gemerkt), Namen erlauben oder sperren. **Rückwärtsabfragen (PTR) ausblenden** zeigt, wonach die Geräte wirklich fragen. Erst unter Filter „Abfragen aufzeichnen“ einschalten (persönliche Daten – Aufbewahrung 1–90 Tage, Standard 7). Abfrage-Log und Filter sehen nur Administratoren mit globalen Schreibrechten, weil sie Abfragen aller Mandanten zeigen.
- **Voraussetzung:** Die Geräte benutzen ns1/ns2 als DNS-Server (z. B. per DHCP-Option „DNS-Server“), und ns1/ns2 dürfen für ihre Netze auflösen (Server › Einstellungen › „Rekursion erlaubt für“). Große Listen brauchen Arbeitsspeicher (rund 400 Byte je Eintrag, beim Neuladen kurz doppelt): bis 200.000 Namen 2 GB, darüber 3 GB je Container. Der Filter zeigt je Server den geschätzten Bedarf und je Liste, wie viele Namen **nur in dieser** Liste stehen – Listen mit sehr wenigen eigenen Namen bringen kaum etwas, kosten aber Speicher. Reicht der Speicher nicht, behält der Server die alte Liste und meldet „zu wenig Arbeitsspeicher“. Der Cache ist auf 256 MB begrenzt (Server › Einstellungen › Speicher).
- **Ausweich-IP für unbekannte Namen** (z. B. alles unter my.home, was es nicht gibt, zum Reverse-Proxy): in der Zone einen freien Eintrag `*` Typ A mit der IP anlegen.

### Zonen und freie Einträge

- **Zonen** anlegen und löschen (Vorwärts wie `my.home`, Reverse wie `1.168.192.in-addr.arpa`). Vorschläge kommen aus deinen Domains und den Netzen mit Adressen. Unterzonen (k8s.my.home in my.home) werden automatisch delegiert. ns2 übernimmt neue Zonen von selbst.
- In der Zone stehen alle Einträge mit Herkunft (Adresse, weiterer Name, freier Eintrag, Delegation, Server) und Zustand (übertragen, neu, TTL anders, wird gelöscht, nur auf dem Server, Fehler).
- **Freie Einträge** für alles ohne Adresse: MX, TXT (SPF, DKIM), SRV, CAA, Wildcards (`*`), NS-Delegationen … Name relativ zur Zone (`@` = die Zone selbst).

### Zonen und Mandanten

Jede Zone gehört einem **Mandanten** oder ist **global** (Zone › Einstellungen › Mandant; nur Administratoren mit globalen Schreibrechten legen das fest).

- **Sehen:** Zonen eines Mandanten und ihre Einträge sehen nur Benutzer mit Rechten in diesem Mandanten; globale Zonen alle, die globale Einträge lesen dürfen. Zonen, Abgleich und die DNS-Zustände in der IP-Liste folgen der Mandantenauswahl oben.
- **Pflegen und übertragen:** Wer im Mandanten schreiben darf, legt freie Einträge an, stellt TTL, Notiz und „Übertragen“ der Zone ein und überträgt deren Änderungen – im Abgleich oder mit „DNS übertragen“ direkt aus der IP-Liste. Einträge in Zonen anderer Mandanten bleiben dabei liegen und werden gemeldet.
- **Neue Reverse-Zonen** bekommen den Mandanten der Adressen, deren PTR hineinfällt – wenn alle zum selben Mandanten gehören, sonst bleiben sie global. Der Vorschlag steht im Dialog und lässt sich ändern.
- **Infrastruktur bleibt global:** Server, Einrichtung, Zonen anlegen und löschen, „verwaltet“, Zonendateien übernehmen, „nur auf dem Server“ übernehmen oder ignorieren, Abfrage-Log und Filter.
- Jede Änderung steht im Accounting-Log beim Mandanten der Zone.

### Prüfung

Zeigt Abhängigkeiten und Widersprüche, bevor etwas übertragen wird: CNAME neben anderen Einträgen, mehrere CNAMEs, CNAME auf der Zone, Ziele (CNAME/MX/SRV/NS) ohne Eintrag oder auf einen CNAME, Namen ohne Zone, Adressen ohne Reverse-Zone, doppelte Namen und PTR, mehrere SPF-Einträge, angepasste Hostnamen. **Fehler** sperren die betroffenen Einträge, Warnungen und Hinweise nicht. Wo es passt, gibt es einen Knopf „Zone anlegen“.

### Abgleich und Übertragen

- **Plan → Server:** neue, geänderte (auch TTL) und nicht mehr benötigte Einträge, mit Vorschau. Gelöscht wird nur, was der Leitstand selbst angelegt hat oder was ein Name/Typ ersetzt, den der Plan führt (z. B. ein alter CNAME, wo jetzt eine Adresse steht).
- **Nur auf dem Server:** so lassen (wird gemerkt), in den Plan übernehmen (A-Einträge werden Adressen mit Hostname, CNAMEs weitere Namen, der Rest freie Einträge) oder löschen.
- **Sofort übertragen** (Server › Verbindung): Änderungen im Netzplan gehen wenige Sekunden nach dem Speichern zu ns1 – ohne Vorschau, gelöscht wird dabei nur, was der Leitstand angelegt hat.
- Die Marke am Reiter **DNS** zeigt die offenen Abweichungen.

### Zonendateien übernehmen

Bestehende Zonendateien (BIND-Format) hochladen. Jeder Eintrag wird eingeordnet (Hostname an der Adresse, weiterer Name, freier Eintrag, nicht nötig) und geprüft – z. B. doppelte Zone im Namen (Punkt vergessen: `wlan2.my.home.my.home` → wird korrigiert), veraltete IP (Hostname steht im Plan unter einer anderen Adresse), doppelte PTR, NS ohne Adresse, sehr lange TTL, ungewöhnliche Seriennummer. Je Zeile entscheiden, dann übernehmen. Fehlende Zonen werden angelegt; übertragen wird danach im Abgleich. Rückgängig mit Strg+Z.

### Server

- **Status:** BIND läuft, Version, Zonen mit Seriennummer, Konfiguration prüfen (named-checkconf). Die Übersicht vergleicht die Seriennummern von ns1 und ns2 je Zone.
- **Einstellungen** (je Feld erklärt): Forwarder, nur über Forwarder, **bedingte Weiterleitungen** (Domain → DNS-Server, Modus „nur diese“ oder „zuerst diese“), Rekursion, wer fragen darf, DNSSEC-Prüfung, Nameserver der Zonen (werden sofort in alle Zonen übernommen), Standard-TTL, SOA-Werte.
- **Statistik:** Anfragen, beantwortet, NXDOMAIN, Fehler/abgelehnt, Verlauf über 24 h / 3 / 7 Tage, Anfragen nach Typ und je Zone. Der Leitstand liest die Zähler alle 5 Minuten.
- **Sicherung:** jetzt sichern, automatisch (täglich, 14 behalten …), herunterladen, einspielen (aus der Liste oder als Datei). Vor dem Einspielen wird der aktuelle Stand gesichert; schlägt die Prüfung fehl, geht der Server von selbst zurück.
- **DNS-Werkzeug** (*DNS › DNS-Werkzeug*): Name oder IP eingeben, Typ wählen, einen oder mehrere Server (ns1, ns2, DNS des Leitstands, Cloudflare, Quad9, Google oder eigene IP[:Port]) – optional DNSSEC anfordern, ohne Rekursion, DNSSEC-Prüfung aus (CD), TCP, und von einer Probe aus fragen. Ergebnis: Auswertung (Antwortcode erklärt, Server im Vergleich, Filter-Sperre, eigene Zone mit Soll-Stand des Leitstands, Wildcard und Suchdomain-Falle, DNSSEC/Extended DNS Errors, Adressen im Netzplan, TTL), Tabelle je Server und die Ausgabe wie dig samt passendem dig-Befehl. Eine IP wird automatisch rückwärts (PTR) gefragt.
- **Abfrage-Log › Letzte Abfragen:** die Spalte **Grund** zeigt bei geblockten Namen, welche Liste (oder die eigene Sperrliste) sie jetzt sperrt.
- **Filter › Blocklisten:** Name und **Beschreibung** jeder Liste direkt in der Tabelle änderbar; „alle aktivieren / alle deaktivieren“ bzw. das Kästchen oben schaltet alle Listen (wirksam nach „Speichern“). Die Beschreibung erscheint auch in „Grund“, bei „Warum gesperrt?“ und im DNS-Werkzeug.
- **Probes › Tests auf dieser Probe:** gruppiert nach Schicht (L3 Netzwerk, L4 Transport – Verbindungsaufbau der Dienste aus „Schichten mitmessen“, L7 Netzdienste, L7 Web und API, Geräte/SNMP) oder als eine Liste.
- **Abfrage-Log › Geblockt:** der Verlauf zeigt die 15 häufigsten gesperrten Namen farbig. Klick auf einen Namen in der Legende blendet ihn aus (mehrere möglich, „alle einblenden“); Klick auf eine Säule zeigt unten nur die Namen und Geräte dieses Abschnitts.
- **Proxy-Namen** (*DNS › Proxy-Namen*): je Dienst hinter dem Nginx Proxy Manager ein eigener Name statt Wildcard – als CNAME auf den Proxy-Namen (z. B. `npm.my.home`, A-Eintrag wird mit angelegt) oder als A-Eintrag. Mit Zugang zum Nginx Proxy Manager (E-Mail und Kennwort, verschlüsselt) liest der Leitstand dessen Proxy-Hosts und zeigt je Name: im DNS, fehlt, anders belegt (z. B. aus dem Netzplan), übrig. „Alle fehlenden anlegen“, einzelne Einträge ersetzen oder löschen; optional legt der Leitstand neue Namen alle 5 Minuten selbst an (gelöscht wird nie automatisch). Ein noch vorhandener Wildcard-Eintrag wird angezeigt und lässt sich danach löschen.
- **Verbindung:** Agent-URL, Token, Fingerabdruck, Bereiche und Domains, sofort übertragen, Server entfernen. **Agent aktualisieren** auf Knopfdruck (ab Agent 1.1; von 1.0 einmalig `bash ns-update.sh 101 102` auf dem Proxmox-Host) – der Knopf zeigt, solange das Update läuft. Unter *Einrichtung › Agent* lässt sich **automatisch aktualisieren** einschalten (Standard: an): Nach einem Leitstand-Update spielt der Leitstand den neuen Agenten selbst ein, erst ns2, dann ns1; BIND läuft dabei weiter. Ab Agent 1.6 kehrt ein Agent, dessen neue Version nicht anläuft, von selbst zur vorherigen zurück.

### Häufige Fragen

- **nslookup zeigt „Server: UnKnown“:** Windows-nslookup schlägt zuerst den Namen des DNS-Servers per PTR nach. Abhilfe: im IPAM 192.168.5.53 = ns1 und 192.168.5.54 = ns2 (Status „Belegt“) eintragen, die Reverse-Zone (z. B. 5.168.192.in-addr.arpa) anlegen und übertragen.
- **nslookup orf.at liefert eine interne IP (z. B. die des Reverse-Proxys):** Windows-nslookup hängt zuerst das DNS-Suffix an (fragt `orf.at.my.home`), und ein Wildcard-Eintrag `*` in my.home beantwortet jeden unbekannten Namen. `ping` und Programme fragen richtig. Mit `nslookup orf.at.` (Punkt am Ende) sieht man die echte Antwort. Sauberer als ein Wildcard: jedem Dienst hinter dem Proxy einen eigenen Namen geben (Adresse des Proxys › Weitere Namen).
- **DNS-Name zeigt noch „PTR ≠“ oder „nicht auflösbar“, obwohl es passt:** wird beim „Prüfen“, nach dem Übertragen und beim Wechsel der Namensauflösung neu geprüft.
- **Pi-hole sieht nur noch 192.168.5.53 als Client:** Die Geräte fragen bereits ns1, und ns1 leitet an Pi-hole weiter. Wer was fragt, zeigt jetzt DNS › Abfrage-Log. Wenn die Filter im Leitstand passen, den Forwarder (DNS › Einrichtung › Weiterleitung) auf den Upstream umstellen – danach kann Pi-hole weg.
- **Pi-hole-Log mit „Reply“-Spalte:** BIND protokolliert nur die Frage; Antwortzeit und Upstream gibt es im Abfrage-Log nicht.

## Probes (Messpunkte)

Ansicht **Monitoring › Probes** (synthetisches Monitoring). Neben jedem Testnamen erklärt das **?**, was der Test macht, was seine Werte bedeuten, wie gute und schlechte Verläufe aussehen und was ein schlechter Wert für die Benutzer bedeutet. Die Alarmliste unter *Alarme* enthält auch die Alarme des **Geräte-Monitorings**. Eine Probe ist ein kleiner LXC oder Rechner mit dem Leitstand Probe-Agent an einem Standort. Sie misst von dort aus und meldet an den Leitstand – die Verbindung baut immer die Probe auf (HTTPS, ausgehend). Messungen bleiben auf der Probe, bis der Leitstand sie bestätigt hat; Ausfälle der Leitung oder des Leitstands holt sie von selbst nach.

- **Einrichtung › Probe anlegen …:** Name, Mandant, Standort → Befehl mit Einmalcode (24 Stunden, eine Einrichtung) für den Proxmox-Host (legt einen LXC an) oder direkt für einen Debian/Ubuntu-Rechner – oder als Docker-Container (`ghcr.io/blugger77/leitstand-probe`, z. B. auf einem Opengear Operations Manager oder NAS; mit `--network host`, Schlüssel und Puffer im Volume `/data`). Danach hat die Probe einen eigenen Schlüssel; im Leitstand liegt nur seine Prüfsumme.
- **Dashboard:** Probes mit Zustand (meldet sich, CPU, Speicher, Platte, nicht übertragene Messungen), öffentliche Adresse und Anbieter, Probleme (letztes Ergebnis Fehler oder Warnung), Übersicht je Standort und je Standortgruppe.
- **Probe:** Position im Netz (interne Adressen, Gateway, DNS-Server, öffentliche Adresse, NAT, Anbieter, Ort), Zustand mit Verlauf, alle Tests mit letztem Wert und Verlauf (Marken unten = Fehlschläge). Ping zeigt zusätzlich den Verlust, HTTP die Zeit bis zum ersten Byte, Traceroute die Hops und Wegwechsel.
- **Zeitzone eines Standorts:** In der Tabelle „Standorte“ auf die Zelle in der Spalte „Zeitzone“ klicken (oder Rechtsklick → „Zeitzone …“, bzw. im Dialog „Bearbeiten“). Dort entweder eine Zeitzone aus der Liste wählen (z. B. Europe/Vienna) oder Adresse eintragen und **„Aus Adresse ermitteln“** drücken. Dabei geht nur die Adresse an den Adressdienst (Standard: OpenStreetMap Nominatim); die Zeitzone zu den Koordinaten bestimmt der Leitstand selbst. Gibt es Treffer in mehreren Zeitzonen, wählst du einen aus. Leer = Zeitzone des Leitstands. Eigener Nominatim-Server: Umgebungsvariable `GEOCODER_URL`; ganz abschalten: `GEOCODER=off`.
- **Zeitzone im ganzen Netzplan:** Der Knopf mit der Weltkugel in der Kopfleiste (zeigt das Kürzel, z. B. MEZ) stellt für alle Bereiche ein, wie Zeiten erscheinen: **Ortszeit** – bei einer Probe die ihres Standorts, sonst (DNS, DHCP, Netze, Protokoll, Zeitmaschine, Abgleich) die des Leitstands –, **Browser** oder **UTC**. Zeiten tragen ihr Kürzel, Spalten wie „Zeit (UTC)“ nennen die Zone; Achsen, Tagesgrenzen und Tageshöchstwerte (DHCP-Jahr) richten sich danach.
- **Zeitzonen:** Gespeichert wird immer in UTC. Jeder Standort kann eine Zeitzone haben (*Standorte* › Standort bearbeiten, z. B. `America/New_York`); ohne Eintrag gilt die Zeitzone des Leitstands (*Probes › Einrichtung*). In der Zeitauswahl wählst du die Anzeige: **Standort** (Ortszeit der Probe – Standard; in Ansichten mit mehreren Probes die Zeit des Browsers), **Browser** oder **UTC**. Jede Zeit trägt ihr Kürzel (MEZ, EST, UTC …), der Tooltip zeigt zusätzlich die eigene Zeit („bei dir“) bzw. die vor Ort. Heute, Gestern, Woche, Monat, Jahr, die Achsen und Tagesgrenzen richten sich nach der gewählten Zone. Tageswerte und Baseline („Montag 9 Uhr“) rechnen immer in der Zeitzone des Standorts der Probe; ändert sich diese, rechnet der Leitstand die Tage mit Stundenwerten (gut ein Jahr) neu.
- **Uhrzeit:** Die Zeitzone der Rechner selbst spielt keine Rolle – wichtig ist, dass die Uhren per NTP stimmen. Ist eine Probe nicht synchron oder weicht sie 2 s oder mehr vom Leitstand ab, steht das im Uhrzeit-Kasten der Probe und im Dashboard unter „Probleme“. Weichen alle synchronen Probes gleich ab, geht vermutlich die Uhr des Leitstands falsch – das Dashboard sagt es.
- **Spaltenbreiten:** Die Tabellen der Probes, Tests und Testpakete messen ihre Spalten einmal am Inhalt und halten die Breiten dann fest – für alle Probes und Tests gleich, sie springen nicht mehr beim Aktualisieren oder Aufklappen. Am rechten Rand eines Spaltenkopfs ziehen ändert die Breite, Doppelklick misst die Spalte neu.
- **Zeitraum der Verläufe:** Ein Knopf öffnet die Auswahl: die letzten 15 Minuten bis 1 Jahr, eine eigene Dauer (`90m`, `4h`, `3d`, `2w`), Von – bis mit Datum und Uhrzeit, oder ein bestimmter Tag bzw. eine Woche. Angeboten wird nur, wofür es Messwerte gibt – „alles seit …“ reicht bis zum ältesten Wert. ‹ und › gehen eine Fensterbreite früher oder später, die Lupe verdoppelt den Zeitraum, der Pfeil daneben geht zum vorigen Zeitraum zurück. Im Diagramm einen Bereich mit der Maus aufziehen zoomt hinein. **Live** läuft mit der aktuellen Zeit mit. Der Zeitraum gilt für alle Diagramme und bleibt gemerkt. Reicht er über einen Tageswechsel, trennt eine Linie um Mitternacht die Tage, oben steht je Tag der Wochentag mit Datum. Das Lineal-Symbol blendet die Zeitachse unter jeder Grafik ein oder aus (sonst nur oben). Das Sprechblasen-Symbol zeigt die Tooltips auf Wunsch in allen Grafiken gleichzeitig: voll in der Grafik unter der Maus, in den anderen kompakt mit den Werten. Standard ist ein Tooltip nur in der Grafik unter der Maus. Beide Schalter bleiben gemerkt. Beim Hineinzoomen zeigt die Zeitachse feine Linien je Minute, noch tiefer je 30 bzw. 15 Sekunden; die Punkte sitzen genau auf dem Zeitpunkt der Messung.
- **Diagramme bedienen:** Klick auf einen Legendeneintrag blendet die Linie aus und wieder ein (Skala und Tooltip richten sich danach), die Maus auf dem Eintrag hebt sie hervor. Der Knopf mit der Linie schaltet die Linienform um: eckig, rund (verläuft nie über Höchst- oder Tiefstwerte hinaus) oder stufenförmig (jeder Wert gilt bis zur nächsten Messung) – gemerkt. Durchgezogen sind immer Messwerte, gestrichelt Trend und Normalwert (Baseline), gepunktet die Prognose. Ein Klick ins Diagramm hält die Zeitlinie fest: Sie öffnet sich zu einem „Tor“ über genau den Abschnitt, aus dem die Werte im Tooltip stammen, die Mitte bleibt als feine Linie markiert. Das Tor ist gleich weit nach links und rechts offen (gelb) und lässt sich mit dem Knopf mit den zwei Pfeilen abschalten – dann bleibt nur die Linie mit den Punkten. **Ziehen** mit der Maus (Hand) verschiebt den Zeitraum nach links oder rechts – alle Diagramme folgen, nie über „jetzt“ hinaus. Mit gedrückter **Umschalttaste** einen Bereich aufziehen zoomt hinein. Die Auslastung eines Interfaces steht in zwei flachen Diagrammen – eingehend und ausgehend – immer bis 100 %, je Abschnitt ein Balken, ab Warnung gelb, ab Fehler rot.
- **Zusammenfassen:** Ein Punkt im Diagramm fasst so wenige Messungen zusammen wie möglich – höchstens rund 400 Punkte je Zeitraum, nie feiner als der Messabstand (ab 15 s). Bei einem Test alle 15 s sieht man in der letzten Stunde jede Messung, über 24 Stunden je 5 Minuten. Die Linie zeigt je Abschnitt wahlweise den **Durchschnitt (Ø)**, den **Höchstwert (Max)** oder den **95-%-Wert (P95)**, das blasse Band dahinter reicht vom Tief- bis zum Höchstwert – kurze Ausreißer gehen so nicht verloren. Ein Abschnitt mit einem Fehlschlag bleibt markiert. Die Kennzahlen darüber (Erfolgreich, Durchschnitt, 95 %, bester und schlechtester Wert) rechnet der Leitstand aus allen einzelnen Messungen im Zeitraum, nicht aus den Punkten. Älter als die Aufbewahrung der Einzelwerte (Standard 14 Tage) gibt es nur Stundenwerte (gut ein Jahr), danach Tageswerte (Standard 10 Jahre, unter Einrichtung einstellbar): Durchschnitt, Min und Max stimmen, einen 95-%-Wert gibt es dann nicht. Lange Zeiträume fasst der Leitstand nach dem Kalender zusammen – je Tag, je Woche (ab Montag) oder je Monat; die Achse zeigt dann Monate und Jahre, oben stehen die Monats- bzw. Jahresnamen. In der Zeitauswahl gibt es dafür „Monat“ und „Jahr“ sowie 6 Monate bis 5 Jahre.
- **Alarmiert (Test):** Ausgeschaltet misst und zeichnet der Test weiter auf (Verlauf, Alarmliste stumm), macht das Gerät aber nicht gelb oder rot – z. B. ein Ping auf einen Rauchmelder, der nur zeitweise antwortet. In der Liste mit durchgestrichener Glocke; auch per „gemeinsam bearbeiten“.
- **Tests:** Ping (Laufzeit, Verlust, Jitter), DNS (Antwortzeit eines bestimmten Servers – die Probe fragt ihn direkt, ohne eigenen Cache; „ohne Cache messen“ fragt einen zufälligen Namen, damit der Server wirklich auflösen muss), HTTP (DNS, Verbindung, TLS, erstes Byte, gesamt, Status, Zertifikat), Traceroute, **SNMP** (Durchsatz, Auslastung, Fehler je Interface von Router/Firewall/Switch – Zugangsdaten verschlüsselt, nie im Browser), **Probe zu Probe** (Laufzeit, Verlust, Jitter zwischen zwei Probes über UDP 8862, nur signierte Pakete) **Speedtest** (Download, Upload, Latenz; belastet die Leitung – selten messen) und **API** (Werte aus der JSON- oder XML-Antwort eines Geräts, z. B. Container bei Portainer, Knoten bei Proxmox; Schlüssel verschlüsselt). Zuweisen an Probes, Standorte, Standortgruppen oder alle Probes; Grenzwerte für Warnung und Fehler (Speedtest: unterschreiten).
- **Netzdienste:** **NTP** (Antwortzeit, Zeitabweichung, Stratum), **DHCP** (Angebot im Netz der Probe, meldet fremde DHCP-Server), **LDAP** (Anmeldung und Suche, auch Active Directory; LDAPS/StartTLS), **RADIUS** (Anmeldung mit Testbenutzer, PAP) und **SMTP** (Begrüßung, STARTTLS, Zertifikat, optional Anmeldung – es wird keine Mail verschickt). Kennwörter und Shared Secrets werden verschlüsselt gespeichert und nie im Browser angezeigt.
- **Testpakete:** mehrere Tests als Paket zusammenfassen (unter Tests ankreuzen › „Als Testpaket speichern“ oder im Paket „Tests hinzufügen“ – das Paket verweist auf die Tests; sie behalten ihre eigene Zuweisung und laufen zusätzlich dort, wohin das Paket zugewiesen ist; ein Test kann in mehreren Paketen stecken) und das Paket in einem Schritt Probes, Standorten oder Standortgruppen zuweisen; alle Tests des Pakets laufen dann dort. Platzhalter `{gateway}`, `{dns1}`, `{dns2}` füllt jede Probe selbst (z. B. Ping auf das eigene Gateway). „Herausnehmen“ entfernt nur den Verweis.
- **Baseline:** Tests können zusätzlich gegen den **Normalwert der jeweiligen Stunde** geprüft werden (Median, 95 %, Streuung aus vergangenen Messungen) – mitlaufend über die letzten 14 Tage (Standard) oder gegen einen festen Schnappschuss (24 Stunden, 7 Tage, eigener Zeitraum), gegen die eigene Probe oder eine Referenz-Probe, Abweichung als Vielfaches der Streuung (Standard 3 / 5) oder in Prozent. Einstellen im Test oder Grenzwert-Profil unter „Baseline“, ansehen und Schnappschuss setzen im Verlauf mit „Baseline …“. Im Verlauf als heller Bereich mit gestrichelter Linie.
- **Ausführliche Anleitung:** *Probes › Anleitung* erklärt den ganzen Bereich – Tests, Schichten, Diagramme, Grenzwerte, Baseline, Kennzahlen, Datenhaltung, Betrieb und Fehlersuche.
- **Schichten:** Bei DNS, HTTP, NTP, LDAP, RADIUS und SMTP misst die Probe zusätzlich das lokale Gateway und das Ziel per Ping (L3) und den TCP-Verbindungsaufbau (L4). Ein Streifen zeigt je Schicht, wann sie erreichbar war; darunter die Zeitanteile gestapelt (z. B. DNS, TCP, TLS, erstes Byte, Übertragung) oder als Linien je Schicht. Bei einem Fehler steht dabei, an welcher Schicht es hängt.
- **Nach OSI-Schicht:** Vorlagen und die Tests einer Probe stehen wie im OSI-Modell untereinander – oben L7 (Anwendung), darunter L4 (Port-Check TCP/UDP), unten L3 (Ping, Traceroute, Probe zu Probe). Ein Test steht in der höchsten Schicht, die er prüft. Im Verlauf eines Tests oben die Zeitanteile (gestapelt, abgestufte Farben), darunter die Schichten von L7 oben bis Gateway unten. Die Icons liefert der Leitstand jetzt selbst aus (kein CDN mehr nötig).
- **Vergleichen mit Auslastung:** Im Verlauf eines Tests die Auslastung eines SNMP-Interfaces dahinter einblenden – zeigt, ob schlechte Werte mit einer vollen Leitung zusammenfallen. Das Dashboard zeigt unter **Leitungen** je Gerät das am stärksten ausgelastete Interface.
- **Zeitraum (DNS- und DHCP-Dashboard, DNS-Server-Statistik):** wie bei den Probes – ◀/▶ eine Fensterbreite zurück/vor, Auswahl „die letzten …“, eigene Dauer (90m, 4h, 3d), fester Zeitraum (heute, gestern, diese/letzte Woche), Von–bis, herauszoomen, voriger Zeitraum und „Live“. Werte gibt es für 8 Tage. Im DNS-Dashboard erscheinen Server und Leistung sofort; Geblockt und auffällige Clients (aus dem Abfrage-Protokoll) kommen kurz danach und werden eine Minute zwischengespeichert.
- **Menüs von DNS, DHCP und Abgleich** sind gleich gegliedert wie bei den Probes (Überblick, Zonen bzw. Scopes, Werkzeuge, Server, Verwaltung; im Abgleich oben Einrichtung mit Integrationen und Zeitplänen, darunter die Abweichungen).
- **DNS im Mandanten:** Dashboard, Werkzeug, Abfrage-Log, Filter, Proxy und Einrichtung erscheinen, wenn alle DNS-Server dem Mandanten gehören (Server › Mandant bzw. Globale Einträge zuordnen) – sonst nur mit globalen Rechten.
- **Integrationen mit Geräten** (UniFi, Proxmox, Home Assistant): Beim Anlegen wird das Geräte-Monitoring gleich eingeschaltet. Ist es bei einer Quelle aus, zeigt Monitoring › Geräte einen Hinweis mit „Einschalten“.
- **Mehrere Tests gemeinsam bearbeiten:** das Messprofil ist eine Auswahl mit Namen statt einer Nummer.
- **Seitenleiste:** gegliedert in Überblick (Dashboard, Alarme), Probes, Messungen (Tests, Testpakete, Standortgruppen), Auswertung (Dashboards, Diagramme), Profile (Geräte-, Mess- und Grenzwert-Profile) und Verwaltung; die Anzahl steht rechtsbündig, auch 0.
- **Gliederung der Tests:** „nach Schicht“ (L7 … L3), **„Internet / intern“** oder „eine Liste“ – bei einer Probe und unter Tests. Die Sicht erkennt der Leitstand am Ziel: öffentliche Adressen und Namen = Internet; private Adressen, Platzhalter wie {gateway}, Namen ohne Punkt, interne Endungen (.lan, .local, .home …) und Zonen des Plans = intern; Speedtest = Internet, SNMP, DHCP und Geräte-Tests = intern. Im Test unter **Sicht** lässt sie sich fest einstellen.
- **Alarme im Status:** „Alarm 09:57–09:58 +2“ heißt: drei noch nicht quittierte Alarme in den letzten 24 Stunden. Beim Darüberfahren öffnet sich eine Liste mit allen (Stufe, Zeit, Dauer, Meldung); ein Klick auf einen Eintrag zeigt den Verlauf genau um diesen Alarm. Ein offener Alarm zeigt dort Beginn, Meldung und wer ihn übernommen hat.
- **Profile global und eigene:** Geräte-, Mess- und Grenzwert-Profile stehen in zwei Tabellen: **Global** (mitgeliefert bzw. ohne Mandant – für alle, unveränderlich) und **Eigene** des gewählten Mandanten (unter Global: die Profile aller Mandanten). Globale ankreuzen und „In … kopieren“ legt eigene Kopien an, die sich anpassen lassen. „Im Einsatz“ zählt die Tests, die das Profil verwenden (Geräteprofile: die daraus angelegten Tests). Mitgelieferte Profile werden beim Anlegen eines Mandanten bewusst nicht kopiert: sie bleiben aktuell, wenn der Leitstand neue Werte mitbringt; kopiert wird nur, was man anpassen will.
- **Spaltensuche (überall gleich wie bei IPAM › Adressen):** Bei den Tests einer Probe, unter Tests, Testpakete, Geräteprofile, Messprofile, Grenzwert-Profile, Einsatzbereiche und unter Monitoring › Geräte steht oben ein Feld „Alle Spalten durchsuchen“ und unter den Spaltenköpfen je Spalte ein Filterfeld. Regeln: Text = enthält, `=Text` genau, `!Text` enthält nicht, `-` leer, `*` nicht leer, bei Zahlen `>80` bzw. `<10`. Spalten mit festen Werten (Zustand, Art der Herkunft, an/aus, Einsatzbereich) haben eine Auswahl. Esc leert ein Feld, „Filter zurücksetzen“ alle. Bei langen Listen (ab 400 Einträgen) filtern die Textfelder erst mit **Enter** – so bleibt das Tippen flüssig. Sind auf einer Seite mehrere Tabellen (Schichten, Pakete, Messprofile API/SNMP, Einsatzbereiche), stehen die Spalten untereinander; die Filterzeile steht dann in der obersten Tabelle bzw. je Paket.
- **Tests-Liste:** Suche, Filter nach Art und Zustand (gemerkt), sortierbare Spalten, Herkunft (Vorlage/Kopie), Ein/Aus direkt in der Zeile, Kopier-Symbol. Zwei oder mehr Tests gleicher Art ankreuzen › **Vergleichen …** zeigt die Einstellungen nebeneinander und gleicht gewählte an – Ziel, Server, Benutzer und Zugangsdaten bleiben je Test.
- **Vorlagen und Kopien:** „Tests › Aus Vorlage …“ (Reiter je Kategorie, Suche) bietet Beispiel-Tests (Ping, DNS mit und ohne Cache, Filter wirkt, Webseite, Speedtest, SNMP für OPNsense/Cisco/Palo Alto, Portainer, Proxmox, Home Assistant). „Kopieren …“ im Test-Dialog klont einen eigenen Test samt gespeicherter Zugangsdaten.
- **DNS-Tests:** Die Probe fragt den Server selbst, ohne Cache und Suchdomain. „Erwartete Antwort“ ist ein Teil der Antwort oder ein Antwortcode (NXDOMAIN, REFUSED, SERVFAIL, NOERROR) – z. B. NXDOMAIN, um zu prüfen, dass der Filter eine Domain sperrt. Bei Fehlern steht dabei, was meist dahintersteckt (Firewall, „Abfragen erlaubt von“, Filter). Die Hilfe im Test-Dialog zeigt typische Einstellungen.
- **API-Tests:** Vorlage wählen oder selbst festlegen, Anmeldung (Kopfzeile, Bearer, Basic, Adresse) und Schlüssel eintragen. „Antwort von der Probe holen“ fragt das Gerät einmal über die Probe ab und zeigt die Antwort als Baum – ein Klick legt einen Wert an. Pfade: `data.cpu`, `[0]`, `[*]`, `[?status=online]`; XML mit `@attribut` und `#text`. Je Wert: Zahl, Zähler (pro Sekunde) oder Text, zusammenfassen (Summe, Durchschnitt, Anzahl …), Faktor, Einheit, geteilt durch, Grenzwerte. Die Probe zeigt die Werte als Tabelle mit Verlauf je Wert.
- **Messprofile:** fertige Abfragen für eine Geräteart – API (Portainer, Proxmox VE, OPNsense, Home Assistant) und SNMP (Cisco, Palo Alto, net-snmp/OPNsense mit CPU, Speicher, Sitzungen und Anzahl der Routen, **Synology DSM** mit System-Status, Netzteil, Lüfter, Temperatur, Status und Temperatur der Platten, Status der Speicherpools, freiem Speicher, CPU, RAM und verfügbarem DSM-Update). Für Synology in DSM unter *Systemsteuerung › Terminal & SNMP › SNMP* SNMP einschalten, am besten **SNMPv3** mit eigenem Benutzer (nur lesen); die Zugangsdaten trägt man beim Einrichten ein. Jeder Wert gehört zu einer **Health-Dimension** (Ressourcen, Schnittstellen, Funktion …); das bestimmt, wo er im Gesundheitszustand eines Geräts zählt. Mitgelieferte kopieren, eigene anlegen; Änderungen gelten für alle Tests mit dem Profil. Die Routenzahl hat ab Werk keinen Grenzwert, weil nicht jedes Gerät die Routing-Tabelle per SNMP liefert – in einer Kopie z. B. „Fehler unter 1“ setzen. Bei SNMP holt „Interfaces von der Probe holen“ die Interfaces zum Ankreuzen, „OIDs erkunden“ zeigt einen Teilbaum zum Übernehmen.
- **Geräteprofile:** Bündel aus Tests für eine Geräteart – Ping (Erreichbarkeit), SNMP mit Messprofil, API mit Messprofil (Adresse mit `{host}`, Anmeldeart). Mitgeliefert: Nur Erreichbarkeit, SNMP Basis, Firewall OPNsense, Firewall Palo Alto, Router/Switch Cisco, Linux-Server, **NAS Synology**, Proxmox-Host, Docker-Host (Portainer). Zum Anpassen kopieren; eigene gehören einem Mandanten oder sind global. Ein Geräteprofil ist eine Vorlage: Änderungen wirken auf künftig eingerichtete Geräte, bestehende Tests bleiben.
- **Dienst-Tests und Geräte-Tests:** Ein Test ohne Gerät ist ein **Dienst-Test** (Internet, DNS, Webseite …). Ein Test mit „**Gehört zu Gerät**“ ist ein **Geräte-Test** – er zählt zum Gesundheitszustand dieses CMDB-Geräts. Der Umschalter **Dienste | Geräte | Alle** über der Testliste trennt beides; unter *Geräte* steht je Gerät eine Zeile mit Zustand und Anzahl der Tests, aufklappbar. Misst ein Test eine Adresse, die einem CMDB-Gerät gehört, schlägt der Test-Dialog „Mit Gerät verknüpfen“ vor – verknüpft wird nur auf Klick. Nur Geräte desselben Mandanten; man braucht Schreibrecht für den Test. In der Alarmliste tragen Geräte-Tests das Gerät als kleines Kärtchen.
- **Agent-Update:** Standardmäßig holen sich die Probes eine neue Version selbst (*Einrichtung › Agents automatisch aktualisieren*). Ein laufendes Update zeigt die Probe mit „Update läuft …“ (auch in der Seitenleiste). Läuft eine neue Version nicht an, kehrt die Probe zur vorherigen zurück und meldet das.
- **Seitenleiste:** Lange Standortnamen werden mit „…“ gekürzt (ganzer Name beim Darüberfahren); „Kurzname“ oben zeigt nur das Standortkürzel.
- **Grenzwert-Profile:** benannte Sätze aus Warnung, Fehler, Richtung (über/unter), Verlust (Ping), Alarm-Dauer und Entwarn-Dauer – im Test auswählbar; was im Test selbst steht, gilt vorrangig. Mitgeliefert: LAN streng, Internet normal, DNS, Webseite, Leitung Auslastung, Speedtest Glasfaser.
- **Alarme:** Ein Alarm entsteht erst, wenn ein Grenzwert die *Alarm-Dauer* lang durchgehend verletzt ist, und endet erst, wenn alles die *Entwarn-Dauer* lang wieder in Ordnung ist (0 = sofort). Ampeln und Dashboard zeigen die bestätigte Stufe; laufende Verletzungen stehen mit „Alarm nach …“ darunter. **Alarme** listet aktive und vergangene Alarme mit Stufe, Beginn und Ende (Zeitzone im Spaltenkopf; Tooltip mit der Ortszeit der Probe), Dauer, Spitze (bei Verlust-Alarmen der höchste Verlust in %, sonst der höchste Messwert – immer mit Einheit) und Meldung.
  - **Filter:** Suche in Test, Probe und Meldung sowie Auswahl nach Probe, Art und Stufe.
  - **Zusammenhänge bündeln:** Alarme, die innerhalb von 3 Minuten beginnen, stehen als eine Gruppe mit vermuteter Ursache (dieselbe Probe → Probe oder lokales Netz, z. B. DNS; mehrere Probes → gemeinsame Strecke oder Ziel). Klick klappt die Gruppe auf.
  - **Klick auf einen Alarm** öffnet den Verlauf des Tests um den Alarm herum.
  - **Quittieren** heißt „gesehen“ und gilt für alle Benutzer – einzeln, je Gruppe oder „Alle angezeigten quittieren“, auf Wunsch mit Notiz (steht beim Alarm und im Protokoll). Ein laufender Alarm lässt sich als „übernommen“ quittieren. Nicht quittierte Alarme zählt die Zahl links bei „Alarme“; „nur nicht quittierte“ filtert die Liste. Ein Klick auf „✓ Name“ hebt die Quittierung wieder auf.
  - **Stummschalten:** für ein bekanntes Problem, das wiederkommt, bis es gelöst ist (z. B. Leitungstausch in 10 Tagen) oder für eine Wartung. Im Verlauf eines Tests „Stummschalten …“ oder im Quittier-Dialog „Danach stummschalten“. Wählbar: nur Warnungen oder Warnungen und Fehler; 1 h bis 30 Tage, bis Datum oder *bis wieder in Ordnung* (endet von selbst, sobald der Test wieder OK ist); nur diese Probe oder alle Probes mit dem Test; optional mit Notiz. Alarme werden weiter aufgezeichnet (🔕 in der Liste), zählen aber nicht als offen, stehen nicht als Hinweis in der Testzeile und im Dashboard gedämpft unten; die Ampel zeigt weiter den echten Zustand. Aktive Stummschaltungen stehen oben auf der Alarm-Seite – dort und per Klick auf 🔕 in der Testzeile lassen sie sich aufheben.
  - **Im Verlauf** sind Alarme dezent hinterlegt (gelb = Warnung, rot = Fehler); der Tooltip nennt Zeitraum und Meldung. In der Testzeile bleibt ein beendeter Alarm als „Alarm 00:34–00:38“ stehen, bis er quittiert ist (höchstens 7 Tage) – Klick zeigt den Zeitraum, das Häkchen daneben quittiert.
- **Prognose:** „Prognose“ im Verlauf zeichnet eine Trendlinie aus den Werten im Zeitraum, verlängert um 30 % in die Zukunft mit Schwankungsband, und sagt, wann Warnung bzw. Fehler voraussichtlich erreicht werden.
- **Kennzahlen:** je Test (bzw. je Wert bei API/SNMP) Stunden-, Tages- oder Wochenwerte als Maximum, Durchschnitt oder Minimum – mit Überschreitungen je Periode und Prognose für die nächsten Perioden. Grundlage sind die Stundenwerte (400 Tage). „Nur Stundenwerte aufbewahren“ im Test spart Platz: Einzelwerte nur 2 Stunden.
- **Gemeinsame Zeitlinie:** Mehrere Tests aufklappen („Alle aufklappen“); die Maus zeigt in allen Diagrammen dieselbe Zeit, Klick hält die Linie fest. Die Tabelle lässt sich sortieren und durchsuchen.
- **Diagramme:** eigene Diagramme mit mehreren Messreihen – auch von verschiedenen Probes und Geräten. Zwei Einheiten bekommen je eine Achse (z. B. Durchsatz links, Ping rechts). „**Summe bilden …**“ addiert angekreuzte Reihen gleicher Einheit, z. B. die WAN-Interfaces zweier Firewalls zu „Internet gesamt“; „nur die Summe zeigen“ blendet die Einzelreihen aus.
- **Dashboards:** einmal anlegen, ansehen für einen Standort, eine Standortgruppe oder global. Kacheln: Test auf allen Probes im Bereich (je Probe, Summe, Durchschnitt), festes Diagramm, Kennzahl, Zustand der Tests.
- **Smoke-Ping:** viele Pings je Messung (Standard 20 alle 5 Minuten); das Diagramm zeigt die Streuung als „Rauch“ und den Median, gefärbt nach Verlust.
- **Vergleichen mit:** im Verlauf eines Tests Auslastung oder **Durchsatz** (ein/aus, rechte Achse) eines SNMP-Interfaces einblenden.
- **Standortgruppen:** fassen Standorte zusammen – Sicht im Dashboard, Tests für die ganze Gruppe.
- **Von außen:** nur `/api/probe-agent/` und `/probe-install/` freigeben (z. B. eigener Proxy-Host im Nginx Proxy Manager); alles andere bleibt intern. Die Anleitung in der Ansicht zeigt die Einstellungen.
- **Rechte:** Probes, Tests und Gruppen gehören einem Mandanten oder sind global. Lesen: wer den Mandanten sieht; Tests pflegen: Schreibrecht; Probes einrichten, sperren, löschen und Einstellungen: Verwaltung (Admin) des Mandanten bzw. global.

## Monitoring › Geräte

**Filter:** oben Zustand (alle, Probleme, kritisch, Warnung, unbekannt, OK) und **Merkmale** – je Klick *egal → nur → ohne*: überwacht, in der CMDB, stumm, ruht zwischendurch, ignoriert, nicht mehr gemeldet, Update verfügbar (z. B. „ohne stumm“). Stummgeschaltete zählen in *Kritisch/Warnung* nicht mit – sie haben ihre eigene Box **Stumm**.

**Eigene Grenzwerte je Gerät:** Am Gerät **Grenzwerte …** lockert oder verschärft die Zahlen-Regeln der Home-Assistant-Zuordnung nur für dieses Gerät (z. B. schwächeres WLAN-Signal im Keller). Ein leeres Feld schaltet die Stufe für das Gerät ab.

**Namen:** Benennst du ein Gerät in der Quelle um (z. B. in UniFi), zieht das verknüpfte CMDB-Gerät mit – aber nur, wenn es bisher genau den alten Namen der Quelle trug; von Hand vergebene Namen bleiben.

**Verläufe:** Beim Aufklappen eines Geräts bleiben die Verläufe der Geräte-Tests zu, bis du einen anklickst. Live bis 1 Stunde wandert die Grafik fein mit der Zeit; beim Aktualisieren bleibt sie stehen, statt kurz zu verschwinden. Ausfall-Flächen liegen mittig auf den betroffenen Messpunkten.

**Nicht mehr gemeldet:** Löschst du ein Gerät in der Quelle (z. B. in Home Assistant), zeigt das Monitoring es als „nicht mehr gemeldet“ – der Filter **nicht mehr gemeldet (Anzahl)** zeigt nur diese. Nach 30 Tagen verschwinden sie von selbst, **Jetzt entfernen** (einzeln oder für alle markierten) sofort. Ignorieren ist dafür nicht nötig.

**Ruht zwischendurch:** Für Geräte, die sich nur zeitweise melden (Rauchmelder, Sensoren mit Akku): offline ist bis zu einer gewählten Zeit (6 h – 7 Tage) normal – das Gerät ist OK („ruht“), alarmiert nicht, und erst ohne Lebenszeichen darüber hinaus wird es kritisch. Akku und andere Werte werden weiter geprüft. Anders als **Stummschalten** (für Wartung, zeitlich begrenzt) und **Ignorieren** (dauerhaft gar nicht überwachen).

**Mehrfachauswahl:** Markierte Geräte lassen sich gemeinsam in die CMDB übernehmen, stummschalten, als „ruht zwischendurch“ markieren, ignorieren bzw. wieder überwachen und – wenn nicht mehr gemeldet – entfernen.

**Aktionen am Gerät** (Erklärung auch beim Darüberfahren): **In die CMDB übernehmen** legt einen neuen CMDB-Eintrag aus den Daten der Quelle an und verknüpft ihn. **Mit CMDB verknüpfen** hängt das Gerät an einen schon vorhandenen Eintrag (kein neuer). **Stummschalten** für eine Zeit: Alarme werden aufgezeichnet, zählen aber nicht als offen. **Ignorieren** dauerhaft: ausgegraut, keine Alarme, keine Verknüpfung – „Wieder überwachen“ hebt es auf.

Die **eine Liste für den Gesundheitszustand (Health)** aller Geräte. Sie zeigt jedes **Infrastruktur-Gerät der CMDB** – auch ohne Quelle (dann „nicht überwacht“ mit **Überwachung einrichten …**) – und alles, was die Quellen melden, auch wenn es (noch) nicht in der CMDB steht („nicht in der CMDB“).

**Woher die Daten kommen** – nie vom Leitstand-Server selbst, sondern von dort, wo das Gerät erreichbar ist:

- **Quellen (zentral):** die Integrationen **UniFi Network** (Switches, Access Points, Gateways mit Ports, PoE, LLDP), **Proxmox VE** (Hosts mit Speicher, ZFS, Platten und Backups; VMs, LXC) und **Home Assistant** (z. B. Shellys, Saugroboter – alles, was HA kennt). Der Leitstand fragt nur den Controller, Cluster bzw. HA ab, nicht jedes Gerät.
- **Geräte-Tests (am Standort):** Tests der **Probes**, die zu einem CMDB-Gerät gehören – Ping, SNMP (CPU, RAM, Interfaces, Routing-Tabelle), API. Damit kommen Firewall, Server, NAS und alles ohne Controller ins Monitoring, auch an anderen Standorten, die nur von dort erreichbar sind.

**Health-Modell.** Der Zustand eines Geräts setzt sich aus **Dimensionen** zusammen; jede hat einen Zustand und eine Begründung:

| Dimension | Woher | Beispiel |
|---|---|---|
| **Erreichbarkeit** | Quelle (online/offline), Ping, keine Antwort per SNMP/API | „offline (UniFi)“, „Ping: Verlust 100 %“ |
| **Ressourcen** | Quelle (CPU, RAM, Temperatur, Speicher), SNMP-/API-Werte | „CPU 97 %“ |
| **Schnittstellen** | dokumentierte Ports ohne Link (Rack-Doku), SNMP-Interfaces | „Port 3 ohne Link (dokumentiert)“ |
| **Funktion** | API-Werte, Dienste, Anzahl der Routen | „Routen 0“ |
| **Pflege** | Firmware-Update verfügbar | nur Hinweis, nie kritisch |

Zustände: **OK**, **Warnung**, **Kritisch**, **Unbekannt** (Daten veraltet, Probe offline, noch kein Ergebnis), **nicht überwacht** (keine Quelle, kein Test), **Wartung/Lager** (Lager oder ausgemustert – keine Alarme). Der **Gesamtzustand** ist der schlechteste der Dimensionen, mit der Begründung dieser Dimension. Je Dimension gilt: eine echte Aussage (OK/Warnung/Kritisch) schlägt „unbekannt“ – ist die Probe offline, UniFi meldet das Gerät aber online, bleibt die Erreichbarkeit OK. Grenzen der Quellen: CPU 80/95 %, RAM 85/95 %, Temperatur 75/85 °C, Speicher 85/95 %; bei Geräte-Tests die Grenzwerte des Tests bzw. Messprofils.

**Proxmox-Hosts** liefern zusätzlich: Belegung je Speicher (ab 85 % Warnung, ab 95 % kritisch), **ZFS-Pools** (DEGRADED = Warnung, FAULTED/UNAVAIL = kritisch), **Platten** (SMART fehlgeschlagen = kritisch, SSD mit 10 % Lebensdauer oder weniger = Warnung) und das **letzte Backup** (fehlgeschlagen = Warnung bei *Funktion*). In den Details stehen Speicher, Pools und Platten nebeneinander. Mit der Rolle PVEAuditor kommt all das; **verfügbare Paket-Updates** zeigt Proxmox erst mit mehr Rechten – ohne sie fehlt der Hinweis einfach, ohne Fehler.

**Home Assistant als Quelle.** HA kennt viele Geräte, auch Dienste, Wetter oder die Sonne. Überwacht werden nur HA-Geräte, die zu einer **Zuordnung je Geräteart** passen (*Quellen …* › Home Assistant › Zuordnungen je Geräteart):

- Eine Zuordnung hat ein **Muster** auf Hersteller, Modell, Integration, Name oder Bereich (regulärer Ausdruck) und **Regeln**: welche Entitäten (Domäne, Geräteklasse, Muster auf die Entitäts-ID, Einheit) in welche Dimension zählen – als Zahl mit Grenzen, als Zustand (z. B. Warnung bei `on`) oder als Update-Entität.
- **Mitgeliefert:** *Shelly* (Hersteller `^shelly`: Gerätetemperatur ab 75/90 °C, WLAN-Signal ab −78/−88 dBm, Störungsmelder wie Überhitzung, Firmware-Update), *Dreame-Saugroboter* (Hersteller `dreame`: Fehler, Zustand „error“, Akku bis 15/5 %, Verschleißteile wie Bürsten, Filter, Mopp unter 10 % als Pflege-Hinweis, Firmware) und *Allgemein* (Störungsmelder, Akku, Update – ohne Muster aus, bis man eins setzt). Shelly und Dreame sind eingeschaltet. Mitgelieferte lassen sich ein- und ausschalten, ihr Muster anpassen und **kopieren**; eigene Zuordnungen gehen vor.
- **Erreichbarkeit** kommt immer aus HA: sind alle Entitäten eines Geräts „nicht verfügbar“, ist es offline (kritisch). Fällt HA selbst aus, sind seine Geräte „Unbekannt“.
- **Mit Ping kombinieren:** Zusätzlich ein Ping-Test der Probe (Geräteprofil „Nur Erreichbarkeit“) misst das Gerät unabhängig von HA. Fällt HA aus, bleibt die Erreichbarkeit dann OK; meldet HA das Gerät nicht verfügbar, obwohl es auf Ping antwortet, liegt das Problem bei HA, nicht im Netz.
- **Zugang:** eigener HA-Benutzer (ohne Administrator-Rechte) mit langlebigem Zugangs-Token unter *Abgleich › Integrationen*. Gelesen werden nur Geräte, Entitäten und Zustände über die WebSocket-API – der Leitstand schaltet nichts. Die IP kommt aus der Konfigurations-Adresse des Geräts in HA (bei Shellys vorhanden), die MAC aus den Verbindungen; darüber findet das Gerät seinen CMDB-Eintrag. Standort-Regeln können auch den **Bereich (HA)** auswerten.

**Abhängigkeiten:** Ist der Uplink (Switch bzw. Proxmox-Host) offline, gilt ein Gerät dahinter als **unbekannt**, nicht als kritisch – es gibt nur den Alarm des Uplinks. Ist die messende **Probe** offline oder gelöscht, ist der Zustand „Unbekannt – kein Messpunkt“.

**Zeitstempel und Frische:**

- **Stand** (Spalte) bzw. **Stand der Abfrage** (Details): wann die Quelle zuletzt erfolgreich abgefragt wurde.
- **Beim Controller gemeldet** (UniFi): wann sich das Gerät zuletzt beim Controller gemeldet hat.
- **Zuletzt in der Abfrage**: wann das Gerät zuletzt in einer Antwort der Quelle stand.
- Sind die Daten älter als das Dreifache des Abfrage-Intervalls (mindestens 10 Minuten), ist der Zustand „**Unbekannt – Daten veraltet**“ statt des alten Werts.

**Einrichten**

1. **Quelle (für Geräte mit Controller)** – unter *Abgleich › Integrationen* UniFi bzw. Proxmox anlegen (Adresse, Konto bzw. API-Token **nur mit Leserechten**, Bereich; die Zugangsdaten liegen verschlüsselt dort und verlassen nie den Server). Dann hier unter **Quellen …** einschalten: Intervall (1–60 Minuten), **Standard-Standort**, Standort-Regeln und welche Alarme entstehen. „Jetzt abfragen“ holt sofort.
2. **Geräte-Tests (für Geräte ohne Controller)** – das Gerät in der CMDB anlegen (mit Standort und Adresse) und **Überwachung einrichten …** wählen (in der CMDB im Gerät, oder hier in der Zeile eines nicht überwachten Geräts): **Geräteprofil** wählen (z. B. Firewall OPNsense), Adresse prüfen, Messpunkt – Standard sind die **Probes am Standort des Geräts** – und die Zugangsdaten (SNMP-Community bzw. v3, API-Schlüssel). Die Zugangsdaten werden verschlüsselt gespeichert und gehen nur an die Probe, nie zurück an den Browser. Schon vorhandene gleichartige Tests werden nicht doppelt angelegt. Bestehende Tests (z. B. ein vorhandener SNMP-Test der Firewall) muss man nicht neu anlegen: **Vorhandenen Test verknüpfen …** bzw. im Test „Gehört zu Gerät“. **Viele Geräte auf einmal** (z. B. alle Shellys mit Ping): hier in der Liste (oder in der CMDB) die Geräte ankreuzen und in der Leiste **Überwachung einrichten …** wählen. Noch nicht übernommene Geräte kommen dabei zuerst in die CMDB (Name, MAC, Hersteller, Modell, Standort aus den Standort-Regeln). Der Dialog zeigt je Gerät die **Adresse für die Tests** – vorbelegt aus der CMDB, sonst aus einer IPAM-Adresse, deren Hostname zum Gerätenamen passt (z. B. NAS920 ↔ nas920.heim.lan), sonst aus der IP, die die Quelle meldet (bei Shellys aus Home Assistant). Neben jedem Feld steht, woher die Adresse kommt; man kann sie ändern oder eine fehlende eintragen. Dasselbe gilt im Einzeldialog. Das Geräteprofil wird nach Name, Hersteller und Modell vorgeschlagen (z. B. Synology → NAS Synology). **Adresse dem Gerät in der CMDB zuordnen** (Option im Dialog, an): die gemessene IP kommt ans Gerät, damit CMDB und Monitoring IP und MAC zeigen; fehlt sie im IPAM, wird sie im kleinsten passenden Netz angelegt. Zum Schutz bleibt eine Adresse unangetastet, die im IPAM einen anderen Namen oder eine fremde MAC trägt (z. B. ein Handy, dessen IP man versehentlich eingetragen hat) – das lässt sich im Abschnitt *Überwachung* des Geräts mit **IP dem Gerät zuordnen** ausdrücklich bestätigen. Hat ein Gerät noch keine Adresse, zeigt das Monitoring die IP aus den Geräte-Tests mit dem Zusatz „(Test)“. Die Probe kommt vom Standort des Geräts (oder eine gewählte); Geräte ohne Adresse oder ohne Probe werden übersprungen und genannt, schon vorhandene Tests zählen als übersprungen. Das Ganze ist ein Rückgängig-Schritt. **In die CMDB übernehmen (n)** in derselben Leiste übernimmt nur, ohne Tests.
3. **Mit der CMDB verknüpfen** – gemeldete Geräte suchen ihr CMDB-Gerät selbst: feste Verknüpfung → MAC → IP → Name, immer im Bereich der Integration. Fehlt es, legt **In die CMDB übernehmen …** es an (Name, MAC, Hersteller, Modell, Seriennummer, Standort). **Mit CMDB verknüpfen …** setzt es fest, **Ignorieren …** blendet es aus (keine Alarme). Monitoring funktioniert auch ohne Verknüpfung; sie bringt Rack-Port-Status, Standort vom Rack, Port-Alarme und VM-Alarme dazu.
4. **Ins Rack bringen** – im Rack-Einbau das Gerät wählen. Ab dann zeigt das Rack den echten Link je Port, und der Einbau ist bei Warnung gelb, bei Kritisch rot, bei Unbekannt gestrichelt umrandet (OK bleibt ohne Rahmen).

**Regeln: was passiert, wenn …**

| Ereignis | Ergebnis |
|---|---|
| Gerät gelöscht | Die Geräte-Tests laufen als **Dienst-Tests** weiter (ohne Gerät). Der Lösch-Dialog nennt die Zahl; Rückgängig stellt die Verknüpfung wieder her. |
| Gerät ins Lager / ausgemustert | Tests messen weiter, aber **ohne Alarme**; Zustand „Wartung/Lager“. Beim Ausmustern: Tests behalten, pausieren oder löschen. |
| Verknüpfung gelöst | Der Test läuft als Dienst-Test weiter. |
| Test gelöscht | Das Gerät bleibt; ohne Test und ohne Quelle ist es „nicht überwacht“. |
| Probe offline oder gelöscht | „Unbekannt – kein Messpunkt“. |
| Gerät steht jetzt an einem anderen Standort | Hinweis „Gerät steht an einem anderen Standort als die messende Probe – Messung umziehen?“. Verschoben wird nichts automatisch. |
| Gerät in einen Bereich eines anderen Mandanten verschoben | Die Verknüpfung wird gelöst, der Test läuft weiter, Eintrag im Protokoll. |

**Die Liste** ist nach **Standort** gruppiert (abschaltbar; der Standortfilter bietet auch **ohne Standort** – Geräte, die weder aus CMDB, Rack, Regel noch Quelle einen Standort bekommen) – die Grundlage für spätere Standort-Ansichten; der Kopf jedes Standorts zählt die Geräte je Zustand. Ein farbiger Streifen links zeigt den Zustand jeder Zeile. Bei Geräten ohne Quelle füllen sich CPU, RAM, Temperatur und Firmware aus den SNMP/API-Werten der Geräte-Tests (z. B. Synology), „Stand“ ist dann die letzte Messung. Je Gerät: Name mit Art und Modell, Zustand mit Begründung und Hinweisen („Probe“ = es gibt Geräte-Tests, Port, stumm), IP, Firmware (Pfeil = Update verfügbar), Laufzeit, CPU und RAM als Balken (ab Warnung gelb, ab Fehler rot), Temperatur, Ports als kleine Leiste (jedes Kästchen ein Port, hell = verbunden) mit PoE bzw. Clients bei Access Points, CMDB-Eintrag („+ CMDB“ übernimmt ihn) und Stand. Ein Klick auf einen Spaltenkopf sortiert (nochmal = umgekehrt, gemerkt). Auf schmaleren Bildschirmen blendet die Tabelle Firmware und Standort, dann IP, Laufzeit und Temperatur aus, damit nichts scrollt. Oben die Kacheln Geräte, **Kritisch**, **Warnung**, **Unbekannt**, **Nicht überwacht**, Updates und Nicht in der CMDB – ein Klick filtert. Ein Klick auf eine Zeile klappt die Details auf: die **Kacheln je Dimension**, Quelle, Zeitstempel, Hersteller/Modell, Seriennummer, MAC, „hängt an“ (Uplink bzw. Proxmox-Host), Standort mit Herkunft, Rack, die **Geräte-Tests** als Tabelle wie unter *Probes › Tests* (Zustand, Art, Ziel, Wert, Probe, Stand) – ein Klick auf einen Test klappt **dieselbe Ansicht wie unter Probes** auf: Verlauf bzw. Kennzahlen mit Zeitraum, Baseline, Vergleich und Stummschalten, bei SNMP die Werte- und Interface-Tabelle mit Durchsatz-Grafik; misst mehrere Probes, steht die Ansicht je Probe untereinander. Im CMDB-Dialog stehen die Tests kompakt mit ihren **letzten Messwerten** (je Probe: Ping mit Antwortzeit, Verlust, Jitter, min/max und Paketen; SNMP/API mit Systemname und allen Werten des Messprofils – gelb bzw. rot ab Warn- bzw. Fehlergrenze, Grenzen und Dimension im Tooltip; bei SNMP aufklappbar die **Interfaces** mit Link, Geschwindigkeit, Durchsatz, Auslastung und Fehlern) und die **Port-Tabelle** – Link, Geschwindigkeit, PoE, Fehler, was laut Rack-Doku dort hängt und der LLDP-Nachbar. Rot markiert: dokumentiert, aber kein Link; „nicht dokumentiert“: Link, aber in der Rack-Doku leer.

**Standort eines Geräts:** in der CMDB eingetragen → Standort des Racks, in dem es steckt → **Standort-Regeln** der Quelle → **Geräte-Muster am Standort** → Standard der Quelle. In den Details steht, woher er kommt.

- **Standort-Regeln** (*Quellen …* › Standort-Regeln): Feld (Name, Modell, IP, Tags aus Proxmox, Art), Muster (regulärer Ausdruck) und Ziel. **Kürzel aus Treffer** nimmt die erste Klammer bzw. den ganzen Treffer und sucht den Standort mit diesem Kürzel oder Namen – z. B. Name `GAS-SW-01` mit `^([A-Z]+)-` → Kürzel `GAS`. **Fester Standort** ordnet alles, was passt, einem Standort zu (z. B. `^AP` → Bad Hofgastein). Die erste passende Regel gewinnt; unter jeder Regel steht, auf welche gemeldeten Geräte sie passt.
- **Geräte-Muster am Standort** (*Standorte* › Bearbeiten): ein regulärer Ausdruck auf den Gerätenamen direkt beim Standort – praktisch, wenn die Namen den Ort schon enthalten (z. B. `(hofgastein|ATGASHO)`).
- Angeboten und angenommen werden nur Standorte des passenden Mandanten (eigene und globale, bei autarken Mandanten nur eigene).

**Alarme** – sie stehen in der **gemeinsamen Alarmliste** unter *Probes › Alarme*, mit Quittieren, Bündeln und Filtern wie bei den Probes:

- Aus den **Quellen** (je Quelle abschaltbar): **Gerät offline** bzw. VM/LXC **gestoppt** (VMs und LXC nur, wenn sie in der CMDB sind oder in der Quelle eingeschaltet); **Port ohne Link** – nur für Ports, die in der Rack-Doku als belegt oder beschriftet stehen; **Quelle nicht erreichbar** – nach drei Fehlversuchen in Folge, solange bleibt der letzte Zustand stehen, ohne Offline-Alarme.
- Aus den **Geräte-Tests**: wie jeder Test der Probes (Grenzwerte, Alarm- und Entwarn-Dauer); in der Liste mit dem Gerät als Kärtchen. Ist das Gerät im Lager oder ausgemustert, werden sie stumm aufgezeichnet.
- **Stummschalten** je Gerät (Stunden, Tage oder bis zum Aufheben, mit Notiz): Alarme werden aufgezeichnet, zählen aber nicht als offen.

**Was wohin gehört:** Quellen, Zuordnungen, übernommene Geräte, Geräteprofile, Verknüpfungen von Tests und Stummschaltungen sind Konfiguration – Rückgängig, Zeitmaschine und Protokoll gelten. Zustand, Messwerte und Alarme schreibt das System laufend selbst. Rechte: Quellen sieht, wer den Bereich der Integration lesen darf, und ändert, wer dort schreiben darf. Geräte-Tests verknüpfen darf, wer den Test pflegen darf; Test und Gerät müssen zum selben Mandanten gehören.

## Diagramme

Netzwerk-Diagramme entstehen aus **Bausteinen** und lassen sich frei **bearbeiten**. Der Baustein liefert einen fertigen, standardgerechten Aufbau; Namen und Adressen sind **Platzhalter**, die der Netzplan füllt oder du ergänzt. Was du verschiebst oder hinzufügst, bleibt beim Umschalten der Varianten erhalten.

- **Aus den Geräten zeichnen:** Beim Anlegen „Aus den Geräten (OPNsense, UniFi)“ wählen. Der Leitstand liest über die Integrationen im Abgleich die Firewall (Name, Version, eigene MACs), die Gateways/WAN, die Interface-Netze und aus UniFi alle Geräte mit Uplink (an welchem Gerät und Port, Geschwindigkeit, Funk) und zeichnet daraus den Plan nach dem Blueprint: Internet und Provider oben (Verantwortung Provider), die Firewall in der Mitte, darunter der Baum der Switches bis zu den Access Points (Verantwortung Standort), rechts die Netz-Übersicht. **Aus den Geräten aktualisieren** liest neu: Namen, Modelle, Adressen und neue Geräte kommen dazu, verschwundene werden als „nicht mehr gefunden“ markiert – deine Anordnung und von Hand geänderte Texte bleiben. **Neu aus den Geräten aufbauen …** zeichnet beide Ansichten komplett frisch und verwirft eigene Elemente und Verschiebungen (nach Rückfrage, rückgängig mit Strg+Z).
- **Zwei Ansichten:** **Geräte (L1/L2)** zeigt die Verkabelung (Firewall, Switches, Access Points mit Ports). **Logisch (L3)** zeigt, was die Firewall routet: jedes Netz als Segment mit VLAN, Adressbereich und Gateway, farblich nach Art (DMZ, IoT/OT, Gäste, VPN …), dazu Router im eigenen Netz (z. B. ein Docker-Host als Gateway) unter ihrem Segment. Jede Ansicht hat eigene Elemente; was du in einer Ansicht hinzufügst, gehört zu dieser Ansicht.
- **Provider erkennen:** Als Provider gilt nur ein Gateway, das nicht in einem eigenen internen Netz liegt. Gateways im LAN werden als Router im Netz gezeichnet; das WAN-Netz erscheint als Transit am Provider, nicht in der Netz-Übersicht. VLAN-IDs kommen aus der VLAN-Liste der OPNsense, sonst aus UniFi oder dem Interface-Namen (z. B. „lan_vlan5_dmz“).
- **Blatt:** A4, A3, A2 oder frei, Ausrichtung automatisch, quer oder hoch. Die Zeichenfläche bekommt das Seitenverhältnis des Blatts, der Druck passt genau darauf. Darunter steht, wie groß die kleinste Schrift auf A4, A3 und A2 wird – unter 6 pt ein größeres Blatt wählen.
- **Hintergrundvideo:** Oben rechts schaltet **Video** das Hintergrundvideo aus (dann ganz schwarz, das Video pausiert). Eingeschaltet gelten Deckkraft, Abdunklung und Unschärfe aus den Einstellungen.
- **Zoom:** Mausrad zoomt an der Mausposition, Umschalt+Rad scrollt, mittlere Maustaste oder Leertaste + Ziehen verschiebt, Tasten + und − zoomen, 0 passt ein, 1 zeigt 100 %. Gilt auch für Racks.
- **Rechtsklick:** auf ein Element: bearbeiten, verbinden, kopieren, duplizieren, ausrichten, löschen. Auf eine freie Stelle (auch in Rahmen): Gerät, Text oder Infokasten genau dort einfügen, Einfügen aus der Zwischenablage.
- **Mehrfachverbindungen:** Mehrere Kabel zwischen denselben Geräten laufen parallel innerhalb der Symbolbreite, mit versetzten Knicken und untereinander stehenden Beschriftungen (z. B. „LAG 1“, „LAG 2“).
- **Live:** zeigt an jedem Gerät einen Punkt mit dem Zustand der Probe-Tests, deren Ziel seine IP oder sein Hostname ist (grün, gelb, rot; Tooltip nennt die Tests). Aktualisiert sich jede Minute; stumm geschaltete Alarme zählen nicht.
- **Anlegen:** Diagramme → „+“ → Name und Standort. Erster Baustein ist der **Standort-Kern** mit den Varianten Provider *einer/zwei*, Firewall *einzeln/HA-Paar*, Core *einzeln/Stack*, Out-of-Band *an/aus*; Ansicht *Logisch (L3)* oder *Geräte (L1/L2)*.
- **Bearbeiten:** Element anklicken (Umschalt+Klick für mehrere, Strg+A alles) und ziehen – alles rastet auf dem Raster ein. Pfeiltasten verschieben (Umschalt = 5 Einheiten, Alt = halbe), Entf löscht (Elemente des Bausteins werden ausgeblendet und lassen sich oben wieder zeigen), Strg+D dupliziert, Strg+Z/Strg+Y für Rückgängig/Wiederholen, Strg+Mausrad zoomt.
- **Mitdenken beim Verschieben:** Das gespiegelte Gegenstück (z. B. Firewall 2 zu Firewall 1) geht spiegelgleich mit – mit Alt nur das eine Gerät. Rahmen und Bereiche wachsen mit, wenn ein Gerät darin über den Rand geht; ein verschobener Rahmen nimmt seinen Inhalt mit. Verbindungen folgen, das Internet-Feld spannt sich über die Provider.
- **Hinzufügen:** *Gerät* (über 20 Symbole: Netz, Server, Endgeräte, Provider), *Text*, *Rahmen* (Bereich oder farbige Zone) und *Infokasten* (Titel und Zeilen, z. B. DHCP-Angaben). *Verbinden*: erstes, dann zweites Gerät anklicken; Linienart (primär, Backup, geplant, HA, Stack, Management, Internet) und Beschriftung rechts.
- **Rahmenauswahl:** auf freier Fläche einen Bereich aufziehen (Umschalt fügt hinzu). **Hilfslinien:** beim Ziehen rastet ein Gerät auf die Mitte oder Höhe anderer Geräte und auf die Mittelachse ein, die Linie wird angezeigt (Alt schaltet das aus). **Kopieren/Ausschneiden/Einfügen** mit Strg+C/X/V, auch in ein anderes Diagramm. **Knick verschieben:** bei einer gewählten Verbindung mit Knick den runden Griff ziehen.
- **Mehrere ausgewählt:** mittig ausrichten, auf gleiche Höhe bringen, waagrecht/senkrecht gleichmäßig verteilen, an der Mittelachse spiegeln.
- **Werte:** *von Hand* vor *aus dem Netzplan* vor *aus dem Namensmuster*. Standort-Name und -Kürzel vom Standort, Hostnamen aus dem Namensmuster (`{code}`, `{role}` FW/CS/OOB, `{nr}`), Management-IPs aus der Adresse mit diesem Hostnamen. In eigenen Texten sind Platzhalter wie `{site.code}` erlaubt – unbekannte erscheinen rechts unter „Eigene Platzhalter“. Leere Pflicht-Platzhalter stehen im Plan als ‹name› in Bernstein und in der Liste rechts.
- **Farbgebung und Ausgabe:** *Dunkel* oder *Hell*; SVG und PNG (vierfache Auflösung) folgen der Wahl, **Drucken** ist immer hell (A4 quer). Raster und Auswahl erscheinen nicht in der Ausgabe.
- Gespeichert wird beim Bearbeiten automatisch. Löschen eines Diagramms fragt nach und lässt sich nicht rückgängig machen.

## Racks

- **Ansicht:** Name und Angaben des Racks stehen in der Leiste rechts – über dem Rack nur klein *Vorderseite/Rückseite*. „Ganzes Blatt einpassen“ zeigt das Rack so groß wie möglich (Druck und Export behalten den Titel).
- **Ports:** **blau** = belegt, aber ohne Verbinder (kein Kabel zu einer Gegenstelle im Rack), **grün** = verbunden, aktive Links flackern wie die Aktivitäts-LED eines Switches. Rot = dokumentiert, aber kein Link; ocker = Link, aber nicht dokumentiert.
- **Portbelegung:** Klick auf ein Patchfeld oder einen Switch (nicht auf einen Port) öffnet eine Karte mit allen Ports – Zustand, Ziel, Geschwindigkeit und PoE; Klick auf einen Port öffnet ihn zum Bearbeiten.
- **Überwachte Geräte** haben eine Betriebs-LED: grün atmend, bei Warnung ocker, bei Fehler rot und schneller.

Unter **Racks** dokumentierst du Schränke und was darin steckt – maßstabsgetreu, vorne und hinten.

- **Rack anlegen:** Name, Standort, Raum, Position in der Reihe, Höhe in HE, Zählung (HE 1 unten oder oben), Breite und Tiefe, Montage (**Standrack** oder **Wandrack** mit Höhe der Unterkante über dem Boden), Lastgrenze und Leistungsbudget.
- **Einbauten:** Klick auf eine freie HE baut dort ein. Art (Server, Switch, Firewall, Patchfeld, Storage, USV, PDU, Fachboden, Blende …), Seite, Tiefe, Höhe in HE und Angaben wie Hersteller, Seriennummer, IP oder Leistung. Ein Einbau lässt sich mit einem Gerät im Netzplan verknüpfen.
- **Tiefe:** Volle Tiefe belegt Vorder- und Rückseite; auf der anderen Seite siehst du die Geräterückseite (Netzteile, Lüfter, Anschlüsse) mit einem Etikett. Patchfelder, Blenden, Kabelführungen, Fachböden und PDUs werden standardmäßig mit halber Tiefe angelegt. Halbe Tiefe belegt nur ihre Seite, dahinter ist noch Platz.
- **Teilbreite und Fachboden:** Mit **Breite** und **Abstand links** (oder der Schnellwahl halb, Drittel, Viertel) stehen Geräte nebeneinander. Ein **Fachboden** darf **0 HE** hoch sein: Dann ist er nur ein Boden an der Unterkante der HE und belegt keinen Platz; die Geräte darauf bekommen ihre eigene Höhe und Lage.
- **0 HE seitlich:** Senkrechte PDUs und Kabelführungen sitzen im Seitenkanal links oder rechts.
- **Verschieben:** Geräte auf der HE-Skala ziehen; Geräte mit Teilbreite auch waagrecht. Belegte Plätze werden rot abgelehnt.
- **Frei stehend und gestapelt:** Geräte, die auf einem Fachboden stehen (NAS, Mini-PC, Desktop-Switch), mit „Frei stehend“ in echter Höhe (mm) eintragen. Mit „Steht auf“ wählst du ein Gerät darunter – so stapelst du z. B. NVR und Modem auf dem Switch. Katalog-Geräte zum Aufstellen bringen Höhe und Breite gleich mit.
- **Beliebige Höhe:** Frei stehende Geräte müssen nicht auf einer HE-Kante stehen. Im Dialog trägst du die **Unterkante über dem Rack-Boden in mm** ein; beim Ziehen bewegen sie sich millimetergenau und rasten an Fachböden, Geräten und HE-Kanten ein (mit gedrückter Alt-Taste ganz frei).
- **Mehrere Geräte gemeinsam:** Strg/⌘ oder Umschalt + Klick wählt mehrere Einbauten; Rechtsklick „Ab hier alles darüber/darunter auswählen“ nimmt den ganzen Rest. Die Auswahl ziehst du gemeinsam, oder du nimmst Pfeil ↑/↓ bzw. „Verschieben um …“. Strg/⌘ + A wählt alles, Esc hebt die Auswahl auf. **Entf** entfernt das gewählte Gerät bzw. die Auswahl – immer mit Rückfrage. Es wird nur verschoben, wenn alles passt; sonst bleibt alles, wie es war.
- **Rack-Höhe ändern:** Im Rack-Dialog die Höhe ändern und wählen, ob die HE **oben oder unten** dazukommen bzw. wegfallen. Die Geräte bleiben dabei physisch an ihrem Platz; liegt die Kante auf der Seite von HE 1, verschieben sich nur ihre Nummern. Wegnehmen geht nur, wenn dort nichts eingebaut ist.
- **Fachboden mit Winkeln nach oben:** Rechtsklick auf den Fachboden → „Winkel nach oben“ (oder im Dialog). Dann liegt das Blech unten in seiner HE, und Geräte stehen in derselben HE darauf – das spart eine HE. Geräte, die schon auf dem Fachboden stehen, gehen beim Umschalten mit auf die neue Höhe.
- **Rackmount optional:** Geräte wie der Pro Max 16 PoE kommen aus dem Katalog frei liegend in echter Größe. Mit „Mit Rackmount-Kit eingebaut“ im Dialog oder Rechtsklick → „Rackmount-Kit anbauen“ sitzen sie mit Winkeln an den Schienen und belegen die ganze HE. Was darauf gestapelt ist, wandert beim Umbau mit.
- **Rückseite:** Oben in der Leiste „Vorne + hinten“ oder „Nur vorne“ (gilt für alle Racks und wird gemerkt). Auf der Rückseite siehst du auch die Geräte mit halber Tiefe von vorne – mit ihrer Rückansicht, etwas gedämpft, weil sie weiter weg sind.
- **Farben:** Patchfeld, Rangierfeld, Blende und Fachboden haben im Dialog eine eigene Farbe (hellgrau, grau, anthrazit, schwarz). Der Schrank selbst gibt es in schwarz, anthrazit, grau, hellgrau und hellgrau mit dunklem Innenraum.
- **Dach und Boden:** Im Rack-Dialog je Lochblech, Lüftungsschlitze, geschlossen, Lüfter oder Bürstenleiste wählen.
- **Ports verbinden:** Klick auf einen Port (Patchfeld, Switch, Router, Rückseite z. B. NAS-LAN) öffnet ihn: Ziel, belegt, Notiz (ein Port mit Ziel bzw. Beschriftung gilt immer als gesteckt). Farben der Stecker: **blau** = nur als belegt markiert, **grün** = belegt mit Ziel/Beschriftung oder verbunden, **grün und leicht blinkend** = Link steht bzw. die Gegenstelle ist erreichbar, **rötlich** = dokumentiert, aber laut Monitoring kein Link, **amber blinkend** = Link laut Monitoring, aber nicht dokumentiert. Woher „Link“ kommt: Ist der Einbau mit einem Gerät verknüpft, das das **Geräte-Monitoring** kennt (z. B. ein UniFi-Switch), gilt der echte Port-Status – auch für das Patchfeld-Ende, dessen Gegenseite dieser Switch-Port ist. Sonst reicht als Näherung, dass das Gerät am anderen Ende im IPAM-Ping erreichbar ist (über Gerät bzw. IP des Einbaus, nicht älter als 24 Stunden). Der Tooltip und der Port-Dialog zeigen Geschwindigkeit und PoE-Leistung – und „Mit anderem Port verbinden …“: danach den Gegen-Port anklicken. Die Verbindung steht auf beiden Seiten; „Verbindung lösen“ trennt sie wieder. Fährst du mit der Maus über einen verbundenen Port, werden er und die Gegenseite hervorgehoben und mit einer Linie verbunden.
- **Strom zuordnen:** Klick auf eine Steckdose der Steckdosenleiste → angeschlossenes Gerät wählen oder „Gerät im Rack anklicken …“. Belegte Dosen zeigen einen Stecker; Mausover auf Dose oder Gerät zeigt das Gegenstück, die Seitenleiste des Geräts nennt Leiste und Dose.
- **Ansicht:** „Vorne + hinten“, „Nur vorne“ oder „Seite“. In der Seitenansicht lassen sich die Schienen ziehen (5-mm-Raster, Alt: 1 mm); die Abstände Front → Schiene, Schiene → Schiene und Schiene → Rückseite stehen in mm darunter. Über das Regler-Symbol: Geräte hinten gedämpft oder voll, Schatten im Rack an oder aus.
- **Schrank:** Innenraum dunkel als eigene Option (sonst ist er ohnehin dunkler als der Schrank), Rückwand glatt, gelocht, geschlitzt oder Wabengitter, Schienen metallisch, grau, anthrazit oder schwarz, hintere Schienen vorhanden oder nicht. Der Rack-Dialog zeigt dazu eine Live-Vorschau (Vorderseite und Seite).
- **Patchfelder:** Im Einbau-Dialog unter „Patchfeld“ Medium (Kupfer oder Glasfaser), Stecker (RJ45, Keystone, LC duplex, SC, MPO/MTP), Fasertyp (Singlemode UPC/APC, Multimode OM1–OM5 – die Kupplungen bekommen die genormte Farbe), Reihen, Gruppen und Nummerierung (zeilen- oder spaltenweise) wählen; die Anzahl kommt aus „Ports“.
- **Höhen mit Kommastelle:** Bei frei stehenden Geräten die Höhe in mm oder in HE eintragen (z. B. 1,3 HE) – die Felder rechnen um. Ein Fachboden belegt nur sein Blech: mit Winkeln nach unten liegt es oben in der HE, ein Gerät darunter darf bis ans Blech reichen.
- **Freiraum und Kabeleinführung:** Viele Schränke haben unter oder über den Profilschienen noch Platz, z. B. für Kabel. Trag ihn im Rack-Dialog in mm ein und wähl die Einführung (Bürstenleiste oder offener Ausbruch) – sie wird im Rack gezeichnet.
- **Rack-Katalog:** „Schrank-Modell“ im Rack-Dialog öffnet Hersteller-Racks (z. B. DIGITUS, Rittal) mit Filter nach Hersteller und Stand-/Wandrack. Die Auswahl füllt Höhe, Maße, Montage, Farbe und Hersteller aus; alles bleibt änderbar.
- **Schrankfarbe:** im Rack-Dialog schwarz (RAL 9005) oder hellgrau (RAL 7035).
- **Portbelegung (Patchfeld):** Klick auf einen Port öffnet Ziel (Raum, Dose, Gerät), „belegt“ und Notiz. Belegte Ports zeigen einen gesteckten Stecker, eingetragene Ziele einen Punkt; die Liste steht rechts beim Gerät. Im Einbau-Dialog lässt sich die ganze Belegung auf einmal pflegen.
- **Klonen und Verschieben:** „Rack klonen …“ (Seitenleiste, Rechtsklick) legt eine Kopie an – leer, mit allen oder mit ausgewählten Einbauten; Seriennummern, Inventarnummern und Netzplan-Verknüpfungen werden nicht mitkopiert. „In anderes Rack verschieben …“ setzt einen Einbau in ein anderes Rack (erste freie Lage oder gewählte HE).
- **Katalog-Browser:** „Aus Katalog …“ (Seitenleiste), Rechtsklick auf eine freie HE → „Aus Katalog einbauen …“ oder im Einbau-Dialog „Auswählen …“. Filter nach Hersteller (Alle, je Hersteller, Allgemein) und Art, Suche über Modell, Artikelnummer und Merkmale; jede Karte zeigt die Front, Maße, Gewicht und Leistung. Der Filter bleibt gemerkt.
- **Hersteller-Katalog:** Im Einbau-Dialog oben „Gerät aus dem Hersteller-Katalog“ wählen (z. B. Ubiquiti › Pro Max 16 PoE). Höhe, Tiefe, Ports, Leistung und Gewicht kommen aus dem Datenblatt, die Front zeigt die originale Anordnung der Anschlüsse. Schmalere Geräte sitzen mittig mit verlängerten Montagewinkeln. Per Rechtsklick auf eine freie HE lässt sich ein Katalog-Gerät direkt einbauen.
- **Rechtsklick:** auf ein Gerät: Bearbeiten, Duplizieren, Name ein- oder ausblenden, Seite wechseln, Tiefe umschalten, eine HE höher oder tiefer, Status setzen, Entfernen. Auf eine freie HE: hier einbauen, Blende, Kabelführung oder Fachboden direkt einsetzen. Auf ein Rack in der Raumansicht: öffnen, bearbeiten, löschen.
- **Raumansicht:** Ein Klick auf den Raum (in der Liste oder oben in der Pfadleiste) zeigt alle Racks des Raums in der Frontansicht nebeneinander, maßstabsgetreu mit Boden und Höhenskala. Wandracks hängen in ihrer Montagehöhe. Klick auf ein Rack zoomt hinein, die Pfeile neben dem Namen blättern zum Nachbar-Rack, Ziehen ändert die Reihenfolge.
- **Auswertung:** Rechts siehst du belegte HE vorne und hinten, Leistung gegen das Budget und Gewicht gegen die Lastgrenze.
- **Ausgabe:** Dunkel oder Hell, Drucken (immer hell, A4), SVG und PNG – für ein Rack oder den ganzen Raum.

## Benutzer und Rechte (IAM)

Unter **Verwaltung › IAM**: oben die **Mandanten**, darunter **Rechte**, **Benutzer** und **Gruppen**. Gilt für Leitstand und Netzplan gemeinsam.

**Prinzip – einfach gehalten:**

- Rechte bekommen **Benutzer** oder **Gruppen**. Am einfachsten: Rechte an die Gruppe, Benutzer in die Gruppe.
- Rechte hängen an einem **Baum**: *Netzplan global* (mit den globalen Bereichen) · *Mandant* (mit seinen Bereichen). Die Rechte für den Leitstand (Startseite) vergibst du im Leitstand selbst über das **Konto-Menü › Benutzer & Rechte**.
- **Vererbung:** Ein Bereich erbt vom Mandanten, globale Bereiche von „Netzplan global“.
- **Überschreiben:** Ein Eintrag direkt beim Bereich gilt statt des Geerbten – mehr Rechte (z. B. Mandant nur Lesen, aber Bereich „Home“ Lesen + Schreiben) oder weniger, bis **kein Zugriff** (der Bereich ist dann unsichtbar).
- **Vorrang:** Direkte Rechte eines Benutzers gehen vor seinen Gruppen; bei mehreren Gruppen gilt die höchste Rolle.
- **Superuser** dürfen alles. Der eingebaute `admin` ist immer Superuser (Notfallzugang über `ADMIN_PASSWORD`).

**Rollen**

| Wo | Rollen |
| --- | --- |
| Leitstand (Startseite, im Leitstand vergeben) | Betrachter · Redakteur (Kacheln, Design) · Admin (Integrationen, Einstellungen, Benutzer). Wer im Netzplan ein Recht hat, sieht die Startseite automatisch als Betrachter. |
| Netzplan global | Lesen haben alle Netzplan-Benutzer · **Lesen + Schreiben** für globale Einträge und globale Bereiche |
| Mandant | Lesen · Lesen + Schreiben · Admin (zusätzlich Integrationen mit Zugangsdaten und Rechte im Mandanten vergeben) |
| Bereich | kein Zugriff · Lesen · Lesen + Schreiben · Admin – überschreibt das Geerbte |

**Rechte-Baum:** Jede Zeile zeigt ihre Einträge als Kärtchen (Benutzer/Gruppe und Rolle); gestrichelte Kärtchen sind **geerbt** und werden am übergeordneten Eintrag geändert. „+ Recht“ vergibt ein Recht, ein Klick auf ein Kärtchen ändert oder entfernt es. **Effektive Rechte für …** wählt einen Benutzer oder eine Gruppe – dann zeigt jede Zeile, was dort am Ende gilt und warum (direkt, über Gruppe X, geerbt von …, überschreibt, Superuser).

**Benutzer:** „Lokalen Benutzer anlegen …“ mit Benutzername, Anzeigename, E-Mail, Passwort (mindestens 10 Zeichen – bitte ein eigenes, nirgends notieren) und Gruppen. Bearbeiten: Anzeigename, E-Mail, neues Passwort, Gruppen, sperren, Superuser (nur Superuser). Benutzer aus Microsoft Entra ID melden sich über Microsoft an.

**Gruppen:** Name, Beschreibung, lokale Mitglieder und optional eine verknüpfte **Entra-Gruppe** (Mitglieder dort gehören bei der Anmeldung automatisch dazu).

**Erweitert …** öffnet die Leitstand-Verwaltung für Microsoft Entra ID, angemeldete Geräte (Sitzungen), API-Schlüssel, das Audit-Protokoll und das Accounting-Log.

**Ansicht als (zum Testen):** Superuser können Netzplan und Leitstand mit den Rechten eines **Benutzers** (Benutzer › „Ansicht als“) oder einer frei zusammengestellten **Rolle** („Rolle testen …“: Leitstand-Rolle, Netzplan global, Rolle je Mandant) ansehen – ohne einen Testbenutzer anzulegen. Es gilt nur für die eigene Sitzung; oben steht ein Hinweis mit **Ansicht beenden**, der Benutzer-Knopf ist markiert. Änderungen in der Ansicht laufen mit genau diesen Rechten und erscheinen im Protokoll als „admin (als …)“; Start und Ende stehen im Audit.

**Was man ohne Recht sieht:** Ohne Schreibrecht steht oben neben dem Mandanten „nur Lesen“, und die Knöpfe zum Ändern sind ausgegraut. Bereiche mit „kein Zugriff“ erscheinen nirgends – weder im Baum noch in Geräten, Monitoring oder Abgleich. Rückgängig und Wiederholen beziehen sich auf deine eigenen Bereiche; hat danach jemand anderer dieselben Einträge geändert, wird das Rückgängigmachen abgelehnt. **Meine Rechte …** im Benutzer-Menü zeigt, was du wo darfst.

## Verwaltung › Daten: Import, Export, Protokoll

Alles, was früher im Menü „Daten“ stand, ist jetzt eine eigene Seite unter **Verwaltung › Daten**: Import, Export, Datenpflege (Attribute, Adressen ohne Netz, globale Einträge zuordnen), Sichern und Verlauf (Zeitmaschine, Protokoll) sowie Einstellungen und Integrationen.


- **Import (CSV/Excel/XML)** – Ziel ist der gewählte Bereich (Mandant / Bereich). Datei wählen oder Tabelle einfügen. Spalten werden **über den Namen und über den Inhalt** erkannt (CIDR, Masken 255.255.255.0 oder 24, IP auf Netzgrenze mit Maske daneben, MAC, Hostnamen, IP-Spalte in Netzlisten als Gateway – auch ohne Kopfzeile). In der Vorschau legst du je Spalte fest, **wozu** sie wird: Netzplan-Feld, Sicherheitszone oder VRF (über den Namen; fehlende auf Wunsch anlegen), ein vorhandenes eigenes Feld oder **ein neues eigenes Feld aus der Spalte**; Name und Beschreibung dürfen aus mehreren Spalten kommen. Mit **Werte** entscheidest du je vorkommendem Wert: beim Status die Zuordnung (z. B. Assigned → zugewiesen) oder „Zeile auslassen“, sonst übernehmen, **ersetzen durch …**, leer lassen oder Zeile auslassen. Ungültige VLAN-IDs werden markiert („nur auffällige“) – ersetzen oder ohne VLAN übernehmen. Leere Spalten sind ausgeblendet. Bei **XML** (z. B. aus EasyIP) werden die wiederkehrenden Einträge zu Tabellen; **Alles** importiert Netze und Adressen in einer Aktion. Vorhandene Netze und Adressen werden aktualisiert; der Import lässt sich rückgängig machen. **Excel (.xlsx)** wird direkt gelesen (alle Blätter in einer Aktion oder einzeln; altes .xls bitte als .xlsx/CSV speichern). **Micetro**-Exporte werden verstanden: „Range“ bzw. „Name“ mit CIDR oder von–bis (von–bis nur, wenn es genau ein CIDR-Netz ist – sonst Hinweis), „Network_address“/„Network_mask“, „Title“, „IP Address“, „State“ (Assigned → belegt, Claimed → reserviert, Free → frei), „DNS names“ (erster Name wird Hostname, weitere kommen in die Beschreibung), „Last Known MAC Address“. Verwaltungsspalten wie Utilization, Locked, PTR Status oder Last Seen werden nicht automatisch übernommen – bei Bedarf als eigenes Feld zuordnen. Freie Adressen ohne Hostname, MAC oder Beschreibung werden nicht angelegt. Micetro exportiert in der Netzwerkliste höchstens 500 Zeilen auf einmal – größere Mengen über **Reports** („Run once“, CSV oder XML) exportieren; beide Report-Formate werden direkt gelesen (CSV mit mehrzeiligen Werten, XML mit `fieldDefinition`/`row`/`col`). Beim Report: `name` (CIDR) wird zum Netz, `Title` zum Namen, `IPAM Status` zum Status (Not Assigned → frei), `VLAN Name or Purpose` zum VLAN-Namen, `Security Zone` zur Zone; `None`, `-` und `undefined` gelten als leer; die Wurzel-Container `0.0.0.0/0` und `::/0` werden übersprungen. Bei den Hosts wird `dnsHostName` zum Hostnamen (Punkt am Ende entfernt), das eigene Feld `Hostname` und `Description` zur Beschreibung; mehrere Zeilen derselben IP (eine je A-Record) werden zusammengeführt; ohne `IPAM Status` gilt `claimed` = reserviert, `dynamic`/`hasLease` = DHCP. Owner-, Planner- und Standortkürzel-Spalten bei Bedarf als **neues eigenes Feld** übernehmen. Erst die Netze, dann die Hosts importieren.

  **Standorte:** `Location` und `Location Shortname` werden zu **Standort-Objekten** (Name + Kürzel) – gesucht über das Kürzel, sonst den Namen, fehlende mit „Fehlende anlegen“ angelegt. Hat das übergeordnete Netz denselben Standort, erbt das Unternetz ihn nur (eine spätere Änderung wirkt dann auf alle). Weicht ein Name bei gleichem Kürzel ab, gibt es einen Hinweis. Das Textfeld **Interface** (früher „Interface/Ort“) ist nur noch für Interfaces gedacht (z. B. EasyIP `INTERFACE`).

  **Neue Felder beim Import:** „+ neues eigenes Feld aus dieser Spalte …“ öffnet einen Dialog – Name aus dem Spaltenkopf, Typ aus den Werten geraten (Datum + Uhrzeit, Zahl, Auswahl mit vorgeschlagenen Werten), vererbbar, sichtbar oder nur einblendbar. Das Feld wird sofort angelegt.

  **Übersicht:** Die Auswahl „wird zu“ ist gegliedert in **Eingebaute Felder**, **Eigene Felder (Attribute)** und **Neu anlegen**. Über der Tabelle steht, wie viele Spalten übernommen werden (eingebaute / eigene Felder) und wie viele ignoriert; ein Klick darauf filtert die Tabelle, z. B. um alle ignorierten Spalten gezielt durchzugehen. Übernommene Zeilen haben links eine farbige Markierung, ignorierte sind ausgegraut. „Fehlende anlegen“ zeigt die Anzahl fehlender Zonen/VRFs/Standorte; die Namen klappt „Liste anzeigen“ auf.

  **Import-Profile:** „Als Profil speichern …“ merkt sich die Zuordnung **je Spaltenname** (nicht Position), die Werte-Entscheidungen (z. B. Schreibweisen von Namen korrigieren) und „Fehlende anlegen“. Beim nächsten Import mit ähnlichen Spalten wird das passende Profil automatisch angewendet („aus Profil“); neue Spalten sind als **neu** markiert, Spalten aus dem Profil, die in der Datei fehlen, werden oben gemeldet. Nach dem Zuordnen „Profil aktualisieren …“. Profil wechseln oder ausschalten über die Auswahl im Kopf.
- **Export** – Netze oder Adressen als CSV, für einen Bereich oder alles.
- **Protokoll** – wann was geändert wurde.

## Ansicht anpassen

- **Einstellungen** (Daten → Einstellungen): **Farbthema** (Leitstand, Graphit, Mitternacht, Wald, Sand, Pflaume, Hoher Kontrast – alle gedämpft, Vorschau sofort), **kompakte Darstellung**, **feine Trennlinien** zwischen den Spalten (Spaltenköpfe und Datenzeilen getrennt an-/ausschaltbar), **Textgröße links (Baum) und rechts (Ansicht)** getrennt und ab wie vielen Einträgen Tabellen auf **Seiten** verteilt werden.
- **Spalten:** Symbol rechts über der Tabelle → Spalten ein-/ausblenden und per Ziehen sortieren. Spaltenköpfe lassen sich auch direkt in der Tabelle verschieben.
- **Breite des Baums:** die Trennleiste zwischen Baum und Ansicht ziehen; Doppelklick passt sie so an, dass alle Namen im Baum lesbar sind.
- **Info-Felder:** Zahnrad im Info-Kasten oder die Felder direkt verschieben.
- Die Einstellungen gelten pro Browser.

### Transparenz

Unter **Daten → Einstellungen → Transparenz** (je Browser): **Startseite ausblenden**, solange der Netzplan offen ist – dann scheint nur das Hintergrund-Video durch, nicht Kacheln und Suche (Standard: ein). Dazu **Deckkraft** und **Glas-Unschärfe** des Netzplans sowie **Abdunklung** und **Unschärfe** des Hintergrunds – mit Vorschau sofort, Abbrechen stellt den vorherigen Zustand wieder her. Unabhängig von den Einstellungen des übrigen Leitstands.

## Tastenkürzel

| Taste | Wirkung |
| --- | --- |
| F1 | diese Hilfe |
| Strg+F | Suche |
| Strg+K | Schnellsprung zu Netz, Gerät, Standort, VLAN, Rack oder Ansicht |
| Alt+1 … Alt+6 / Alt+7 / Alt+8 | Bereiche / Abgleich / Verwaltung |
| Strg+Z / Strg+Y | rückgängig / wiederholen |
| Strg+C / Strg+V | Attribute (Tabelle) bzw. Struktur (Baum) kopieren/einfügen |
| Enter / Tab / Esc | beim Bearbeiten: speichern + weiter / nächstes Feld / verwerfen |
| ↑ ↓ ← → | beim Bearbeiten: Zeile darüber/darunter, vorheriges/nächstes Feld (← → am Textanfang bzw. -ende) |
| Einfg / F2 / Entf | im Baum: anlegen / bearbeiten / löschen |
| Esc | Dialog, Menü bzw. Auswahlliste schließen (der Netzplan selbst schließt nur über das X) |
