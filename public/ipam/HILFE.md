# Netzplan – Anleitung

Der Netzplan ist das IP-Adressmanagement im Leitstand: Netze planen, aufteilen und dokumentieren, Adressen pflegen, dazu Standorte, VLANs, ASNs, AD-Sites und VRFs – und der Abgleich mit dem, was im Netz wirklich los ist (OPNsense). Er ist nur nach der Anmeldung sichtbar.

## Überblick

Oben links wählst du den Bereich der Arbeit:

| Ansicht | Wofür |
| --- | --- |
| **Netze** | Baum aller Netze links, Details und Tabellen rechts – hier passiert das meiste |
| **Standorte** | Standorte mit Adresse/Kontakt; bündeln VLAN-Gruppe, ASN und AD-Site |
| **VLANs** | VLAN-Gruppen und VLAN-IDs, mit Verwendung in den Netzen |
| **ASNs** | Autonome Systeme mit Upstreams, Peerings und grafischem Plan |
| **AD-Sites** | Active-Directory-Sites und welche Netze dazugehören |
| **VRFs** | Routing-Instanzen mit RD/RT und Prüfung auf Überschneidungen |
| **Abgleich** | Integrationen (OPNsense), Abweichungen zwischen Plan und Wirklichkeit, Zeitpläne |

Die Daten sind so gegliedert:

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

Tipp: Vorhandene Pläne aus Excel oder EasyIP kommen über **Daten → Import (CSV)** herein.

## Baum und Suche

- **Aufklappen/Zuklappen** mit dem Pfeil links oder Doppelklick auf die Zeile.
- Die **Zahl im Kästchen** ist das Präfix (/24). Die Farbe zeigt den Status: frei, geplant, reserviert, zugewiesen. Ein gestrichelter Rahmen bedeutet: Netz hat Unternetze.
- Rechts in der Zeile stehen kleine Marken: der **Standort** (Kürzel bzw. „Transit“), **VLAN**, **ASN**, **Site**, **VRF**. Sie zeigen, wo etwas gesetzt ist – es gilt für alles darunter. Eine **farbige** Marke heißt: Hier wird ein geerbter Wert **überschrieben**. Den Wert zeigt der Tooltip.
- **Leitlinien:** Der Knopf neben der Suche blendet gestrichelte Linien ein bzw. aus. Sie zeigen, wo ein Netzbereich beginnt und endet. Die Einstellung gilt pro Browser.
- **Suche** (Strg+F): Adresse, Netz, Name, VLAN, Standort … Der Baum bleibt vollständig, Treffer werden hervorgehoben. **Enter** springt zum nächsten Treffer, **Umschalt+Enter** zum vorherigen. Eine Adresse wie `10.0.8.81` findet das Netz, in dem sie liegt.

| Taste im Baum | Wirkung |
| --- | --- |
| ↑ ↓ | vorherige/nächste Zeile |
| → ← | aufklappen/zuklappen bzw. zum übergeordneten Netz |
| Einfg | Netz anlegen |
| F2 | bearbeiten |
| Entf | löschen (mit Auswahl, was genau) |
| Strg+C / Strg+V | Struktur kopieren / einfügen (siehe „Kopieren und Einfügen“) |

## Netze bearbeiten

- **Direkt in der Tabelle:** Auf eine Zelle (Name, VLAN-ID, VLAN-Name, eigene Felder …) klicken und tippen. **Enter** speichert und geht eine Zeile nach unten, **Tab** zum nächsten Feld, **Esc** verwirft. Status, Standort, VLAN-Gruppe, ASN, AD-Site und VRF werden direkt in der Zeile ausgewählt.
- **Vollständig:** „Bearbeiten“ (F2) öffnet alle Felder samt Beschreibung und Gateway.
- **Rechtsklick** auf eine Zeile zeigt alle Aktionen für dieses Netz.
- Die **Info-Felder** oben (Netzmaske, Wildcard, Broadcast, Hex …) lassen sich anklicken, um den Wert zu kopieren.

### Aufteilen, Zusammenführen, Aufräumen

- **Aufteilen** – in alle Netze einer Größe, nur in ausgewählte oder in eigene Zeilen (z. B. `10.0.4.0/23` und `10.0.6.0/24`). Ungültiges wird sofort angezeigt.
- **Freie Bereiche anlegen** – füllt Lücken zwischen vorhandenen Unternetzen mit möglichst großen Netzen auf. Lücken stehen in der Tabelle auch als „nicht angelegt“ mit Knopf „Anlegen“.
- **Zusammenführen** – benachbarte Unternetze zu einem größeren Netz zusammenfassen. Startnetz und Größe wählen; was darin liegt, bleibt als Unternetz erhalten. Geht auch von einem einzelnen Netz aus (z. B. `10.0.4.0` → mit `10.0.5.0` zu /23).
- **Übergeordnetes Netz entfernen** – das Netz verschwindet, seine Unternetze rücken eine Ebene nach oben.
- **Löschen** – fragt nach: nur das Netz (Inhalt bleibt), nur die Unternetze oder alles samt Adressen.

