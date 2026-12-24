#!/usr/bin/env python3
# Leitstand Probe-Agent – misst aus Sicht eines Standorts (Ping, DNS, Traceroute, HTTP) und meldet an den Leitstand.
#
# Die Probe baut die Verbindung immer selbst auf (ausgehend, HTTPS) – der Leitstand muss die Probe nie erreichen.
# Ergebnisse liegen zuerst in einer lokalen Datenbank und werden erst gelöscht, wenn der Leitstand sie bestätigt hat
# (store-and-forward): fällt die Leitung oder der Leitstand aus, geht nichts verloren.
#
#   probe-agent.py enroll --url https://leitstand.example --code <Einmalcode>   (einmal bei der Einrichtung)
#   probe-agent.py run                                                          (Dienst, systemd)
#   probe-agent.py info                                                         (Zustand anzeigen)
#
# Nur Python-Standardbibliothek. Läuft als eigener Benutzer ohne root (Ping/Traceroute über die Systemprogramme).
import argparse
import datetime
import base64
import hashlib
import hmac
import http.client
import ipaddress
import math
import json
import os
import pty
import random
import re
import select
import socket
import sqlite3
import ssl
import struct
import subprocess
import shutil
import smtplib
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

VERSION = '1.5.11'
CONF_DIR = os.environ.get('LEITSTAND_PROBE_DIR', '/etc/leitstand-probe')
DATA_DIR = os.environ.get('LEITSTAND_PROBE_DATA', '/var/lib/leitstand-probe')
CONF_FILE = os.path.join(CONF_DIR, 'agent.json')
DB_FILE = os.path.join(DATA_DIR, 'probe.db')
AGENT_FILE = os.path.abspath(__file__)

MIN_INTERVAL = {'smoke': 60, 'ping': 15, 'dns': 15, 'http': 15, 'trace': 300, 'snmp': 60, 'p2p': 15, 'speed': 600, 'api': 15,
                'ntp': 15, 'dhcp': 60, 'ldap': 30, 'radius': 30, 'smtp': 60, 'tcp': 15, 'ssh': 60}
BATCH = 2000                  # Ergebnisse je Übertragung
MAX_DB_MB = 300               # darüber werden die ältesten Ergebnisse verworfen (auch unbestätigte)
LOCK = threading.Lock()


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def log(*a):
    print(*a, flush=True)


def load_conf():
    with open(CONF_FILE, encoding='utf-8') as f:
        return json.load(f)


def save_conf(c):
    os.makedirs(CONF_DIR, exist_ok=True)
    tmp = CONF_FILE + '.tmp'
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf-8') as f:
        json.dump(c, f, indent=2)
    os.replace(tmp, CONF_FILE)


# ---------------------------------------------------------------- lokale Datenbank (Puffer)

