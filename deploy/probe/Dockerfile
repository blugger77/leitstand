# Leitstand Probe als Docker-Container – z. B. auf Opengear Operations Manager (OM1200/OM2200), einem NAS oder
# jedem anderen Docker-Host. Gebaut von GitHub Actions als ghcr.io/blugger77/leitstand-probe (amd64 und arm64).
#
#   docker run -d --name leitstand-probe --restart unless-stopped --network host --cap-add NET_RAW \
#     -v leitstand-probe:/data -e LEITSTAND_URL='https://leitstand.example' -e LEITSTAND_CODE='<CODE>' \
#     ghcr.io/blugger77/leitstand-probe:latest
#
# Der Agent läuft im Container als eigener Benutzer ohne root und bekommt nur das Recht CAP_NET_RAW (Ping,
# Traceroute, DHCP-Test) – wie der systemd-Dienst. Schlüssel und Messpuffer liegen im Volume /data.
FROM debian:trixie-slim

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 iputils-ping mtr-tiny traceroute iproute2 ca-certificates snmp openssh-client tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --home-dir /data --shell /usr/sbin/nologin leitstand-probe \
 && install -d -o leitstand-probe -g leitstand-probe -m 0755 /opt/leitstand-probe \
 && install -d -o leitstand-probe -g leitstand-probe -m 0700 /data

# Agent gehört dem Probe-Benutzer: so kann er sich wie im LXC selbst aktualisieren (Neustart über --restart)
COPY --chown=leitstand-probe:leitstand-probe --chmod=0755 probe-agent.py /opt/leitstand-probe/probe-agent.py
COPY --chmod=0755 docker-entrypoint.sh /usr/local/bin/leitstand-probe
RUN ln -s /usr/local/bin/leitstand-probe /usr/local/bin/probe-info

ENV LANG=C.UTF-8 \
    LEITSTAND_PROBE_DIR=/data \
    LEITSTAND_PROBE_DATA=/data \
    PYTHONUNBUFFERED=1

VOLUME /data
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/leitstand-probe"]
CMD ["run"]
