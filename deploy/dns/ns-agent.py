#!/usr/bin/env python3
"""
Leitstand DNS-Agent für BIND9 (ns1 = Primary, ns2 = Secondary).

Der Agent läuft neben BIND im selben Container (LXC oder später Docker) und
 - erzeugt die BIND-Konfiguration aus einer Einstellungsdatei (settings.json),
 - legt Zonen an bzw. entfernt sie (nur Primary; der Secondary folgt über die Catalog-Zone),
 - liefert Status und Statistik (BIND-Statistikkanal),
 - sichert Konfiguration und Zonen als .tar.gz und spielt Sicherungen geprüft wieder ein
   (bei Fehlern automatisch zurück zum vorherigen Stand).

Einträge in den Zonen (A, AAAA, PTR, CNAME …) liest und schreibt der Agent für den Leitstand
per Zonentransfer (AXFR) und Dynamic DNS (RFC 2136), beides mit dem TSIG-Schlüssel „leitstand“.
So braucht der Leitstand nur den Agenten (HTTPS) zu erreichen, nicht Port 53.
Der Agent lässt sich vom Leitstand aus aktualisieren (neue Version hochladen, Agent startet neu).

Nur Python-Standardbibliothek. Aufrufe:
  ns-agent.py init  --role primary|secondary …   Erstinstallation (Schlüssel, Token, Zertifikat, Konfiguration)
  ns-agent.py render                              Konfiguration neu erzeugen und prüfen (ohne Neuladen)
  ns-agent.py serve                               HTTPS-API starten
  ns-agent.py token                               neues API-Token erzeugen (altes wird ungültig)
  ns-agent.py info [--secrets]                    Zugangsdaten anzeigen (URL, Fingerabdruck; mit --secrets auch ns-xfer)
  ns-agent.py cert [--ip IP] [--hostname NAME]    neues Zertifikat (z. B. nach IP-Wechsel, Umbenennen) – neuer Fingerabdruck
  ns-agent.py allow --clients NETZE | --clear     Agent nur für bestimmte Adressen (z. B. die Leitstand-IP)
  ns-agent.py check                               Konfiguration prüfen und Status anzeigen
"""

import argparse
import contextlib
import base64
import datetime
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = '1.7.0'
CONF_DIR = os.environ.get('LEITSTAND_DNS_DIR', '/etc/leitstand-dns')
AGENT_FILE = os.path.join(CONF_DIR, 'agent.json')
SETTINGS_FILE = os.path.join(CONF_DIR, 'settings.json')
CATALOG = 'catalog.leitstand'
LOCK = threading.Lock()

# Standardwerte für Debian/Ubuntu-BIND
AGENT_DEFAULTS = {
    'listen': '0.0.0.0',
    'port': 9053,
    'cert': os.path.join(CONF_DIR, 'agent.crt'),
    'key': os.path.join(CONF_DIR, 'agent.key'),
    'etc_dir': '/etc/bind',
    'lib_dir': '/var/lib/bind',
    'cache_dir': '/var/cache/bind',
    'named_conf': '/etc/bind/named.conf',
    'checkconf': ['named-checkconf'],
    'checkzone': ['named-checkzone'],
    'rndc': ['rndc'],
    'service_start': ['systemctl', 'start', 'named'],
    'service_stop': ['systemctl', 'stop', 'named'],
    'allowed_clients': [],
    'backup_dir': '/var/backups/leitstand-dns',
    'dig': ['dig'],
    'nsupdate': ['nsupdate'],
    'agent_restart': ['systemctl', 'restart', 'leitstand-dns-agent'],
    'log_dir': '/var/log/named',                       # Abfrage-Log (BIND schreibt, Agent liest)
    'blocklist_dir': '/var/lib/leitstand-dns/blocklists',  # heruntergeladene Listen
}

SETTINGS_DEFAULTS = {
    'role': 'primary',
    'hostname': 'ns1',
    'listen': ['any'],
    'listen_v6': ['any'],
    'port': 53,
    'allow_query': ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.1', '::1', 'fc00::/7'],
    'allow_recursion': ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.1', '::1', 'fc00::/7'],
    'recursion': True,
    'forwarders': [],
    'forward_only': False,
    'forward_zones': [],
    'dnssec_validation': 'auto',
    'max_cache_mb': 256,      # Obergrenze für den Cache (BIND nimmt sonst bis zu 90 % des Arbeitsspeichers)
    'nameservers': [],        # [{"name": "ns1.my.home.", "ip": "192.168.11.53"}, …] – NS-Einträge neuer Zonen
    'primary': None,          # Secondary: {"ip": "…", "port": 53}
    'secondaries': [],        # Primary: [{"ip": "…", "port": 53}, …] – NOTIFY und Zonentransfer
    'zones': [],              # Primary: [{"name": "my.home", "ttl": 3600}, …]
    'soa': {'refresh': 3600, 'retry': 900, 'expire': 1209600, 'minimum': 3600, 'rname': 'hostmaster'},
    'default_ttl': 3600,
    'stats_port': 8053,
    # nur für Sonderfälle/Tests: eigene rndc-Steuerung, PID-Datei, Absenderadresse für NOTIFY/Transfers
    'controls': None,         # {"ip": "127.0.0.1", "port": 953}
    'pid_file': None,
    'transfer_source': None,
    # Abfrage-Log (wer hat was gefragt) und Filter (Blocklisten über RPZ)
    'query_log': False,
    'blocking': {
        'enabled': False,
        'mode': 'nxdomain',       # nxdomain (Name gibt es nicht) | null (0.0.0.0 / ::)
        'subdomains': True,       # auch alle Unternamen sperren
        'lists': [],              # [{"url": "https://…", "name": "…", "enabled": true}]
        'deny': [],               # eigene gesperrte Namen
        'allow': [],              # immer erlaubt (auch wenn eine Liste sie sperrt)
        'bypass': [],             # Clients (IP/Netz) ohne Filter
        'update_hours': 24,
    },
}


# ---------------------------------------------------------------- Hilfen

def load_json(path, defaults):
    data = {}
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    out = json.loads(json.dumps(defaults))
    out.update(data)
    return out


def save_json(path, data, mode=0o600):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f'{path}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write('\n')
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def agent_cfg():
    return load_json(AGENT_FILE, AGENT_DEFAULTS)


def settings():
    return load_json(SETTINGS_FILE, SETTINGS_DEFAULTS)


def run(cmd, timeout=30, check=False, input_bytes=None):
    p = subprocess.run(cmd, capture_output=True, timeout=timeout, input=input_bytes)
    out = (p.stdout + p.stderr).decode('utf-8', 'replace').strip()
    if check and p.returncode != 0:
        raise AgentError(f'{" ".join(cmd[:2])}: {out or p.returncode}')
    return p.returncode, out


class AgentError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


def fqdn(name):
    name = str(name or '').strip().lower()
    if not name:
        raise AgentError('Name fehlt')
    return name if name.endswith('.') else f'{name}.'


ZONE_RE = re.compile(r'^(?=.{1,253}\.?$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.?$')


def zone_name(name):
    z = str(name or '').strip().lower().rstrip('.')
    if not z or not ZONE_RE.match(z) or z == CATALOG:
        raise AgentError(f'Ungültiger Zonenname: {name}')
    return z


def ip_ok(value):
    try:
        ipaddress.ip_address(str(value).strip())
        return str(value).strip()
    except ValueError:
        raise AgentError(f'Ungültige IP-Adresse: {value}')


def acl_item(value):
    v = str(value).strip()
    if v in ('any', 'none', 'localhost', 'localnets'):
        return v
    try:
        ipaddress.ip_network(v, strict=False)
        return v
    except ValueError:
        raise AgentError(f'Ungültiges Netz in der Liste: {value}')


def tsig_secret():
    return base64.b64encode(secrets.token_bytes(32)).decode()


def zone_file(cfg, zone):
    return os.path.join(cfg['lib_dir'], 'leitstand', f'{zone}.db')


def serial_now():
    return int(datetime.datetime.now().strftime('%Y%m%d') + '01')


def endpoint(e):
    """{"ip": …, "port": …} → '1.2.3.4 port 53'"""
    if isinstance(e, str):
        e = {'ip': e}
    return f'{ip_ok(e["ip"])} port {int(e.get("port") or 53)}'


# ---------------------------------------------------------------- Konfiguration erzeugen

def render_files(cfg, st):
    """Liefert {Pfad: Inhalt} für alle von uns verwalteten Dateien."""
    etc = cfg['etc_dir']
    lib = cfg['lib_dir']
    ls_etc = os.path.join(etc, 'leitstand')
    head = '// Von Leitstand erzeugt – nicht von Hand ändern, Einstellungen kommen aus dem Netzplan.\n'
    # localhost immer: der Agent fragt den eigenen Server (Seriennummern, Zonentransfer, Updates)
    q = ' '.join(['localhost;'] + [f'{acl_item(x)};' for x in st['allow_query'] if x != 'localhost'])
    r = ' '.join(f'{acl_item(x)};' for x in st['allow_recursion']) or 'none;'
    port = int(st['port'])
    listen = ' '.join(f'{x};' for x in (st['listen'] or ['any']))
    listen6 = ' '.join(f'{x};' for x in (st['listen_v6'] or ['none']))
    o = [head,
         f'include "{os.path.join(ls_etc, "keys.conf")}";\n',
         f'acl "ls-query" {{ {q} }};',
         f'acl "ls-recursion" {{ {r} }};\n',
         'options {',
         f'    directory "{cfg["cache_dir"]}";',
         f'    listen-on port {port} {{ {listen} }};',
         f'    listen-on-v6 port {port} {{ {listen6} }};',
         '    allow-query { ls-query; };',
         f'    recursion {"yes" if st["recursion"] else "no"};',
         '    allow-recursion { ls-recursion; };',
         '    allow-transfer { none; };',
         f'    dnssec-validation {st["dnssec_validation"]};',
         f'    max-cache-size {int(st.get("max_cache_mb") or 256)}m;',
         '    zone-statistics yes;',
         '    version "not disclosed";']
    if st['forwarders']:
        o.append(f'    forwarders {{ {" ".join(ip_ok(x) + ";" for x in st["forwarders"])} }};')
        o.append(f'    forward {"only" if st["forward_only"] else "first"};')
    if st.get('pid_file'):
        o.append(f'    pid-file "{st["pid_file"]}";')
    if st.get('transfer_source'):
        o.append(f'    transfer-source {ip_ok(st["transfer_source"])};')
        o.append(f'    notify-source {ip_ok(st["transfer_source"])};')
    bl = blocking_cfg(st)
    active = blocking_active(st)
    if active:
        o.append(f'    response-policy {{ zone "{RPZ_ALLOW}" policy given; zone "{RPZ_BLOCK}" policy given; }} qname-wait-recurse no break-dnssec yes;')
    if st.get('query_log'):
        o.append('    querylog yes;')
    if st['role'] == 'secondary':
        p = st.get('primary') or {}
        o += ['    allow-new-zones yes;',
              '    catalog-zones {',
              f'        zone "{CATALOG}" default-primaries {{ {endpoint(p)} key "ns-xfer"; }}',
              f'            zone-directory "{os.path.join(lib, "leitstand", "catz")}" in-memory no;',
              '    };']
    o.append('};\n')
    o.append(f'statistics-channels {{ inet 127.0.0.1 port {int(st["stats_port"])} allow {{ 127.0.0.1; }}; }};')
    if st.get('query_log') or active:
        # Abfragen und Filter-Treffer in eine gemeinsame Datei (zeitlich geordnet), der Agent liest sie aus
        log = os.path.join(cfg['log_dir'], QUERY_LOG)
        o += ['', 'logging {',
              f'    channel ls_queries {{ file "{log}" versions 3 size 20m; print-time iso8601-utc; severity info; }};',
              '    channel ls_default { syslog daemon; severity info; };',
              '    category default { ls_default; };',
              f'    category queries {{ {"ls_queries" if st.get("query_log") else "null"}; }};',
              '    category rpz { ls_queries; };',
              '    category lame-servers { null; };',
              '};']
    if st.get('controls'):
        c = st['controls']
        o.append(f'\ninclude "{os.path.join(etc, "rndc.key")}";')
        o.append(f'controls {{ inet {ip_ok(c["ip"])} port {int(c["port"])} allow {{ localhost; }} keys {{ "rndc-key"; }}; }};')
    files = {os.path.join(ls_etc, 'options.conf'): '\n'.join(o) + '\n'}

    # Zonen
    z = [head]
    for fz in st['forward_zones']:
        name = zone_name(fz['name'])
        fw = ' '.join(ip_ok(x) + ';' for x in fz.get('forwarders') or [])
        if not fw:
            continue
        mode = 'first' if fz.get('mode') == 'first' else 'only'
        z.append(f'zone "{name}" {{ type forward; forward {mode}; forwarders {{ {fw} }}; }};')
    if st['role'] == 'primary':
        notify = ' '.join(f'{endpoint(s)} key "ns-xfer";' for s in st['secondaries'])
        notify_line = f'notify explicit; also-notify {{ {notify} }};' if notify else 'notify no;'
        z.append(f'\nzone "{CATALOG}" {{\n    type primary;\n    file "{zone_file(cfg, CATALOG)}";\n'
                 f'    allow-query {{ localhost; key "ns-xfer"; }};\n    allow-transfer {{ key "ns-xfer"; }};\n    {notify_line}\n}};')
        for zz in st['zones']:
            name = zone_name(zz['name'])
            z.append(f'\nzone "{name}" {{\n    type primary;\n    file "{zone_file(cfg, name)}";\n'
                     f'    allow-update {{ key "leitstand"; }};\n    allow-transfer {{ key "ns-xfer"; key "leitstand"; }};\n'
                     f'    {notify_line}\n}};')
    else:
        p = st.get('primary') or {}
        z.append(f'\nzone "{CATALOG}" {{\n    type secondary;\n    file "{zone_file(cfg, CATALOG)}";\n'
                 f'    primaries {{ {endpoint(p)} key "ns-xfer"; }};\n    allow-query {{ localhost; }};\n}};')
    if active:
        for rz in (RPZ_ALLOW, RPZ_BLOCK):
            z.append(f'\nzone "{rz}" {{\n    type primary;\n    file "{zone_file(cfg, rz)}";\n'
                     f'    allow-query {{ localhost; }};\n    allow-transfer {{ none; }};\n    notify no;\n}};')
    files[os.path.join(ls_etc, 'zones.conf')] = '\n'.join(z) + '\n'
    # RPZ-Zonen müssen existieren, bevor BIND sie lädt (Inhalt baut build_rpz)
    if active:
        for rz in (RPZ_ALLOW, RPZ_BLOCK):
            if not os.path.exists(zone_file(cfg, rz)):
                files[zone_file(cfg, rz)] = rpz_header(st, rz)
    return files


