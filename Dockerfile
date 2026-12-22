FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY server ./server
COPY public ./public
# DNS-Agent und Installationsskripte (Download im Netzplan, Agent-Update auf Knopfdruck)
COPY deploy/dns ./deploy/dns
# Probe-Agent und Installationsskripte (Einrichtung mit Einmalcode, Agent-Update)
COPY deploy/probe ./deploy/probe

# Aktuelle MAC-Herstellerliste mitliefern (wird zur Laufzeit monatlich aktualisiert).
# Schlägt der Download fehl, wird der Build trotzdem fertig – der Server lädt die Liste dann selbst.
RUN node server/oui.js /app/oui.tsv || echo "OUI-Liste nicht geladen"

VOLUME /data
EXPOSE 3000

HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/index.html >/dev/null || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
