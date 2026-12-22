#!/usr/bin/env python3
"""Read profile label, app version and excluded YouTube cache names. Never pass full settings to Chrome."""
import hashlib
import json
import plistlib
import re
from pathlib import Path
import select
import struct
import subprocess
import sys

SETTINGS = Path.home() / 'Library/Application Support/com.jellybebra.zapret-cudy/settings.json'
ENGINE = '/Library/PrivilegedHelperTools/com.jellybebra.zapret-cudy/network/sing-box'


def cache_rules(item):
    names = set()
    for entry in item.get('policy', {}).get('entries', []):
        try:
            rule = json.loads(entry.get('details', ''))
        except (ValueError, TypeError):
            continue
        if not isinstance(rule, dict) or rule.get('action') != 'reject' or rule.get('port') != 443:
            continue
        for host in rule.get('domain', []):
            if isinstance(host, str) and re.fullmatch(r'rr?[0-9]+---sn-[a-z0-9-]+\.(googlevideo|c\.youtube)\.com', host):
                names.add(host)
    return sorted(names)[:512]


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
    result = {'profile': str(name)[:120], 'generation': pid, 'tag': tag, 'excluded': cache_rules(item)}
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