def catalog_content(st, path=None):
    """Catalog-Zone (Version 2): listet alle Zonen des Primary für den Secondary.
    Die Seriennummer steigt bei jeder Änderung – auch bei mehreren Änderungen in derselben Sekunde."""
    prev = 0
    if path and os.path.exists(path):
        m = re.search(r'SOA\s+\S+\s+\S+\s+\(\s*(\d+)', open(path, encoding='utf-8').read())
        prev = int(m.group(1)) if m else 0
    serial = max(int(time.time()), prev + 1) % 4294967296
    lines = ['$TTL 3600',
             f'@ IN SOA invalid. invalid. ( {serial} 3600 600 2419200 3600 )',
             '@ IN NS invalid.',
             'version IN TXT "2"']
    for zz in st['zones']:
        name = zone_name(zz['name'])
        label = hashlib.sha1(name.encode()).hexdigest()
        lines.append(f'{label}.zones IN PTR {name}.')
    return '\n'.join(lines) + '\n'


def _catalog_members(text):
    return sorted(re.findall(r'IN PTR (\S+)', text))


def new_zone_content(st, zone, ttl):
    ns = st['nameservers'] or [{'name': f'{st["hostname"]}.{zone}.', 'ip': None}]
    soa = st['soa']
    mname = fqdn(ns[0]['name'])
    rname = f'{soa.get("rname", "hostmaster")}.{zone}.'
    lines = [f'$TTL {int(ttl)}',
             f'@ IN SOA {mname} {rname} ( {serial_now()} {int(soa["refresh"])} {int(soa["retry"])} {int(soa["expire"])} {int(soa["minimum"])} )']
    for n in ns:
        lines.append(f'@ IN NS {fqdn(n["name"])}')
    # Glue: Namen des Nameservers innerhalb der Zone brauchen eine Adresse in der Zone
    for n in ns:
        name = fqdn(n['name'])
        if n.get('ip') and (name == f'{zone}.' or name.endswith(f'.{zone}.')):
            rel = name[:-(len(zone) + 2)] if name != f'{zone}.' else '@'
            rtype = 'AAAA' if ':' in n['ip'] else 'A'
            lines.append(f'{rel} IN {rtype} {ip_ok(n["ip"])}')
    return '\n'.join(lines) + '\n'


def checkconf(cfg, zones=True):
    cmd = list(cfg['checkconf']) + (['-z'] if zones else []) + [cfg['named_conf']]
    return run(cmd, timeout=60)


def rndc(cfg, *args, check=True, timeout=30):
    return run(list(cfg['rndc']) + list(args), timeout=timeout, check=check)


def apply_config(cfg, st, reload=True, new_zones=()):
    """Dateien schreiben, prüfen, BIND neu konfigurieren – bei Fehlern alles zurück."""
    files = render_files(cfg, st)
    if st['role'] == 'primary':
        cat_path = zone_file(cfg, CATALOG)
        new_cat = catalog_content(st, cat_path)
        # nur neu schreiben, wenn sich die Zonenliste geändert hat (sonst unnötige Transfers)
        old_cat = open(cat_path, encoding='utf-8').read() if os.path.exists(cat_path) else ''
        if _catalog_members(old_cat) != _catalog_members(new_cat) or not old_cat:
            files[cat_path] = new_cat
    created = []
    for z, ttl in new_zones:
        path = zone_file(cfg, z)
        if not os.path.exists(path):
            files[path] = new_zone_content(st, z, ttl)
            created.append(path)
    catz = os.path.join(cfg['lib_dir'], 'leitstand', 'catz')
    os.makedirs(catz, exist_ok=True)
    _bind_owned(os.path.join(catz, '.'))
    old = {}
    for path, content in files.items():
        old[path] = open(path, encoding='utf-8').read() if os.path.exists(path) else None
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)
        if os.path.abspath(path).startswith(os.path.abspath(cfg['lib_dir']) + os.sep):
            _bind_owned(path)          # Zonen: BIND schreibt (dynamische Updates, Journal)
        else:
            _root_bind_readable(path)  # Konfiguration: root gehört sie, BIND liest nur
    code, out = checkconf(cfg, zones=True)
    if code != 0:
        _restore(old)
        raise AgentError(f'Konfiguration fehlerhaft – nichts übernommen: {out}')
    if reload:
        code, out = rndc(cfg, 'reconfig', check=False)
        if code != 0:
            _restore(old)
            rndc(cfg, 'reconfig', check=False)
            raise AgentError(f'BIND hat die Konfiguration abgelehnt – zurückgesetzt: {out}')
        if st['role'] == 'primary':
            rndc(cfg, 'reload', CATALOG, check=False)
        # „querylog“ übernimmt BIND bei reconfig nicht – ausdrücklich schalten
        rndc(cfg, 'querylog', 'on' if st.get('query_log') else 'off', check=False)
    return {'written': sorted(files), 'created_zones': created}


def _restore(old):
    for path, content in old.items():
        if content is None:
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
        else:
            with open(path, 'w', encoding='utf-8') as f:
                f.write(content)


def _root_bind_readable(path):
    try:
        import grp
        gid = grp.getgrnam('bind').gr_gid
        os.chown(path, 0, gid)
        os.chown(os.path.dirname(path), 0, gid)
        os.chmod(path, 0o640 if path.endswith('keys.conf') else 0o644)
    except (KeyError, PermissionError, ImportError):
        pass


def _bind_owned(path):
    """Zonendateien müssen für BIND (Benutzer bind) beschreibbar sein (dynamische Updates, Journal)."""
    try:
        import pwd
        import grp
        uid = pwd.getpwnam('bind').pw_uid
        gid = grp.getgrnam('bind').gr_gid
        os.chown(path, uid, gid)
        os.chown(os.path.dirname(path), uid, gid)
    except (KeyError, PermissionError, ImportError):
        pass


# ---------------------------------------------------------------- Status, Statistik

def soa_serial(st, zone):
    """SOA-Seriennummer über eine DNS-Abfrage an den eigenen Server (ohne externe Werkzeuge)."""
    host = '127.0.0.1'
    if st['listen'] and st['listen'][0] not in ('any', 'none'):
        host = st['listen'][0]
    try:
        return _query_soa(host, int(st['port']), zone)
    except OSError:
        return None


