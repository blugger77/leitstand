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
import hashlib
import http.client
import ipaddress
import json
import os
import random
import re
import socket
import sqlite3
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request

VERSION = '1.0.1'
CONF_DIR = os.environ.get('LEITSTAND_PROBE_DIR', '/etc/leitstand-probe')
DATA_DIR = os.environ.get('LEITSTAND_PROBE_DATA', '/var/lib/leitstand-probe')
CONF_FILE = os.path.join(CONF_DIR, 'agent.json')
DB_FILE = os.path.join(DATA_DIR, 'probe.db')
AGENT_FILE = os.path.abspath(__file__)

KINDS = ('ping', 'dns', 'trace', 'http')
MIN_INTERVAL = {'ping': 30, 'dns': 30, 'http': 30, 'trace': 300}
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


def store_result(test_id, ok, value, data):
    with LOCK:
        con = db()
        try:
            con.execute('INSERT INTO results (test_id, at, ok, value, data) VALUES (?, ?, ?, ?, ?)',
                        (int(test_id), now_iso(), 1 if ok else 0, None if value is None else float(value), json.dumps(data)[:16000]))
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
        'agent': VERSION, 'python': sys.version.split()[0], 'os': osname, 'hostname': socket.gethostname(),
        'cpu': cpu_percent(), 'ncpu': os.cpu_count(), 'load': os.getloadavg()[0] if hasattr(os, 'getloadavg') else None,
        'mem_total': m.get('MemTotal'), 'mem_avail': m.get('MemAvailable'),
        'disk_total': st.f_blocks * st.f_frsize, 'disk_free': st.f_bavail * st.f_frsize,
        'db_size': os.path.getsize(DB_FILE) if os.path.exists(DB_FILE) else 0,
        'backlog': backlog, 'backlog_oldest': oldest, 'uptime': up, 'ntp': ntp,
        'tools': {t: bool(shutil_which(t)) for t in ('ping', 'mtr', 'traceroute')},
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
        raise ValueError(f'Name {name} nicht auflösbar ({e.strerror or e})') from None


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
    avg = round(sum(rtts) / len(rtts), 3) if rtts else None
    return recv > 0, avg, d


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
    # ohne Cache: zufälliger Name unterhalb der Domain – der Server muss dafür wirklich auflösen
    qname = f'ls-{random.getrandbits(40):010x}.{name}' if uncached else name
    try:
        ms, d = dns_query(server, qname, qtype, float(p.get('timeout') or 3), bool(p.get('tcp')), int(p.get('port') or 53))
    except socket.timeout:
        return False, None, {'server': server, 'name': qname, 'error': 'keine Antwort (Zeitüberschreitung)'}
    except OSError as e:
        return False, None, {'server': server, 'name': qname, 'error': str(e)[:200]}
    d.update(server=server, name=qname, type=qtype, uncached=uncached)
    if uncached:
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
    return ok, round(ms, 3), d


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
            return False, None, d
        t_dns = time.perf_counter()
        fam, _, _, _, addr = ai[0]
        sock = socket.socket(fam, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        try:
            sock.connect(addr)
            t_conn = time.perf_counter()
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
            return False, None, d
        finally:
            try:
                sock.close()
            except OSError:
                pass
        d.update(status=r.status, ip=addr[0], dns=round((t_dns - t0) * 1000, 2), connect=round((t_conn - t_dns) * 1000, 2),
                 tls=round((t_tls - t_conn) * 1000, 2) if u.scheme == 'https' else None, ttfb=round((t_first - t_tls) * 1000, 2),
                 download=round((t_end - t_first) * 1000, 2), bytes=len(body), cert_days=cert_days, final_url=url)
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
    return ok, d['total'], d


RUNNERS = {'ping': test_ping, 'dns': test_dns, 'trace': test_trace, 'http': test_http}


def run_test(t):
    try:
        ok, value, data = RUNNERS[t['kind']](t.get('params') or {})
    except Exception as e:  # noqa: BLE001 – Fehler gehört zum Ergebnis
        ok, value, data = False, None, {'error': str(e)[:300]}
    store_result(t['id'], ok, value, data)


# ---------------------------------------------------------------- Ablauf

class Agent:
    def __init__(self):
        self.conf = load_conf()
        self.central = Central(self.conf)
        con = db()
        try:
            self.tests = kv_get(con, 'tests', [])
            self.cfg_version = kv_get(con, 'config_version', 0)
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
                    # gestaffelt starten, damit nicht alle Tests gleichzeitig laufen
                    self.next_run[key] = now + random.uniform(1, min(iv, 30))
                    continue
                if now < due or t['id'] in self.running:
                    continue
                self.next_run[key] = due + iv if due + iv > now else now + iv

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
            body = {'version': VERSION, 'config_version': self.cfg_version, 'health': hl,
                    'results': [{'seq': r[0], 'test_id': r[1], 'at': r[2], 'ok': bool(r[3]), 'value': r[4], 'data': json.loads(r[5])} for r in rows]}
            if send_pos:
                body['position'] = self.pos
                send_pos = False
            resp = self.central.call('POST', '/sync', body, timeout=90)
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
                    if 'settings' in resp:
                        self.settings = resp['settings'] or {}
                        kv_set(con, 'settings', self.settings)
                        self.sync_s = max(15, min(int(self.settings.get('sync_s') or 60), 900))
                finally:
                    con.close()
            if resp.get('position_now'):
                self.last_pos = 0
            upd = resp.get('update')
            if upd:
                self.self_update(upd)
            if len(rows) < BATCH:
                return

    def self_update(self, upd):
        """Neue Agent-Version vom Leitstand: nur übernehmen, wenn die Prüfsumme stimmt; danach startet systemd neu."""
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
        os.replace(tmp, AGENT_FILE)
        log(f'Agent aktualisiert auf {upd.get("version")} – Neustart')
        self.stop.set()
        os._exit(3)

    def sync_loop(self):
        last_house = 0
        while not self.stop.is_set():
            try:
                self.sync_once()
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
            self.stop.wait(wait + random.uniform(0, 3))

    def run(self):
        log(f'Leitstand Probe-Agent {VERSION} – meldet an {self.central.url}')
        cpu_percent()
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