## Adressen

- **Adressen hinzufügen:** alle fehlenden, einen Bereich von … bis oder einzelne aus einer Liste.
- **Belegung in Prozent:** Über der Liste zeigt eine Leiste, wie viel belegt, DHCP, reserviert und frei ist (in % und Anzahl).
- **Belegungsraster:** jedes Kästchen ist eine Adresse; Farbe = Status. Die Spaltenzahl passt sich der Bildschirmbreite an. Klick auf ein freies Kästchen öffnet „Adresse anlegen“ mit dieser Adresse, Klick auf ein belegtes bearbeitet sie. Das Raster-Symbol rechts über der Liste blendet es ein bzw. aus.
- **Netz- und Broadcast-Adresse:** Bei IPv4 bis /30 sind sie normalerweise nicht nutzbar. Sie stehen trotzdem in der Liste (gesperrt). Mit **Nutzbar machen …** (oder Netz bearbeiten → „Netz- und Broadcast-Adresse nutzbar“) werden sie zu normalen Adressen – z. B. für NAT-Pools. **/31** (Punkt-zu-Punkt, RFC 3021) und **/32** nutzen immer alle Adressen.
- **Nächste freie Adresse** (Rechtsklick auf ein Netz) legt die erste freie Adresse an.
- Hostname, MAC und Beschreibung werden wie bei Netzen **direkt in der Zeile** bearbeitet.

### Erreichbarkeit und DNS

- **Prüfen** schickt einen Ping und eine Reverse-DNS-Abfrage – **immer vom Leitstand-Server aus**, nicht vom eigenen PC.
- Ergebnis in den Spalten **Ping** (online/offline mit Antwortzeit) und **DNS (aufgelöst)**, jeweils mit Zeitpunkt im Tooltip. Ein DNS-Name, der nicht zum Hostnamen passt, ist markiert.
- **Netz abtasten** pingt alle Adressen eines Netzes (bis /20) und kann gefundene Geräte gleich eintragen.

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

## Eigene Felder

**Daten → Eigene Felder …** legt zusätzliche Felder an, z. B. Verantwortlich, Ticket, Kostenstelle.

- Typ: Text, Zahl, Datum oder Auswahl (feste Werte).
- Gilt für Netze, Adressen oder beides.
- **Vererben:** Unternetze und Adressen übernehmen den Wert, solange sie keinen eigenen haben (blass mit ↑).
- Eigene Felder erscheinen als Spalten (ein-/ausblendbar), in den Dialogen, in der Bearbeitungszeile, beim Kopieren/Einfügen und in der Suche.
- Ein Feld zu löschen entfernt auch seine Werte – rückgängig machbar.

## Vorlagen und Variablen

Eine Vorlage ist ein fertig geplantes Netz – mit Unternetzen und IP-Plan – das du auf andere gleich große Netze anwendest.

1. Ein geplantes Netz markieren → **Vorlagen → Als Vorlage speichern**. Die Kopie liegt im Bereich „Vorlagen“.
2. In der Vorlage Texte durch **Variablen** ersetzen, z. B. Hostname `<hostname>SW01RB`, VLAN-ID `<vlan>` oder `<vlan>+10`.
3. Zielnetz markieren → **Vorlagen → Vorlage anwenden**, Variablen ausfüllen (z. B. `hostname = ESMADES`, `vlan = 200`).

Ergebnis: Hostname `ESMADESSW01RB`, VLANs 200 und 210.

- Jede spätere Änderung an der Vorlage oder an den Variablen wirkt **sofort auf alle verknüpften Netze**.
- Gesteuert werden nur Felder, die die Vorlage ausfüllt – eigene Einträge im Zielnetz bleiben.
- Außer Variablen gehen `{o3}`, `{o4}` (auch `{o3+100}`) und `{net}`.
- Eine VLAN-ID muss am Ende zwischen 1 und 4094 liegen, sonst gibt es einen Hinweis und das Feld bleibt leer.
- **Lösen** trennt ein Netz von der Vorlage (wahlweise mit oder ohne die erzeugten Einträge).

## VLANs

