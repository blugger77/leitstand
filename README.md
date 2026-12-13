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
│   └── integrations/
│       ├── index.js
│       ├── json-api.js
│       ├── proxmox.js
│       ├── plex.js
│       ├── portainer.js
│       ├── sabnzbd.js
│       ├── paperless.js
│       └── speedtest-tracker.js
└── public/
    ├── index.html
    ├── style.css
    ├── app.js
    ├── ui.js
    └── tools.js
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

## Bedienung

- **Stift unten rechts** → Anmelden → Bearbeitungsmodus
- Kacheln, Gruppen und Tabs per **Drag & Drop** verschieben
- Kachel anklicken (im Bearbeitungsmodus) → Name, Link, Icon, Überwachung, Integration
- **Design**: Akzentfarbe, Hintergrund (Bild/MP4/WebM hochladen), Abdunklung, Milchglas, Deckkraft, Schatten, Wetter-Ort
- **Import**: `settings.yaml`, `services.yaml`, `bookmarks.yaml` aus GetHomepage. Widgets werden verschlüsselt gemerkt
  und bei der Kachel angezeigt, bis die passende Integration zugeordnet ist.
- **Suche**: einfach lostippen, Pfeiltasten und Enter. Ohne Treffer → Websuche.

## Icons

- Name aus den Dashboard-Icons: `proxmox`, `plex.png`, `pi-hole`
- Material Design Icons: `mdi-router-wireless`
- Simple Icons: `si-ubiquiti`
- Eigene URL: `https://…/icon.png`

## Überwachung

- **HTTP**: Antwort unter 400 sowie 401/403 gilt als erreichbar. Für selbst signierte Zertifikate „Zertifikat nicht prüfen“ aktivieren.
- **Ping**: ICMP-Ping auf den Host (Docker erlaubt das standardmäßig).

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
