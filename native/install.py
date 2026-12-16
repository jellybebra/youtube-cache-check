"""Register the local helper with Chrome on macOS, only for this unpacked extension."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

parser = argparse.ArgumentParser()
parser.add_argument('extension', type=Path)
parser.add_argument('--browser-dir', type=Path,
                    default=Path.home() / 'Library/Application Support/Google/Chrome')
args = parser.parse_args()
folder = args.extension.resolve(strict=True)
if sys.platform != 'darwin' or not (folder / 'manifest.json').exists():
    parser.error('Укажите папку расширения на macOS')
digest = hashlib.sha256(str(folder).encode()).hexdigest()[:32]
extension_id = ''.join(chr(97 + int(char, 16)) for char in digest)
name = 'local.v2dpi.journal'
target = args.browser_dir / 'NativeMessagingHosts' / (name + '.json')
target.parent.mkdir(parents=True, exist_ok=True)
host = Path.home() / 'Library/Application Support/Network Journal' / 'host.py'
host.parent.mkdir(parents=True, exist_ok=True)
source = Path(__file__).with_name('host.py').read_text()
host.write_text(source.replace('#!/usr/bin/env python3', '#!' + sys.executable, 1))
host.chmod(0o700)
target.write_text(json.dumps({
    'name':name, 'description':'V2DPI • Журнал сети', 'type':'stdio',
    'path':str(host), 'allowed_origins':['chrome-extension://' + extension_id + '/']
}, indent=2))
print(extension_id, target)