- **VLAN-Gruppen** (links) sind eigene VLAN-Bereiche, z. B. je Standort oder Switch-Domäne. Dieselbe ID darf in mehreren Gruppen vorkommen. Rechtsklick auf eine Gruppe: bearbeiten oder löschen.
- **VLANs anlegen** – einzeln oder als Bereich: `100-110, 200`. Der Name darf `{vid}` enthalten, z. B. `VLAN{vid}`.
- **Verwendung** zeigt, wie oft und in welchen Netzen die VLAN-ID eingetragen ist; Klick öffnet das Netz. Gezählt werden Netze, deren (geerbte) VLAN-Gruppe passt; Netze ohne Gruppe zählen überall.
- Steht eine VLAN-ID in Netzen, ist in deren Gruppe aber nicht erfasst, erscheint sie unten als **„nicht erfasst“** mit Knopf **Erfassen**.
- Weicht der VLAN-Name in einem Netz vom erfassten Namen ab, ist die Zahl gelb markiert.

## ASNs

- **ASN anlegen** – als `65001`, `AS65001` oder asdot `1.10`. Der Typ (öffentlich, privat, reserviert) wird erkannt.
- **Verbindungen:** **Transit** = ein AS liegt hinter einem Upstream (mehrere Upstreams möglich), **Peering** = gleichrangig. Kreise in der Upstream-Kette werden verhindert.
- **Plan:** zeichnet die Hierarchie automatisch – Upstreams oben, dahinterliegende ASNs darunter, Peerings gestrichelt. **Klick** auf ein AS zeigt rechts Upstreams, Dahinterliegende, Peers und zugeordnete Netze; dort lässt sich alles hinzufügen und entfernen. **Doppelklick** bearbeitet das AS.
- **Liste:** dieselben Daten als Tabelle zum direkten Bearbeiten.
- Netze bekommen ihr ASN im Netz oder Bereich (siehe „Vererbung“).

## AD-Sites

- **AD-Site anlegen** – Name wie im Active Directory (Buchstaben, Ziffern, Bindestrich), dazu Beschreibung und Standort.
- Zuordnen im Netz oder Bereich unter **AD-Site** – Unternetze erben (siehe „Vererbung“).
- Die Tabelle zeigt je Site die zugeordneten Netze und für wie viele Netze sie insgesamt gilt. Oben steht, wie viele Netze noch **ohne Site** sind.
- **PowerShell …** erzeugt ein Skript, das die Subnetze im AD anlegt oder aktualisiert (`New-/Set-ADReplicationSubnet`). Exportiert wird jeweils das Netz, an dem eine Site beginnt – das AD wählt selbst das genaueste Subnetz. Die Sites müssen im AD bereits existieren.

## Abgleich mit OPNsense

Der Netzplan kann bei einer OPNsense-Firewall nachsehen, was im Netz wirklich los ist, und das mit dem Plan vergleichen. Abgefragt wird **vom Leitstand-Server**, nicht vom Browser.

### Einrichten

1. **Abgleich → Integrationen → OPNsense anbinden …**
2. URL, API-Key und API-Secret eintragen (OPNsense: System → Zugang → Benutzer → API-Schlüssel; Leserechte für DHCP-Leases, Diagnose ARP/NDP und Interfaces genügen). Bei selbst signiertem Zertifikat „Zertifikat nicht prüfen“ anhaken.
3. **Verbindung testen** zeigt je Quelle, ob und wie viel geliefert wird.
4. Bereich wählen, mit dem abgeglichen wird, und je Quelle festlegen:

| Quelle | Inhalt |
| --- | --- |
| DHCP-Leases | Dnsmasq, Kea oder ISC – was auf der Firewall läuft |
| ARP-Tabelle | IPv4-Geräte, mit denen die Firewall gesprochen hat |
| NDP-Tabelle | dasselbe für IPv6 |
| Interface-Netze | Netze und VLAN-Tags der Firewall-Interfaces |

- **Intervall:** nur manuell, alle 5/15/30 Minuten, stündlich, alle 6 Stunden oder täglich.
- **Abweichungen:** „automatisch übernehmen“ oder „nur melden“.

Das Secret wird verschlüsselt gespeichert und nie an den Browser geschickt.

### Abweichungen