def db():
    os.makedirs(DATA_DIR, exist_ok=True)
    con = sqlite3.connect(DB_FILE, timeout=30, isolation_level=None)
    con.execute('PRAGMA journal_mode=WAL')
    con.execute('''CREATE TABLE IF NOT EXISTS results (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, test_id INTEGER NOT NULL, at TEXT NOT NULL,
        ok INTEGER NOT NULL, value REAL, data TEXT NOT NULL DEFAULT '{}', sent INTEGER NOT NULL DEFAULT 0)''')
    con.execute('CREATE INDEX IF NOT EXISTS results_sent ON results (sent, seq)')
    con.execute('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    return con


def kv_get(con, k, default=None):
    r = con.execute('SELECT v FROM kv WHERE k = ?', (k,)).fetchone()
    return json.loads(r[0]) if r else default


def kv_set(con, k, v):
    con.execute('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', (k, json.dumps(v)))


def store_result(test_id, ok, value, data, at=None):
    with LOCK:
        con = db()
        try:
            con.execute('INSERT INTO results (test_id, at, ok, value, data) VALUES (?, ?, ?, ?, ?)',
                        (int(test_id), at or now_iso(), 1 if ok else 0, None if value is None else float(value), json.dumps(data)[:16000]))
        finally:
            con.close()


def housekeeping(retention_days):
    """Bestätigte Ergebnisse nach 2 Tagen löschen, unbestätigte nach der Aufbewahrungszeit bzw. wenn die Datei zu groß wird."""
    with LOCK:
        con = db()
        try:
            cut_sent = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=2)).isoformat()
            cut_all = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=retention_days)).isoformat()
            con.execute('DELETE FROM results WHERE sent = 1 AND at < ?', (cut_sent,))
            con.execute('DELETE FROM results WHERE at < ?', (cut_all,))
            size = os.path.getsize(DB_FILE) / (1 << 20) if os.path.exists(DB_FILE) else 0
            if size > MAX_DB_MB:
                n = con.execute('SELECT COUNT(*) FROM results').fetchone()[0]
                con.execute('DELETE FROM results WHERE seq IN (SELECT seq FROM results ORDER BY seq LIMIT ?)', (max(1000, n // 5),))
                con.execute('VACUUM')
        finally:
            con.close()


# ---------------------------------------------------------------- Verbindung zum Leitstand

class Central:
    def __init__(self, conf):
        self.url = conf['url'].rstrip('/')
        self.token = conf.get('token')
        self.pin = (conf.get('cert_sha256') or '').replace(':', '').lower()
        u = urllib.parse.urlparse(self.url)
        if u.scheme not in ('https', 'http'):
            raise ValueError('Adresse des Leitstands: http(s)://…')
        self.scheme, self.host, self.port = u.scheme, u.hostname, u.port or (443 if u.scheme == 'https' else 80)
        self.base = u.path.rstrip('/')

    def _conn(self, timeout):
        if self.scheme == 'http':
            return http.client.HTTPConnection(self.host, self.port, timeout=timeout)
        if self.pin:
            # selbst signiertes Zertifikat: nur genau dieses (Fingerabdruck) annehmen
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        else:
            ctx = ssl.create_default_context()
        return http.client.HTTPSConnection(self.host, self.port, timeout=timeout, context=ctx)

    def call(self, method, path, body=None, timeout=60, raw=False):
        c = self._conn(timeout)
        try:
            c.connect()
            if self.pin and self.scheme == 'https':
                der = c.sock.getpeercert(binary_form=True)
                if hashlib.sha256(der).hexdigest() != self.pin:
                    raise ConnectionError('Zertifikat des Leitstands passt nicht zum hinterlegten Fingerabdruck')
            headers = {'User-Agent': f'leitstand-probe/{VERSION}', 'Accept': 'application/json'}
            data = None
            if body is not None:
                data = json.dumps(body, separators=(',', ':')).encode()
                headers['Content-Type'] = 'application/json'
            if self.token:
                headers['Authorization'] = f'Bearer {self.token}'
            c.request(method, f'{self.base}/api/probe-agent/v1{path}', body=data, headers=headers)
            r = c.getresponse()
            out = r.read(50 << 20)
            if r.status >= 400:
                try:
                    msg = json.loads(out).get('error') or r.reason
                except Exception:  # noqa: BLE001
                    msg = r.reason
                raise PermissionError(msg) if r.status in (401, 403) else ConnectionError(f'{r.status}: {msg}')
            return out if raw else json.loads(out or b'{}')
        finally:
            c.close()


# ---------------------------------------------------------------- Zustand und Position

_cpu_prev = None


def cpu_percent():
    global _cpu_prev
    try:
        with open('/proc/stat', encoding='utf-8') as f:
            p = [int(x) for x in f.readline().split()[1:]]
        idle, total = p[3] + (p[4] if len(p) > 4 else 0), sum(p)
        prev, _cpu_prev = _cpu_prev, (idle, total)
        if not prev or total == prev[1]:
            return None
        return round(100 * (1 - (idle - prev[0]) / (total - prev[1])), 1)
    except (OSError, ValueError):
        return None


def meminfo():
    out = {}
    try:
        with open('/proc/meminfo', encoding='utf-8') as f:
            for line in f:
                k, v = line.split(':', 1)
                out[k] = int(v.split()[0]) * 1024
    except (OSError, ValueError):
        pass
    return out


def run_cmd(cmd, timeout=30):
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=timeout, text=True)
        return p.returncode, p.stdout + p.stderr
    except FileNotFoundError:
        return 127, f'{cmd[0]} fehlt'
    except subprocess.TimeoutExpired:
        return 124, 'Zeitüberschreitung'


# ---------------------------------------------------------------- Uhrzeit und NTP der Probe
# Woher hat die Probe ihre Zeit? chrony oder systemd-timesyncd (mit Server, Stratum, Offset), im Container meist vom Host.
# Teuer genug, um es nur alle 5 Minuten zu fragen.
_TIME_CACHE = {'at': 0, 'v': None}


def _tz_name():
    code, out = run_cmd(['timedatectl', 'show', '-p', 'Timezone', '--value'], 5)
    if code == 0 and out.strip():
        return out.strip()
    try:
        with open('/etc/timezone', encoding='utf-8') as f:
            return f.read().strip()
    except OSError:
        return time.strftime('%Z')


def _dur_s(txt):
    # „34min 8s“, „1h 8min“, „32s“ → Sekunden
    tot = 0.0
    for num, unit in re.findall(r'([\d.]+)\s*(ms|us|µs|min|h|s)\b', txt or ''):
        tot += float(num) * {'ms': 0.001, 'us': 1e-6, 'µs': 1e-6, 'min': 60, 'h': 3600, 's': 1}[unit]
    return tot or None


def container_kind():
    """Docker/Podman ohne systemd im Container: an den Markierungsdateien erkennen."""
    if os.path.exists('/.dockerenv'):
        return 'docker'
    if os.path.exists('/run/.containerenv'):
        return 'podman'
    return None


_PLAT = {}


def platform_info():
    """Worauf die Probe läuft: Virtualisierung (lxc, kvm, docker …), Gerätemodell (Raspberry Pi, DMI) und Architektur."""
    if _PLAT:
        return _PLAT
    p = {'virt': None, 'model': None, 'vendor': None, 'arch': os.uname().machine}
    code, out = run_cmd(['systemd-detect-virt'], 5)
    if code == 0 and out.strip() and out.strip() != 'none':
        p['virt'] = out.strip()[:30]
    elif container_kind():
        p['virt'] = container_kind()
    for path in ('/proc/device-tree/model', '/sys/firmware/devicetree/base/model'):
        try:
            with open(path, 'rb') as f:
                p['model'] = f.read().decode('utf-8', 'replace').strip('\x00 \n')[:80] or None
            if p['model']:
                break
        except OSError:
            pass
    if not p['model']:
        for key, path in (('vendor', '/sys/class/dmi/id/sys_vendor'), ('model', '/sys/class/dmi/id/product_name')):
            try:
                with open(path, encoding='utf-8', errors='replace') as f:
                    p[key] = f.read().strip()[:80] or None
            except OSError:
                pass
    _PLAT.update(p)
    return p


def time_sync():
    if _TIME_CACHE['v'] is not None and time.time() - _TIME_CACHE['at'] < 300:
        return _TIME_CACHE['v']
    v = {'source': None, 'synced': None, 'server': None, 'server_ip': None, 'stratum': None, 'offset_ms': None, 'poll_s': None, 'tz': _tz_name(), 'virt': None}
    code, out = run_cmd(['systemd-detect-virt', '-c'], 5)
    if code == 0 and out.strip() and out.strip() != 'none':
        v['virt'] = out.strip()
    elif container_kind():
        v['virt'] = container_kind()
    code, out = run_cmd(['timedatectl', 'show', '-p', 'NTPSynchronized', '--value'], 5)
    if code == 0:
        v['synced'] = out.strip() == 'yes'
    # chrony: CSV – Referenz-ID, Name/IP, Stratum, Zeit, Abweichung der Systemuhr (s), …, Abfrageabstand (s), Leap
    if shutil_which('chronyc'):
        code, out = run_cmd(['chronyc', '-c', '-n', 'tracking'], 5)
        f = out.strip().split(',') if code == 0 else []
        if len(f) >= 13 and f[1] and f[1] != '0.0.0.0':
            v.update(source='chrony', server_ip=f[1], stratum=int(f[2]) if f[2].isdigit() else None, offset_ms=round(float(f[4]) * 1000, 3), poll_s=float(f[12]))
            code, out = run_cmd(['chronyc', '-c', 'tracking'], 5)
            g = out.strip().split(',') if code == 0 else []
            if len(g) > 1 and g[1] != f[1]:
                v['server'] = g[1]
    if not v['source']:
        code, out = run_cmd(['timedatectl', 'timesync-status'], 5)
        if code == 0 and 'Server' in out:
            kv = {k.strip(): val.strip() for k, _, val in (ln.partition(':') for ln in out.splitlines()) if val}
            m = re.match(r'([^\s(]+)\s*(?:\((.+)\))?', kv.get('Server', ''))
            if m:
                v.update(source='timesyncd', server_ip=m.group(1), server=m.group(2))
            if kv.get('Stratum', '').isdigit():
                v['stratum'] = int(kv['Stratum'])
            off = re.match(r'([+-]?[\d.]+)\s*(ms|us|µs|s)', kv.get('Offset', ''))
            if off:
                v['offset_ms'] = round(float(off.group(1)) * {'ms': 1, 'us': 0.001, 'µs': 0.001, 's': 1000}[off.group(2)], 3)
            v['poll_s'] = _dur_s(kv.get('Poll interval', '').split('(')[0])
    if not v['source'] and v['virt']:
        v['source'] = 'host'  # Container: die Uhr gehört dem Host (z. B. Proxmox), der Container stellt sie nicht selbst
    _TIME_CACHE.update(at=time.time(), v=v)
    return v


def health():
    m = meminfo()
    st = os.statvfs(DATA_DIR if os.path.exists(DATA_DIR) else '/')
    with LOCK:
        con = db()
        try:
            backlog = con.execute('SELECT COUNT(*) FROM results WHERE sent = 0').fetchone()[0]
            oldest = con.execute('SELECT MIN(at) FROM results WHERE sent = 0').fetchone()[0]
        finally:
            con.close()
    ntp = None
    code, out = run_cmd(['timedatectl', 'show', '-p', 'NTPSynchronized', '--value'], 5)
    if code == 0:
        ntp = out.strip() == 'yes'
    try:
        with open('/proc/uptime', encoding='utf-8') as f:
            up = float(f.read().split()[0])
    except (OSError, ValueError):
        up = None
    osname = ''
    try:
        with open('/etc/os-release', encoding='utf-8') as f:
            osname = dict(line.strip().split('=', 1) for line in f if '=' in line).get('PRETTY_NAME', '').strip('"')
    except OSError:
        pass
    return {
        'agent': VERSION, 'update_failed': update_failed(), 'python': sys.version.split()[0], 'os': osname, 'hostname': socket.gethostname(), 'platform': platform_info(),
        'cpu': cpu_percent(), 'ncpu': os.cpu_count(), 'load': os.getloadavg()[0] if hasattr(os, 'getloadavg') else None,
        'mem_total': m.get('MemTotal'), 'mem_avail': m.get('MemAvailable'),
        'disk_total': st.f_blocks * st.f_frsize, 'disk_free': st.f_bavail * st.f_frsize,
        'db_size': os.path.getsize(DB_FILE) if os.path.exists(DB_FILE) else 0,
        'backlog': backlog, 'backlog_oldest': oldest, 'uptime': up, 'ntp': ntp,
        # Uhr der Probe beim Melden – der Leitstand vergleicht sie mit seiner eigenen
        'clock': {'now': round(time.time(), 3), **time_sync()},
        'tools': {t: bool(shutil_which(t)) for t in ('ping', 'mtr', 'traceroute', 'snmpbulkwalk')},
        'p2p': {'port': RESPONDER.port, 'answered': RESPONDER.count} if 'RESPONDER' in globals() else None,
    }


def shutil_which(name):
    for d in os.environ.get('PATH', '/usr/sbin:/usr/bin:/sbin:/bin').split(':') + ['/usr/sbin', '/usr/bin', '/sbin', '/bin']:
        p = os.path.join(d, name)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def system_resolvers():
    out = []
    try:
        with open('/etc/resolv.conf', encoding='utf-8') as f:
            for line in f:
                m = re.match(r'\s*nameserver\s+(\S+)', line)
                if m:
                    out.append(m.group(1))
    except OSError:
        pass
    return out


def position(public_url):
    """Wo steht die Probe im Netz? Interne Adressen, Gateway, DNS-Server, öffentliche Adresse und Anbieter."""
    pos = {'at': now_iso(), 'interfaces': [], 'gateway': None, 'gateway6': None, 'resolvers': system_resolvers(), 'public': None}
    code, out = run_cmd(['ip', '-j', 'addr'], 5)
    if code == 0:
        try:
            for itf in json.loads(out):
                if itf.get('ifname') == 'lo':
                    continue
                addrs = [f"{a['local']}/{a['prefixlen']}" for a in itf.get('addr_info', []) if a.get('scope') == 'global']
                if addrs:
                    pos['interfaces'].append({'name': itf.get('ifname'), 'mac': itf.get('address', ''), 'state': itf.get('operstate', ''), 'mtu': itf.get('mtu'), 'addrs': addrs})
        except ValueError:
            pass
    for fam, key in (('-4', 'gateway'), ('-6', 'gateway6')):
        code, out = run_cmd(['ip', '-j', fam, 'route', 'show', 'default'], 5)
        if code == 0:
            try:
                r = json.loads(out)
                if r:
                    pos[key] = {'via': r[0].get('gateway'), 'dev': r[0].get('dev')}
            except ValueError:
                pass
    if public_url:
        try:
            req = urllib.request.Request(public_url, headers={'User-Agent': f'leitstand-probe/{VERSION}', 'Accept': 'application/json'})
            with urllib.request.urlopen(req, timeout=10) as r:  # noqa: S310 – Adresse kommt vom Leitstand
                d = json.loads(r.read(100000))
            ip = d.get('ip') or d.get('query')
            pub = {'ip': ip, 'hostname': d.get('hostname') or d.get('reverse'), 'city': d.get('city'), 'region': d.get('region') or d.get('regionName'),
                   'country': d.get('country') or d.get('countryCode'), 'loc': d.get('loc') or (f"{d['lat']},{d['lon']}" if 'lat' in d else None),
                   'org': d.get('org') or d.get('as') or d.get('isp'), 'timezone': d.get('timezone')}
            local = {a.split('/')[0] for i in pos['interfaces'] for a in i['addrs']}
            pub['nat'] = bool(ip) and ip not in local
            pos['public'] = pub
        except Exception as e:  # noqa: BLE001
            pos['public'] = {'error': str(e)[:200]}
    return pos


# ---------------------------------------------------------------- Messungen

def _host_ok(x):
    x = str(x or '').strip()
    if not x or len(x) > 253 or not re.match(r'^[A-Za-z0-9.:_\-\[\]]+$', x) or x.startswith('-'):
        raise ValueError(f'Ziel „{x}“ ungültig')
    return x


def _hosts_file(name):
    try:
        with open('/etc/hosts', encoding='utf-8') as f:
            for line in f:
                parts = line.split('#', 1)[0].split()
                if len(parts) > 1 and name.lower() in (x.lower() for x in parts[1:]):
                    return parts[0]
    except OSError:
        pass
    return None


def resolve(name, family=None):
    """Name zur IP – immer vollständig (mit Punkt am Ende), also ohne Suchdomain des Systems. Sonst landet ein
    nicht auflösbarer Name z. B. als www.orf.at.my.home auf einem Platzhalter-Eintrag und die Messung geht ins Leere.
    Namen ohne Punkt (z. B. „nas“) und Einträge aus /etc/hosts gehen weiter wie gewohnt."""
    name = name.strip('[]')
    try:
        ipaddress.ip_address(name)
        return name
    except ValueError:
        pass
    fam = {'4': socket.AF_INET, '6': socket.AF_INET6}.get(str(family or ''), socket.AF_UNSPEC)
    local = _hosts_file(name)
    if local:
        return local
    q = f'{name}.' if '.' in name and not name.endswith('.') else name
    try:
        return socket.getaddrinfo(q, None, fam, socket.SOCK_STREAM)[0][4][0]
    except OSError as e:
        raise ValueError(f'Name {name} nicht auflösbar ({e.strerror or e}){_why_unresolved(name)}') from None


def _why_unresolved(name):
    """Warum ein Name nicht auflösbar ist: den DNS-Server der Probe direkt fragen und dessen Antwortcode nennen
    (NXDOMAIN = gibt es nicht oder vom Filter gesperrt, SERVFAIL = Server kommt selbst nicht weiter)."""
    try:
        servers = system_resolvers()
        if not servers or '.' not in name:
            return ''
        server = servers[0]
        _ms, d = dns_query(server, name.rstrip('.'), 'A', 2.0)
        rc = d.get('rcode')
        if rc == 'NXDOMAIN':
            return f' – {server} antwortet NXDOMAIN: Name unbekannt oder im DNS-Filter gesperrt'
        if rc == 'SERVFAIL':
            return f' – {server} antwortet SERVFAIL: der DNS-Server kann den Namen selbst nicht auflösen (Forwarder?)'
        if rc == 'REFUSED':
            return f' – {server} verweigert die Antwort (REFUSED): Probe darf diesen Server nicht fragen'
        if rc == 'NOERROR' and not d.get('count'):
            return f' – {server} kennt den Namen, aber ohne Adresse (kein A-Eintrag)'
        if rc == 'NOERROR':
            return f' – {server} antwortet jetzt {", ".join(d.get("answers", [])[:2])} (vorübergehend?)'
        return f' – {server} antwortet {rc}'
    except (socket.timeout, TimeoutError):
        return f' – DNS-Server {servers[0]} antwortet nicht'
    except Exception:  # noqa: BLE001 – nur ein Hinweis
        return ''


def test_ping(p):
    target = resolve(_host_ok(p.get('target')), p.get('family'))
    count = max(1, min(int(p.get('count') or 10), 50))
    interval = max(0.2, float(p.get('interval') or 0.5))
    size = max(16, min(int(p.get('size') or 56), 1472))
    cmd = ['ping', '-n', '-c', str(count), '-i', str(interval), '-W', '2', '-s', str(size)]
    if p.get('family') in ('4', '6'):
        cmd.append('-' + p['family'])
    code, out = run_cmd(cmd + [target], timeout=count * interval + 15)
    rtts = [float(x) for x in re.findall(r'time[=<]([\d.]+)', out)]
    m = re.search(r'(\d+) packets transmitted, (\d+) (?:packets )?received', out)
    sent, recv = (int(m.group(1)), int(m.group(2))) if m else (count, len(rtts))
    ipm = re.search(r'PING \S+ \(([^)]+)\)', out)
    loss = round(100 * (sent - recv) / sent, 1) if sent else 100.0
    jitter = None
    if len(rtts) > 1:
        jitter = round(sum(abs(rtts[i] - rtts[i - 1]) for i in range(1, len(rtts))) / (len(rtts) - 1), 3)
    d = {'sent': sent, 'recv': recv, 'loss': loss, 'ip': ipm.group(1) if ipm else None,
         'min': min(rtts) if rtts else None, 'max': max(rtts) if rtts else None, 'jitter': jitter}
    if not rtts and code != 0:
        d['error'] = out.strip().splitlines()[-1][:200] if out.strip() else f'ping: {code}'
    if p.get('_keep_rtts'):
        d['_rtts'] = rtts
    avg = round(sum(rtts) / len(rtts), 3) if rtts else None
    return recv > 0, avg, d


# Smoke-Ping (wie SmokePing): viele Pings je Messung; alle Laufzeiten sortiert, Median als Hauptwert –
# das Diagramm zeigt daraus die Streuung („Rauch“) und den Median, eingefärbt nach Verlust
def test_smoke(p):
    q = dict(p)
    q['count'] = max(5, min(int(p.get('count') or 20), 100))
    q['interval'] = max(0.2, float(p.get('interval') or 1.0))
    q['_keep_rtts'] = True
    ok, _avg, d = test_ping(q)
    cmd_rtts = d.pop('_rtts', None)
    rtts = sorted(cmd_rtts or [])
    d['rtts'] = [round(x, 3) for x in rtts]
    med = None
    if rtts:
        n = len(rtts)
        med = rtts[n // 2] if n % 2 else (rtts[n // 2 - 1] + rtts[n // 2]) / 2
        med = round(med, 3)
    d['median'] = med
    return ok, med, d


# DNS: eigene kleine Abfrage direkt an den gewählten Server (ohne Betriebssystem-Resolver und ohne dessen Cache)
QTYPES = {'A': 1, 'NS': 2, 'CNAME': 5, 'SOA': 6, 'PTR': 12, 'MX': 15, 'TXT': 16, 'AAAA': 28, 'SRV': 33, 'CAA': 257}
RCODES = {0: 'NOERROR', 1: 'FORMERR', 2: 'SERVFAIL', 3: 'NXDOMAIN', 4: 'NOTIMP', 5: 'REFUSED'}


def _qname(name):
    out = b''
    for part in name.strip('.').split('.'):
        b = part.encode('idna') if part else b''
        if not b or len(b) > 63:
            raise ValueError(f'Name „{name}“ ungültig')
        out += bytes([len(b)]) + b
    return out + b'\0'


def _read_name(msg, off, depth=0):
    labels = []
    while True:
        if off >= len(msg) or depth > 20:
            raise ValueError('Antwort kaputt')
        n = msg[off]
        if n & 0xC0 == 0xC0:
            ptr = struct.unpack('!H', msg[off:off + 2])[0] & 0x3FFF
            name, _ = _read_name(msg, ptr, depth + 1)
            labels.append(name)
            return '.'.join(x for x in labels if x), off + 2
        if n == 0:
            return '.'.join(labels), off + 1
        labels.append(msg[off + 1:off + 1 + n].decode('ascii', 'replace'))
        off += 1 + n


def _rdata(msg, typ, off, ln):
    d = msg[off:off + ln]
    if typ == 1 and ln == 4:
        return socket.inet_ntop(socket.AF_INET, d)
    if typ == 28 and ln == 16:
        return socket.inet_ntop(socket.AF_INET6, d)
    if typ in (2, 5, 12):
        return _read_name(msg, off)[0]
    if typ == 15:
        return f'{struct.unpack("!H", d[:2])[0]} {_read_name(msg, off + 2)[0]}'
    if typ == 16:
        out, i = [], 0
        while i < len(d):
            out.append(d[i + 1:i + 1 + d[i]].decode('utf-8', 'replace'))
            i += 1 + d[i]
        return ' '.join(out)[:200]
    if typ == 6:
        mname, o = _read_name(msg, off)
        rname, o = _read_name(msg, o)
        return f'{mname} {rname} {struct.unpack("!I", msg[o:o + 4])[0]}'
    return d.hex()[:64]


def dns_query(server, name, qtype='A', timeout=3.0, tcp=False, port=53):
    qid = random.randint(0, 0xFFFF)
    q = struct.pack('!HHHHHH', qid, 0x0100, 1, 0, 0, 0) + _qname(name) + struct.pack('!HH', QTYPES[qtype], 1)
    fam = socket.AF_INET6 if ':' in server else socket.AF_INET
    t0 = time.perf_counter()
    if tcp:
        s = socket.socket(fam, socket.SOCK_STREAM)
        s.settimeout(timeout)
        try:
            s.connect((server, port))
            s.sendall(struct.pack('!H', len(q)) + q)
            ln = struct.unpack('!H', s.recv(2))[0]
            msg = b''
            while len(msg) < ln:
                chunk = s.recv(ln - len(msg))
                if not chunk:
                    break
                msg += chunk
        finally:
            s.close()
    else:
        s = socket.socket(fam, socket.SOCK_DGRAM)
        s.settimeout(timeout)
        try:
            s.sendto(q, (server, port))
            while True:
                msg, _ = s.recvfrom(4096)
                if len(msg) >= 12 and struct.unpack('!H', msg[:2])[0] == qid:
                    break
        finally:
            s.close()
    ms = (time.perf_counter() - t0) * 1000
    _, flags, qd, an, ns, ar = struct.unpack('!HHHHHH', msg[:12])
    off = 12
    for _ in range(qd):
        _, off = _read_name(msg, off)
        off += 4
    answers, ttl = [], None
    for _ in range(an):
        _, off = _read_name(msg, off)
        typ, _cls, t, ln = struct.unpack('!HHIH', msg[off:off + 10])
        off += 10
        if len(answers) < 8:
            answers.append(_rdata(msg, typ, off, ln))
        ttl = t if ttl is None else min(ttl, t)
        off += ln
    return ms, {'rcode': RCODES.get(flags & 0xF, str(flags & 0xF)), 'answers': answers, 'count': an, 'ttl': ttl,
                'aa': bool(flags & 0x0400), 'tc': bool(flags & 0x0200), 'ra': bool(flags & 0x0080), 'size': len(msg)}


# Schichten (OSI) zu einem Ziel: L3 = per IP erreichbar (Ping), L4 = Port nimmt TCP-Verbindungen an
def layer_l3(ip):
    if not shutil_which('ping'):
        return {'skipped': 'ping fehlt'}
    cmd = ['ping', '-n', '-c', '3', '-i', '0.2', '-W', '1', '-6' if ':' in ip else '-4', ip]
    code, out = run_cmd(cmd, timeout=8)
    rtts = [float(x) for x in re.findall(r'time[=<]([\d.]+)', out)]
    if not rtts and re.search(r'not permitted|permission denied', out, re.I):
        return {'skipped': 'Ping nicht erlaubt'}
    return {'ok': bool(rtts), 'rtt': round(sum(rtts) / len(rtts), 3) if rtts else None, 'loss': round(100 * (3 - len(rtts)) / 3, 1)}


# Gateway auf dem Weg zum Ziel (lokaler Router): per Ping erreichbar? Ergebnis 15 s zwischengespeichert,
# damit mehrere Tests im selben Durchlauf das Gateway nicht mehrfach anpingen
_GW_CACHE = {}


def layer_gw(ip):
    code, out = run_cmd(['ip', '-j', 'route', 'get', ip], 5)
    try:
        r = json.loads(out)[0] if code == 0 else {}
    except (ValueError, IndexError):
        r = {}
    gw = r.get('gateway')
    if not gw:
        return {'skipped': 'Ziel im selben Netz' if r else 'Weg unbekannt', 'dev': r.get('dev')}
    c = _GW_CACHE.get(gw)
    if c and time.time() - c[0] < 15:
        return dict(c[1])
    res = layer_l3(gw)
    res.update(ip=gw, dev=r.get('dev'))
    _GW_CACHE[gw] = (time.time(), res)
    return dict(res)


def layer_l4_tcp(ip, port, timeout=2.0):
    t0 = time.perf_counter()
    try:
        socket.create_connection((ip, port), timeout=timeout).close()
        return {'ok': True, 'ms': round((time.perf_counter() - t0) * 1000, 3)}
    except socket.timeout:
        return {'ok': False, 'error': 'keine Antwort'}
    except OSError as e:
        return {'ok': False, 'error': (e.strerror or str(e))[:80]}


def layers_wanted(p):
    return p.get('layers', True) is not False


def test_dns(p):
    servers = [x.strip() for x in str(p.get('server') or '').replace(';', ',').split(',') if x.strip()] or system_resolvers()[:1]
    if not servers:
        raise ValueError('kein DNS-Server')
    server = servers[0]
    ipaddress.ip_address(server)
    name = str(p.get('name') or '').strip().rstrip('.')
    qtype = str(p.get('type') or 'A').upper()
    if qtype not in QTYPES:
        raise ValueError(f'Typ {qtype} nicht unterstützt')
    uncached = bool(p.get('uncached'))
    port = int(p.get('port') or 53)
    lay = None
    if layers_wanted(p):
        lay = {'gw': layer_gw(server), 'l3': layer_l3(server), 'l4': {'tcp': layer_l4_tcp(server, port)}}
    # ohne Cache: zufälliger Name unterhalb der Domain – der Server muss dafür wirklich auflösen
    qname = f'ls-{random.getrandbits(40):010x}.{name}' if uncached else name
    try:
        ms, d = dns_query(server, qname, qtype, float(p.get('timeout') or 3), bool(p.get('tcp')), port)
    except socket.timeout:
        return False, None, _dns_layers({'server': server, 'name': qname, 'error': 'keine Antwort (Zeitüberschreitung)'}, lay, False, None, p)
    except OSError as e:
        return False, None, _dns_layers({'server': server, 'name': qname, 'error': str(e)[:200]}, lay, False, None, p)
    d.update(server=server, name=qname, type=qtype, uncached=uncached)
    exp_rc = str(p.get('expect') or '').strip().upper()
    if exp_rc in ('NXDOMAIN', 'NOERROR', 'REFUSED', 'SERVFAIL'):
        # erwarteter Antwortcode, z. B. NXDOMAIN für einen gesperrten Namen (Filter) oder REFUSED für einen fremden Client
        ok = d['rcode'] == exp_rc
        if not ok:
            d['error'] = f'erwartet {exp_rc}, Antwort {d["rcode"]}'
    elif uncached:
        ok = d['rcode'] in ('NOERROR', 'NXDOMAIN')
    else:
        ok = d['rcode'] == 'NOERROR' and d['count'] > 0
        exp = str(p.get('expect') or '').strip()
        if ok and exp:
            ok = any(exp in a for a in d['answers'])
            if not ok:
                d['error'] = f'erwartet „{exp}“'
    if not ok and 'error' not in d:
        d['error'] = d['rcode'] if d['rcode'] != 'NOERROR' else 'keine Antwort-Einträge'
    return ok, round(ms, 3), _dns_layers(d, lay, ok, ms, p, answered=True)


def _dns_layers(d, lay, ok, ms, p, answered=False):
    # L4 bei DNS: eine Antwort auf die Abfrage zeigt, dass der Port (UDP, bei „über TCP“ TCP) offen ist;
    # zusätzlich wird ein TCP-Verbindungsaufbau auf Port 53 gemessen
    if lay is None:
        return d
    tcp = lay['l4']['tcp']
    proto = 'tcp' if p.get('tcp') else 'udp'
    lay['l4'].update(proto=proto, answered=answered, ok=answered or tcp.get('ok', False), ms=tcp.get('ms'))
    lay['l7'] = {'ok': ok, 'ms': round(ms, 3) if ms is not None else None}
    d['layers'] = lay
    if not ok:
        l3 = lay['l3']
        down = l3.get('ok') is False and not lay['l4']['ok']
        d['layer_fail'] = ('gw' if down and lay.get('gw', {}).get('ok') is False else 'l3') if down else 'l4' if not lay['l4']['ok'] else 'l7'
    return d


def test_trace(p):
    target = resolve(_host_ok(p.get('target')))
    hops_max = max(1, min(int(p.get('max_hops') or 30), 64))
    count = max(1, min(int(p.get('count') or 3), 10))
    hops = []
    if shutil_which('mtr'):
        code, out = run_cmd(['mtr', '-n', '-j', '-c', str(count), '-m', str(hops_max), target], timeout=hops_max * count * 2 + 30)
        if code == 0:
            try:
                rep = json.loads(out)['report']
                for hb in rep.get('hubs', []):
                    host = hb.get('host')
                    hops.append({'hop': hb.get('count'), 'ip': None if host == '???' else host, 'loss': hb.get('Loss%'),
                                 'avg': hb.get('Avg'), 'best': hb.get('Best'), 'worst': hb.get('Wrst')})
            except (ValueError, KeyError):
                hops = []
    if not hops:
        code, out = run_cmd(['traceroute', '-n', '-q', str(count), '-w', '2', '-m', str(hops_max), target], timeout=hops_max * count * 3 + 30)
        for line in out.splitlines()[1:]:
            m = re.match(r'\s*(\d+)\s+(.*)', line)
            if not m:
                continue
            ipm = re.search(r'(\d+\.\d+\.\d+\.\d+|[0-9a-f:]+:[0-9a-f:]+)', m.group(2))
            times = [float(x) for x in re.findall(r'([\d.]+) ms', m.group(2))]
            stars = m.group(2).count('*')
            tot = len(times) + stars
            hops.append({'hop': int(m.group(1)), 'ip': ipm.group(1) if ipm else None, 'loss': round(100 * stars / tot, 1) if tot else 100,
                         'avg': round(sum(times) / len(times), 3) if times else None, 'best': min(times) if times else None, 'worst': max(times) if times else None})
    if not hops:
        return False, None, {'error': 'mtr/traceroute lieferte nichts'}
    try:
        dest = socket.getaddrinfo(target, None)[0][4][0]
    except OSError:
        dest = target
    last = hops[-1]
    reached = last.get('ip') == dest
    path = [h.get('ip') or '*' for h in hops]
    return reached, last.get('avg'), {'hops': hops, 'dest': dest, 'reached': reached, 'path': hashlib.sha1('>'.join(path).encode()).hexdigest()[:12]}


def test_http(p):
    url = str(p.get('url') or '').strip()
    timeout = max(1.0, min(float(p.get('timeout') or 10), 60))
    verify = p.get('verify_tls', True) is not False
    contains = str(p.get('contains') or '')
    exp = str(p.get('expect_status') or '').strip()
    d = {'url': url}
    lay = {} if layers_wanted(p) else None
    total0 = time.perf_counter()
    for _hop in range(6):
        u = urllib.parse.urlparse(url)
        if u.scheme not in ('http', 'https') or not u.hostname:
            raise ValueError('Adresse mit http(s):// angeben')
        port = u.port or (443 if u.scheme == 'https' else 80)
        t0 = time.perf_counter()
        try:
            ip = resolve(u.hostname)
            ai = socket.getaddrinfo(ip, port, type=socket.SOCK_STREAM)
        except (OSError, ValueError) as e:
            d.update(error=str(e)[:200])
            if lay is not None:
                d.update(layers={'dns': {'ok': False}}, layer_fail='dns')
            return False, None, d
        t_dns = time.perf_counter()
        fam, _, _, _, addr = ai[0]
        if lay is not None and 'l3' not in lay:
            tp = time.perf_counter()
            lay['gw'] = layer_gw(addr[0])
            lay['l3'] = layer_l3(addr[0])  # nur das erste Ziel (vor Weiterleitungen)
            dp = time.perf_counter() - tp  # Ping-Dauer nicht in die Zeiten rechnen
            t0 += dp
            t_dns += dp
            total0 += dp
        stage = 'l4'
        sock = socket.socket(fam, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        try:
            sock.connect(addr)
            t_conn = time.perf_counter()
            stage = 'l7'
            t_tls = t_conn
            cert_days = None
            if u.scheme == 'https':
                ctx = ssl.create_default_context()
                if not verify:
                    ctx.check_hostname = False
                    ctx.verify_mode = ssl.CERT_NONE
                sock = ctx.wrap_socket(sock, server_hostname=u.hostname)
                t_tls = time.perf_counter()
                cert = sock.getpeercert()
                if cert and cert.get('notAfter'):
                    cert_days = round((ssl.cert_time_to_seconds(cert['notAfter']) - time.time()) / 86400, 1)
            conn = (http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection)(u.hostname, port, timeout=timeout)
            conn.sock = sock
            path = (u.path or '/') + (f'?{u.query}' if u.query else '')
            conn.request(str(p.get('method') or 'GET').upper(), path, headers={'User-Agent': f'leitstand-probe/{VERSION}', 'Accept': '*/*', 'Connection': 'close'})
            r = conn.getresponse()
            t_first = time.perf_counter()
            body = r.read(5 << 20)
            t_end = time.perf_counter()
        except (OSError, http.client.HTTPException, ssl.SSLError) as e:
            d.update(error=str(e)[:200], ip=addr[0])
            if lay is not None:
                lay.setdefault('l4', {'ok': stage != 'l4', 'port': port, 'ms': round((t_conn - t_dns) * 1000, 3) if stage != 'l4' else None})
                lay['l7'] = {'ok': False}
                l3 = lay.get('l3') or {}
                down = stage == 'l4' and l3.get('ok') is False
                d.update(layers=lay, layer_fail=('gw' if (lay.get('gw') or {}).get('ok') is False else 'l3') if down else stage)
            return False, None, d
        finally:
            try:
                sock.close()
            except OSError:
                pass
        d.update(status=r.status, ip=addr[0], dns=round((t_dns - t0) * 1000, 2), connect=round((t_conn - t_dns) * 1000, 2),
                 tls=round((t_tls - t_conn) * 1000, 2) if u.scheme == 'https' else None, ttfb=round((t_first - t_tls) * 1000, 2),
                 download=round((t_end - t_first) * 1000, 2), bytes=len(body), cert_days=cert_days, final_url=url)
        if lay is not None and 'l4' not in lay:
            lay['l4'] = {'ok': True, 'ms': d['connect'], 'port': port}
        loc = r.getheader('Location')
        if r.status in (301, 302, 303, 307, 308) and loc and p.get('follow', True) is not False:
            url = urllib.parse.urljoin(url, loc)
            continue
        break
    d['total'] = round((time.perf_counter() - total0) * 1000, 2)
    if exp:
        ok = str(d.get('status')) in [x.strip() for x in exp.split(',')]
    else:
        ok = 200 <= int(d.get('status') or 0) < 400
    if ok and contains:
        ok = contains.encode() in body
        if not ok:
            d['error'] = f'Text „{contains[:40]}“ nicht gefunden'
    if not ok and 'error' not in d:
        d['error'] = f'Status {d.get("status")}'
    if lay is not None:
        lay['l7'] = {'ok': ok, 'ms': d['total'], 'status': d.get('status')}
        d['layers'] = lay
        if not ok:
            d['layer_fail'] = 'l7'
    return ok, d['total'], d


# ---------------------------------------------------------------- Werte aus Antworten (API und SNMP)
# Pfade wie  data[*].cpu  ·  Snapshots[0].RunningContainerCount  ·  [?Status=1]  ·  items[?state!=ok].name
# Ein Pfad liefert eine Liste von Treffern; „Zusammenfassen“ macht daraus einen Wert (erster, Summe, Mittel, …).
VALUE_STATE = {}  # letzte Zählerstände je Test/Wert (für Raten)
_SEG = re.compile(r'([^.\[\]]+)|\[(\*|-?\d+|\?[^\]]+)\]')


def path_eval(doc, path):
    cur = [doc]
    path = str(path or '').strip()
    if path in ('', '$', '.'):
        return cur
    if path.startswith('$'):
        path = path[1:].lstrip('.')
    for m in _SEG.finditer(path):
        key, br = m.group(1), m.group(2)
        nxt = []
        for c in cur:
            if key is not None:
                if isinstance(c, dict) and key in c:
                    nxt.append(c[key])
                elif isinstance(c, list):  # Schlüssel auf Liste: für jedes Element
                    nxt.extend(x[key] for x in c if isinstance(x, dict) and key in x)
            elif br == '*':
                if isinstance(c, list):
                    nxt.extend(c)
                elif isinstance(c, dict):
                    nxt.extend(c.values())
            elif br.startswith('?'):
                cond = br[1:]
                neg = '!=' in cond
                k, _, v = cond.partition('!=' if neg else '=')
                k, v = k.strip(), v.strip().strip('"\'')
                items = c if isinstance(c, list) else list(c.values()) if isinstance(c, dict) else []
                for x in items:
                    if isinstance(x, dict) and k in x:
                        hit = str(x[k]).lower() == v.lower()
                        if hit != neg:
                            nxt.append(x)
            else:
                i = int(br)
                if isinstance(c, list) and -len(c) <= i < len(c):
                    nxt.append(c[i])
        cur = nxt
    return cur


def xml_to_obj(text):
    """XML in dieselbe Struktur wie JSON: Elemente → Objekte, Attribute als @name, Text als #text (oder direkt)."""
    def conv(el):
        kids = list(el)
        attrs = {f'@{k.split("}")[-1]}': v for k, v in el.attrib.items()}
        txt = (el.text or '').strip()
        if not kids and not attrs:
            return txt
        out = dict(attrs)
        groups = {}
        for k in kids:
            groups.setdefault(k.tag.split('}')[-1], []).append(conv(k))
        for tag, vs in groups.items():
            out[tag] = vs if len(vs) > 1 else vs[0]
        if txt:
            out['#text'] = txt
        return out
    root = ET.fromstring(text)
    return {root.tag.split('}')[-1]: conv(root)}


def num_of(v):
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r'-?\d+(?:[.,]\d+)?(?:[eE][-+]?\d+)?', str(v or ''))
    return float(m.group(0).replace(',', '.')) if m else None


def aggregate(vals, agg):
    agg = agg or 'first'
    if agg == 'count':
        return float(len(vals))
    if agg == 'first':
        return vals[0] if vals else None
    nums = [n for n in (num_of(v) for v in vals) if n is not None]
    if not nums:
        return None
    return {'sum': sum(nums), 'avg': sum(nums) / len(nums), 'min': min(nums), 'max': max(nums)}.get(agg, nums[0])


def compute_values(cfgs, fetch, key):
    """cfgs: Liste der Wert-Festlegungen; fetch(quelle) → Liste roher Treffer. Ergebnis: Liste {label, value|text, unit}."""
    out = []
    now = time.time()
    prev = VALUE_STATE.get(key) or {}
    state = {}
    for i, c in enumerate(cfgs[:30]):
        e = {'label': str(c.get('label') or f'Wert {i + 1}')[:60], 'unit': str(c.get('unit') or '')[:16]}
        try:
            raw = fetch(c.get('src') or '')
            kind = c.get('kind') or 'number'
            if kind == 'text':
                v = aggregate(raw, 'first' if (c.get('agg') or 'first') not in ('count',) else 'count')
                e['text'] = '' if v is None else str(v)[:200]
                if isinstance(v, (dict, list)):
                    e['text'] = json.dumps(v)[:200]
            else:
                v = aggregate(raw, c.get('agg'))
                v = num_of(v) if not isinstance(v, float) else v
                if v is not None and c.get('div'):
                    d = num_of(aggregate(fetch(c['div']), c.get('agg') if c.get('agg') != 'count' else 'sum'))
                    den = (v + d) if (d is not None and c.get('div_mode') == 'sum') else d
                    v = v / den if den else None
                if v is not None and kind == 'counter':
                    state[i] = (now, v)
                    pv = prev.get(i)
                    v = (v - pv[1]) / (now - pv[0]) if pv and now > pv[0] and v >= pv[1] else None
                    if v is None:
                        e['first'] = True
                if v is not None:
                    v = v * float(c.get('scale') or 1)
                    e['value'] = round(v, 6)
                else:
                    e['value'] = None
                    if not raw and 'first' not in e:
                        e['error'] = 'nicht gefunden'
        except Exception as ex:  # noqa: BLE001
            e['error'] = str(ex)[:120]
        out.append(e)
    VALUE_STATE[key] = state
    return out


def _api_request(p, limit=512 << 10):
    url = str(p.get('url') or '').strip()
    u = urllib.parse.urlparse(url)
    if u.scheme not in ('http', 'https') or not u.hostname:
        raise ValueError('Adresse mit http(s):// angeben')
    headers = {'User-Agent': f'leitstand-probe/{VERSION}', 'Accept': 'application/json, application/xml;q=0.9, */*;q=0.5'}
    for hd in p.get('headers') or []:
        n, v = str(hd.get('name') or '').strip(), str(hd.get('value') or '')
        if n and re.match(r'^[A-Za-z0-9-]+$', n) and '\n' not in v and '\r' not in v:
            headers[n] = v
    auth = p.get('auth') or 'none'
    secret = str(p.get('secret') or '')
    query = u.query
    if auth == 'bearer':
        headers['Authorization'] = f'Bearer {secret}'
    elif auth == 'header':
        headers[str(p.get('auth_name') or 'X-API-Key')] = str(p.get('auth_prefix') or '') + secret
    elif auth == 'basic':
        import base64  # noqa: PLC0415
        headers['Authorization'] = 'Basic ' + base64.b64encode(f'{p.get("user") or ""}:{secret}'.encode()).decode()
    elif auth == 'query':
        query = '&'.join(x for x in (query, urllib.parse.urlencode({str(p.get('auth_name') or 'apikey'): secret})) if x)
    body = p.get('body')
    data = None
    if body not in (None, '') and (p.get('method') or 'GET') in ('POST', 'PUT'):
        data = str(body).encode()
        headers.setdefault('Content-Type', 'application/json' if str(body).lstrip()[:1] in '{[' else 'text/plain')
    port = u.port or (443 if u.scheme == 'https' else 80)
    ip = resolve(u.hostname)
    timeout = max(1.0, min(float(p.get('timeout') or 10), 60))
    t0 = time.perf_counter()
    sock = socket.create_connection((ip, port), timeout=timeout)
    try:
        if u.scheme == 'https':
            ctx = ssl.create_default_context()
            if p.get('verify_tls') is False:
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
            sock = ctx.wrap_socket(sock, server_hostname=u.hostname)
        c = (http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection)(u.hostname, port, timeout=timeout)
        c.sock = sock
        c.request(str(p.get('method') or 'GET').upper(), (u.path or '/') + (f'?{query}' if query else ''), body=data, headers=headers)
        r = c.getresponse()
        raw = r.read(limit + 1)
        ms = (time.perf_counter() - t0) * 1000
        return {'status': r.status, 'ms': round(ms, 2), 'ip': ip, 'ctype': r.getheader('Content-Type') or '', 'body': raw[:limit], 'truncated': len(raw) > limit}
    finally:
        try:
            sock.close()
        except OSError:
            pass


def parse_body(res, fmt='auto'):
    text = res['body'].decode('utf-8', 'replace')
    fmt = fmt or 'auto'
    if fmt == 'auto':
        ct = res.get('ctype', '').lower()
        t = text.lstrip()
        fmt = 'json' if 'json' in ct or t[:1] in '{[' else 'xml' if 'xml' in ct or t[:1] == '<' else 'text'
    if fmt == 'json':
        return json.loads(text), 'json'
    if fmt == 'xml':
        return xml_to_obj(text), 'xml'
    return text, 'text'


def test_api(p, test_id=None):
    res = _api_request(p)
    d = {'status': res['status'], 'ms': res['ms'], 'ip': res['ip']}
    exp = str(p.get('expect_status') or '').strip()
    ok = str(res['status']) in [x.strip() for x in exp.split(',')] if exp else 200 <= res['status'] < 300
    if not ok:
        d['error'] = f'HTTP {res["status"]}'
        return False, None, d
    try:
        doc, fmt = parse_body(res, p.get('format'))
    except (ValueError, ET.ParseError) as e:
        d['error'] = f'Antwort nicht lesbar: {e}'[:200]
        return False, None, d
    d['format'] = fmt
    vals = compute_values(p.get('values') or [], lambda src: path_eval(doc, src) if fmt != 'text' else ([doc] if not src else re.findall(src, doc)), f'api{test_id}')
    d['values'] = vals
    main = next((v['value'] for v in vals if v.get('value') is not None), None)
    return True, main if main is not None else res['ms'], d


# ---------------------------------------------------------------- SNMP (Interface-Statistik von Router, Firewall, Switch)
# Über die net-snmp-Programme (Paket „snmp“). Zugangsdaten stehen nur in einer kurzlebigen Konfigurationsdatei
# (0600, eigener Ordner) – nie in der Befehlszeile, wo andere Prozesse sie sehen könnten.
IF_COLS = {
    'descr': '1.3.6.1.2.1.2.2.1.2', 'admin': '1.3.6.1.2.1.2.2.1.7', 'oper': '1.3.6.1.2.1.2.2.1.8',
    'in_disc': '1.3.6.1.2.1.2.2.1.13', 'in_err': '1.3.6.1.2.1.2.2.1.14', 'out_disc': '1.3.6.1.2.1.2.2.1.19', 'out_err': '1.3.6.1.2.1.2.2.1.20',
    'name': '1.3.6.1.2.1.31.1.1.1.1', 'in': '1.3.6.1.2.1.31.1.1.1.6', 'out': '1.3.6.1.2.1.31.1.1.1.10',
    'speed': '1.3.6.1.2.1.31.1.1.1.15', 'alias': '1.3.6.1.2.1.31.1.1.1.18',
}
IF_FALLBACK = {'in': '1.3.6.1.2.1.2.2.1.10', 'out': '1.3.6.1.2.1.2.2.1.16', 'speed': '1.3.6.1.2.1.2.2.1.5'}  # 32 bit, ohne ifXTable
SNMP_STATE = {}  # Zählerstände der letzten Abfrage je Test (für Raten)


def _snmp_conf(p):
    line_ok = lambda v: re.sub(r'[\r\n]', '', str(v or ''))  # noqa: E731
    if str(p.get('version') or '2c') == '3':
        lvl = 'authPriv' if p.get('priv_pass') else 'authNoPriv' if p.get('auth_pass') else 'noAuthNoPriv'
        lines = ['defVersion 3', f'defSecurityName {line_ok(p.get("user"))}', f'defSecurityLevel {lvl}']
        if p.get('auth_pass'):
            lines += [f'defAuthType {line_ok(p.get("auth_proto") or "SHA")}', f'defAuthPassphrase {line_ok(p["auth_pass"])}']
        if p.get('priv_pass'):
            lines += [f'defPrivType {line_ok(p.get("priv_proto") or "AES")}', f'defPrivPassphrase {line_ok(p["priv_pass"])}']
    else:
        lines = ['defVersion 2c', f'defCommunity {line_ok(p.get("community") or "public")}']
    return '\n'.join(lines) + '\n'


class SnmpSession:
    def __init__(self, p):
        if not shutil_which('snmpbulkwalk'):
            raise ValueError('net-snmp fehlt – im Container: apt install snmp')
        self.host = resolve(_host_ok(p.get('host')))
        self.target = f'{"udp6:[" + self.host + "]" if ":" in self.host else self.host}:{int(p.get("port") or 161)}'
        self.dir = tempfile.mkdtemp(prefix='ls-snmp-', dir=DATA_DIR if os.path.isdir(DATA_DIR) else None)
        os.chmod(self.dir, 0o700)
        fd = os.open(os.path.join(self.dir, 'snmp.conf'), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(_snmp_conf(p))
        self.env = {**os.environ, 'SNMPCONFPATH': self.dir, 'SNMP_PERSISTENT_DIR': self.dir, 'HOME': self.dir, 'MIBS': ''}
        self.timeout = str(max(1, min(int(p.get('timeout') or 3), 10)))

    def close(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _run(self, tool, *oids):
        try:
            r = subprocess.run([tool, '-On', '-Oq', '-Oe', '-Ot', '-m', '', '-t', self.timeout, '-r', '1', self.target, *oids],
                               capture_output=True, text=True, timeout=60, env=self.env)
        except subprocess.TimeoutExpired:
            raise ValueError('SNMP: Zeitüberschreitung') from None
        if r.returncode != 0 and not r.stdout.strip():
            msg = (r.stderr.strip().splitlines() or ['keine Antwort'])[-1]
            raise ValueError(f'SNMP: {msg[:200]}')
        out = {}
        for line in r.stdout.splitlines():
            parts = line.split(None, 1)
            if len(parts) < 1 or not parts[0].startswith('.'):
                continue
            v = parts[1].strip() if len(parts) > 1 else ''
            if v.startswith('"') and v.endswith('"') and len(v) >= 2:
                v = v[1:-1]
            if v.startswith('No Such') or v.startswith('No more'):
                continue
            out[parts[0][1:]] = v
        return out

    def get(self, *oids):
        return self._run('snmpget', *oids)

    def walk(self, oid):
        return {k[len(oid) + 1:]: v for k, v in self._run('snmpbulkwalk', '-Cr25', oid).items() if k.startswith(oid + '.')}


def _int(v):
    try:
        return int(str(v).split()[0])
    except (ValueError, IndexError):
        return None


def _snmp_fetch(sess, mode):
    def fetch(oid):
        oid = str(oid or '').strip().lstrip('.')
        if not re.match(r'^\d+(\.\d+)*$', oid):
            raise ValueError(f'OID „{oid}“ ungültig')
        if mode(oid) == 'get':
            return [v for v in sess.get(oid).values()]
        return list(sess.walk(oid).values())
    return fetch


def test_snmp(p, test_id=None):
    sess = SnmpSession(p)
    cfgs = p.get('values') or []
    modes = {str(c.get('src') or '').strip().lstrip('.'): c.get('mode') or 'get' for c in cfgs}
    for c in cfgs:
        if c.get('div'):
            modes.setdefault(str(c['div']).strip().lstrip('.'), c.get('mode') or 'get')
    try:
        sysd = sess.get('1.3.6.1.2.1.1.5.0', '1.3.6.1.2.1.1.1.0', '1.3.6.1.2.1.1.3.0')
        t_now = time.time()
        values = compute_values(cfgs, _snmp_fetch(sess, lambda o: modes.get(o, 'get')), f'snmp{test_id}') if cfgs else []
        cols = {k: {} for k in IF_COLS}
        # Zeitpunkt der Zähler: Mitte zwischen Beginn der Ein- und Ende der Aus-Abfrage (nicht vor allen Abfragen –
        # sonst ergibt eine länger dauernde Abfrage eine zu hohe Rate, z. B. über 100 % Auslastung)
        t_ctr = {}
        for k, oid in (IF_COLS.items() if not p.get('no_interfaces') else ()):
            try:
                if k == 'in':
                    t_ctr['a'] = time.time()
                cols[k] = sess.walk(oid)
                if k == 'out':
                    t_ctr['b'] = time.time()
            except ValueError:
                if k in ('name', 'alias'):
                    cols[k] = {}
                    continue
                raise
        for k, oid in (IF_FALLBACK.items() if not p.get('no_interfaces') else ()):
            if not cols.get(k):
                if k == 'in':
                    t_ctr['a'] = time.time()
                cols[k] = sess.walk(oid)
                if k == 'out':
                    t_ctr['b'] = time.time()
                if k == 'speed':  # ifSpeed in bit/s → Mbit/s wie ifHighSpeed
                    cols[k] = {i: str((_int(v) or 0) // 1000000) for i, v in cols[k].items()}
    finally:
        sess.close()
    want = [x.strip() for x in str(p.get('interfaces') or '').split(',') if x.strip()]
    idxs = sorted({*cols['descr'], *cols['name']}, key=lambda i: int(i) if i.isdigit() else 0)
    names = {i: cols['name'].get(i) or cols['descr'].get(i) or i for i in idxs}
    if want:
        sel = [i for i in idxs if i in want or names[i] in want or names[i].lower() in [w.lower() for w in want]]
    else:
        # ohne Auswahl: Interfaces, die verbunden sind (ohne Loopback/Null) – unbenutzte Switch-Ports bleiben weg
        sel = [i for i in idxs if _int(cols['oper'].get(i)) == 1 and not re.match(r'^(lo|loopback|null|nu)\d*$', names[i], re.I)]
    sel = sel[:64]
    if 'a' in t_ctr and 'b' in t_ctr:
        t_now = (t_ctr['a'] + t_ctr['b']) / 2
    prev = SNMP_STATE.get(test_id) or {}
    state = {'t': t_now, 'if': {}}
    ifs = []
    worst = None
    tin = tout = 0
    rated = False
    down = 0
    dt = t_now - prev.get('t', 0) if prev else 0
    for i in sel:
        cin, cout = _int(cols['in'].get(i)), _int(cols['out'].get(i))
        errs = {k: _int(cols[k].get(i)) for k in ('in_err', 'out_err', 'in_disc', 'out_disc')}
        state['if'][i] = {'in': cin, 'out': cout, **errs}
        speed = _int(cols['speed'].get(i)) or 0
        oper = _int(cols['oper'].get(i))
        # „nicht verbunden“ zählt nur bei ausdrücklich gewählten Interfaces
        if want and oper not in (1, None) and _int(cols['admin'].get(i)) == 1:
            down += 1
        e = {'idx': i, 'name': names[i], 'alias': cols['alias'].get(i, ''), 'oper': {1: 'up', 2: 'down', 3: 'testing', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown'}.get(oper, str(oper)),
             'speed': speed, 'in_bps': None, 'out_bps': None, 'util': None}
        pv = (prev.get('if') or {}).get(i)
        if pv and 0 < dt < 3600:
            def rate(a, b):
                return (a - b) * 8 / dt if a is not None and b is not None and a >= b else None
            e['in_bps'], e['out_bps'] = rate(cin, pv.get('in')), rate(cout, pv.get('out'))
            for k in ('in_err', 'out_err', 'in_disc', 'out_disc'):
                e[k] = errs[k] - pv[k] if errs[k] is not None and pv.get(k) is not None and errs[k] >= pv[k] else None
            if e['in_bps'] is not None:
                rated = True
                tin += e['in_bps']
                tout += e['out_bps'] or 0
                if speed:
                    e['util'] = round(max(e['in_bps'], e['out_bps'] or 0) / (speed * 1e6) * 100, 2)
                    worst = e['util'] if worst is None else max(worst, e['util'])
            for k in ('in_bps', 'out_bps'):
                if e[k] is not None:
                    e[k] = round(e[k])
        ifs.append(e)
    SNMP_STATE[test_id] = state
    up = _int(sysd.get('1.3.6.1.2.1.1.3.0'))
    d = {'host': sess.host, 'sysname': sysd.get('1.3.6.1.2.1.1.5.0', ''), 'sysdescr': sysd.get('1.3.6.1.2.1.1.1.0', '')[:200],
         'uptime': up / 100 if up is not None else None, 'interfaces': ifs, 'in_bps': round(tin) if rated else None, 'out_bps': round(tout) if rated else None,
         'down': down, 'first': not rated}
    if values:
        d['values'] = values
    if not sel and not p.get('no_interfaces'):
        d['error'] = 'keine passenden Interfaces'
        return False, None, d
    if p.get('no_interfaces'):
        main = next((v['value'] for v in values if v.get('value') is not None), None)
        return True, main, d
    return True, worst, d


# ---------------------------------------------------------------- Probe zu Probe (UDP, mit Schlüssel signiert)
# Jede Probe beantwortet Pakete anderer Probes auf einem UDP-Port – nur, wenn sie mit dem gemeinsamen Schlüssel
# (vom Leitstand) signiert sind, und höchstens 200 je Sekunde. Antwort = gleiches Paket, also nie größer als die Anfrage.
P2P_MAGIC = b'LSP1'
P2P_HDR = struct.Struct('!4sQIQ')  # magic, Absender-Probe, Nummer, Sendezeit (ns)


def _p2p_sig(key, head):
    return hmac_new(key, head)[:16]


def hmac_new(key, data):
    import hmac  # noqa: PLC0415 – nur hier gebraucht
    return hmac.new(key, data, hashlib.sha256).digest()


class P2PResponder:
    def __init__(self):
        self.key = None
        self.port = 0
        self.sock = None
        self.thread = None
        self.lock = threading.Lock()
        self.count = 0
        self.failed_at = 0

    def configure(self, key_hex, port):
        key = bytes.fromhex(key_hex) if key_hex else None
        port = int(port or 0)
        with self.lock:
            self.key = key
            if port == self.port and (self.sock or not port or time.time() - self.failed_at < 600):
                return
            if self.sock:
                try:
                    self.sock.close()
                except OSError:
                    pass
                self.sock = None
            self.port = port
            if not port or not key:
                return
            try:
                try:
                    s = socket.socket(socket.AF_INET6, socket.SOCK_DGRAM)
                    s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
                    s.bind(('::', port))
                except OSError as e:
                    if e.errno == 98:  # belegt – kein zweiter Versuch über IPv4
                        raise
                    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                    s.bind(('0.0.0.0', port))
            except OSError:
                self.failed_at = time.time()  # erst in 10 Minuten wieder versuchen
                raise
            self.sock = s
            self.thread = threading.Thread(target=self.loop, args=(s,), daemon=True)
            self.thread.start()
            log(f'Probe-zu-Probe: antworte auf UDP {port}')

    def loop(self, s):
        win, n = int(time.time()), 0
        while True:
            try:
                data, addr = s.recvfrom(2048)
            except OSError:
                return
            now = int(time.time())
            if now != win:
                win, n = now, 0
            n += 1
            if n > 200 or len(data) < P2P_HDR.size + 16 or not data.startswith(P2P_MAGIC):
                continue
            key = self.key
            if not key or not hmac_compare(_p2p_sig(key, data[:P2P_HDR.size]), data[P2P_HDR.size:P2P_HDR.size + 16]):
                continue
            try:
                s.sendto(data, addr)
                self.count += 1
            except OSError:
                pass


def hmac_compare(a, b):
    import hmac  # noqa: PLC0415
    return hmac.compare_digest(a, b)


RESPONDER = P2PResponder()
P2P_KEY = {'key': None, 'self': 0}


def test_p2p(p):
    if not P2P_KEY['key']:
        raise ValueError('kein Schlüssel für Probe-zu-Probe (kommt vom Leitstand)')
    host = p.get('host')
    if not host:
        raise ValueError(p.get('host_error') or 'Adresse der Gegenstelle unbekannt (hat sie sich schon gemeldet?)')
    ip = resolve(_host_ok(host))
    port = int(p.get('port') or 8862)
    count = max(1, min(int(p.get('count') or 20), 100))
    interval = max(0.05, min(float(p.get('interval') or 0.2), 2))
    size = max(P2P_HDR.size + 16, min(int(p.get('size') or 64), 1400))
    key = bytes.fromhex(P2P_KEY['key'])
    fam = socket.AF_INET6 if ':' in ip else socket.AF_INET
    s = socket.socket(fam, socket.SOCK_DGRAM)
    s.settimeout(0.05)
    sent = {}
    rtts = {}
    order = []
    try:
        s.connect((ip, port))
        t_end = None
        i = 0
        nxt = time.perf_counter()
        while True:
            now = time.perf_counter()
            if i < count and now >= nxt:
                head = P2P_HDR.pack(P2P_MAGIC, P2P_KEY['self'], i, time.perf_counter_ns())
                pkt = head + _p2p_sig(key, head)
                pkt += b'\0' * (size - len(pkt))
                try:
                    s.send(pkt)
                except OSError as e:
                    raise ValueError(f'Senden an {ip}:{port}: {e}') from None
                sent[i] = time.perf_counter_ns()
                i += 1
                nxt += interval
                if i == count:
                    t_end = time.perf_counter() + 2.0
            try:
                data = s.recv(2048)
                tr = time.perf_counter_ns()
                if len(data) >= P2P_HDR.size and data.startswith(P2P_MAGIC):
                    _, _, seq, _ = P2P_HDR.unpack(data[:P2P_HDR.size])
                    if seq in sent and seq not in rtts:
                        rtts[seq] = (tr - sent[seq]) / 1e6
                        order.append(seq)
            except (socket.timeout, BlockingIOError):
                pass
            except ConnectionRefusedError:
                pass
            if t_end and (time.perf_counter() > t_end or len(rtts) == count):
                break
    finally:
        s.close()
    vals = [rtts[k] for k in sorted(rtts)]
    loss = round(100 * (count - len(rtts)) / count, 1)
    jitter = round(sum(abs(vals[j] - vals[j - 1]) for j in range(1, len(vals))) / (len(vals) - 1), 3) if len(vals) > 1 else None
    reorder = sum(1 for j in range(1, len(order)) if order[j] < order[j - 1])
    d = {'peer': p.get('peer_name', ''), 'host': ip, 'port': port, 'sent': count, 'recv': len(rtts), 'loss': loss, 'jitter': jitter,
         'min': round(min(vals), 3) if vals else None, 'max': round(max(vals), 3) if vals else None, 'reorder': reorder}
    if not vals:
        d['error'] = f'keine Antwort von {ip}:{port} (Gegenstelle erreichbar? UDP {port} freigegeben?)'
    return bool(vals), round(sum(vals) / len(vals), 3) if vals else None, d


# ---------------------------------------------------------------- Internet-Geschwindigkeit
def _http_timed(url, method='GET', body=None, timeout=60, limit=200 << 20):
    u = urllib.parse.urlparse(url)
    if u.scheme not in ('http', 'https') or not u.hostname:
        raise ValueError('Adresse mit http(s):// angeben')
    port = u.port or (443 if u.scheme == 'https' else 80)
    ip = resolve(u.hostname)
    t0 = time.perf_counter()
    sock = socket.create_connection((ip, port), timeout=timeout)
    try:
        if u.scheme == 'https':
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=u.hostname)
        t_conn = time.perf_counter()
        c = (http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection)(u.hostname, port, timeout=timeout)
        c.sock = sock
        c.putrequest(method, (u.path or '/') + (f'?{u.query}' if u.query else ''))
        c.putheader('User-Agent', f'leitstand-probe/{VERSION}')
        c.putheader('Accept', '*/*')
        if body is not None:
            c.putheader('Content-Type', 'application/octet-stream')
            c.putheader('Content-Length', str(len(body)))
        c.endheaders()
        t_up0 = time.perf_counter()
        if body is not None:
            mv = memoryview(body)
            for off in range(0, len(body), 1 << 16):
                sock.sendall(mv[off:off + (1 << 16)])
        r = c.getresponse()
        t_first = time.perf_counter()
        n = 0
        while n <= limit:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            n += len(chunk)
        t_end = time.perf_counter()
        return {'status': r.status, 'connect': t_conn - t0, 'up_s': t_first - t_up0, 'first': t_first - t_up0, 'down_s': t_end - t_first, 'bytes': n, 'ip': ip}
    finally:
        try:
            sock.close()
        except OSError:
            pass


def test_speed(p):
    down_url = str(p.get('down_url') or 'https://speed.cloudflare.com/__down?bytes={bytes}')
    up_url = str(p.get('up_url') or 'https://speed.cloudflare.com/__up')
    down_b = int(max(1, min(float(p.get('down_mb') or 25), 200)) * 1e6)
    up_b = int(max(0, min(float(p.get('up_mb') or 10), 100)) * 1e6)
    d = {}
    # Latenz ohne Last: kleine Abrufe, Median der Zeit bis zur Antwort
    lat = []
    for _ in range(5):
        r = _http_timed(down_url.replace('{bytes}', '0'), timeout=15)
        lat.append(r['first'] * 1000)
    lat.sort()
    d['latency'] = round(lat[len(lat) // 2], 2)
    d['ip'] = r.get('ip')
    r = _http_timed(down_url.replace('{bytes}', str(down_b)), timeout=120, limit=down_b + 1024)
    if r['status'] >= 400:
        raise ValueError(f'Download: Status {r["status"]}')
    d['down_mbps'] = round(r['bytes'] * 8 / max(r['down_s'], 1e-6) / 1e6, 2)
    d['down_bytes'] = r['bytes']
    if up_b:
        r = _http_timed(up_url, 'POST', os.urandom(up_b), timeout=120)
        if r['status'] >= 400:
            raise ValueError(f'Upload: Status {r["status"]}')
        d['up_mbps'] = round(up_b * 8 / max(r['up_s'], 1e-6) / 1e6, 2)
    return True, d['down_mbps'], d



# ---------------------------------------------------------------- Dienste: NTP, DHCP, LDAP, RADIUS, SMTP
def _layers_ip(ip, port=None):
    """Gateway und L3 (Ping), L4 als TCP-Verbindungsaufbau, wenn ein TCP-Port angegeben ist."""
    lay = {'gw': layer_gw(ip), 'l3': layer_l3(ip)}
    if port:
        lay['l4'] = dict(layer_l4_tcp(ip, port), port=port)
    return lay


def _layer_fail(lay, l4_ok=None):
    l4 = lay.get('l4', {}).get('ok') if l4_ok is None else l4_ok
    if lay.get('l3', {}).get('ok') is False and not l4:
        return 'gw' if lay.get('gw', {}).get('ok') is False else 'l3'
    return 'l4' if l4 is False else 'l7'


def test_tcp(p):
    # TCP-Port-Check (L4): Gateway und Ziel per Ping (L3), dann mehrere Verbindungsaufbauten zum Port
    host = _host_ok(p.get('host'))
    port = int(p.get('port') or 0)
    if not 1 <= port <= 65535:
        raise ValueError('Port zwischen 1 und 65535')
    ip = resolve(host)
    count = max(1, min(int(p.get('count') or 3), 10))
    timeout = max(0.5, min(float(p.get('timeout') or 3), 15))
    lay = {'gw': layer_gw(ip), 'l3': layer_l3(ip)}
    if p.get('proto') == 'udp':
        return _test_udp(p, host, ip, port, count, timeout, lay)
    times, errs = [], []
    for i in range(count):
        r = layer_l4_tcp(ip, port, timeout)
        if r.get('ok'):
            times.append(r['ms'])
        else:
            errs.append(r.get('error') or 'Fehler')
        if i + 1 < count:
            time.sleep(0.2)
    ok = bool(times)
    avg = round(sum(times) / len(times), 3) if times else None
    lay['l4'] = {'ok': ok, 'ms': avg, 'port': port}
    d = {'host': host, 'ip': ip, 'port': port, 'sent': count, 'ok_n': len(times), 'loss': round(100 * (count - len(times)) / count, 1),
         'min': min(times) if times else None, 'max': max(times) if times else None, 'rtt': lay['l3'].get('rtt'), 'layers': lay}
    if not ok:
        d['error'] = f'Port {port}: {errs[0] if errs else "keine Verbindung"}'
        d['layer_fail'] = _layer_fail(lay)
    return ok, avg, d


def _test_udp(p, host, ip, port, count, timeout, lay):
    # UDP kennt keinen Verbindungsaufbau: Paket schicken; Antwort = offen, ICMP „Port nicht erreichbar“ = geschlossen,
    # Stille = offen oder gefiltert (nur ein Fehler, wenn eine Antwort verlangt ist)
    raw = str(p.get('payload') or '')
    payload = bytes.fromhex(raw[4:]) if raw.lower().startswith('hex:') else raw.encode()
    want = bool(p.get('expect_reply'))
    fam = socket.AF_INET6 if ':' in ip else socket.AF_INET
    times, refused, silent = [], 0, 0
    for i in range(count):
        sk = socket.socket(fam, socket.SOCK_DGRAM)
        sk.settimeout(timeout)
        try:
            sk.connect((ip, port))
            t0 = time.perf_counter()
            sk.send(payload or b'\0')
            sk.recv(4096)
            times.append(round((time.perf_counter() - t0) * 1000, 3))
        except ConnectionRefusedError:
            refused += 1
        except socket.timeout:
            silent += 1
        except OSError:
            refused += 1
        finally:
            sk.close()
        if i + 1 < count:
            time.sleep(0.2)
    ok_n = len(times) + (0 if want else silent)
    ok = ok_n > 0 and refused == 0 or bool(times)
    avg = round(sum(times) / len(times), 3) if times else None
    note = 'antwortet' if times else 'keine Antwort – offen oder gefiltert' if silent and not refused else ''
    lay['l4'] = {'ok': ok, 'ms': avg, 'port': port, 'proto': 'udp'}
    d = {'host': host, 'ip': ip, 'port': port, 'proto': 'udp', 'sent': count, 'ok_n': ok_n, 'loss': round(100 * (count - ok_n) / count, 1),
         'min': min(times) if times else None, 'max': max(times) if times else None, 'rtt': lay['l3'].get('rtt'), 'note': note, 'layers': lay}
    if not ok:
        d['error'] = f'UDP {port}: Port geschlossen (ICMP „nicht erreichbar“)' if refused else f'UDP {port}: keine Antwort'
        d['layer_fail'] = _layer_fail(lay)
    return ok, avg, d


# SSH: anmelden (Kennwort oder Schlüssel) und warten, bis die Eingabeaufforderung kommt; optional ein Befehl
ANSI = re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Za-z0-9]|\x1b[=>]|\r')
DEFAULT_PROMPT = r'[\w.@:~/()\[\] -]*[$#>%]\s*$'


def test_ssh(p, test_id=0):
    host = _host_ok(p.get('host'))
    port = int(p.get('port') or 22)
    user = str(p.get('user') or '').strip()
    if not re.match(r'^[A-Za-z0-9._@\\-]{1,64}$', user):
        raise ValueError('Benutzer fehlt oder ungültig')
    if not shutil_which('ssh'):
        return False, None, {'error': 'ssh fehlt auf der Probe – apt-get install -y openssh-client'}
    timeout = max(3.0, min(float(p.get('timeout') or 15), 60))
    try:
        prompt = re.compile(str(p.get('prompt') or '').strip() or DEFAULT_PROMPT, re.M)
    except re.error as e:
        raise ValueError(f'Muster für die Eingabeaufforderung ungültig: {e}')
    ip = resolve(host)
    lay = _layers_ip(ip) if layers_wanted(p) else None
    d = {'host': host, 'ip': ip, 'port': port, 'user': user}
    # L4 und Kennung des Servers (SSH-2.0-…) mit eigener Verbindung
    t0 = time.perf_counter()
    try:
        sk = socket.create_connection((ip, port), timeout=min(timeout, 5))
        t_conn = time.perf_counter()
        sk.settimeout(min(timeout, 5))
        banner = sk.recv(256).split(b'\n')[0].decode('ascii', 'replace').strip()
        sk.close()
        d['banner'] = banner[:80]
        d['banner_ms'] = round((time.perf_counter() - t0) * 1000, 3)
        if lay is not None:
            lay['l4'] = {'ok': True, 'ms': round((t_conn - t0) * 1000, 3), 'port': port}
    except OSError as e:
        d['error'] = f'keine Verbindung zu Port {port} ({getattr(e, "strerror", None) or e})'
        if lay is not None:
            lay['l4'] = {'ok': False, 'port': port}
            lay['l7'] = {'ok': False}
            d.update(layers=lay, layer_fail=_layer_fail(lay))
        return False, None, d

    def done(ok, ms, err=None):
        if err:
            d['error'] = err
        if lay is not None:
            lay['l7'] = {'ok': ok, 'ms': ms}
            d['layers'] = lay
            if not ok:
                d['layer_fail'] = 'l7'
        return ok, ms, d
    work = tempfile.mkdtemp(prefix='lsp-ssh-')
    os.chmod(work, 0o700)
    # Hostschlüssel je Test merken: ändert er sich, schlägt der Test fehl (Schutz vor vertauschtem Gerät)
    kh = os.path.join(DATA_DIR, f'ssh_known_hosts_{int(test_id or 0)}_{int(p.get("hostkey_gen") or 0)}')
    env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': work, 'TERM': 'dumb', 'LANG': 'C'}
    args = ['ssh', '-tt', '-p', str(port), '-o', f'UserKnownHostsFile={kh}', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'GlobalKnownHostsFile=/dev/null',
            '-o', f'ConnectTimeout={int(min(timeout, 10))}', '-o', 'NumberOfPasswordPrompts=1', '-o', 'ServerAliveInterval=5', '-o', 'LogLevel=ERROR', '-F', '/dev/null']
    secret = str(p.get('secret') or '')
    try:
        if p.get('auth') == 'key':
            kf = os.path.join(work, 'key')
            with open(kf, 'w', encoding='utf-8') as f:
                f.write(secret.strip() + '\n')
            os.chmod(kf, 0o600)
            args += ['-i', kf, '-o', 'IdentitiesOnly=yes', '-o', 'PreferredAuthentications=publickey', '-o', 'BatchMode=yes']
        else:
            ap = os.path.join(work, 'pw.sh')
            with open(ap, 'w', encoding='utf-8') as f:
                f.write('#!/bin/sh\nprintf \'%s\\n\' "$LSP_SSH_PW"\n')
            os.chmod(ap, 0o700)
            env.update(SSH_ASKPASS=ap, SSH_ASKPASS_REQUIRE='force', DISPLAY=':0', LSP_SSH_PW=secret)
            args += ['-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'PubkeyAuthentication=no']
        args += [f'{user}@{ip}']
        master, slave = pty.openpty()
        t1 = time.perf_counter()
        proc = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave, env=env, close_fds=True, start_new_session=True)
        os.close(slave)
        buf = ''
        end = t1 + timeout

        def read_until(rx, limit):
            nonlocal buf
            while time.perf_counter() < limit:
                r, _, _ = select.select([master], [], [], 0.2)
                if r:
                    try:
                        chunk = os.read(master, 4096)
                    except OSError:
                        chunk = b''
                    if not chunk:
                        return None
                    buf += ANSI.sub('', chunk.decode('utf-8', 'replace'))
                    if len(buf) > 65536:
                        buf = buf[-32768:]
                    lines = buf.rstrip('\n').split('\n')
                    if rx.search(lines[-1] if lines else ''):
                        return True
                elif proc.poll() is not None:
                    return None
            return False
        try:
            got = read_until(prompt, end)
            t_prompt = time.perf_counter()
            tail = buf.strip().split('\n')[-3:]
            # die letzten Zeilen der Sitzung (ohne Steuerzeichen) – der Prompt-Check im Leitstand zeigt sie an
            if p.get('want_tail'):
                d['tail'] = [ln.rstrip('\r')[-160:] for ln in buf.rstrip().split('\n')[-6:]]
            low = buf.lower()
            if got is not True:
                if 'permission denied' in low or 'authentication failed' in low:
                    return done(False, None, 'Anmeldung abgelehnt (Benutzer oder Kennwort/Schlüssel falsch)')
                if 'host key' in low and ('changed' in low or 'verification failed' in low):
                    return done(False, None, 'Hostschlüssel hat sich geändert – anderes Gerät oder neu installiert? Im Leitstand „Hostschlüssel vergessen“')
                if 'connection refused' in low or 'timed out' in low or 'no route' in low:
                    return done(False, None, (tail[-1] if tail else 'keine Verbindung')[:200])
                return done(False, None, ('keine Eingabeaufforderung erkannt' if got is False else 'Verbindung beendet') + (f' – zuletzt: „{tail[-1][:80]}“' if tail else ''))
            d['prompt'] = buf.rstrip().split('\n')[-1][-60:]
            d['login_ms'] = round((t_prompt - t1) * 1000, 3)
            cmd = str(p.get('command') or '').strip()
            ok = True
            if cmd:
                buf = ''
                os.write(master, (cmd + '\n').encode())
                t2 = time.perf_counter()
                got2 = read_until(prompt, time.perf_counter() + timeout)
                d['command_ms'] = round((time.perf_counter() - t2) * 1000, 3)
                out = '\n'.join(buf.split('\n')[1:-1]).strip()
                d['output'] = out[:500]
                exp = str(p.get('expect') or '')
                if got2 is not True:
                    ok = False
                    d['error'] = 'nach dem Befehl kam keine Eingabeaufforderung'
                elif exp and exp not in out:
                    ok = False
                    d['error'] = f'Ausgabe enthält „{exp[:40]}“ nicht'
            try:
                os.write(master, b'exit\n')
            except OSError:
                pass
            total = round((time.perf_counter() - t1) * 1000, 3)
            return done(ok, d['login_ms'] if not cmd else total)
        finally:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except (OSError, subprocess.TimeoutExpired):
                proc.kill()
            os.close(master)
    finally:
        shutil.rmtree(work, ignore_errors=True)


NTP_EPOCH = 2208988800


def test_ntp(p):
    host = _host_ok(p.get('server'))
    ip = resolve(host)
    timeout = max(1.0, min(float(p.get('timeout') or 3), 10))
    lay = _layers_ip(ip) if layers_wanted(p) else None
    pkt = b'\x23' + b'\0' * 47  # LI 0, Version 4, Client
    fam = socket.AF_INET6 if ':' in ip else socket.AF_INET
    sock = socket.socket(fam, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    d = {'server': host, 'ip': ip}
    try:
        t1 = time.time()
        p1 = time.perf_counter()
        sock.sendto(pkt, (ip, int(p.get('port') or 123)))
        data, _ = sock.recvfrom(512)
        p4 = time.perf_counter()
        t4 = t1 + (p4 - p1)
    except socket.timeout:
        d['error'] = 'keine Antwort (Zeitüberschreitung)'
    except OSError as e:
        d['error'] = str(e)[:200]
    finally:
        sock.close()
    if 'error' in d:
        if lay is not None:
            lay['l4'] = {'ok': False, 'proto': 'udp'}
            lay['l7'] = {'ok': False}
            d.update(layers=lay, layer_fail=_layer_fail(lay, l4_ok=False))
        return False, None, d
    if len(data) < 48:
        return False, None, dict(d, error='Antwort zu kurz')
    li = data[0] >> 6
    stratum = data[1]
    ts = lambda o: struct.unpack('!I', data[o:o + 4])[0] + struct.unpack('!I', data[o + 4:o + 8])[0] / 2 ** 32 - NTP_EPOCH
    t2, t3 = ts(32), ts(40)
    offset = ((t2 - t1) + (t3 - t4)) / 2 * 1000
    delay = ((t4 - t1) - (t3 - t2)) * 1000
    ref = data[12:16]
    refid = ref.decode('ascii', 'replace').strip('\0') if stratum <= 1 else socket.inet_ntoa(ref) if fam == socket.AF_INET else ref.hex()
    d.update(stratum=stratum, offset=round(offset, 3), delay=round(delay, 3), refid=refid, leap=li)
    ok = 1 <= stratum <= 15 and li != 3
    if stratum == 0:
        d['error'] = f'Server verweigert ({refid or "Kiss-o’-Death"})'
    elif not ok:
        d['error'] = 'Server ist selbst nicht synchron (Stratum 16)'
    max_off = float(p.get('max_offset') or 0)
    if ok and max_off and abs(offset) > max_off:
        ok = False
        d['error'] = f'Zeitabweichung {offset:.0f} ms (erlaubt {max_off:.0f} ms)'
    if lay is not None:
        lay['l4'] = {'ok': True, 'proto': 'udp'}
        lay['l7'] = {'ok': ok, 'ms': round(delay, 3)}
        d['layers'] = lay
        if not ok:
            d['layer_fail'] = 'l7'
    return ok, round(max(delay, 0.0), 3), d


def _iface_default():
    code, out = run_cmd(['ip', '-j', 'route', 'show', 'default'], 5)
    try:
        r = json.loads(out)
        return r[0].get('dev') if code == 0 and r else None
    except ValueError:
        return None


def test_dhcp(p):
    # DHCPDISCOVER als Broadcast, Angebote (OFFER) einsammeln – es wird nichts angefordert und keine Adresse belegt
    iface = str(p.get('interface') or '').strip() or _iface_default()
    if not iface or not re.match(r'^[A-Za-z0-9_.@-]{1,15}$', iface):
        raise ValueError('Netzwerkkarte nicht gefunden')
    try:
        with open(f'/sys/class/net/{iface}/address', encoding='ascii') as f:
            mac = bytes.fromhex(f.read().strip().replace(':', ''))
    except OSError:
        raise ValueError(f'Netzwerkkarte {iface} nicht gefunden')
    if p.get('random_mac'):
        mac = bytes([0x02]) + os.urandom(5)  # lokal verwaltet – erscheint nicht als echtes Gerät
    timeout = max(1.0, min(float(p.get('timeout') or 4), 15))
    xid = os.urandom(4)
    hn = b'leitstand-probe'
    opts = bytes([53, 1, 1, 61, 7, 1]) + mac + bytes([55, 5, 1, 3, 6, 15, 51, 12, len(hn)]) + hn + b'\xff'
    pkt = bytes([1, 1, 6, 0]) + xid + b'\0\0' + b'\x80\0' + b'\0' * 16 + mac + b'\0' * 10 + b'\0' * 192 + bytes.fromhex('63825363') + opts
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    try:
        sock.setsockopt(socket.SOL_SOCKET, 25, (iface + '\0').encode())  # SO_BINDTODEVICE
    except OSError:
        pass
    raw = None
    try:
        sock.bind(('', 68))
    except OSError as e:
        # ohne Recht auf Port 68 (Dienst läuft als eigener Benutzer): von einem freien Port senden und die Antworten
        # an Port 68 mit einem Paket-Socket mitlesen (braucht nur CAP_NET_RAW, das die Probe für Ping ohnehin hat)
        try:
            sock.bind(('', 0))
            raw = socket.socket(socket.AF_PACKET, socket.SOCK_DGRAM, socket.htons(0x0800))
            raw.bind((iface, 0x0800))
        except (OSError, AttributeError) as e2:
            sock.close()
            return False, None, {'interface': iface, 'error': f'Port 68 belegt oder keine Rechte ({e.strerror or e}; {getattr(e2, "strerror", None) or e2})'}

    def recv_dhcp(left):
        if raw is None:
            sock.settimeout(left)
            data, src = sock.recvfrom(4096)
            return data, src[0]
        raw.settimeout(left)
        pkt = raw.recv(4096)
        ihl = (pkt[0] & 0x0f) * 4
        if len(pkt) < ihl + 8 or pkt[9] != 17 or struct.unpack('!H', pkt[ihl + 2:ihl + 4])[0] != 68:
            return None, None
        return pkt[ihl + 8:], socket.inet_ntoa(pkt[12:16])
    offers = []
    t0 = time.perf_counter()
    first = None
    try:
        sock.sendto(pkt, ('255.255.255.255', 67))
        end = t0 + timeout
        while True:
            left = end - time.perf_counter()
            if left <= 0:
                break
            try:
                data, src_ip = recv_dhcp(left)
            except socket.timeout:
                break
            if data is None:
                continue
            if len(data) < 240 or data[0] != 2 or data[4:8] != xid or data[236:240] != bytes.fromhex('63825363'):
                continue
            o, i = {}, 240
            while i < len(data) and data[i] != 255:
                if data[i] == 0:
                    i += 1
                    continue
                if i + 1 >= len(data):
                    break
                ln = data[i + 1]
                o[data[i]] = data[i + 2:i + 2 + ln]
                i += 2 + ln
            if o.get(53, b'\0')[0] != 2:
                continue
            ms = round((time.perf_counter() - t0) * 1000, 3)
            ipl = lambda b: [socket.inet_ntoa(b[k:k + 4]) for k in range(0, len(b) - 3, 4)]
            offers.append({'server': socket.inet_ntoa(o[54]) if 54 in o else src_ip, 'from': src_ip, 'ip': socket.inet_ntoa(data[16:20]), 'ms': ms,
                           'mask': ipl(o[1])[0] if 1 in o else None, 'router': ipl(o.get(3, b'')), 'dns': ipl(o.get(6, b'')),
                           'domain': o.get(15, b'').decode('ascii', 'replace') or None, 'lease': struct.unpack('!I', o[51])[0] if len(o.get(51, b'')) == 4 else None})
            if first is None:
                first = ms
                end = min(end, time.perf_counter() + 1.0)  # noch kurz auf weitere (fremde) DHCP-Server warten
    finally:
        sock.close()
        if raw is not None:
            raw.close()
    d = {'interface': iface, 'mac': mac.hex(':'), 'offers': offers, 'servers': sorted({x['server'] for x in offers})}
    if not offers:
        d['error'] = 'kein Angebot (DHCPOFFER) – kein DHCP-Server antwortet in diesem Netz'
        return False, None, d
    exp = [x.strip() for x in str(p.get('expect_server') or '').replace(';', ',').split(',') if x.strip()]
    ok = True
    if exp:
        foreign = [x for x in d['servers'] if x not in exp]
        mine = [x for x in offers if x['server'] in exp]
        if foreign:
            d['foreign'] = foreign
            d['error'] = f'fremder DHCP-Server im Netz: {", ".join(foreign)}'
            ok = False
        elif not mine:
            ok = False
            d['error'] = 'erwarteter DHCP-Server antwortet nicht'
        first = mine[0]['ms'] if mine else first
    elif len(d['servers']) > 1:
        d['warn'] = f'mehrere DHCP-Server: {", ".join(d["servers"])}'
    return ok, first, d


# LDAP: kleiner BER-Kodierer für Bind, StartTLS und eine Suche
def _ber_len(n):
    if n < 128:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, 'big')
    return bytes([0x80 | len(b)]) + b


def _ber(tag, payload):
    return bytes([tag]) + _ber_len(len(payload)) + payload


def _ber_int(v, tag=0x02):
    return _ber(tag, v.to_bytes(max(1, (v.bit_length() + 8) // 8), 'big', signed=True))


def _ldap_msg(mid, op):
    return _ber(0x30, _ber_int(mid) + op)


class _LdapReader:
    """liest LDAP-Nachrichten; was über die Nachricht hinaus schon empfangen wurde, bleibt für die nächste"""
    def __init__(self, sock):
        self.sock, self.buf = sock, b''

    def _need(self, n):
        while len(self.buf) < n:
            c = self.sock.recv(65536)
            if not c:
                raise OSError('Verbindung geschlossen')
            self.buf += c

    def read(self):
        self._need(2)
        ln, off = self.buf[1], 2
        if ln & 0x80:
            k = ln & 0x7f
            self._need(2 + k)
            ln, off = int.from_bytes(self.buf[2:2 + k], 'big'), 2 + k
        self._need(off + ln)
        msg, self.buf = self.buf[off:off + ln], self.buf[off + ln:]
        return msg


def _ber_items(b):
    out, i = [], 0
    while i < len(b):
        tag = b[i]
        ln = b[i + 1]
        j = i + 2
        if ln & 0x80:
            k = ln & 0x7f
            ln = int.from_bytes(b[j:j + k], 'big')
            j += k
        out.append((tag, b[j:j + ln]))
        i = j + ln
    return out


LDAP_RC = {0: 'success', 1: 'operationsError', 2: 'protocolError', 7: 'authMethodNotSupported', 8: 'strongerAuthRequired', 10: 'referral', 13: 'confidentialityRequired',
           32: 'noSuchObject', 34: 'invalidDNSyntax', 48: 'inappropriateAuthentication', 49: 'invalidCredentials', 50: 'insufficientAccessRights', 51: 'busy', 52: 'unavailable', 53: 'unwillingToPerform'}


def _ldap_result(rd, want):
    """liest Nachrichten bis zur gesuchten Antwort; liefert (Ergebniscode, Meldung, Anzahl Einträge)."""
    entries = 0
    while True:
        items = _ber_items(rd.read())
        if len(items) < 2:
            raise OSError('unerwartete LDAP-Antwort')
        tag, body = items[1]
        if tag == 0x64:
            entries += 1
            continue
        if tag == 0x73:
            continue
        if tag != want:
            raise OSError(f'unerwartete LDAP-Antwort ({tag:#x})')
        parts = _ber_items(body)
        rc = int.from_bytes(parts[0][1], 'big') if parts else -1
        msg = parts[2][1].decode('utf-8', 'replace') if len(parts) > 2 else ''
        return rc, msg, entries


def _ldap_filter(f):
    f = (f or '').strip() or '(objectClass=*)'
    m = re.match(r'^\(([A-Za-z0-9;.-]+)=(.*)\)$', f)
    if not m:
        raise ValueError('Filter: einfache Form (attr=wert) oder (attr=*)')
    a, v = m.group(1).encode(), m.group(2)
    if v == '*':
        return _ber(0x87, a)
    return _ber(0xa3, _ber(0x04, a) + _ber(0x04, v.encode()))


def test_ldap(p):
    host = _host_ok(p.get('host'))
    tls = p.get('tls') if p.get('tls') in ('ldaps', 'starttls') else 'none'
    port = int(p.get('port') or (636 if tls == 'ldaps' else 389))
    timeout = max(1.0, min(float(p.get('timeout') or 5), 30))
    ip = resolve(host)
    lay = _layers_ip(ip, port) if layers_wanted(p) else None
    d = {'host': host, 'ip': ip, 'port': port, 'tls': tls}

    def done(ok, ms, err=None):
        if err:
            d['error'] = err
        if lay is not None:
            lay['l7'] = {'ok': ok, 'ms': ms}
            d['layers'] = lay
            if not ok:
                d['layer_fail'] = _layer_fail(lay)
        return ok, ms, d
    t0 = time.perf_counter()
    try:
        sock = socket.create_connection((ip, port), timeout=timeout)
    except OSError as e:
        return done(False, None, f'keine Verbindung zu Port {port} ({e.strerror or e})')
    try:
        ctx = ssl.create_default_context()
        if p.get('verify_tls') is False:
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        mid = 1
        if tls == 'starttls':
            sock.sendall(_ldap_msg(mid, _ber(0x77, _ber(0x80, b'1.3.6.1.4.1.1466.20037'))))
            rc, msg, _ = _ldap_result(_LdapReader(sock), 0x78)
            if rc != 0:
                return done(False, None, f'StartTLS abgelehnt: {LDAP_RC.get(rc, rc)} {msg}'.strip())
            mid += 1
        if tls in ('ldaps', 'starttls'):
            sock = ctx.wrap_socket(sock, server_hostname=host)
            cert = sock.getpeercert()
            if cert and cert.get('notAfter'):
                d['cert_days'] = round((ssl.cert_time_to_seconds(cert['notAfter']) - time.time()) / 86400, 1)
        rd = _LdapReader(sock)
        dn = str(p.get('bind_dn') or '')
        pw = str(p.get('secret') or '')
        tb = time.perf_counter()
        sock.sendall(_ldap_msg(mid, _ber(0x60, _ber_int(3) + _ber(0x04, dn.encode()) + _ber(0x80, pw.encode()))))
        rc, msg, _ = _ldap_result(rd, 0x61)
        d['bind'] = round((time.perf_counter() - tb) * 1000, 3)
        d['bind_rc'] = LDAP_RC.get(rc, str(rc))
        if rc != 0:
            return done(False, round((time.perf_counter() - t0) * 1000, 3), f'Anmeldung fehlgeschlagen: {LDAP_RC.get(rc, rc)}{" – " + msg if msg else ""}')
        mid += 1
        scope = {'base': 0, 'one': 1, 'sub': 2}.get(p.get('scope'), 0)
        base = str(p.get('base') or '')
        ts = time.perf_counter()
        req = _ber(0x63, _ber(0x04, base.encode()) + _ber_int(scope, 0x0a) + _ber_int(0, 0x0a) + _ber_int(int(p.get('size') or 5)) + _ber_int(10) + _ber(0x01, b'\0') + _ldap_filter(p.get('filter')) + _ber(0x30, _ber(0x04, b'1.1')))
        sock.sendall(_ldap_msg(mid, req))
        rc, msg, n = _ldap_result(rd, 0x65)
        d.update(search=round((time.perf_counter() - ts) * 1000, 3), entries=n, search_rc=LDAP_RC.get(rc, str(rc)))
        try:
            sock.sendall(_ldap_msg(mid + 1, _ber(0x42, b'')))  # unbind
        except OSError:
            pass
        total = round((time.perf_counter() - t0) * 1000, 3)
        if rc not in (0, 4):  # 4 = sizeLimitExceeded: es gibt genug Treffer
            return done(False, total, f'Suche fehlgeschlagen: {LDAP_RC.get(rc, rc)}{" – " + msg if msg else ""}')
        need = int(p.get('min_entries') or 0)
        if n < need:
            return done(False, total, f'{n} Treffer, erwartet mindestens {need}')
        return done(True, total)
    except (OSError, ssl.SSLError, ValueError, IndexError) as e:
        return done(False, None, str(e)[:200])
    finally:
        try:
            sock.close()
        except OSError:
            pass


RADIUS_CODES = {2: 'Access-Accept', 3: 'Access-Reject', 11: 'Access-Challenge'}


def test_radius(p):
    host = _host_ok(p.get('server'))
    ip = resolve(host)
    port = int(p.get('port') or 1812)
    secret = str(p.get('secret') or '').encode()
    if not secret:
        raise ValueError('Shared Secret fehlt')
    user = str(p.get('user') or '').encode()
    pw = str(p.get('password') or '').encode()
    timeout = max(1.0, min(float(p.get('timeout') or 3), 15))
    lay = _layers_ip(ip) if layers_wanted(p) else None
    rid = random.randrange(256)
    ra = os.urandom(16)
    # PAP: Kennwort in 16-Byte-Blöcken mit MD5(secret + vorheriger Block) verknüpft
    padded = pw + b'\0' * (-len(pw) % 16 or (16 if not pw else 0))
    enc, prev = b'', ra
    for i in range(0, len(padded), 16):
        blk = bytes(a ^ b for a, b in zip(padded[i:i + 16], hashlib.md5(secret + prev).digest()))
        enc += blk
        prev = blk
    attr = lambda t, v: bytes([t, len(v) + 2]) + v
    attrs = attr(1, user) + attr(2, enc) + attr(32, b'leitstand-probe') + attr(80, b'\0' * 16)
    pkt = bytearray(bytes([1, rid]) + struct.pack('!H', 20 + len(attrs)) + ra + attrs)
    ma = hmac.new(secret, bytes(pkt), hashlib.md5).digest()  # Message-Authenticator
    pkt[-16:] = ma
    fam = socket.AF_INET6 if ':' in ip else socket.AF_INET
    sock = socket.socket(fam, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    d = {'server': host, 'ip': ip, 'port': port, 'user': user.decode('utf-8', 'replace')}
    try:
        t0 = time.perf_counter()
        sock.sendto(bytes(pkt), (ip, port))
        while True:
            data, _ = sock.recvfrom(4096)
            if len(data) >= 20 and data[1] == rid:
                break
        ms = round((time.perf_counter() - t0) * 1000, 3)
    except socket.timeout:
        d['error'] = 'keine Antwort – Server aus, Port zu oder diese Probe ist dort kein eingetragener Client (falsches Secret wird still verworfen)'
        ms = None
    except OSError as e:
        d['error'] = str(e)[:200]
        ms = None
    finally:
        sock.close()
    if ms is None:
        if lay is not None:
            lay['l4'] = {'ok': False, 'proto': 'udp'}
            lay['l7'] = {'ok': False}
            d.update(layers=lay, layer_fail=_layer_fail(lay, l4_ok=False))
        return False, None, d
    code = data[0]
    ln = struct.unpack('!H', data[2:4])[0]
    check = hashlib.md5(data[:4] + ra + data[20:ln] + secret).digest()
    d['code'] = RADIUS_CODES.get(code, str(code))
    i = 20
    while i + 2 <= ln:
        t, l = data[i], data[i + 1]
        if l < 2:
            break
        if t == 18:
            d['reply'] = data[i + 2:i + l].decode('utf-8', 'replace')[:200]
        i += l
    if check != data[4:20]:
        d['error'] = 'Antwort mit falscher Signatur – Shared Secret stimmt nicht'
        ok = False
    else:
        want = 3 if p.get('expect') == 'reject' else 2
        ok = code == want
        if not ok:
            d['error'] = f'{d["code"]}, erwartet {RADIUS_CODES[want]}' + (f' – {d["reply"]}' if d.get('reply') else '')
    if lay is not None:
        lay['l4'] = {'ok': True, 'proto': 'udp'}
        lay['l7'] = {'ok': ok, 'ms': ms}
        d['layers'] = lay
        if not ok:
            d['layer_fail'] = 'l7'
    return ok, ms, d


def test_smtp(p):
    host = _host_ok(p.get('host'))
    tls = p.get('tls') if p.get('tls') in ('ssl', 'starttls', 'none') else 'starttls'
    port = int(p.get('port') or (465 if tls == 'ssl' else 25))
    timeout = max(2.0, min(float(p.get('timeout') or 10), 60))
    ip = resolve(host)
    lay = _layers_ip(ip, port) if layers_wanted(p) else None
    d = {'host': host, 'ip': ip, 'port': port, 'tls': tls}
    ctx = ssl.create_default_context()
    if p.get('verify_tls') is False:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE

    def done(ok, ms, err=None):
        if err:
            d['error'] = err
        if lay is not None:
            lay['l7'] = {'ok': ok, 'ms': ms}
            d['layers'] = lay
            if not ok:
                d['layer_fail'] = _layer_fail(lay)
        return ok, ms, d
    t0 = time.perf_counter()
    try:
        if tls == 'ssl':
            s = smtplib.SMTP_SSL(timeout=timeout, context=ctx)
            s._host = host
            code, banner = s.connect(ip, port)
        else:
            s = smtplib.SMTP(timeout=timeout)
            s._host = host
            code, banner = s.connect(ip, port)
        d['banner_ms'] = round((time.perf_counter() - t0) * 1000, 3)
        d['banner'] = banner.decode('utf-8', 'replace')[:120]
        if code != 220:
            return done(False, None, f'Begrüßung {code}: {d["banner"]}')
        s.ehlo('leitstand-probe')
        d['starttls_offered'] = s.has_extn('starttls')
        if tls == 'starttls':
            if not s.has_extn('starttls'):
                s.close()
                return done(False, None, 'Server bietet kein STARTTLS an')
            s.starttls(context=ctx)
            s.ehlo('leitstand-probe')
        if tls != 'none':
            cert = s.sock.getpeercert()
            if cert and cert.get('notAfter'):
                d['cert_days'] = round((ssl.cert_time_to_seconds(cert['notAfter']) - time.time()) / 86400, 1)
            d['tls_version'] = s.sock.version()
        d['auth'] = s.esmtp_features.get('auth', '').split()
        if p.get('user'):
            s.login(str(p.get('user')), str(p.get('secret') or ''))
            d['login'] = True
        s.quit()
        return done(True, round((time.perf_counter() - t0) * 1000, 3))
    except smtplib.SMTPAuthenticationError as e:
        return done(False, round((time.perf_counter() - t0) * 1000, 3), f'Anmeldung abgelehnt ({e.smtp_code})')
    except (smtplib.SMTPException, OSError, ssl.SSLError) as e:
        return done(False, None, str(e)[:200])


RUNNERS = {'smoke': test_smoke, 'ping': test_ping, 'dns': test_dns, 'trace': test_trace, 'http': test_http, 'snmp': test_snmp, 'p2p': test_p2p, 'speed': test_speed, 'api': test_api,
           'ntp': test_ntp, 'dhcp': test_dhcp, 'ldap': test_ldap, 'radius': test_radius, 'smtp': test_smtp, 'tcp': test_tcp, 'ssh': test_ssh}
# Arten, die dieser Agent kann – immer aus RUNNERS, damit eine neue Testart nicht an einer zweiten Liste scheitert
KINDS = tuple(RUNNERS)


def run_test(t):
    # Zeitpunkt der Messung = Start (ein Traceroute oder Speedtest dauert sonst bis zu einer Minute länger)
    started = now_iso()
    try:
        if t['kind'] in ('snmp', 'api', 'ssh'):
            ok, value, data = RUNNERS[t['kind']](t.get('params') or {}, t['id'])
        else:
            ok, value, data = RUNNERS[t['kind']](t.get('params') or {})
    except Exception as e:  # noqa: BLE001 – Fehler gehört zum Ergebnis
        ok, value, data = False, None, {'error': str(e)[:300]}
    store_result(t['id'], ok, value, data, started)


# ---------------------------------------------------------------- Probelauf nach einem Update
# Nach einem Update wird die vorherige Datei aufgehoben und jeder Start gezählt. Kommt die neue Version dreimal nicht
# bis zum „läuft sauber“, holt der nächste Start die vorherige zurück (systemd startet dann die alte Version).
TRIAL_FILE = AGENT_FILE + '.probelauf'
PREV_FILE = AGENT_FILE + '.vorher'
FAILED_FILE = AGENT_FILE + '.fehlgeschlagen'  # Version, die nicht anlief – nicht automatisch noch einmal versuchen


def update_failed():
    try:
        with open(FAILED_FILE, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def trial_begin():
    shutil.copy2(AGENT_FILE, PREV_FILE)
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
        log('Neue Agent-Version läuft nicht sauber – zurück zur vorherigen Version')
        try:
            with open(FAILED_FILE, 'w', encoding='utf-8') as f:
                json.dump({'version': VERSION, 'at': datetime.datetime.now(datetime.timezone.utc).isoformat()}, f)
        except OSError:
            pass
        os.replace(PREV_FILE, AGENT_FILE)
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
        log(f'Update auf {VERSION} läuft sauber')


# ---------------------------------------------------------------- Aufträge vom Leitstand (Antwort holen, OIDs erkunden)
def run_job(j):
    kind, p = j.get('kind'), j.get('params') or {}
    if kind == 'api_sample':
        res = _api_request(p, limit=512 << 10)
        return {'status': res['status'], 'ms': res['ms'], 'ip': res['ip'], 'ctype': res['ctype'], 'truncated': res['truncated'],
                'body': res['body'].decode('utf-8', 'replace')}
    if kind == 'ssh_check':
        # SSH-Test einmal ausführen: Anmeldung, Eingabeaufforderung, optional Befehl – Ergebnis wie bei der Messung
        ok, ms, d = test_ssh({**p, 'want_tail': True}, int(p.get('test_id') or 0))
        return {'ok': bool(ok), 'ms': ms, 'data': {k: v for k, v in d.items() if k not in ('layers',)}}
    if kind in ('snmp_walk', 'snmp_ifaces'):
        sess = SnmpSession(p)
        try:
            if kind == 'snmp_walk':
                oid = str(p.get('oid') or '1.3.6.1.2.1.1').strip().lstrip('.')
                if not re.match(r'^\d+(\.\d+)*$', oid):
                    raise ValueError('OID ungültig')
                rows = sess._run('snmpbulkwalk', '-Cr25', oid)
                items = list(rows.items())
                return {'oid': oid, 'rows': [[k, v[:200]] for k, v in items[:1000]], 'more': len(items) > 1000}
            cols = {k: sess.walk(IF_COLS[k]) for k in ('descr', 'name', 'alias', 'oper', 'speed')}
        finally:
            sess.close()
        idxs = sorted({*cols['descr'], *cols['name']}, key=lambda i: int(i) if i.isdigit() else 0)
        return {'interfaces': [{'idx': i, 'name': cols['name'].get(i) or cols['descr'].get(i) or i, 'alias': cols['alias'].get(i, ''),
                                'oper': {1: 'up', 2: 'down'}.get(_int(cols['oper'].get(i)), str(cols['oper'].get(i) or '')), 'speed': _int(cols['speed'].get(i)) or 0} for i in idxs[:2000]]}
    if kind == 'dns_raw':
        # DNS-Werkzeug im Leitstand: fertige Anfrage an einen DNS-Server schicken, Antwort unverändert zurück
        import base64  # noqa: PLC0415
        server = str(p.get('server') or '')
        ipaddress.ip_address(server)
        port = int(p.get('port') or 53)
        q = base64.b64decode(p.get('packet') or '')
        if not 12 <= len(q) <= 700:
            raise ValueError('Anfrage ungültig')
        timeout = max(0.5, min(float(p.get('timeout') or 3), 10))
        fam = socket.AF_INET6 if ':' in server else socket.AF_INET
        t0 = time.perf_counter()
        if p.get('tcp'):
            s = socket.socket(fam, socket.SOCK_STREAM)
            s.settimeout(timeout)
            try:
                s.connect((server, port))
                s.sendall(struct.pack('!H', len(q)) + q)
                ln = struct.unpack('!H', s.recv(2))[0]
                msg = b''
                while len(msg) < ln:
                    chunk = s.recv(ln - len(msg))
                    if not chunk:
                        break
                    msg += chunk
            finally:
                s.close()
        else:
            s = socket.socket(fam, socket.SOCK_DGRAM)
            s.settimeout(timeout)
            try:
                s.sendto(q, (server, port))
                while True:
                    msg, _ = s.recvfrom(65535)
                    if msg[:2] == q[:2]:
                        break
            finally:
                s.close()
        return {'response': base64.b64encode(msg).decode(), 'ms': round((time.perf_counter() - t0) * 1000, 3)}
    raise ValueError('unbekannter Auftrag')


# ---------------------------------------------------------------- Ablauf

class Agent:
    def __init__(self):
        self.conf = load_conf()
        self.central = Central(self.conf)
        con = db()
        try:
            self.tests = kv_get(con, 'tests', [])
            self.cfg_version = kv_get(con, 'config_version', 0)
            # neue Agent-Version: Tests neu holen – sie kann Testarten, die die vorige noch aussortiert hat
            if kv_get(con, 'tests_agent', '') != VERSION:
                self.cfg_version = 0
                kv_set(con, 'tests_agent', VERSION)
            self.settings = kv_get(con, 'settings', {})
        finally:
            con.close()
        self.next_run = {}
        self.running = set()
        self.last_pos = 0
        self.pos = None
        self.sync_s = int(self.settings.get('sync_s') or 60)
        self.fail = 0
        self.stop = threading.Event()
        self.wake = threading.Event()  # früher melden (z. B. Auftrag erledigt)
        self.job_results = []
        self.jobs_seen = set()
        self.fast_until = 0  # solange im Leitstand jemand Aufträge stellt: öfter melden

    @staticmethod
    def slot_offset(test_id, iv):
        # fester kleiner Versatz je Test (gleich nach jedem Neustart): nicht alle Tests in derselben Sekunde,
        # aber nahe am Raster – höchstens 4 % des Abstands und nie mehr als 10 s
        span = min(10.0, iv * 0.04)
        h = int(hashlib.sha1(f'slot{test_id}'.encode()).hexdigest()[:8], 16)
        return (h % 1000) / 1000 * span

    @classmethod
    def next_slot(cls, test_id, iv, now):
        # Start auf dem Raster der Uhr: alle 5 Minuten also um :00, :05, :10 … (plus Versatz des Tests)
        off = cls.slot_offset(test_id, iv)
        return (math.floor((now - off) / iv) + 1) * iv + off

    def schedule_loop(self):
        sem = threading.Semaphore(8)
        while not self.stop.is_set():
            now = time.time()
            for t in list(self.tests):
                if not t.get('enabled', True) or t.get('kind') not in RUNNERS:
                    continue
                iv = max(MIN_INTERVAL.get(t['kind'], 30), int(t.get('interval') or 60))
                key = (t['id'], iv)
                due = self.next_run.get(key)
                if due is None:
                    self.next_run[key] = self.next_slot(t['id'], iv, now)
                    continue
                if now < due:
                    continue
                if t['id'] in self.running:
                    # läuft noch (länger als der Abstand): diesen Termin auslassen, nächster auf dem Raster
                    self.next_run[key] = self.next_slot(t['id'], iv, now)
                    continue
                self.next_run[key] = self.next_slot(t['id'], iv, now)

                def job(tt=t):
                    with sem:
                        try:
                            run_test(tt)
                        finally:
                            self.running.discard(tt['id'])
                self.running.add(t['id'])
                threading.Thread(target=job, daemon=True).start()
            self.stop.wait(1)

    def sync_once(self):
        if time.time() - self.last_pos > int(self.settings.get('position_s') or 1800) or self.pos is None:
            self.pos = position(self.settings.get('public_url', 'https://ipinfo.io/json'))
            self.last_pos = time.time()
            send_pos = True
        else:
            send_pos = False
        while True:
            with LOCK:
                con = db()
                try:
                    rows = con.execute('SELECT seq, test_id, at, ok, value, data FROM results WHERE sent = 0 ORDER BY seq LIMIT ?', (BATCH,)).fetchall()
                finally:
                    con.close()
            hl = health()
            hl['backlog'] = max(0, hl['backlog'] - len(rows))  # nach dieser Übertragung
            with LOCK:
                done, self.job_results = self.job_results, []
            body = {'version': VERSION, 'config_version': self.cfg_version, 'health': hl, 'job_results': done,
                    'results': [{'seq': r[0], 'test_id': r[1], 'at': r[2], 'ok': bool(r[3]), 'value': r[4], 'data': json.loads(r[5])} for r in rows]}
            if send_pos:
                body['position'] = self.pos
                send_pos = False
            try:
                resp = self.central.call('POST', '/sync', body, timeout=90)
            except Exception:
                with LOCK:  # Auftragsergebnisse beim nächsten Mal noch einmal schicken
                    self.job_results = done + self.job_results
                raise
            ack = int(resp.get('ack') or 0)
            with LOCK:
                con = db()
                try:
                    if ack:
                        con.execute('UPDATE results SET sent = 1 WHERE sent = 0 AND seq <= ?', (ack,))
                    if 'tests' in resp:
                        self.tests = [t for t in resp['tests'] if t.get('kind') in KINDS]
                        self.cfg_version = resp.get('config_version', 0)
                        kv_set(con, 'tests', self.tests)
                        kv_set(con, 'config_version', self.cfg_version)
                    # „Messwerte zurücksetzen“ im Leitstand: Puffer bis dahin verwerfen, Zählerstände vergessen (einmal je Zeitpunkt)
                    pb = resp.get('purge_before')
                    if pb and kv_get(con, 'purged_before', '') != pb:
                        con.execute('DELETE FROM results WHERE at < ?', (str(pb),))
                        SNMP_STATE.clear()
                        kv_set(con, 'purged_before', pb)
                    if 'settings' in resp:
                        self.settings = resp['settings'] or {}
                        kv_set(con, 'settings', self.settings)
                        self.sync_s = max(15, min(int(self.settings.get('sync_s') or 60), 900))
                finally:
                    con.close()
            self.apply_p2p()
            if resp.get('fast_s'):
                self.fast_until = time.time() + min(900, float(resp['fast_s']))
            for j in resp.get('jobs') or []:
                if j.get('id') in self.jobs_seen:
                    continue
                self.jobs_seen.add(j.get('id'))
                threading.Thread(target=self.do_job, args=(j,), daemon=True).start()
            if resp.get('position_now'):
                self.last_pos = 0
            upd = resp.get('update')
            if upd:
                self.self_update(upd)
            if len(rows) < BATCH:
                return

    def do_job(self, j):
        try:
            res = {'id': j['id'], 'ok': True, 'result': run_job(j)}
        except Exception as e:  # noqa: BLE001
            res = {'id': j['id'], 'ok': False, 'error': str(e)[:300]}
        with LOCK:
            self.job_results.append(res)
        self.wake.set()

    def self_update(self, upd):
        """Neue Agent-Version vom Leitstand: nur übernehmen, wenn die Prüfsumme stimmt; danach startet systemd neu."""
        failed = update_failed()
        if failed and failed.get('version') == upd.get('version') and not upd.get('force'):
            return  # lief schon einmal nicht an – nur auf ausdrücklichen Wunsch (Agent aktualisieren) noch einmal
        data = self.central.call('GET', '/agent', raw=True, timeout=60)
        if hashlib.sha256(data).hexdigest() != upd.get('sha256'):
            log('Update verworfen: Prüfsumme stimmt nicht')
            return
        tmp = AGENT_FILE + '.new'
        with open(tmp, 'wb') as f:
            f.write(data)
        code, out = run_cmd([sys.executable, '-m', 'py_compile', tmp], 30)
        if code != 0:
            log(f'Update verworfen: {out[:200]}')
            os.remove(tmp)
            return
        os.chmod(tmp, 0o755)
        trial_begin()
        os.replace(tmp, AGENT_FILE)
        log(f'Agent aktualisiert auf {upd.get("version")} – Neustart')
        self.stop.set()
        os._exit(3)

    def sync_loop(self):
        last_house = 0
        while not self.stop.is_set():
            try:
                self.sync_once()
                trial_ok()
                if self.fail:
                    log('Leitstand wieder erreichbar')
                self.fail = 0
            except PermissionError as e:
                log(f'Leitstand lehnt ab: {e} – Probe im Leitstand gelöscht oder Schlüssel erneuert?')
                self.fail += 1
            except Exception as e:  # noqa: BLE001 – Leitstand nicht erreichbar: Ergebnisse bleiben im Puffer
                if self.fail == 0:
                    log(f'Leitstand nicht erreichbar: {e} – Ergebnisse bleiben gespeichert')
                self.fail += 1
            if time.time() - last_house > 3600:
                housekeeping(int(self.settings.get('retention_days') or 30))
                last_house = time.time()
            # bei Ausfall seltener versuchen (bis 10 Minuten)
            wait = self.sync_s if not self.fail else min(600, self.sync_s * (2 ** min(self.fail, 4)))
            if not self.fail and time.time() < self.fast_until:
                wait = 3
            self.wake.wait(wait + random.uniform(0, 3 if wait > 3 else 0.5))
            self.wake.clear()

    def apply_p2p(self):
        P2P_KEY['key'] = self.settings.get('p2p_key') or None
        P2P_KEY['self'] = int(self.conf.get('probe_id') or 0)
        try:
            RESPONDER.configure(P2P_KEY['key'], self.settings.get('p2p_port') or 0)
        except OSError as e:
            log(f'Probe-zu-Probe: Port {self.settings.get("p2p_port")} nicht nutzbar: {e}')

    def run(self):
        log(f'Leitstand Probe-Agent {VERSION} – meldet an {self.central.url}')
        trial_start()
        cpu_percent()
        self.apply_p2p()
        threading.Thread(target=self.schedule_loop, daemon=True).start()
        self.sync_loop()


# ---------------------------------------------------------------- Befehle

def peer_fingerprint(url):
    """Fingerabdruck des Zertifikats, das der Leitstand gerade zeigt (für selbst signierte Zertifikate)."""
    u = urllib.parse.urlparse(url)
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    with socket.create_connection((u.hostname, u.port or 443), timeout=15) as s:
        with ctx.wrap_socket(s, server_hostname=u.hostname) as t:
            return hashlib.sha256(t.getpeercert(binary_form=True)).hexdigest()


def cmd_enroll(a):
    pin = (a.cert_sha256 or '').replace(':', '').lower()
    if a.insecure_pin and not pin and a.url.lower().startswith('https://'):
        pin = peer_fingerprint(a.url)
        print(f'Zertifikat des Leitstands gemerkt (SHA-256 {pin[:16]}…) – nur dieses wird künftig angenommen.')
    conf = {'url': a.url.rstrip('/'), 'cert_sha256': pin}
    c = Central(conf)
    r = c.call('POST', '/enroll', {'code': a.code, 'hostname': socket.gethostname(), 'version': VERSION}, timeout=30)
    conf.update(probe_id=r['probe_id'], token=r['token'], name=r.get('name', ''))
    save_conf(conf)
    print(f"Eingetragen als „{r.get('name')}“ (Probe {r['probe_id']}).")


def cmd_info(_a):
    try:
        conf = load_conf()
    except OSError:
        print('Noch nicht eingetragen (probe-agent.py enroll …)')
        return
    h = health()
    print(json.dumps({'leitstand': conf.get('url'), 'probe': conf.get('name'), 'agent': VERSION, 'backlog': h['backlog'],
                      'ntp': h['ntp'], 'tools': h['tools']}, indent=2, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser(description='Leitstand Probe-Agent')
    sub = ap.add_subparsers(dest='cmd', required=True)
    e = sub.add_parser('enroll')
    e.add_argument('--url', required=True)
    e.add_argument('--code', required=True)
    e.add_argument('--cert-sha256', default='')
    e.add_argument('--insecure-pin', action='store_true')
    sub.add_parser('run')
    sub.add_parser('info')
    sub.add_parser('version')
    a = ap.parse_args()
    if a.cmd == 'enroll':
        try:
            cmd_enroll(a)
        except Exception as e:  # noqa: BLE001
            print(f'Eintragen fehlgeschlagen: {e}', file=sys.stderr)
            sys.exit(1)
    elif a.cmd == 'run':
        Agent().run()
    elif a.cmd == 'info':
        cmd_info(a)
    else:
        print(VERSION)


if __name__ == '__main__':
    main()