def _query_soa(host, port, zone):
    qid = secrets.randbelow(65535)
    q = qid.to_bytes(2, 'big') + b'\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00'
    for label in zone.rstrip('.').split('.'):
        q += bytes([len(label)]) + label.encode()
    q += b'\x00\x00\x06\x00\x01'  # SOA IN
    with socket.socket(socket.AF_INET6 if ':' in host else socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(2)
        s.sendto(q, (host, port))
        data, _ = s.recvfrom(4096)
    if int.from_bytes(data[6:8], 'big') == 0:
        return None
    # Frage überspringen, erste Antwort lesen
    pos = 12
    while data[pos] != 0:
        pos += data[pos] + 1
    pos += 5
    pos = _skip_name(data, pos)
    pos += 10  # type, class, ttl, rdlength
    pos = _skip_name(data, pos)
    pos = _skip_name(data, pos)
    return int.from_bytes(data[pos:pos + 4], 'big')


def _skip_name(data, pos):
    while True:
        b = data[pos]
        if b == 0:
            return pos + 1
        if b & 0xC0 == 0xC0:
            return pos + 2
        pos += b + 1


def bind_stats(st):
    url = f'http://127.0.0.1:{int(st["stats_port"])}/json/v1'
    with urllib.request.urlopen(url, timeout=5) as r:
        return json.loads(r.read().decode())


def _resolver_stats(raw):
    """Resolver und Cache über alle Views summieren: Antwortzeiten der Weiterleitung, DNSSEC, Cache-Treffer."""
    rtt, val, cache = {}, {'ok': 0, 'fail': 0}, {'hits': 0, 'misses': 0}
    for view in (raw.get('views') or {}).values():
        res = view.get('resolver') or {}
        rs = res.get('stats') or {}
        for k, v in rs.items():
            if k.startswith('QryRTT'):
                rtt[k[6:]] = rtt.get(k[6:], 0) + int(v)
        val['ok'] += int(rs.get('ValOk', 0)) + int(rs.get('ValNegOk', 0))
        val['fail'] += int(rs.get('ValFail', 0))
        cs = res.get('cachestats') or {}
        cache['hits'] += int(cs.get('QueryHits', 0))
        cache['misses'] += int(cs.get('QueryMisses', 0))
    return rtt, val, cache


def _dir_size(path, limit=200000):
    total = 0
    n = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            n += 1
            if n > limit:
                return total
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total


def system_stats(cfg):
    """CPU, Speicher, Netz und Platten des Containers – Zählerstände, die Raten rechnet der Leitstand."""
    out = {'hz': os.sysconf('SC_CLK_TCK') if hasattr(os, 'sysconf') else 100, 'ncpu': os.cpu_count() or 1}
    try:
        with open('/proc/stat') as f:
            parts = f.readline().split()[1:]
        ticks = [int(x) for x in parts]
        out['cpu_total'] = sum(ticks[:8])
        out['cpu_idle'] = ticks[3] + (ticks[4] if len(ticks) > 4 else 0)
    except (OSError, ValueError, IndexError):
        pass
    try:
        with open('/proc/loadavg') as f:
            out['load'] = [float(x) for x in f.read().split()[:3]]
    except (OSError, ValueError):
        pass
    try:
        mem = {}
        with open('/proc/meminfo') as f:
            for line in f:
                k, v = line.split(':', 1)
                mem[k] = int(v.split()[0]) * 1024
        out['mem_total'] = mem.get('MemTotal')
        out['mem_avail'] = mem.get('MemAvailable', mem.get('MemFree'))
    except (OSError, ValueError):
        pass
    # BIND selbst: CPU-Ticks und Speicher des named-Prozesses
    try:
        for pid in os.listdir('/proc'):
            if not pid.isdigit():
                continue
            try:
                with open(f'/proc/{pid}/comm') as f:
                    if f.read().strip() != 'named':
                        continue
                with open(f'/proc/{pid}/stat') as f:
                    fields = f.read().rsplit(')', 1)[1].split()
                out['named_ticks'] = int(fields[11]) + int(fields[12])
                with open(f'/proc/{pid}/status') as f:
                    for line in f:
                        if line.startswith('VmRSS:'):
                            out['named_rss'] = int(line.split()[1]) * 1024
                break
            except (OSError, ValueError, IndexError):
                continue
    except OSError:
        pass
    try:
        rx = tx = rxp = txp = 0
        with open('/proc/net/dev') as f:
            for line in f.readlines()[2:]:
                name, data = line.split(':', 1)
                if name.strip() == 'lo':
                    continue
                v = data.split()
                rx += int(v[0]); rxp += int(v[1]); tx += int(v[8]); txp += int(v[9])
        out.update({'rx': rx, 'tx': tx, 'rxp': rxp, 'txp': txp})
    except (OSError, ValueError, IndexError):
        pass
    try:
        fs = os.statvfs('/')
        out['disk_total'] = fs.f_blocks * fs.f_frsize
        out['disk_free'] = fs.f_bavail * fs.f_frsize
    except OSError:
        pass
    # Was Platz braucht: Abfrage-Logs, BIND-Daten, Sicherungen (höchstens alle 10 Minuten neu gezählt)
    now = time.time()
    if now - SIZE_CACHE.get('at', 0) > 600:
        SIZE_CACHE['sizes'] = {k: _dir_size(cfg[d]) for k, d in (('logs', 'log_dir'), ('data', 'lib_dir'), ('backups', 'backup_dir')) if cfg.get(d) and os.path.isdir(cfg[d])}
        SIZE_CACHE['at'] = now
    out['sizes'] = SIZE_CACHE.get('sizes', {})
    return out


SIZE_CACHE = {}


def stats_summary(raw, cfg=None):
    """Kurzfassung des BIND-Statistikkanals: Anfragen, Antwortcodes, Typen, je Zone."""
    ns = raw.get('nsstats', {})
    rtt, val, cache = _resolver_stats(raw)
    zones = {}
    for view in (raw.get('views') or {}).values():
        for z in view.get('zones') or []:
            if z.get('type') == 'builtin' or z.get('name') in ('.', 'localhost', '0.in-addr.arpa', '127.in-addr.arpa', '255.in-addr.arpa', '_bind') or str(z.get('name', '')).endswith('rpz.leitstand'):
                continue
            rc = z.get('rcodes') or {}
            zones[z['name']] = {'type': z.get('type'), 'serial': z.get('serial'), 'queries': sum(int(v) for v in (z.get('qtypes') or {}).values()) or sum(int(v) for v in rc.values()),
                                'rcodes': rc}
    return {
        'boot_time': raw.get('boot-time'), 'current_time': raw.get('current-time'), 'version': raw.get('version'),
        'requests': int(ns.get('Requestv4', 0)) + int(ns.get('Requestv6', 0)),
        'udp': int(ns.get('QryUDP', 0)), 'tcp': int(ns.get('QryTCP', 0)),
        'recursion': int(ns.get('QryRecursion', 0)),
        'success': int(ns.get('QrySuccess', 0)), 'nxdomain': int(ns.get('QryNXDOMAIN', 0)),
        'servfail': int(ns.get('QrySERVFAIL', 0)), 'refused': int((raw.get('rcodes') or {}).get('REFUSED', 0)),
        'rcodes': raw.get('rcodes') or {}, 'qtypes': raw.get('qtypes') or {},
        'updates': {k: int(v) for k, v in ns.items() if k.startswith('Update')},
        'xfers': {k: int(v) for k, v in ns.items() if 'Xfr' in k or 'AXFR' in k or 'IXFR' in k},
        'zones': zones,
        'rtt': rtt, 'dnssec': val, 'cache': cache,
        'sys': system_stats(cfg) if cfg else None,
    }


def status(cfg, st):
    code, out = rndc(cfg, 'status', check=False, timeout=10)
    running = code == 0
    zone_names = [zone_name(z['name']) for z in st['zones']] if st['role'] == 'primary' else []
    if st['role'] == 'secondary':
        catz = os.path.join(cfg['lib_dir'], 'leitstand', 'catz')
        try:
            stats = bind_stats(st)
            for view in (stats.get('views') or {}).values():
                for z in view.get('zones') or []:
                    if z.get('type') == 'secondary' and z.get('name') != CATALOG:
                        zone_names.append(z['name'])
        except OSError:
            pass
        zone_names = sorted(set(zone_names))
    # Läuft das Mitschreiben der Abfragen wirklich? („querylog“ geht z. B. nach einem Neustart oder einem
    # fehlgeschlagenen rndc verloren) – wenn eingeschaltet, aber aus: gleich wieder einschalten
    qlog = None
    if running:
        m = re.search(r'query logging is (ON|OFF)', out)
        qlog = (m.group(1) == 'ON') if m else None
        if st.get('query_log') and qlog is False:
            if rndc(cfg, 'querylog', 'on', check=False)[0] == 0:
                qlog = True
    _, named_v = run(['named', '-v'], check=False)
    return {
        'agent': VERSION, 'role': st['role'], 'hostname': st['hostname'] or socket.gethostname(),
        'bind': named_v, 'running': running, 'rndc': out.splitlines()[:12] if running else out,
        'zones': [{'name': z, 'serial': soa_serial(st, z) if running else None} for z in zone_names],
        'forwarders': st['forwarders'], 'forward_zones': st['forward_zones'],
        'primary': st.get('primary'), 'secondaries': st['secondaries'], 'nameservers': st['nameservers'],
        'query_log': bool(st.get('query_log')), 'querylog_active': qlog,
        'blocking': {'enabled': blocking_cfg(st)['enabled'], 'paused_until': paused_until(st), 'count': BL_STATE['count'], 'last': BL_STATE['last'], 'running': BL_STATE['running'], 'error': BL_STATE['error'], 'need_mb': BL_STATE.get('need_mb')},
    }


# ---------------------------------------------------------------- Sicherung / Wiederherstellung

BACKUP_PARTS = ('etc_dir', 'lib_dir')


def make_backup(cfg, st):
    if st['role'] == 'primary':
        # dynamische Änderungen (Journal) in die Zonendateien schreiben, damit die Sicherung vollständig ist
        rndc(cfg, 'sync', '-clean', check=False, timeout=60)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        meta = {'agent': VERSION, 'role': st['role'], 'hostname': st['hostname'], 'created': datetime.datetime.now().isoformat(timespec='seconds')}
        data = json.dumps(meta, indent=2).encode()
        info = tarfile.TarInfo('leitstand-backup.json')
        info.size = len(data)
        info.mtime = int(time.time())
        tar.addfile(info, io.BytesIO(data))
        for part in BACKUP_PARTS:
            tar.add(cfg[part], arcname=part)
        tar.add(CONF_DIR, arcname='agent_dir', filter=lambda ti: None if ti.name.endswith(('agent.key', 'agent.json')) else ti)
    return buf.getvalue()


def _safe_members(tar):
    for m in tar.getmembers():
        n = m.name
        if n.startswith('/') or '..' in n.split('/') or m.issym() and ('..' in (m.linkname or '') or (m.linkname or '').startswith('/')):
            raise AgentError(f'Unzulässiger Pfad in der Sicherung: {n}')
        if not (n == 'leitstand-backup.json' or n.split('/')[0] in (*BACKUP_PARTS, 'agent_dir')):
            raise AgentError(f'Unbekannter Inhalt in der Sicherung: {n}')
        yield m


def restore_backup(cfg, data):
    try:
        tar = tarfile.open(fileobj=io.BytesIO(data), mode='r:gz')
    except tarfile.TarError:
        raise AgentError('Keine gültige Sicherung (.tar.gz erwartet)')
    with tar:
        members = list(_safe_members(tar))
        if not any(m.name == 'leitstand-backup.json' for m in members):
            raise AgentError('Keine Leitstand-DNS-Sicherung')
        meta = json.load(tar.extractfile('leitstand-backup.json'))
        cur = settings()
        if meta.get('role') and meta['role'] != cur['role']:
            raise AgentError(f'Sicherung stammt von einem {meta["role"]} – dieser Server ist {cur["role"]}')
        # Seriennummern vorher merken: der Secondary übernimmt nur höhere – die Sicherung kann ältere enthalten
        old_serials = {}
        if cur['role'] == 'primary':
            for z in cur['zones']:
                old_serials[zone_name(z['name'])] = soa_serial(cur, zone_name(z['name'])) or 0
        # aktuellen Stand sichern (für den Rückweg)
        os.makedirs(cfg['backup_dir'], exist_ok=True)
        before = make_backup(cfg, cur)
        stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
        before_path = os.path.join(cfg['backup_dir'], f'vor-wiederherstellung-{stamp}.tar.gz')
        with open(before_path, 'wb') as f:
            f.write(before)
        run(cfg['service_stop'], check=False, timeout=60)
        _wait_stopped(cfg)
        try:
            _extract(cfg, tar, members)
            if cur['role'] == 'primary':
                _bump_serials(cfg, old_serials)
            code, out = checkconf(cfg, zones=True)
            if code != 0:
                raise AgentError(f'Sicherung fehlerhaft – vorheriger Stand wiederhergestellt: {out}')
            run(cfg['service_start'], check=False, timeout=60)
            if not _wait_running(cfg):
                raise AgentError('BIND startet mit der Sicherung nicht – vorheriger Stand wiederhergestellt')
        except Exception:
            run(cfg['service_stop'], check=False, timeout=60)
            _wait_stopped(cfg)
            with tarfile.open(fileobj=io.BytesIO(before), mode='r:gz') as old:
                _extract(cfg, old, list(_safe_members(old)))
            run(cfg['service_start'], check=False, timeout=60)
            _wait_running(cfg)
            raise
    return {'restored': meta, 'previous_saved_as': before_path}


def _extract(cfg, tar, members):
    targets = {'etc_dir': cfg['etc_dir'], 'lib_dir': cfg['lib_dir'], 'agent_dir': CONF_DIR}
    for part, target in targets.items():
        sub = [m for m in members if m.name == part or m.name.startswith(part + '/')]
        if not sub:
            continue
        keep = {'agent.json', 'agent.key', 'agent.crt'} if part == 'agent_dir' else set()
        for entry in os.listdir(target) if os.path.isdir(target) else []:
            if entry in keep:
                continue
            p = os.path.join(target, entry)
            shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.remove(p)
        with tempfile.TemporaryDirectory() as tmp:
            for m in sub:
                tar.extract(m, tmp, filter='data') if hasattr(tarfile, 'data_filter') else tar.extract(m, tmp)
            src = os.path.join(tmp, part)
            for entry in os.listdir(src):
                if entry in keep:
                    continue
                s = os.path.join(src, entry)
                d = os.path.join(target, entry)
                shutil.copytree(s, d, symlinks=True) if os.path.isdir(s) else shutil.copy2(s, d)
        if part == 'lib_dir':
            for root, dirs, fs in os.walk(target):
                for n in dirs + fs:
                    _bind_owned(os.path.join(root, n))
        if part == 'etc_dir':
            _fix_etc_perms(target)


SOA_RE = re.compile(r'(\sSOA\s+\S+\s+\S+\s*\(\s*)(\d+)', re.S)


def _bump_serials(cfg, old_serials):
    """Nach dem Wiederherstellen: Seriennummern über den bisherigen Stand heben, damit der Secondary nachzieht."""
    d = os.path.join(cfg['lib_dir'], 'leitstand')
    for f in os.listdir(d) if os.path.isdir(d) else []:
        if not f.endswith('.db'):
            continue
        name = f[:-3]
        path = os.path.join(d, f)
        text = open(path, encoding='utf-8').read()
        m = SOA_RE.search(text)
        if not m:
            continue
        cur = int(m.group(2))
        floor = int(time.time()) if name == CATALOG else serial_now()
        new = max(cur + 1, old_serials.get(name, 0) + 1, floor) % 4294967296
        text = text[:m.start(2)] + str(new) + text[m.end(2):]
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write(text)
        _bind_owned(path)


def _fix_etc_perms(etc):
    """Nach dem Entpacken: Konfiguration root:bind lesbar, Schlüssel nur root/bind (0640)."""
    try:
        import grp
        gid = grp.getgrnam('bind').gr_gid
    except (KeyError, ImportError):
        gid = None
    for root, dirs, fs in os.walk(etc):
        for d in dirs:
            p = os.path.join(root, d)
            if gid is not None:
                os.chown(p, 0, gid)
            os.chmod(p, 0o2755)
        for f in fs:
            p = os.path.join(root, f)
            if os.path.islink(p):
                continue
            if gid is not None:
                os.chown(p, 0, gid)
            os.chmod(p, 0o640 if f.endswith('.key') or f == 'keys.conf' else 0o644)


def _wait_stopped(cfg, seconds=30):
    for _ in range(seconds):
        if rndc(cfg, 'status', check=False, timeout=5)[0] != 0:
            time.sleep(1)  # Ports/PID-Datei freigeben lassen
            return True
        time.sleep(1)
    return False


def _wait_running(cfg, seconds=20):
    for _ in range(seconds):
        if rndc(cfg, 'status', check=False, timeout=5)[0] == 0:
            return True
        time.sleep(1)
    return False


# ---------------------------------------------------------------- Einstellungen ändern

EDITABLE = ('forwarders', 'forward_only', 'forward_zones', 'allow_query', 'allow_recursion', 'recursion',
            'dnssec_validation', 'nameservers', 'secondaries', 'primary', 'soa', 'default_ttl', 'max_cache_mb')


def update_settings(cfg, body):
    with LOCK:
        st = settings()
        old = json.loads(json.dumps(st))
        for k in EDITABLE:
            if k in body:
                st[k] = body[k]
        # Prüfen (wirft bei Fehlern)
        [ip_ok(x) for x in st['forwarders']]
        [acl_item(x) for x in st['allow_query'] + st['allow_recursion']]
        seen = set()
        for fz in st['forward_zones']:
            n = zone_name(fz['name'])
            if n in seen:
                raise AgentError(f'Weiterleitung für {n} doppelt')
            seen.add(n)
            if not fz.get('forwarders'):
                raise AgentError(f'Weiterleitung {n}: mindestens einen DNS-Server angeben')
            [ip_ok(x) for x in fz['forwarders']]
            if fz.get('mode', 'only') not in ('only', 'first'):
                raise AgentError('Weiterleitung: Modus only oder first')
            if st['role'] == 'primary' and any(zone_name(z['name']) == n for z in st['zones']):
                raise AgentError(f'{n} ist eine eigene Zone – Weiterleitung dafür nicht möglich')
        for n in st['nameservers']:
            NAME_RE.match(fqdn(n['name'])) or _bad_name(n['name'])
            n.get('ip') and ip_ok(n['ip'])
        if not 32 <= int(st.get('max_cache_mb') or 256) <= 16384:
            raise AgentError('Cache-Größe zwischen 32 MB und 16 GB')
        st['max_cache_mb'] = int(st.get('max_cache_mb') or 256)
        if st['dnssec_validation'] not in ('auto', 'yes', 'no'):
            raise AgentError('dnssec_validation: auto, yes oder no')
        for k in ('allow_query', 'allow_recursion', 'forwarders', 'forward_zones', 'nameservers', 'secondaries'):
            if not isinstance(st[k], list):
                raise AgentError(f'{k}: Liste erwartet')
        for sv in st['secondaries']:
            ip_ok(sv['ip'] if isinstance(sv, dict) else sv)
        ttl = int(st['default_ttl'])
        if not 60 <= ttl <= 604800:
            raise AgentError('Standard-TTL zwischen 60 Sekunden und 7 Tagen')
        soa = st['soa']
        for k, lo, hi in (('refresh', 60, 604800), ('retry', 60, 604800), ('expire', 3600, 4838400), ('minimum', 0, 86400)):
            if not lo <= int(soa.get(k, 0)) <= hi:
                raise AgentError(f'SOA {k}: {lo} bis {hi} Sekunden')
        try:
            result = apply_config(cfg, st)
        except Exception:
            apply_config(cfg, old, reload=False)
            raise
        save_json(SETTINGS_FILE, st)
        # Nameserver geändert: NS-Einträge (und Glue) aller Zonen angleichen
        if st['role'] == 'primary' and st['nameservers'] and st['nameservers'] != old['nameservers']:
            result['ns_sync'] = sync_apex_ns(cfg, st)
        return result


def add_zone(cfg, body):
    with LOCK:
        st = settings()
        if st['role'] != 'primary':
            raise AgentError('Zonen werden auf dem Primary angelegt – der Secondary übernimmt sie automatisch')
        name = zone_name(body.get('name'))
        if any(zone_name(z['name']) == name for z in st['zones']):
            raise AgentError(f'Zone {name} gibt es schon', 409)
        ttl = int(body.get('ttl') or st['default_ttl'])
        st['zones'].append({'name': name, 'ttl': ttl})
        result = apply_config(cfg, st, new_zones=[(name, ttl)])
        save_json(SETTINGS_FILE, st)
        return {'zone': name, **result}


def remove_zone(cfg, name, purge=False):
    with LOCK:
        st = settings()
        if st['role'] != 'primary':
            raise AgentError('Zonen werden auf dem Primary entfernt')
        name = zone_name(name)
        if not any(zone_name(z['name']) == name for z in st['zones']):
            raise AgentError(f'Zone {name} gibt es nicht', 404)
        st['zones'] = [z for z in st['zones'] if zone_name(z['name']) != name]
        result = apply_config(cfg, st)
        save_json(SETTINGS_FILE, st)
        # Dateien nicht sofort löschen: in den Papierkorb (purge = wirklich weg)
        path = zone_file(cfg, name)
        for p in (path, path + '.jnl'):
            if os.path.exists(p):
                if purge:
                    os.remove(p)
                else:
                    trash = os.path.join(cfg['lib_dir'], 'leitstand', 'papierkorb')
                    os.makedirs(trash, exist_ok=True)
                    shutil.move(p, os.path.join(trash, f'{os.path.basename(p)}.{int(time.time())}'))
        return {'removed': name, **result}


# ---------------------------------------------------------------- Einträge lesen und schreiben (für den Leitstand)

RECORD_TYPES = ('A', 'AAAA', 'CNAME', 'PTR', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'NAPTR', 'SSHFP', 'TLSA', 'DS', 'HTTPS', 'SVCB', 'DNAME', 'LOC', 'SPF')
NAME_RE = re.compile(r'^(\*\.)?([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.$|^\*\.$')
CHUNK = 200  # Änderungen je Update-Nachricht


def _bad_name(name):
    raise AgentError(f'Ungültiger Name: {name}')


def leitstand_key(cfg):
    path = os.path.join(cfg['etc_dir'], 'leitstand', 'keys.conf')
    try:
        txt = open(path, encoding='utf-8').read()
    except OSError:
        txt = ''
    m = re.search(r'key\s+"leitstand"\s*\{\s*algorithm\s+([\w-]+);\s*secret\s+"([^"]+)";', txt)
    if not m:
        raise AgentError('Schlüssel „leitstand“ fehlt – Einträge gibt es nur auf dem Primary')
    return m.group(1), m.group(2)


@contextlib.contextmanager
def key_file(cfg):
    alg, sec = leitstand_key(cfg)
    fd, path = tempfile.mkstemp(dir=CONF_DIR, prefix='.key-', suffix='.conf')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(f'key "leitstand" {{ algorithm {alg}; secret "{sec}"; }};\n')
        yield path
    finally:
        with contextlib.suppress(OSError):
            os.remove(path)


def dns_host(st):
    host = '127.0.0.1'
    if st['listen'] and st['listen'][0] not in ('any', 'none'):
        host = st['listen'][0]
    return host


def own_zone(st, zone):
    if st['role'] != 'primary':
        raise AgentError('Einträge werden auf dem Primary gelesen und geschrieben')
    z = zone_name(zone)
    if not any(zone_name(x['name']) == z for x in st['zones']):
        raise AgentError(f'Zone {z} gibt es nicht', 404)
    return z


def zone_records(cfg, st, zone):
    z = own_zone(st, zone)
    with key_file(cfg) as kf:
        code, out = run(list(cfg['dig']) + ['+noall', '+answer', '+onesoa', '+nocmd', '+time=10', '+tries=1',
                                            '-k', kf, '-p', str(int(st['port'])), f'@{dns_host(st)}', 'AXFR', f'{z}.'], timeout=180)
    if code != 0 or 'Transfer failed' in out or 'communications error' in out or 'connection refused' in out:
        raise AgentError(f'Zonentransfer {z} fehlgeschlagen: {out[-300:]}', 502)
    records = []
    for line in out.splitlines():
        line = line.strip()
        if not line or line.startswith(';'):
            continue
        parts = line.split(None, 4)
        if len(parts) < 5 or not parts[1].isdigit():
            continue
        name, ttl, _cls, rtype, data = parts
        records.append({'name': name.lower(), 'ttl': int(ttl), 'type': rtype.upper(), 'data': data.strip()})
    return {'zone': z, 'serial': soa_serial(st, z), 'records': records}


def _rec_name(name, zone):
    n = fqdn(name)
    if not NAME_RE.match(n):
        _bad_name(name)
    if n != f'{zone}.' and not n.endswith(f'.{zone}.'):
        raise AgentError(f'{n} gehört nicht zur Zone {zone}')
    return n


def _rec_type(t):
    t = str(t or '').upper()
    if t not in RECORD_TYPES:
        raise AgentError(f'Eintragstyp {t or "?"} wird nicht unterstützt')
    return t


def _rec_data(d):
    s = str(d if d is not None else '').strip()
    if not s or len(s) > 4000 or any(ord(c) < 32 for c in s):
        raise AgentError('Ungültiger Inhalt eines Eintrags')
    return s


def nsupdate(cfg, st, zone, lines):
    """Änderungen in Paketen senden; liefert Anzahl. Bei Fehler: Meldung mit Anzahl der schon übernommenen."""
    done = 0
    with key_file(cfg) as kf:
        for i in range(0, len(lines), CHUNK):
            part = lines[i:i + CHUNK]
            script = f'server {dns_host(st)} {int(st["port"])}\nzone {zone}.\n' + '\n'.join(part) + '\nsend\nanswer\n'
            code, out = run(list(cfg['nsupdate']) + ['-v', '-t', '30', '-k', kf], input_bytes=script.encode(), timeout=120)
            if code != 0:
                m = re.search(r'status: (\w+)', out)
                hints = {'REFUSED': 'Server lehnt ab (Schlüssel/Rechte)', 'NOTZONE': 'Name gehört nicht zur Zone', 'NOTAUTH': 'Server ist für die Zone nicht zuständig',
                         'SERVFAIL': 'Serverfehler', 'YXRRSET': 'Eintrag existiert schon', 'NXRRSET': 'Eintrag fehlt', 'FORMERR': 'ungültige Anfrage'}
                msg = hints.get(m.group(1), m.group(1)) if m else next((x for x in out.splitlines() if 'failed' in x or 'error' in x.lower()), out[-300:])
                raise AgentError(f'Update {zone} abgelehnt ({done} von {len(lines)} schon übernommen): {msg.strip()}', 502)
            done += len(part)
    return done


def zone_update(cfg, st, zone, body):
    z = own_zone(st, zone)
    lines = []
    apex = f'{z}.'
    for r in body.get('delete') or []:
        n, t = _rec_name(r.get('name'), z), _rec_type(r.get('type'))
        if t == 'NS' and n == apex:
            raise AgentError('NS-Einträge der Zone kommen aus den Nameservern in den Server-Einstellungen')
        data = r.get('data')
        lines.append(f'update delete {n} {t}' + (f' {_rec_data(data)}' if data not in (None, '') else ''))
    for r in body.get('add') or []:
        n, t = _rec_name(r.get('name'), z), _rec_type(r.get('type'))
        if t == 'NS' and n == apex:
            raise AgentError('NS-Einträge der Zone kommen aus den Nameservern in den Server-Einstellungen')
        ttl = int(r.get('ttl') or st['default_ttl'])
        if not 0 <= ttl <= 2147483647:
            raise AgentError(f'Ungültige TTL: {ttl}')
        lines.append(f'update add {n} {ttl} {t} {_rec_data(r.get("data"))}')
    if not lines:
        return {'applied': 0, 'serial': soa_serial(st, z)}
    with LOCK:
        done = nsupdate(cfg, st, z, lines)
    return {'applied': done, 'serial': soa_serial(st, z)}


def sync_apex_ns(cfg, st, zones=None):
    """NS-Einträge (und Glue für Namen innerhalb der Zone) aller Zonen auf die eingestellten Nameserver setzen."""
    errors = []
    ttl = int(st['default_ttl'])
    for zz in zones or st['zones']:
        z = zone_name(zz['name'])
        lines = [f'update delete {z}. NS'] + [f'update add {z}. {ttl} NS {fqdn(n["name"])}' for n in st['nameservers']]
        for n in st['nameservers']:
            name = fqdn(n['name'])
            if n.get('ip') and (name == f'{z}.' or name.endswith(f'.{z}.')):
                t = 'AAAA' if ':' in n['ip'] else 'A'
                lines += [f'update delete {name} {t}', f'update add {name} {ttl} {t} {ip_ok(n["ip"])}']
        try:
            nsupdate(cfg, st, z, lines)
        except AgentError as e:
            errors.append(str(e))
    return {'zones': len(zones or st['zones']), 'errors': errors}


# ---------------------------------------------------------------- Probelauf nach einem Update
# Nach einem Update wird die vorherige Datei aufgehoben und jeder Start gezählt. Kommt die neue Version dreimal nicht
# bis zum „läuft sauber“, holt der nächste Start die vorherige zurück (systemd startet dann die alte Version).
TRIAL_FILE = os.path.abspath(__file__) + '.probelauf'
PREV_FILE = os.path.abspath(__file__) + '.vorher'


def trial_begin():
    shutil.copy2(os.path.abspath(__file__), PREV_FILE)
    with open(TRIAL_FILE, 'w', encoding='utf-8') as f:
        f.write('0')


def trial_start():
    if not os.path.exists(TRIAL_FILE):
        return
    try:
        with open(TRIAL_FILE, encoding='utf-8') as f:
            n = int(f.read().strip() or 0) + 1
    except (OSError, ValueError):
        n = 1
    if n > 3 and os.path.exists(PREV_FILE):
        _trial_log('Neue Agent-Version läuft nicht sauber – zurück zur vorherigen Version')
        os.replace(PREV_FILE, os.path.abspath(__file__))
        os.remove(TRIAL_FILE)
        sys.exit(3)
    with open(TRIAL_FILE, 'w', encoding='utf-8') as f:
        f.write(str(n))


def trial_ok():
    if os.path.exists(TRIAL_FILE):
        try:
            os.remove(TRIAL_FILE)
        except OSError:
            pass
        _trial_log(f'Update auf {VERSION} läuft sauber')


def _trial_log(msg):
    print(msg, file=sys.stderr, flush=True)


def self_update(cfg, data):
    """Neue Agent-Version einspielen (vom Leitstand hochgeladen) und den Agenten neu starten."""
    try:
        src = data.decode('utf-8')
    except UnicodeDecodeError:
        raise AgentError('Keine gültige Agent-Datei')
    m = re.search(r"^VERSION = '([0-9.]+)'", src, re.M)
    if 'Leitstand DNS-Agent' not in src or not m:
        raise AgentError('Keine gültige Agent-Datei')
    try:
        compile(src, 'ns-agent.py', 'exec')
    except SyntaxError as e:
        raise AgentError(f'Agent-Datei fehlerhaft: {e}')
    path = os.path.abspath(__file__)
    trial_begin()
    tmp = path + '.neu'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(src)
    os.chmod(tmp, 0o755)
    os.replace(tmp, path)
    threading.Timer(1.0, lambda: subprocess.Popen(list(cfg['agent_restart']), start_new_session=True)).start()
    return {'ok': True, 'from': VERSION, 'to': m.group(1)}


# ---------------------------------------------------------------- HTTPS-API

# ---------------------------------------------------------------- Abfrage-Log

QUERY_LOG = 'leitstand-queries.log'
# 2026-12-21T08:00:00.123Z client @0x7f… 192.168.2.11#53211 (name): query: name IN A +E(0)K (192.168.5.53)
QUERY_RE = re.compile(r'^(\S+) client (?:@\S+ )?([0-9a-fA-F.:]+)#\d+ \(([^)]*)\): (?:view \S+: )?query: (\S+) IN (\S+) ')
# … client @0x… 192.168.2.11#53211 (ads.example.com): rpz QNAME NXDOMAIN rewrite ads.example.com/A/IN via ads.example.com.block.rpz.leitstand
RPZ_RE = re.compile(r'^(\S+) client (?:@\S+ )?([0-9a-fA-F.:]+)#\d+ \(([^)]*)\): (?:view \S+: )?rpz (\S+) (\S+) rewrite (\S+?)/(\S+?)/\S+ via (\S+)')


def _log_path(cfg):
    return os.path.join(cfg['log_dir'], QUERY_LOG)


def ensure_log_dir(cfg):
    d = cfg['log_dir']
    os.makedirs(d, exist_ok=True)
    try:
        import pwd
        import grp
        os.chown(d, pwd.getpwnam('bind').pw_uid, grp.getgrnam('bind').gr_gid)
    except (KeyError, PermissionError, ImportError):
        pass


def read_querylog(cfg, cursor='', limit=20000):
    """Neue Zeilen seit cursor ("inode:offset"). Rotiert BIND die Datei, wird die alte (.0) zu Ende gelesen."""
    path = _log_path(cfg)
    limit = max(100, min(int(limit or 20000), 50000))
    try:
        ino_s, off_s = (cursor or '').split(':', 1)
        ino, off = int(ino_s), int(off_s)
    except ValueError:
        ino, off = 0, -1
    entries = []
    cur_ino = os.stat(path).st_ino if os.path.exists(path) else 0
    files = []
    if ino and ino != cur_ino:
        old = path + '.0'
        if os.path.exists(old) and os.stat(old).st_ino == ino:
            files.append((old, off))
        files.append((path, 0))
    else:
        # erster Abruf: die ganze aktuelle Datei (höchstens 20 MB), sonst ab dem Versatz
        files.append((path, max(off, 0)))
    new_cursor = f'{cur_ino}:{off if off >= 0 else 0}'
    more = False
    for fpath, start in files:
        if not os.path.exists(fpath):
            continue
        size = os.path.getsize(fpath)
        if start > size:
            start = 0
        with open(fpath, 'rb') as f:
            f.seek(start)
            pos = start
            for raw in f:
                if not raw.endswith(b'\n'):
                    break  # halbe Zeile – beim nächsten Mal
                pos += len(raw)
                line = raw.decode('utf-8', 'replace').rstrip('\n')
                m = QUERY_RE.match(line)
                if m:
                    entries.append({'t': m.group(1), 'c': m.group(2), 'n': m.group(4).rstrip('.').lower(), 'q': m.group(5)})
                else:
                    m = RPZ_RE.match(line)
                    if m and not m.group(8).lower().rstrip('.').endswith(RPZ_ALLOW):
                        if m.group(5) not in ('PASSTHRU',):
                            entries.append({'t': m.group(1), 'c': m.group(2), 'n': m.group(6).rstrip('.').lower(), 'q': m.group(7), 'b': 1, 'via': m.group(8).rstrip('.')})
                if len(entries) >= limit:
                    more = True
                    break
        if fpath == path:
            new_cursor = f'{os.stat(fpath).st_ino}:{pos}'
        if more:
            if fpath != path:
                new_cursor = f'{ino}:{pos}'
            break
    return {'cursor': new_cursor, 'entries': entries, 'more': more, 'enabled': bool(settings().get('query_log'))}


# ---------------------------------------------------------------- Filter (Blocklisten über RPZ)

RPZ_ALLOW = 'allow.rpz.leitstand'
RPZ_BLOCK = 'block.rpz.leitstand'
DOMAIN_RE = re.compile(r'^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
SKIP_NAMES = {'localhost', 'localhost.localdomain', 'local', 'broadcasthost', 'ip6-localhost', 'ip6-loopback', '0.0.0.0'}
BL_STATE = {'running': False, 'last': None, 'error': '', 'lists': {}, 'count': 0}
BL_LOCK = threading.Lock()
BL_STATE_FILE = os.path.join(CONF_DIR, 'blocking-state.json')


def _load_bl_state():
    """Stand der Listen nach einem Neustart des Agents wieder anzeigen (die Zonen selbst bleiben in BIND)."""
    try:
        saved = load_json(BL_STATE_FILE, {})
        for k in ('last', 'lists', 'count', 'error', 'need_mb', 'records'):
            if k in saved:
                BL_STATE[k] = saved[k]
    except Exception:  # noqa: BLE001
        pass


def blocking_cfg(st):
    b = dict(SETTINGS_DEFAULTS['blocking'])
    b.update(st.get('blocking') or {})
    return b


def paused_until(st):
    """Filter vorübergehend aus? Liefert das Ende der Pause (ISO) oder None."""
    p = (st.get('blocking') or {}).get('paused_until')
    if not p:
        return None
    try:
        if datetime.datetime.fromisoformat(p) > datetime.datetime.now(datetime.timezone.utc):
            return p
    except ValueError:
        pass
    return None


def blocking_active(st):
    return blocking_cfg(st)['enabled'] and not paused_until(st)


def rpz_header(st, zone):
    return (f'$TTL 60\n@ IN SOA localhost. hostmaster.localhost. ( {serial_now()} 3600 600 86400 60 )\n'
            '@ IN NS localhost.\n')


def parse_list(text):
    """hosts-Datei, reine Domainliste oder Adblock-Syntax (||name^) → Menge von Namen."""
    out = set()
    for raw in text.splitlines():
        line = raw.split('#', 1)[0].strip()
        if not line or line.startswith('!') or line.startswith('['):
            continue
        if line.startswith('||'):
            name = line[2:].split('^', 1)[0]
            if '/' in name or '*' in name:
                continue
        else:
            parts = line.split()
            name = parts[1] if len(parts) >= 2 and (parts[0][0].isdigit() or ':' in parts[0]) else parts[0]
        name = name.strip().strip('.').lower()
        if name.startswith('*.'):
            name = name[2:]
        if name in SKIP_NAMES or not DOMAIN_RE.match(name):
            continue
        out.add(name)
    return out


def _list_file(cfg, url):
    return os.path.join(cfg['blocklist_dir'], hashlib.sha256(url.encode()).hexdigest()[:24] + '.txt')


def download_list(cfg, url):
    req = urllib.request.Request(url, headers={'User-Agent': f'leitstand-dns/{VERSION}'})
    with urllib.request.urlopen(req, timeout=90) as r:  # noqa: S310 – Adressen kommen vom Leitstand (Admin)
        data = r.read(80 << 20)
    path = _list_file(cfg, url)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + '.tmp', 'wb') as f:
        f.write(data)
    os.replace(path + '.tmp', path)
    return data.decode('utf-8', 'replace')


def _rev_client(value):
    """IP/Netz → RPZ-Client-Trigger (z. B. 32.11.2.168.192.rpz-client-ip)."""
    n = ipaddress.ip_network(value, strict=False)
    if n.version == 4:
        return f'{n.prefixlen}.' + '.'.join(reversed(str(n.network_address).split('.'))) + '.rpz-client-ip'
    full = n.network_address.exploded.split(':')
    groups = list(reversed(full))
    # :: für lange Nullfolgen (RPZ-Schreibweise)
    text = '.'.join(g.lstrip('0') or '0' for g in groups)
    return f'{n.prefixlen}.{text}.rpz-client-ip'


def mem_available_mb():
    """Freier Arbeitsspeicher (im LXC-Container der des Containers)."""
    try:
        for line in open('/proc/meminfo', encoding='utf-8'):
            if line.startswith('MemAvailable:'):
                return int(line.split()[1]) // 1024
    except OSError:
        pass
    return None


def mem_total_mb():
    try:
        for line in open('/proc/meminfo', encoding='utf-8'):
            if line.startswith('MemTotal:'):
                return int(line.split()[1]) // 1024
    except OSError:
        pass
    return None


def estimate_mb(records):
    """Grobe Schätzung, wie viel Speicher BIND für eine RPZ-Zone braucht (gemessen: rund 400 Byte je Eintrag)."""
    return int(records * 400 / (1 << 20)) + 1


def build_rpz(cfg, st, download=True):
    """Listen laden (oder zwischengespeicherte nehmen), RPZ-Zonen schreiben, in BIND neu laden."""
    b = blocking_cfg(st)
    with BL_LOCK:
        BL_STATE['running'] = True
    try:
        names = set()
        lists = {}
        per_list = {}
        for li in b['lists']:
            if not li.get('enabled', True):
                continue
            url = li['url']
            info = {'name': li.get('name') or url, 'count': 0, 'error': '', 'at': None}
            text = None
            if download:
                try:
                    text = download_list(cfg, url)
                    info['at'] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
                except Exception as e:  # noqa: BLE001 – Liste nicht erreichbar: alten Stand nehmen
                    info['error'] = str(e)[:200]
            if text is None and os.path.exists(_list_file(cfg, url)):
                text = open(_list_file(cfg, url), encoding='utf-8', errors='replace').read()
                info['at'] = info['at'] or datetime.datetime.fromtimestamp(os.path.getmtime(_list_file(cfg, url)), datetime.timezone.utc).isoformat(timespec='seconds')
            got = parse_list(text) if text else set()
            info['count'] = len(got)
            names |= got
            lists[url] = info
            per_list[url] = got
        deny = {n.strip('.').lower() for n in b['deny'] if DOMAIN_RE.match(n.strip('.').lower())}
        allow = {n.strip('.').lower() for n in b['allow'] if DOMAIN_RE.match(n.strip('.').lower())}
        names |= deny
        names -= allow
        sub = b['subdomains']
        if b['mode'] == 'null':
            target = lambda n: f'{n} A 0.0.0.0\n{n} AAAA ::\n'  # noqa: E731
        else:
            target = lambda n: f'{n} CNAME .\n'  # noqa: E731
        # Sperrliste: ohne Namen, deren übergeordneter Name schon (mit Unternamen) gesperrt ist
        if sub:
            pruned = set()
            for n in names:
                parts = n.split('.')
                if not any('.'.join(parts[i:]) in names for i in range(1, len(parts) - 1)):
                    pruned.add(n)
            names = pruned
        # Je Liste: wie viele Namen nur sie beiträgt (zeigt, welche Listen sich kaum lohnen)
        seen_count = {}
        for got in per_list.values():
            for n in got:
                seen_count[n] = seen_count.get(n, 0) + 1
        for url, got in per_list.items():
            lists[url]['unique'] = sum(1 for n in got if seen_count.get(n) == 1)
        del seen_count, per_list
        records = len(names) * (2 if sub else 1) * (2 if b['mode'] == 'null' else 1)
        need = estimate_mb(records)
        # Beim Neuladen hält BIND die alte und die neue Liste kurz gleichzeitig: genug freier Speicher für die neue?
        avail = mem_available_mb()
        if avail is not None and need + 64 > avail:
            msg = f'zu wenig Arbeitsspeicher: die Sperrliste braucht ca. {need} MB, frei sind {avail} MB – alte Liste bleibt aktiv'
            with BL_LOCK:
                BL_STATE.update(error=msg, lists=lists, need_mb=need, records=records)
            print(f'Filter: {msg}', file=sys.stderr, flush=True)
            return blocking_status(cfg, st)
        block_path = zone_file(cfg, RPZ_BLOCK)
        with open(block_path + '.tmp', 'w', encoding='utf-8') as f:
            f.write(rpz_header(st, RPZ_BLOCK))
            for n in sorted(names):
                f.write(target(n))
                if sub:
                    f.write(target('*.' + n))
        allow_path = zone_file(cfg, RPZ_ALLOW)
        with open(allow_path + '.tmp', 'w', encoding='utf-8') as f:
            f.write(rpz_header(st, RPZ_ALLOW))
            for n in sorted(allow):
                f.write(f'{n} CNAME rpz-passthru.\n')
                if sub:
                    f.write(f'*.{n} CNAME rpz-passthru.\n')
            for c in b['bypass']:
                f.write(f'{_rev_client(c)} CNAME rpz-passthru.\n')
        os.makedirs(os.path.dirname(block_path), exist_ok=True)
        os.replace(block_path + '.tmp', block_path)
        os.replace(allow_path + '.tmp', allow_path)
        _bind_owned(block_path)
        _bind_owned(allow_path)
        for rz in (RPZ_ALLOW, RPZ_BLOCK):
            rndc(cfg, 'reload', rz, check=False, timeout=120)
        with BL_LOCK:
            BL_STATE.update(last=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'), error='', lists=lists, count=len(names), need_mb=need, records=records)
            save_json(BL_STATE_FILE, {k: BL_STATE.get(k) for k in ('last', 'lists', 'count', 'error', 'need_mb', 'records')})
        return blocking_status(cfg, st)
    except Exception as e:  # noqa: BLE001
        with BL_LOCK:
            BL_STATE['error'] = str(e)[:300]
        raise
    finally:
        with BL_LOCK:
            BL_STATE['running'] = False


def blocking_status(cfg, st):
    b = blocking_cfg(st)
    with BL_LOCK:
        state = json.loads(json.dumps(BL_STATE))
    if state['last'] is None and os.path.exists(zone_file(cfg, RPZ_BLOCK)):
        state['last'] = datetime.datetime.fromtimestamp(os.path.getmtime(zone_file(cfg, RPZ_BLOCK)), datetime.timezone.utc).isoformat(timespec='seconds')
    state['mem'] = {'total_mb': mem_total_mb(), 'avail_mb': mem_available_mb(), 'cache_mb': int(st.get('max_cache_mb') or 256)}
    return {'config': b, 'state': state, 'query_log': bool(st.get('query_log')), 'paused_until': paused_until(st)}


def update_blocking(cfg, body):
    with LOCK:
        st = settings()
        old = json.loads(json.dumps(st))
        b = blocking_cfg(st)
        for k in ('enabled', 'mode', 'subdomains', 'lists', 'deny', 'allow', 'bypass', 'update_hours'):
            if k in body:
                b[k] = body[k]
        if b['mode'] not in ('nxdomain', 'null'):
            raise AgentError('Modus: nxdomain oder null')
        if not isinstance(b['lists'], list) or len(b['lists']) > 50:
            raise AgentError('Höchstens 50 Listen')
        clean = []
        for li in b['lists']:
            url = str(li.get('url') or '').strip()
            if not re.match(r'^https?://[^\s]+$', url):
                raise AgentError(f'Ungültige Listen-Adresse: {url}')
            clean.append({'url': url, 'name': str(li.get('name') or '')[:80], 'enabled': li.get('enabled', True) is not False})
        b['lists'] = clean
        for k in ('deny', 'allow'):
            vals = []
            for n in b[k]:
                n = str(n).strip().strip('.').lower()
                if n and not DOMAIN_RE.match(n):
                    raise AgentError(f'Ungültiger Name: {n}')
                if n:
                    vals.append(n)
            b[k] = sorted(set(vals))
        b['bypass'] = [str(ipaddress.ip_network(str(x).strip(), strict=False)) for x in b['bypass'] if str(x).strip()]
        b['update_hours'] = max(1, min(168, int(b['update_hours'] or 24)))
        if 'pause_minutes' in body:
            m = int(body['pause_minutes'] or 0)
            if not 0 <= m <= 24 * 60:
                raise AgentError('Pause: 0 bis 1440 Minuten')
            b['paused_until'] = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=m)).isoformat(timespec='seconds') if m else None
        b['enabled'] = bool(b['enabled'])
        b['subdomains'] = bool(b['subdomains'])
        st['blocking'] = b
        if 'query_log' in body:
            st['query_log'] = bool(body['query_log'])
        ensure_log_dir(cfg)
        try:
            apply_config(cfg, st)
        except Exception:
            apply_config(cfg, old, reload=False)
            raise
        save_json(SETTINGS_FILE, st)
    lists_changed = old.get('blocking', {}).get('lists') != b['lists']
    if blocking_active(settings()):
        # Listen neu laden, wenn sie sich geändert haben (oder noch nie geladen) – sonst nur Zonen neu schreiben
        build = lambda: build_rpz(cfg, settings(), download=lists_changed or BL_STATE['last'] is None)  # noqa: E731
        threading.Thread(target=lambda: _safe(build), daemon=True).start()
    return blocking_status(cfg, settings())


