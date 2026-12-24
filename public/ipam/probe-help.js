// Hilfe je Testart der Probes: was der Test macht, was die Werte bedeuten, wie gut und schlecht aussieht und was ein
// schlechter Wert für die Benutzer bedeutet. Texte zweisprachig hier (nicht im Wörterbuch), damit sie zusammenbleiben.
// shape: wie die Beispielgrafik aussieht – 'lat' (höher = schlechter), 'thr' (niedriger = schlechter), 'off' (Abweichung um 0).

const H = {
  ping: { shape: 'lat', unit: 'ms',
    de: { what: 'Schickt in jedem Durchlauf mehrere ICMP-Echo-Pakete (Ping) von der Probe an das Ziel und misst, wie lange die Antworten brauchen und wie viele verloren gehen.',
      values: [['Antwortzeit (RTT)', 'Hin- und Rückweg eines Pakets in Millisekunden – der Mittelwert des Durchlaufs.'], ['Verlust', 'Anteil der Pakete ohne Antwort in Prozent.'], ['Jitter', 'Wie stark die Antwortzeiten schwanken.']],
      good: 'Flache Linie, im LAN meist unter 1–2 ms, ins Internet stabil (z. B. 10–30 ms), kein Verlust.', bad: 'Zacken über der Grenze, rote Verlust-Balken oder eine Linie, die über Stunden ansteigt.',
      impact: 'Hohe Antwortzeit macht alles träge (Webseiten, Remote-Desktop, Telefonie). Schon wenige Prozent Verlust führen zu Aussetzern in Videocalls und abbrechenden Verbindungen.' },
    en: { what: 'In each run sends several ICMP echo packets (ping) from the probe to the target and measures how long the replies take and how many are lost.',
      values: [['Round-trip time (RTT)', 'There and back of one packet in milliseconds – the average of the run.'], ['Loss', 'Share of packets without reply in percent.'], ['Jitter', 'How much the reply times vary.']],
      good: 'A flat line, in the LAN usually below 1–2 ms, to the internet stable (e.g. 10–30 ms), no loss.', bad: 'Spikes above the limit, red loss bars or a line rising over hours.',
      impact: 'High round-trip time makes everything sluggish (web pages, remote desktop, telephony). Even a few percent loss cause dropouts in video calls and broken connections.' } },
  smoke: { shape: 'lat', unit: 'ms',
    de: { what: 'Wie Ping, aber mit vielen Paketen je Durchlauf. Gezeigt wird nicht nur der Mittelwert, sondern die ganze Streuung (der „Rauch“ um die Linie).',
      values: [['Median', 'Der mittlere Wert aller Pakete des Durchlaufs.'], ['Streuung', 'Der Bereich zwischen schnellstem und langsamstem Paket – breiter Rauch heißt unruhige Leitung.'], ['Verlust', 'Pakete ohne Antwort.']],
      good: 'Schmaler Rauch dicht an der Linie.', bad: 'Breiter, ausgefranster Rauch – auch wenn der Median noch gut aussieht.',
      impact: 'Starke Streuung (Jitter) stört Echtzeit-Anwendungen wie Telefonie, Videocalls und Spiele, lange bevor der Mittelwert schlecht wird.' },
    en: { what: 'Like ping, but with many packets per run. It shows not only the average but the whole spread (the “smoke” around the line).',
      values: [['Median', 'The middle value of all packets of the run.'], ['Spread', 'The range between fastest and slowest packet – wide smoke means an unsteady line.'], ['Loss', 'Packets without reply.']],
      good: 'Narrow smoke close to the line.', bad: 'Wide, frayed smoke – even if the median still looks fine.',
      impact: 'Strong spread (jitter) disturbs real-time applications such as telephony, video calls and games long before the average gets bad.' } },
  dns: { shape: 'lat', unit: 'ms',
    de: { what: 'Fragt einen DNS-Server nach einem Namen (z. B. den A-Eintrag von orf.at) und prüft Antwortzeit und Antwortcode.',
      values: [['Antwortzeit', 'Zeit von der Frage bis zur Antwort des DNS-Servers.'], ['Antwortcode', 'NOERROR = gefunden, NXDOMAIN = Name gibt es nicht, SERVFAIL = Server konnte nicht auflösen.'], ['Antwort', 'Die gelieferten Einträge (z. B. IP-Adressen).']],
      good: 'Wenige Millisekunden, immer der erwartete Antwortcode.', bad: 'Ausreißer über 100 ms, SERVFAIL oder Zeitüberschreitung.',
      impact: 'Fast jede Verbindung beginnt mit einer DNS-Frage. Ist DNS langsam oder kaputt, wirkt „das Internet“ langsam oder ganz weg, obwohl die Leitung in Ordnung ist.' },
    en: { what: 'Asks a DNS server for a name (e.g. the A record of orf.at) and checks response time and response code.',
      values: [['Response time', 'Time from the question to the answer of the DNS server.'], ['Response code', 'NOERROR = found, NXDOMAIN = name does not exist, SERVFAIL = server could not resolve.'], ['Answer', 'The returned records (e.g. IP addresses).']],
      good: 'A few milliseconds, always the expected response code.', bad: 'Outliers above 100 ms, SERVFAIL or timeouts.',
      impact: 'Almost every connection starts with a DNS question. If DNS is slow or broken, “the internet” seems slow or gone although the line is fine.' } },
  trace: { shape: 'lat', unit: 'ms',
    de: { what: 'Ermittelt den Weg zum Ziel Router für Router (Traceroute) und misst die Zeit bis zu jedem Zwischenschritt (Hop).',
      values: [['Hops', 'Anzahl der Router auf dem Weg.'], ['Zeit je Hop', 'Antwortzeit bis zu diesem Router.'], ['Pfadwechsel', 'Ob sich der Weg gegenüber vorher geändert hat.']],
      good: 'Gleichbleibender Weg, die Zeit wächst Hop für Hop gleichmäßig.', bad: 'Ein Sprung bei einem bestimmten Hop, der sich bis zum Ziel fortsetzt, oder ständig wechselnde Wege.',
      impact: 'Zeigt, wo eine Verzögerung entsteht – im eigenen Netz, beim Provider oder dahinter. Damit weiß man, wer das Problem lösen muss.' },
    en: { what: 'Finds the path to the target router by router (traceroute) and measures the time to each intermediate step (hop).',
      values: [['Hops', 'Number of routers on the path.'], ['Time per hop', 'Reply time up to this router.'], ['Path change', 'Whether the path changed compared to before.']],
      good: 'A stable path, the time grows evenly hop by hop.', bad: 'A jump at one particular hop that continues to the target, or constantly changing paths.',
      impact: 'Shows where a delay arises – in your own network, at the provider or beyond. So you know who has to fix it.' } },
  http: { shape: 'lat', unit: 'ms',
    de: { what: 'Ruft eine Webseite oder einen Dienst auf (wie ein Browser) und misst die Phasen: Namensauflösung, Verbindung, TLS, erstes Byte und Laden. Prüft Statuscode und Zertifikat.',
      values: [['Zeit bis zum ersten Byte', 'Bis der Server zu antworten beginnt – zeigt, wie schnell der Dienst selbst ist.'], ['Phasen', 'DNS, TCP-Verbindung, TLS-Handshake, Warten auf den Server, Übertragung.'], ['Status', 'HTTP-Code, z. B. 200 = in Ordnung, 5xx = Fehler beim Server.'], ['Zertifikat', 'Wie viele Tage es noch gültig ist.']],
      good: 'Status 200, gleichmäßige Zeiten, Zertifikat noch lange gültig.', bad: 'Status 5xx oder Zeitüberschreitung, wachsende Zeit bis zum ersten Byte, Zertifikat läuft bald ab.',
      impact: 'Genau das erleben die Benutzer: Die Seite lädt langsam oder gar nicht. Ein abgelaufenes Zertifikat sperrt alle Benutzer mit einer Warnung aus.' },
    en: { what: 'Calls a web page or service (like a browser) and measures the phases: name resolution, connect, TLS, first byte and download. Checks status code and certificate.',
      values: [['Time to first byte', 'Until the server starts answering – shows how fast the service itself is.'], ['Phases', 'DNS, TCP connect, TLS handshake, waiting for the server, transfer.'], ['Status', 'HTTP code, e.g. 200 = fine, 5xx = server error.'], ['Certificate', 'How many days it is still valid.']],
      good: 'Status 200, even times, certificate valid for a long time.', bad: 'Status 5xx or timeout, growing time to first byte, certificate expires soon.',
      impact: 'This is exactly what users experience: the page loads slowly or not at all. An expired certificate locks out all users with a warning.' } },
  snmp: { shape: 'lat', unit: '%',
    de: { what: 'Liest Werte per SNMP direkt aus einem Gerät, z. B. Auslastung eines Interfaces, CPU oder Temperatur.',
      values: [['Wert', 'Der gelesene Messwert (je nach OID z. B. % Auslastung).'], ['Interfaces', 'Ein- und ausgehender Verkehr, Fehler und verworfene Pakete je Port.']],
      good: 'Werte mit Luft zur Grenze, keine Fehler.', bad: 'Auslastung lange nahe 100 %, steigende Fehlerzähler.',
      impact: 'Eine volle Leitung macht alles langsam, was darüber läuft. Fehlerzähler deuten auf ein defektes Kabel oder einen falschen Duplex-Modus hin.' },
    en: { what: 'Reads values directly from a device via SNMP, e.g. interface utilisation, CPU or temperature.',
      values: [['Value', 'The value read (depending on the OID, e.g. % utilisation).'], ['Interfaces', 'Incoming and outgoing traffic, errors and discarded packets per port.']],
      good: 'Values with headroom to the limit, no errors.', bad: 'Utilisation close to 100 % for long, rising error counters.',
      impact: 'A full line slows down everything that runs over it. Error counters point to a broken cable or a wrong duplex mode.' } },
  p2p: { shape: 'lat', unit: 'ms',
    de: { what: 'Misst zwischen zwei Probes, z. B. zwischen zwei Standorten über VPN – wie ein Ping, aber von Probe zu Probe.',
      values: [['Antwortzeit', 'Zeit zwischen den beiden Probes hin und zurück.'], ['Verlust', 'Verlorene Pakete auf dem Weg.']],
      good: 'Stabile Zeit, kein Verlust.', bad: 'Zacken oder Verlust zu bestimmten Tageszeiten.',
      impact: 'Zeigt die Qualität der Verbindung zwischen Standorten – entscheidend für Dateifreigaben, Telefonie und zentrale Anwendungen.' },
    en: { what: 'Measures between two probes, e.g. between two sites over VPN – like ping, but from probe to probe.',
      values: [['Round-trip time', 'Time between the two probes there and back.'], ['Loss', 'Packets lost on the way.']],
      good: 'Stable time, no loss.', bad: 'Spikes or loss at certain times of day.',
      impact: 'Shows the quality of the link between sites – crucial for file shares, telephony and central applications.' } },
  speed: { shape: 'thr', unit: 'Mbit/s',
    de: { what: 'Lädt eine Testdatei herunter und hoch und misst den Durchsatz der Leitung.',
      values: [['Download / Upload', 'Erreichte Geschwindigkeit in Mbit/s.'], ['Latenz', 'Antwortzeit zum Testserver während der Messung.']],
      good: 'Nahe an der gebuchten Bandbreite, gleichmäßig.', bad: 'Deutlich darunter (Linie unter der Grenze), vor allem regelmäßig zu bestimmten Zeiten.',
      impact: 'Zu wenig Durchsatz bremst Downloads, Backups in die Cloud, Updates und Videos. Regelmäßige Einbrüche abends deuten auf Überlastung beim Provider.' },
    en: { what: 'Downloads and uploads a test file and measures the throughput of the line.',
      values: [['Download / Upload', 'Speed reached in Mbit/s.'], ['Latency', 'Response time to the test server during the measurement.']],
      good: 'Close to the booked bandwidth, even.', bad: 'Clearly below (line below the limit), especially regularly at certain times.',
      impact: 'Too little throughput slows down downloads, cloud backups, updates and videos. Regular drops in the evening point to congestion at the provider.' } },
  api: { shape: 'lat', unit: 'ms',
    de: { what: 'Ruft eine API auf und prüft die Antwort: Statuscode, Antwortzeit und auf Wunsch einen Wert im JSON (z. B. „status“ = „ok“).',
      values: [['Antwortzeit', 'Bis die API geantwortet hat.'], ['Prüfung', 'Ob die Antwort den erwarteten Inhalt hat.']],
      good: 'Schnelle Antwort, Prüfung erfüllt.', bad: 'Prüfung schlägt fehl oder Antwort bleibt aus.',
      impact: 'Dienste, die auf diese API angewiesen sind (Apps, Integrationen, Automatisierung), funktionieren dann nicht.' },
    en: { what: 'Calls an API and checks the answer: status code, response time and optionally a value in the JSON (e.g. “status” = “ok”).',
      values: [['Response time', 'Until the API answered.'], ['Check', 'Whether the answer has the expected content.']],
      good: 'Fast answer, check passed.', bad: 'Check fails or there is no answer.',
      impact: 'Services that depend on this API (apps, integrations, automation) then do not work.' } },
  ntp: { shape: 'off', unit: 'ms',
    de: { what: 'Fragt einen Zeitserver und vergleicht dessen Zeit mit der Uhr der Probe.',
      values: [['Abweichung', 'Unterschied zwischen Zeitserver und Probe in Millisekunden.'], ['Stratum', 'Wie weit der Server von einer Referenzuhr entfernt ist (1 = direkt).'], ['Antwortzeit', 'Dauer der Abfrage.']],
      good: 'Abweichung nahe 0, gleichbleibendes Stratum.', bad: 'Abweichung wächst oder springt, Server antwortet nicht.',
      impact: 'Falsche Zeit lässt Anmeldungen scheitern (Kerberos, Zwei-Faktor-Codes), Zertifikate ungültig erscheinen und Protokolle nicht mehr zusammenpassen.' },
    en: { what: 'Asks a time server and compares its time with the probe’s clock.',
      values: [['Offset', 'Difference between time server and probe in milliseconds.'], ['Stratum', 'How far the server is from a reference clock (1 = directly).'], ['Response time', 'Duration of the query.']],
      good: 'Offset close to 0, stable stratum.', bad: 'Offset grows or jumps, server does not answer.',
      impact: 'Wrong time makes logins fail (Kerberos, two-factor codes), certificates appear invalid and logs no longer line up.' } },
  dhcp: { shape: 'lat', unit: 'ms',
    de: { what: 'Spielt einen neuen Client im Netz: Die Probe schickt ein DHCP-Discover über die gewählte Netzwerkkarte und wartet auf das Angebot (Offer) des DHCP-Servers. Es wird keine Adresse wirklich bezogen.',
      values: [['Zeit bis zum Angebot', 'Von der Anfrage (Discover) bis zum Angebot (Offer) des Servers – also wie schnell ein Gerät beim Verbinden eine Adresse angeboten bekommt.'], ['DHCP-Server', 'Wer geantwortet hat. Antwortet ein anderer als erwartet, ist ein fremder DHCP-Server im Netz.'], ['Bietet an', 'Angebotene Adresse und Maske.'], ['Gateway, DNS-Server, Lease', 'Was der Server mitgibt: Standard-Gateway, DNS-Server und wie lange die Adresse gilt.']],
      good: 'Wenige Millisekunden, immer der erwartete Server, sinnvolle Werte für Gateway und DNS.', bad: 'Kein Angebot (Zeitüberschreitung), ein fremder Server antwortet, oder die Zeit springt auf Sekunden.',
      impact: 'Ohne DHCP bekommen neue oder neu verbundene Geräte keine Adresse – Handys im WLAN, Laptops nach dem Aufwachen, Drucker nach dem Neustart. Ein fremder DHCP-Server verteilt falsche Adressen und legt Teile des Netzes lahm.' },
    en: { what: 'Plays a new client in the network: the probe sends a DHCP discover over the chosen network card and waits for the offer from the DHCP server. No address is actually taken.',
      values: [['Time to offer', 'From the request (discover) to the server’s offer – i.e. how fast a device is offered an address when connecting.'], ['DHCP server', 'Who answered. If someone other than expected answers, there is a rogue DHCP server in the network.'], ['Offers', 'Offered address and mask.'], ['Gateway, DNS server, lease', 'What the server hands out: default gateway, DNS servers and how long the address is valid.']],
      good: 'A few milliseconds, always the expected server, sensible gateway and DNS values.', bad: 'No offer (timeout), a rogue server answers, or the time jumps to seconds.',
      impact: 'Without DHCP new or reconnecting devices get no address – phones in Wi-Fi, laptops after waking up, printers after a restart. A rogue DHCP server hands out wrong addresses and takes parts of the network down.' } },
  ldap: { shape: 'lat', unit: 'ms',
    de: { what: 'Meldet sich an einem Verzeichnisdienst an (LDAP, z. B. Active Directory) und führt eine Suche aus.',
      values: [['Antwortzeit', 'Dauer von Anmeldung (Bind) und Suche.'], ['Ergebnis', 'Ob Anmeldung und Suche geklappt haben.']],
      good: 'Schnell und erfolgreich.', bad: 'Anmeldung schlägt fehl oder dauert Sekunden.',
      impact: 'Anmeldungen an PCs, WLAN, VPN und Anwendungen hängen am Verzeichnisdienst – wird er langsam, warten alle beim Anmelden.' },
    en: { what: 'Logs in to a directory service (LDAP, e.g. Active Directory) and runs a search.',
      values: [['Response time', 'Duration of login (bind) and search.'], ['Result', 'Whether login and search worked.']],
      good: 'Fast and successful.', bad: 'Login fails or takes seconds.',
      impact: 'Logins to PCs, Wi-Fi, VPN and applications depend on the directory service – if it gets slow, everyone waits when logging in.' } },
  radius: { shape: 'lat', unit: 'ms',
    de: { what: 'Schickt eine Anmeldeanfrage an einen RADIUS-Server (z. B. für WLAN mit 802.1X oder VPN) und misst Antwort und Ergebnis.',
      values: [['Antwortzeit', 'Bis der Server antwortet.'], ['Ergebnis', 'Accept (angenommen) oder Reject (abgelehnt).']],
      good: 'Schnelles Accept mit dem Testkonto.', bad: 'Reject, Zeitüberschreitung oder lange Antwortzeiten.',
      impact: 'Ohne RADIUS kommt niemand ins WLAN mit Firmen-Anmeldung oder ins VPN.' },
    en: { what: 'Sends a login request to a RADIUS server (e.g. for Wi-Fi with 802.1X or VPN) and measures answer and result.',
      values: [['Response time', 'Until the server answers.'], ['Result', 'Accept or Reject.']],
      good: 'A fast accept with the test account.', bad: 'Reject, timeout or long response times.',
      impact: 'Without RADIUS nobody gets into Wi-Fi with company login or into the VPN.' } },
  smtp: { shape: 'lat', unit: 'ms',
    de: { what: 'Verbindet sich mit einem Mailserver, wartet auf die Begrüßung und prüft auf Wunsch STARTTLS – ohne eine Mail zu schicken.',
      values: [['Antwortzeit', 'Bis der Server begrüßt bzw. STARTTLS fertig ist.'], ['Ergebnis', 'Ob der Server bereit ist und verschlüsseln kann.']],
      good: 'Schnelle Begrüßung, STARTTLS klappt.', bad: 'Keine Antwort, Fehler oder abgelaufenes Zertifikat.',
      impact: 'Mails bleiben liegen oder kommen verspätet an; Geräte, die Mails schicken (Scanner, Alarme), melden sich nicht mehr.' },
    en: { what: 'Connects to a mail server, waits for the greeting and optionally checks STARTTLS – without sending a mail.',
      values: [['Response time', 'Until the server greets or STARTTLS is done.'], ['Result', 'Whether the server is ready and can encrypt.']],
      good: 'A fast greeting, STARTTLS works.', bad: 'No answer, errors or an expired certificate.',
      impact: 'Mails get stuck or arrive late; devices that send mails (scanners, alarms) no longer report.' } },
  tcp: { shape: 'lat', unit: 'ms',
    de: { what: 'Prüft, ob ein Port erreichbar ist (TCP-Verbindungsaufbau), z. B. 443 eines Servers oder 3389 für Remote-Desktop.',
      values: [['Verbindungszeit', 'Dauer des Verbindungsaufbaus.'], ['Ergebnis', 'Offen, abgelehnt oder keine Antwort (Firewall).']],
      good: 'Port offen, kurze Verbindungszeit.', bad: 'Abgelehnt oder keine Antwort.',
      impact: 'Der Dienst hinter dem Port ist für die Benutzer nicht erreichbar – auch wenn der Server selbst noch auf Ping antwortet.' },
    en: { what: 'Checks whether a port is reachable (TCP connect), e.g. 443 of a server or 3389 for remote desktop.',
      values: [['Connect time', 'Duration of the connect.'], ['Result', 'Open, refused or no answer (firewall).']],
      good: 'Port open, short connect time.', bad: 'Refused or no answer.',
      impact: 'The service behind the port is not reachable for users – even if the server itself still answers ping.' } },
  ssh: { shape: 'lat', unit: 'ms',
    de: { what: 'Verbindet sich mit einem SSH-Server und wartet auf dessen Kennung (Banner) – ohne sich anzumelden.',
      values: [['Antwortzeit', 'Bis der Server seine Kennung schickt.'], ['Version', 'Die gemeldete SSH-Version.']],
      good: 'Schnelle Antwort mit der erwarteten Version.', bad: 'Keine Antwort oder plötzlich eine andere Version.',
      impact: 'Ohne SSH ist die Fernwartung des Servers nicht möglich; eine unerwartete Version kann auf einen Tausch oder ein Problem hinweisen.' },
    en: { what: 'Connects to an SSH server and waits for its identification (banner) – without logging in.',
      values: [['Response time', 'Until the server sends its identification.'], ['Version', 'The reported SSH version.']],
      good: 'Fast answer with the expected version.', bad: 'No answer or suddenly another version.',
      impact: 'Without SSH remote maintenance of the server is not possible; an unexpected version can point to a replacement or a problem.' } }
};

