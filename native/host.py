#!/usr/bin/env python3
"""Read only the selected macOS profile name. Never pass full settings to Chrome."""
import json
from pathlib import Path
import select
import struct
import subprocess
import sys

SETTINGS = Path.home() / 'Library/Application Support/com.jellybebra.zapret-cudy/settings.json'
ENGINE = '/Library/PrivilegedHelperTools/com.jellybebra.zapret-cudy/network/sing-box'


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
    if item.get('key', '').startswith('recommended:'):
        routes = item.get('routes') or {}
        if not routes:
            legacy = item['key'].split(':')[1]
            mode = 'vless' if legacy in ('blocked', 'all-vless', 'all-except-ru-vless') else 'zapret'
            routes = {'youtube': mode, 'twitter': mode}
        modes = {'zapret': 'zapret', 'vless': 'VLESS', 'warp': 'WARP'}
        yt = modes.get(routes.get('youtube'), '—')
        x = modes.get(routes.get('twitter'), '—')
        name = f'Встроенный · YouTube и X — {yt}' if yt == x else f'Встроенный · YouTube — {yt}, X — {x}'
    return {'profile': str(name)[:120], 'generation': pid}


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