def _safe(fn):
    try:
        fn()
    except Exception as e:  # noqa: BLE001
        print(f'Filter: {e}', file=sys.stderr, flush=True)


def pause_loop():
    """Pause des Filters von selbst beenden (Konfiguration mit Filter wieder laden) – auch nach einem Neustart."""
    while True:
        time.sleep(15)
        try:
            st = settings()
            if (st.get('blocking') or {}).get('paused_until') and not paused_until(st):
                with LOCK:
                    st = settings()
                    st['blocking']['paused_until'] = None
                    save_json(SETTINGS_FILE, st)
                    if blocking_cfg(st)['enabled']:
                        apply_config(agent_cfg(), st)
                print('Filter: Pause zu Ende – wieder aktiv', flush=True)
        except Exception as e:  # noqa: BLE001
            print(f'Filter-Pause: {e}', file=sys.stderr, flush=True)


def blocking_loop():
    """Im Hintergrund: Listen nach dem eingestellten Abstand neu laden."""
    while True:
        time.sleep(600)
        try:
            st = settings()
            b = blocking_cfg(st)
            if not blocking_active(st) or BL_STATE['running']:
                continue
            cfg = agent_cfg()
            last = BL_STATE['last']
            if last is None and os.path.exists(zone_file(cfg, RPZ_BLOCK)):
                last = datetime.datetime.fromtimestamp(os.path.getmtime(zone_file(cfg, RPZ_BLOCK)), datetime.timezone.utc).isoformat()
            due = last is None or (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(last)).total_seconds() >= b['update_hours'] * 3600
            if due:
                build_rpz(cfg, st, download=True)
        except Exception as e:  # noqa: BLE001
            print(f'Filter: {e}', file=sys.stderr, flush=True)