const L = {
  de: { title: 'Was misst „{0}“?', what: 'Was der Test macht', values: 'Was die Werte bedeuten', good: 'So sieht es gut aus', bad: 'So sieht es schlecht aus', impact: 'Auswirkung', limit: 'Grenze',
    note: 'Grenzwerte, Alarm-Dauer und Entwarn-Dauer stellst du im Test oder im Grenzwert-Profil ein. Ein Alarm entsteht erst, wenn ein Wert länger als die Alarm-Dauer über der Grenze liegt.' },
  en: { title: 'What does “{0}” measure?', what: 'What the test does', values: 'What the values mean', good: 'What good looks like', bad: 'What bad looks like', impact: 'Impact', limit: 'Limit',
    note: 'Limits, alarm delay and clear delay are set in the test or in the threshold profile. An alarm is only raised when a value is above the limit for longer than the alarm delay.' }
};

// Beispielgrafik: gleichmäßige Werte (gut) bzw. mit Ausreißern/Einbruch (schlecht), gestrichelte Grenze
function sample(shape, bad, limitLabel) {
  const W = 260, Hh = 70, n = 40;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const noise = Math.sin(i * 1.7) * 0.5 + Math.cos(i * 0.9) * 0.4;
    let v;
    if (shape === 'thr') v = bad ? (i > 14 && i < 30 ? 32 + noise * 6 : 78 + noise * 4) : 84 + noise * 3;
    else if (shape === 'off') v = bad ? 50 + i * 0.9 + noise * 3 : 50 + noise * 3;
    else v = bad ? (i === 11 || i === 12 || (i > 25 && i < 29) ? 80 + noise * 6 : 22 + noise * 5 + (i > 30 ? (i - 30) * 2 : 0)) : 20 + noise * 3;
    pts.push(Math.max(2, Math.min(98, v)));
  }
  const y = v => Hh - 6 - (v / 100) * (Hh - 12);
  const x = i => 4 + (i / (n - 1)) * (W - 8);
  const lim = shape === 'thr' ? 55 : shape === 'off' ? 72 : 60;
  const path = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const over = v => (shape === 'thr' ? v < lim : v > lim);
  const marks = bad ? pts.map((v, i) => (over(v) ? `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.2" fill="#c48f86"/>` : '')).join('') : '';
  const col = bad ? '#c4a07a' : '#7fae96';
  return `<svg viewBox="0 0 ${W} ${Hh}" class="ph-sample" role="img"><rect x="0" y="0" width="${W}" height="${Hh}" rx="6" fill="rgba(255,255,255,.03)"/>`
    + `<line x1="4" x2="${W - 4}" y1="${y(lim)}" y2="${y(lim)}" stroke="#c48f86" stroke-opacity=".7" stroke-dasharray="4 3" stroke-width="1"/>`
    + `<text x="${W - 6}" y="${y(lim) - 3}" text-anchor="end" font-size="8" fill="#c48f86" fill-opacity=".85">${limitLabel}</text>`
    + `<path d="${path}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round"/>${marks}</svg>`;
}