| Abweichung | Übernehmen bedeutet |
| --- | --- |
| In Benutzung, nicht im Plan | Adresse eintragen (DHCP bzw. belegt) |
| MAC / Hostname fehlt im Plan | Wert ergänzen |
| MAC / Hostname weicht ab | Wert der Firewall übernehmen |
| Im Plan frei/reserviert, aber in Benutzung | Status auf belegt bzw. DHCP |
| Lange nicht mehr gesehen | als frei markieren |
| Interface-Netz fehlt im Plan | Netz anlegen (mit VLAN und Gateway) |
| VLAN des Interface-Netzes weicht ab | VLAN-ID übernehmen |
| Gesehen, aber kein passendes Netz | nur Hinweis – erst Netz anlegen |

- „Automatisch übernehmen“ trägt nur **Neues** ein (neue Adressen, fehlende MAC/Hostnamen, fehlende Netze). Abweichende Werte und lange nicht Gesehenes werden **immer nur gemeldet**.
- Jede Abweichung: **Übernehmen** oder **Ignorieren** (Ignoriertes lässt sich wieder einblenden). Mehrere auf einmal über die Kästchen.
- Jede Übernahme – auch die automatische – ist ein eigener Eintrag im Rückgängig-Verlauf.
- In der Adress-Tabelle zeigt **Zuletzt gesehen**, wann und wo (DHCP, ARP, Ping) eine Adresse zuletzt aktiv war. „auto“ markiert Einträge, die eine Integration angelegt hat.

### Herkunft und Entfernen

Einträge, die eine Integration angelegt hat, merken sich das. Sobald du so einen Eintrag selbst änderst, gehört er dir.

**Entfernen** einer Integration fragt nach:

- **Daten behalten** – alles bleibt im Plan.
- **Aufräumen** – Adressen und Netze, die die Integration angelegt hat und die du nicht geändert hast, werden entfernt.

Beides lässt sich rückgängig machen.

### Zeitpläne

**Abgleich → Zeitpläne** (oder Rechtsklick auf ein Netz → „Regelmäßig prüfen …“):

- **Prüfen:** Ping und Reverse-DNS für alle eingetragenen Adressen oder ausgewählte Netze.
- **Abtasten:** alle Adressen ausgewählter Netze pingen, Gefundenes optional eintragen.
- Intervall von 15 Minuten bis wöchentlich, jederzeit „Jetzt“ ausführen.

Zeitpläne und Integrationen laufen auf dem Server weiter, auch wenn kein Browser offen ist.

## Rückgängig und Zeitmaschine

- **Rückgängig / Wiederholen** – Pfeile oben oder **Strg+Z / Strg+Y**, beliebig oft. Gilt für alles: Netze, Adressen, Vorlagen, Standorte, VLANs, ASNs, AD-Sites, VRFs, eigene Felder und Übernahmen aus dem Abgleich. (Einstellungen von Integrationen und Zeitplänen gehören nicht dazu.)
- **Zeitmaschine** – „Stand sichern“ merkt sich den kompletten Plan unter einem Namen. Später lässt sich genau dorthin zurückkehren (der aktuelle Stand wird vorher automatisch gesichert). Außerdem gibt es täglich einen automatischen Stand (die letzten 30 bleiben).
- Die Zeitmaschine zeigt auch die letzten Änderungen; mit dem Knopf daneben geht es bis vor diese Änderung zurück.

## Daten: Import, Export, Protokoll

- **Import (CSV)** – Datei wählen oder Tabelle einfügen. Erkannt werden u. a. die Spalten von EasyIP: Netz/Subnet, Maske/Prefix, Name, Description/Comment, Status/Type, VLAN, VLAN-Name, Location/Standort, Gateway sowie IP-Adresse, Hostname und MAC für Adressen. Vorhandene Netze werden aktualisiert.
- **Export** – Netze oder Adressen als CSV, für einen Bereich oder alles.
- **Protokoll** – wann was geändert wurde.

## Ansicht anpassen

- **Spalten:** Symbol rechts über der Tabelle → Spalten ein-/ausblenden und per Ziehen sortieren. Spaltenköpfe lassen sich auch direkt in der Tabelle verschieben.
- **Info-Felder:** Zahnrad im Info-Kasten oder die Felder direkt verschieben.
- Die Einstellungen gelten pro Browser.

## Tastenkürzel

| Taste | Wirkung |
| --- | --- |
| F1 | diese Hilfe |
| Strg+F | Suche |
| Strg+Z / Strg+Y | rückgängig / wiederholen |
| Strg+C / Strg+V | Attribute (Tabelle) bzw. Struktur (Baum) kopieren/einfügen |
| Enter / Tab / Esc | beim Bearbeiten: speichern + weiter / nächstes Feld / verwerfen |
| Einfg / F2 / Entf | im Baum: anlegen / bearbeiten / löschen |
| Esc | Menü bzw. Netzplan schließen |
