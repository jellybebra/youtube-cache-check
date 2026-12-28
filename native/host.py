#!/usr/bin/env python3
"""Local network and profile metadata only. Never pass raw settings to Chrome."""
import hashlib
import json
from collections import Counter
import plistlib
import re
from pathlib import Path
import select
import socket
import struct
import subprocess
import sys

SETTINGS = Path.home() / 'Library/Application Support/com.jellybebra.zapret-cudy/settings.json'
ENGINE = '/Library/PrivilegedHelperTools/com.jellybebra.zapret-cudy/network/sing-box'


EDGE = re.compile(r'rr?[0-9]+---sn-[a-z0-9-]+\.(googlevideo|c\.youtube)\.com')
GROUP = re.compile(r'[a-z0-9-]{1,63}')


def cache_groups(pattern):
    """Decode only the two V2DPI group formats. Never send regexes to Chrome."""
    suffix = r'\.googlevideo\.com$'
    if not isinstance(pattern, str) or not pattern.endswith(suffix):
        return []
    body = pattern[:-len(suffix)]
    if body.startswith('^rr[0-9]+---sn-') and body.endswith('[ls]'):
        base = body[len('^rr[0-9]+---sn-'):-4]
        names = [base + letter for letter in 'ls']
    elif body.startswith('^rr[^.]*---sn-(') and body.endswith(')'):
        names = body[len('^rr[^.]*---sn-('):-1].split('|')
    else:
        return []
    return names if all(GROUP.fullmatch(g) for g in names) else []


def cache_rules(item):
    names, groups, allowed = set(), set(), set()
    for entry in item.get('policy', {}).get('entries', []):
        try:
            rule = json.loads(entry.get('details', ''))
        except (ValueError, TypeError):
            continue
        if not isinstance(rule, dict) or rule.get('port') != 443:
            continue
        domains = rule.get('domain', [])
        exact = {h for h in domains if isinstance(h, str) and EDGE.fullmatch(h)} if isinstance(domains, list) else set()
        if 'outbound' in rule and rule.get('network') in (None, 'tcp'):
            allowed.update(h for h in exact if h not in names and h.split('---sn-')[1].split('.')[0] not in groups)
        if rule.get('action') != 'reject' or set(rule) - {'action', 'port', 'domain', 'domain_regex', 'no_drop'}:
            continue
        names.update(exact - allowed)
        patterns = rule.get('domain_regex', [])
        if isinstance(patterns, list):
            for pattern in patterns:
                groups.update(cache_groups(pattern))
    return dict(excluded=sorted(names)[:512], groups=sorted(groups)[:128],
                exceptions=sorted(h for h in allowed if h.split('---sn-')[1].split('.')[0] in groups)[:512])


def active_selection(item):
    """Use a read-only status check. Never expose the selection to the browser."""
    expected = item.get('selection', {}).get('custom')
    if not expected:
        return False
    try:
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(1)
            client.connect('/var/run/com.jellybebra.zapret-cudy.sock')
            client.sendall(b'{"command":"status"}\n')
            with client.makefile('rb') as stream:
                status = json.loads(stream.readline(2_000_000))
        return bool(status['ok'] and status['running'] and status['selection']['custom'] == expected)
    except (OSError, ValueError, TypeError, KeyError):
        return False


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:16]


def network():
    # Ignore tunnel interfaces. On recent macOS versions SSID is often redacted.
    def run(*args):
        return subprocess.check_output(args, text=True, timeout=2, stderr=subprocess.DEVNULL)

    try:
        devices = run('/usr/sbin/scutil', '--nwi').split('Network interfaces:')[-1].split()
        for device in devices:
            if not re.fullmatch(r'en\d+', device):
                continue
            summary = run('/usr/sbin/ipconfig', 'getsummary', device)
            ssid = re.search(r'^  SSID : (.+)$', summary, re.M)
            if ssid and ssid[1] != '<redacted>':
                return fingerprint(['wifi', ssid[1]])
            if ssid:
                wifi = subprocess.run(['/usr/sbin/scutil'], input=f'show State:/Network/Interface/{device}/AirPort\n',
                                      text=True, capture_output=True, timeout=2).stdout
                match = re.search(r'^  ProfileID : ([a-fA-F0-9]{64})$', wifi, re.M)
                if match and match[1].strip('0'):
                    return fingerprint(['profile', match[1]])
            router = re.search(r'^\s*Router : ([0-9.]+)$', summary, re.M)
            if router:
                arp = run('/usr/sbin/arp', '-n', router[1])
                mac = re.search(r' at ((?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2}) on ' + device + r'\b', arp)
                if mac:
                    return fingerprint(['gateway', mac[1]])
    except (OSError, subprocess.SubprocessError):
        pass
    return ''


def snapshot(item, version):
    routes = item.get('routes') or {}
    modes = {'zapret', 'vless', 'warp', 'direct', 'ws', 'block', 'reject', 'off'}
    safe = {}
    for key in ('youtube', 'twitter', 'meta', 'discord', 'telegram', 'ru', 'foreign', 'remaining', 'rkn'):
        value = routes.get(key)
        if key == 'rkn' and isinstance(value, dict):
            for part in ('withZapret', 'withoutZapret'):
                if value.get(part) in modes:
                    safe[part] = value[part]
        elif isinstance(value, str) and value in modes:
            safe[key] = value
    policy = item.get('policy') or {}
    sections = Counter(e.get('section') for e in policy.get('entries', [])
                       if e.get('section') in ('DNS', 'Списки DPI', 'Маршрутизация', 'Захват трафика', 'DPI'))
    # Include rule contents in the identity even when the visible route choices match.
    variant = fingerprint([version, item.get('key'), routes, policy, item.get('fastRetry')])
    return dict(id=variant, version=version, routes=safe, counts=dict(sections),
                builtin=str(item.get('key', '')).startswith('recommended:'))


def state():
    processes = subprocess.check_output(['/bin/ps', '-axo', 'pid=,comm='], text=True)
    pid = next((line.split()[0] for line in processes.splitlines()
                if line.strip().endswith(' ' + ENGINE)), '')
    if not pid:
        return {'profile': 'V2DPI выключен', 'generation': ''}
    data = json.loads(SETTINGS.read_text())
    item = next((item for item in data.get('configurations', [])
                 if item['key'] == data.get('selectedProfileID')), {})
    if not active_selection(item):
        return {'profile': 'V2DPI · профиль не подтверждён', 'generation': pid, 'verified': False}
    version = ''
    try:
        with open('/Applications/V2DPI.app/Contents/Info.plist', 'rb') as stream:
            version = plistlib.load(stream)['CFBundleShortVersionString']
    except (OSError, ValueError, KeyError, plistlib.InvalidFileException):
        pass
    info = snapshot(item, version)
    result = dict(profile='V2DPI · ' + info['id'][:6], generation=pid, version=version,
                  verified=True, snapshot=info, tag='custom-' + info['id'][:12])
    result.update(cache_rules(item))
    return result


def main():
    previous = None
    while True:
        try:
            current = state()
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            current = {'profile': 'Профиль неизвестен', 'generation': ''}
        current['network'] = network()
        if current != previous:
            payload = json.dumps(current).encode()
            sys.stdout.buffer.write(struct.pack('=I', len(payload)) + payload)
            sys.stdout.buffer.flush()
            previous = current
        # The browser only listens. Exit as soon as its pipe closes.
        if select.select([sys.stdin], [], [], 5)[0]:
            return


if __name__ == '__main__':
    main()
