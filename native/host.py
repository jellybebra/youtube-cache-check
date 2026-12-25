#!/usr/bin/env python3
"""Read profile label, app version and excluded YouTube cache names. Never pass full settings to Chrome."""
import hashlib
import json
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


def state():
    processes = subprocess.check_output(['/bin/ps', '-axo', 'pid=,comm='], text=True)
    pid = next((line.split()[0] for line in processes.splitlines()
                if line.strip().endswith(' ' + ENGINE)), '')
    if not pid:
        return {'profile': 'V2DPI выключен', 'generation': ''}
    data = json.loads(SETTINGS.read_text())
    item = next((item for item in data.get('configurations', [])
                 if item['key'] == data.get('selectedProfileID')), {})
    name = item.get('name', 'V2DPI')
    # Custom labels can contain private text. Only export a stable opaque tag.
    key = str(item.get('key') or '')
    tag = 'custom-' + hashlib.sha256(key.encode()).hexdigest()[:12] if key else 'unknown'
    if item.get('key', '').startswith('recommended:'):
        routes = item.get('routes') or {}
        if not routes:
            legacy = item['key'].split(':')[1]
            mode = 'vless' if legacy in ('blocked', 'all-vless', 'all-except-ru-vless') else 'zapret'
            routes = {'youtube': mode, 'twitter': mode}
        modes = {'zapret': 'zapret', 'vless': 'VLESS', 'warp': 'WARP'}
        tag = 'builtin-' + '-'.join(
            routes.get(k) if routes.get(k) in modes else 'other' for k in ('youtube', 'twitter'))
        yt = modes.get(routes.get('youtube'), '—')
        x = modes.get(routes.get('twitter'), '—')
        name = f'Встроенный · YouTube и X — {yt}' if yt == x else f'Встроенный · YouTube — {yt}, X — {x}'
    result = {'profile': str(name)[:120], 'generation': pid, 'tag': tag, 'verified': active_selection(item)}
    if result['verified']:
        result.update(cache_rules(item))
    try:
        with open('/Applications/V2DPI.app/Contents/Info.plist', 'rb') as stream:
            result['version'] = plistlib.load(stream)['CFBundleShortVersionString']
    except (OSError, ValueError, KeyError, plistlib.InvalidFileException):
        pass
    return result


def main():
    previous = None
    while True:
        try:
            current = state()
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            current = {'profile': 'Профиль неизвестен', 'generation': ''}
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