export function hasTestHelp(kind) { return !!H[kind]; }

// Inhalt des Popups (Elemente), name = Name der Testart
export function testHelpBody(h, kind, lang, name) {
  const e = H[kind];
  if (!e) return null;
  const tx = e[lang === 'en' ? 'en' : 'de'];
  const l = L[lang === 'en' ? 'en' : 'de'];
  const svg = html => { const d = h('div', { class: 'ph-svg' }); d.innerHTML = html; return d; };
  return {
    title: l.title.replace('{0}', name),
    body: h('div', { class: 'probe-help' },
      h('p', { class: 'ph-what' }, tx.what),
      h('div', { class: 'section-title' }, l.values),
      h('dl', { class: 'ph-values' }, tx.values.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      h('div', { class: 'ph-ex' },
        h('div', { class: 'ph-case good' }, h('div', { class: 'ph-case-t' }, l.good), svg(sample(e.shape, false, l.limit)), h('p', {}, tx.good)),
        h('div', { class: 'ph-case bad' }, h('div', { class: 'ph-case-t' }, l.bad), svg(sample(e.shape, true, l.limit)), h('p', {}, tx.bad))),
      h('div', { class: 'ph-impact' }, h('div', { class: 'section-title' }, l.impact), h('p', {}, tx.impact)),
      h('p', { class: 'muted small' }, l.note))
  };
}