# ---------------------------------------------------------------- Prüfen, ob ein Name gesperrt ist

_LIST_CACHE = {}  # Pfad → (mtime, Menge der Namen) – Listen nur neu lesen, wenn sie sich geändert haben


def _list_names(path):
    try:
        mt = os.path.getmtime(path)
    except OSError:
        return None
    c = _LIST_CACHE.get(path)
    if c and c[0] == mt:
        return c[1]
    with open(path, encoding='utf-8', errors='replace') as f:
        got = parse_list(f.read())
    _LIST_CACHE[path] = (mt, got)
    return got


def blocked_by_many(cfg, st, names):
    """Welche Liste/Regel sperrt die Namen? (für „Warum geblockt?“ und die Spalte „Grund“ im Abfrage-Log)"""
    b = blocking_cfg(st)
    lists = []
    for li in b['lists']:
        if li.get('enabled', True):
            got = _list_names(_list_file(cfg, li['url']))
            if got is not None:
                lists.append((li.get('name') or li['url'], got))
    allow, deny = set(b['allow']), set(b['deny'])
    out = {}
    for raw in names[:500]:
        name = str(raw or '').strip('.').lower()
        if not name:
            continue
        parts = name.split('.')
        cands = ['.'.join(parts[i:]) for i in range(len(parts) - 1)] if b['subdomains'] else [name]
        if any(c in allow for c in cands):
            out[name] = {'blocked': False, 'by': ['erlaubt (eigene Liste)']}
            continue
        hits = ['eigene Sperrliste'] if any(c in deny for c in cands) else []
        hits += [n for n, got in lists if any(c in got for c in cands)]
        out[name] = {'blocked': bool(hits) and b['enabled'], 'by': hits}
    return out


def blocked_by(cfg, st, name):
    n = str(name or '').strip('.').lower()
    return blocked_by_many(cfg, st, [n]).get(n, {'blocked': False, 'by': []})


class Handler(BaseHTTPRequestHandler):
    server_version = f'leitstand-dns/{VERSION}'
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        sys.stderr.write(f'{self.address_string()} {fmt % args}\n')

    def _send(self, status, body, ctype='application/json'):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def _auth(self):
        cfg = agent_cfg()
        if cfg['allowed_clients']:
            ip = ipaddress.ip_address(self.client_address[0])
            if not any(ip in ipaddress.ip_network(n, strict=False) for n in cfg['allowed_clients']):
                raise AgentError('Zugriff von dieser Adresse nicht erlaubt', 403)
        h = self.headers.get('Authorization', '')
        token = h[7:] if h.startswith('Bearer ') else ''
        if not token or not hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), cfg.get('token_sha256', '')):
            raise AgentError('Token fehlt oder ist falsch', 401)
        return cfg

    def _body(self, limit=1 << 20):
        n = int(self.headers.get('Content-Length') or 0)
        if n > limit:
            raise AgentError('Anfrage zu groß', 413)
        return self.rfile.read(n) if n else b''

    def _json(self):
        raw = self._body()
        try:
            return json.loads(raw or b'{}')
        except ValueError:
            raise AgentError('JSON erwartet')

    def _route(self, method):
        path = self.path.split('?')[0].rstrip('/')
        # Werte URL-dekodieren (der Leitstand schickt z. B. den Log-Stand „inode:offset“ als „inode%3Aoffset“)
        query = {k: urllib.parse.unquote_plus(v) for k, v in (p.split('=', 1) for p in self.path.split('?', 1)[1].split('&') if '=' in p)} if '?' in self.path else {}
        if method == 'GET' and path == '/api/health':
            st = settings()
            return self._send(200, {'ok': True, 'agent': VERSION, 'role': st['role'], 'hostname': st['hostname']})
        cfg = self._auth()
        st = settings()
        if method == 'GET' and path == '/api/status':
            return self._send(200, status(cfg, st))
        if method == 'GET' and path == '/api/settings':
            return self._send(200, {k: st[k] for k in ('role', 'hostname', *EDITABLE, 'zones')} | {'agent': VERSION})
        if method == 'PUT' and path == '/api/settings':
            return self._send(200, update_settings(cfg, self._json()))
        if method == 'GET' and path == '/api/zones':
            return self._send(200, status(cfg, st)['zones'])
        if method == 'POST' and path == '/api/zones':
            return self._send(201, add_zone(cfg, self._json()))
        if method == 'GET' and path.startswith('/api/zones/') and path.endswith('/records'):
            with LOCK:
                return self._send(200, zone_records(cfg, st, path[len('/api/zones/'):-len('/records')]))
        if method == 'POST' and path.startswith('/api/zones/') and path.endswith('/update'):
            return self._send(200, zone_update(cfg, st, path[len('/api/zones/'):-len('/update')], self._json()))
        if method == 'POST' and path == '/api/agent-update':
            return self._send(200, self_update(cfg, self._body(limit=2 << 20)))
        if method == 'DELETE' and path.startswith('/api/zones/'):
            return self._send(200, remove_zone(cfg, path[len('/api/zones/'):], purge=query.get('purge') == '1'))
        if method == 'GET' and path == '/api/stats':
            raw = bind_stats(st)
            return self._send(200, raw if query.get('raw') == '1' else stats_summary(raw, cfg))
        if method == 'GET' and path == '/api/querylog':
            return self._send(200, read_querylog(cfg, query.get('cursor', ''), query.get('limit', 20000)))
        if method == 'GET' and path == '/api/blocking':
            return self._send(200, blocking_status(cfg, st))
        if method == 'PUT' and path == '/api/blocking':
            return self._send(200, update_blocking(cfg, self._json()))
        if method == 'POST' and path == '/api/blocking/update':
            if BL_STATE['running']:
                raise AgentError('Listen werden gerade geladen', 409)
            threading.Thread(target=lambda: _safe(lambda: build_rpz(cfg, settings(), download=True)), daemon=True).start()
            return self._send(202, blocking_status(cfg, st))
        if method == 'GET' and path == '/api/blocking/check':
            return self._send(200, blocked_by(cfg, st, query.get('name', '')))
        if method == 'POST' and path == '/api/blocking/check-many':
            body = self._json()
            return self._send(200, {'names': blocked_by_many(cfg, st, list(body.get('names') or []))})
        if method == 'GET' and path == '/api/check':
            code, out = checkconf(cfg, zones=True)
            return self._send(200, {'ok': code == 0, 'output': out})
        if method == 'GET' and path == '/api/backup':
            with LOCK:
                data = make_backup(cfg, st)
            self.send_response(200)
            name = f'{st["hostname"]}-dns-{datetime.datetime.now().strftime("%Y%m%d-%H%M%S")}.tar.gz'
            self.send_header('Content-Type', 'application/gzip')
            self.send_header('Content-Disposition', f'attachment; filename="{name}"')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        if method == 'POST' and path == '/api/restore':
            with LOCK:
                return self._send(200, restore_backup(cfg, self._body(limit=200 << 20)))
        raise AgentError('Unbekannter Pfad', 404)

    def _handle(self, method):
        try:
            self._route(method)
        except AgentError as e:
            self._send(e.status, {'error': str(e)})
        except Exception as e:  # noqa: BLE001 – Fehler an den Leitstand melden statt die Verbindung zu kappen
            self._send(500, {'error': f'{type(e).__name__}: {e}'})

    def do_GET(self):
        self._handle('GET')

    def do_POST(self):
        self._handle('POST')

    def do_PUT(self):
        self._handle('PUT')

    def do_DELETE(self):
        self._handle('DELETE')


def upgrade(cfg):
    """Nach einem Update: Konfiguration einmal mit der neuen Version erzeugen (z. B. neue Standards)."""
    if cfg.get('rendered_by') == VERSION or not os.path.exists(SETTINGS_FILE):
        return
    try:
        apply_config(cfg, settings())
        cfg['rendered_by'] = VERSION
        save_json(AGENT_FILE, cfg)
        print(f'Konfiguration für Agent {VERSION} neu erzeugt', flush=True)
    except Exception as e:  # noqa: BLE001 – alter Stand bleibt aktiv, Agent läuft trotzdem
        print(f'Konfiguration nicht neu erzeugt: {e}', file=sys.stderr, flush=True)


def serve():
    trial_start()
    cfg = agent_cfg()
    ensure_log_dir(cfg)
    _load_bl_state()
    upgrade(cfg)
    threading.Thread(target=blocking_loop, daemon=True).start()
    threading.Thread(target=pause_loop, daemon=True).start()
    srv = ThreadingHTTPServer((cfg['listen'], int(cfg['port'])), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(cfg['cert'], cfg['key'])
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print(f'Leitstand DNS-Agent {VERSION} auf https://{cfg["listen"]}:{cfg["port"]}', flush=True)
    threading.Timer(60, trial_ok).start()  # eine Minute erreichbar = Update in Ordnung
    srv.serve_forever()


# ---------------------------------------------------------------- Erstinstallation

def new_token(cfg):
    token = secrets.token_urlsafe(32)
    cfg['token_sha256'] = hashlib.sha256(token.encode()).hexdigest()
    save_json(AGENT_FILE, cfg)
    _update_summary(agent_token=token)
    return token


SUMMARY_FILE = os.path.join(CONF_DIR, 'zugangsdaten.json')


def _update_summary(**kw):
    if os.path.exists(SUMMARY_FILE):
        d = load_json(SUMMARY_FILE, {})
        d.update(kw)
        save_json(SUMMARY_FILE, d)


def cert_fingerprint(cfg):
    _, fp = run(['openssl', 'x509', '-in', cfg['cert'], '-noout', '-fingerprint', '-sha256'], check=True)
    return fp.split('=', 1)[-1].strip()


def _restart_agent(cfg):
    """Laufenden Agenten neu starten (neues Zertifikat/Freigaben wirken erst dann)."""
    code, out = run(list(cfg['agent_restart']), check=False, timeout=30)
    return code == 0


def _xfer_secret(cfg):
    try:
        txt = open(os.path.join(cfg['etc_dir'], 'leitstand', 'keys.conf'), encoding='utf-8').read()
    except OSError:
        return None
    m = re.search(r'key\s+"ns-xfer"\s*\{\s*algorithm\s+[\w-]+;\s*secret\s+"([^"]+)";', txt)
    return m.group(1) if m else None


def cmd_info(args):
    cfg = agent_cfg()
    st = settings()
    summ = load_json(SUMMARY_FILE, {}) if os.path.exists(SUMMARY_FILE) else {}
    ip = summ.get('ip') or ''
    print(f'Leitstand DNS-Agent {VERSION}')
    print(f'  Rolle:              {st["role"]} ({st["hostname"]}{", " + ip if ip else ""})')
    print(f'  Agent-URL:          https://{ip or socket.gethostname()}:{cfg["port"]}')
    print(f'  Zertifikat SHA-256: {cert_fingerprint(cfg)}')
    print(f'  Erlaubte Clients:   {", ".join(cfg["allowed_clients"]) or "alle"}')
    if st['role'] == 'secondary' and st.get('primary'):
        print(f'  Primary:            {st["primary"]["ip"]}:{st["primary"].get("port", 53)}')
    if st['role'] == 'primary':
        print(f'  Secondaries:        {", ".join(x["ip"] for x in st["secondaries"]) or "–"}')
    print('  Token:              nicht abrufbar (nur als Prüfsumme gespeichert) – neues mit „ns-agent.py token“')
    if args.secrets:
        x = _xfer_secret(cfg)
        print(f'  Schlüssel ns-xfer:  {x or "–"}   (für die Einrichtung eines Secondary)')


def cmd_cert(args):
    cfg = agent_cfg()
    st = settings()
    summ = load_json(SUMMARY_FILE, {}) if os.path.exists(SUMMARY_FILE) else {}
    ip = args.ip or summ.get('ip')
    if ip:
        ip_ok(ip)
    host = args.hostname or st['hostname']
    if args.hostname and args.hostname != st['hostname']:
        if not re.fullmatch(r'[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?', args.hostname):
            raise AgentError(f'Ungültiger Hostname: {args.hostname}')
        st['hostname'] = args.hostname
        save_json(SETTINGS_FILE, st)
        _update_summary(hostname=args.hostname)
        print(f'Hostname des Agents: {args.hostname}')
    fp = make_cert(cfg, host, [ip])
    url = f'https://{ip or host}:{cfg["port"]}'
    _update_summary(agent_cert_sha256=fp, agent_url=url, **({'ip': ip} if ip else {}))
    restarted = _restart_agent(cfg)
    print(f'Neues Zertifikat für {host}{" / " + ip if ip else ""}')
    print(f'  Zertifikat SHA-256: {fp}')
    print(f'  Agent-URL:          {url}')
    print('  Agent neu gestartet.' if restarted else '  Agent bitte neu starten: systemctl restart leitstand-dns-agent')
    print('  Im Leitstand: DNS › Server › Verbindung – Fingerabdruck leeren, „Prüfen“, vergleichen, speichern.')


def cmd_allow(args):
    cfg = agent_cfg()
    if args.clear:
        cfg['allowed_clients'] = []
    elif args.clients:
        cfg['allowed_clients'] = [str(ipaddress.ip_network(x.strip(), strict=False)) for x in args.clients.split(',') if x.strip()]
    else:
        raise AgentError('--clients NETZE oder --clear angeben')
    save_json(AGENT_FILE, cfg)
    restarted = _restart_agent(cfg)
    print(f'Erlaubte Clients: {", ".join(cfg["allowed_clients"]) or "alle"}' + ('' if restarted else ' – bitte Agent neu starten'))


def cmd_check():
    cfg = agent_cfg()
    st = settings()
    code, out = checkconf(cfg, zones=True)
    print('named-checkconf -z:', 'OK' if code == 0 else 'FEHLER')
    if code != 0 and out:
        print(out)
    s = status(cfg, st)
    print(f'BIND läuft: {"ja" if s["running"] else "nein"} · {s["bind"]}')
    for z in s['zones']:
        print(f'  {z["name"]:40} Seriennummer {z["serial"]}')
    return code


def make_cert(cfg, hostname, ips):
    san = ','.join([f'DNS:{hostname}'] + [f'IP:{ip}' for ip in ips if ip])
    run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
         '-keyout', cfg['key'], '-out', cfg['cert'], '-subj', f'/CN={hostname}', '-addext', f'subjectAltName={san}'],
        check=True, timeout=60)
    os.chmod(cfg['key'], 0o600)
    _, fp = run(['openssl', 'x509', '-in', cfg['cert'], '-noout', '-fingerprint', '-sha256'], check=True)
    return fp.split('=', 1)[-1].strip()


def init(args):
    cfg = agent_cfg()
    if args.agent_port:
        cfg['port'] = args.agent_port
    if args.allowed_clients:
        cfg['allowed_clients'] = [str(ipaddress.ip_network(x, strict=False)) for x in args.allowed_clients.split(',') if x.strip()]
    for k in ('etc_dir', 'lib_dir', 'cache_dir', 'named_conf', 'backup_dir'):
        v = getattr(args, k, None)
        if v:
            cfg[k] = v
    if args.rndc:
        cfg['rndc'] = args.rndc.split()
    os.makedirs(CONF_DIR, exist_ok=True)
    os.chmod(CONF_DIR, 0o700)
    st = settings()
    st['role'] = args.role
    st['hostname'] = args.hostname
    if args.ip:
        st['nameservers'] = st['nameservers'] or []
    if args.forwarders:
        st['forwarders'] = [ip_ok(x) for x in args.forwarders.split(',') if x.strip()]
    if args.port:
        st['port'] = args.port
    if args.listen:
        st['listen'] = args.listen.split(',')
        st['listen_v6'] = ['none']
    if args.stats_port:
        st['stats_port'] = args.stats_port
    if args.controls:
        ip, port = args.controls.rsplit(':', 1)
        st['controls'] = {'ip': ip, 'port': int(port)}
    if args.pid_file:
        st['pid_file'] = args.pid_file
    if args.transfer_source:
        st['transfer_source'] = args.transfer_source
    if args.role == 'secondary':
        if not args.primary_ip or not args.xfer_secret:
            raise AgentError('Secondary braucht --primary-ip und --xfer-secret (vom Primary)')
        st['primary'] = {'ip': ip_ok(args.primary_ip), 'port': int(args.primary_port or 53)}
    else:
        st['secondaries'] = [{'ip': ip_ok(x.split(':')[0]), 'port': int(x.split(':')[1]) if ':' in x else 53}
                             for x in (args.secondaries or '').split(',') if x.strip()]
    # Schlüssel: ns-xfer (Primary ↔ Secondary), leitstand (dynamische Updates/Lesen, nur Primary)
    xfer = args.xfer_secret or tsig_secret()
    keys = [f'key "ns-xfer" {{ algorithm hmac-sha256; secret "{xfer}"; }};']
    leit = None
    if args.role == 'primary':
        leit = tsig_secret()
        keys.append(f'key "leitstand" {{ algorithm hmac-sha256; secret "{leit}"; }};')
    keyfile = os.path.join(cfg['etc_dir'], 'leitstand', 'keys.conf')
    os.makedirs(os.path.dirname(keyfile), exist_ok=True)
    with open(keyfile, 'w', encoding='utf-8') as f:
        f.write('// Von Leitstand erzeugt – TSIG-Schlüssel (geheim halten)\n' + '\n'.join(keys) + '\n')
    os.chmod(keyfile, 0o640)
    try:
        import grp
        os.chown(keyfile, 0, grp.getgrnam('bind').gr_gid)
    except (KeyError, PermissionError, ImportError):
        pass
    # BIND-Hauptdateien auf unsere Dateien umstellen (Originale bleiben als .orig erhalten)
    for name, inc in (('named.conf.options', 'options.conf'), ('named.conf.local', 'zones.conf')):
        p = os.path.join(cfg['etc_dir'], name)
        if os.path.exists(p) and not os.path.exists(p + '.orig'):
            shutil.copy2(p, p + '.orig')
        with open(p, 'w', encoding='utf-8') as f:
            f.write(f'// Von Leitstand verwaltet – siehe {os.path.join(cfg["etc_dir"], "leitstand")}\n'
                    f'include "{os.path.join(cfg["etc_dir"], "leitstand", inc)}";\n')
    save_json(SETTINGS_FILE, st)
    apply_config(cfg, st, reload=False)
    token = new_token(cfg)
    fp = make_cert(cfg, args.hostname, [args.ip])
    summary = {
        'role': args.role, 'hostname': args.hostname, 'ip': args.ip,
        'agent_url': f'https://{args.ip or args.hostname}:{cfg["port"]}', 'agent_token': token, 'agent_cert_sha256': fp,
        'tsig_leitstand': {'name': 'leitstand', 'algorithm': 'hmac-sha256', 'secret': leit} if leit else None,
        'tsig_ns_xfer': {'name': 'ns-xfer', 'algorithm': 'hmac-sha256', 'secret': xfer} if args.role == 'primary' else None,
    }
    path = os.path.join(CONF_DIR, 'zugangsdaten.json')
    save_json(path, summary)
    print(json.dumps(summary, indent=2, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser(description='Leitstand DNS-Agent (BIND9)')
    sub = ap.add_subparsers(dest='cmd', required=True)
    i = sub.add_parser('init', help='Erstinstallation')
    i.add_argument('--role', choices=('primary', 'secondary'), required=True)
    i.add_argument('--hostname', required=True)
    i.add_argument('--ip', help='eigene IP (für Zertifikat und Ausgabe)')
    i.add_argument('--primary-ip')
    i.add_argument('--primary-port', type=int)
    i.add_argument('--secondaries', help='Primary: IPs der Secondaries, Komma-getrennt (ip oder ip:port)')
    i.add_argument('--xfer-secret', help='Secondary: Schlüssel ns-xfer vom Primary')
    i.add_argument('--forwarders', help='Komma-getrennt, z. B. 192.168.11.91')
    i.add_argument('--allowed-clients', help='Netze/IPs, die den Agenten aufrufen dürfen (z. B. Leitstand-IP)')
    i.add_argument('--agent-port', type=int)
    # nur für Tests/Sonderfälle
    i.add_argument('--port', type=int)
    i.add_argument('--listen')
    i.add_argument('--stats-port', type=int)
    i.add_argument('--controls')
    i.add_argument('--pid-file')
    i.add_argument('--transfer-source')
    i.add_argument('--etc-dir')
    i.add_argument('--lib-dir')
    i.add_argument('--cache-dir')
    i.add_argument('--named-conf')
    i.add_argument('--backup-dir')
    i.add_argument('--rndc')
    sub.add_parser('render', help='Konfiguration neu erzeugen und prüfen')
    sub.add_parser('serve', help='HTTPS-API starten')
    sub.add_parser('token', help='neues API-Token erzeugen')
    inf = sub.add_parser('info', help='Zugangsdaten anzeigen (ohne Token)')
    inf.add_argument('--secrets', action='store_true', help='auch den Schlüssel ns-xfer anzeigen')
    c = sub.add_parser('cert', help='neues Zertifikat erzeugen')
    c.add_argument('--ip')
    c.add_argument('--hostname')
    al = sub.add_parser('allow', help='erlaubte Clients des Agenten setzen')
    al.add_argument('--clients', help='Komma-getrennt, z. B. 192.168.11.5')
    al.add_argument('--clear', action='store_true', help='wieder alle erlauben')
    sub.add_parser('check', help='Konfiguration prüfen und Status anzeigen')
    a = ap.parse_args()
    try:
        if a.cmd == 'init':
            init(a)
        elif a.cmd == 'render':
            print(json.dumps(apply_config(agent_cfg(), settings(), reload=False), indent=2, ensure_ascii=False))
        elif a.cmd == 'serve':
            serve()
        elif a.cmd == 'token':
            token = new_token(agent_cfg())
            print(token)
            print('Altes Token ist ab sofort ungültig. Im Leitstand: DNS › Server › Verbindung – Token eintragen, speichern.', file=sys.stderr)
        elif a.cmd == 'info':
            cmd_info(a)
        elif a.cmd == 'cert':
            cmd_cert(a)
        elif a.cmd == 'allow':
            cmd_allow(a)
        elif a.cmd == 'check':
            sys.exit(cmd_check())
    except AgentError as e:
        print(f'Fehler: {e}', file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
