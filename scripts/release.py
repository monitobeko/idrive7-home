#!/usr/bin/env python3
"""Build a Store release, a repository for USB, and a checksummed manifest."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'apps' / 'mb_carplay_home'
SPEC = json.loads((APP / 'app.json').read_text())
ID, VER = SPEC['id'], SPEC['version']
TAG = f'{ID}@{VER}'
OUT = ROOT / 'out'


def require(ok, msg):
    if not ok:
        raise SystemExit(msg)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(obj):
    return (json.dumps(obj, indent=2, ensure_ascii=False) + '\n').encode()


def normalize(path):
    """Use a stable tar order and remove local uid, paths and timestamps."""
    dest = io.BytesIO()
    with tarfile.open(path, 'r:gz') as src, tarfile.open(fileobj=dest, mode='w', format=tarfile.GNU_FORMAT) as dst:
        names = set()
        for item in sorted(src, key=lambda member: member.name):
            name = item.name
            require((name == 'package' or name.startswith('package/')) and '..' not in name.split('/'), 'Bad package path')
            require(name not in names and (item.isfile() or item.isdir()), 'Unexpected archive member')
            require('oap-sdk' not in name and 'someip-interfaces.json' not in name, 'SDK or car catalogue must stay local')
            names.add(name)
            entry = tarfile.TarInfo(name)
            entry.type = item.type
            entry.size = item.size
            entry.mode = 0o755 if item.isdir() else 0o644
            entry.mtime = 1735689600
            dst.addfile(entry, src.extractfile(item) if item.isfile() else None)
        pkg = json.load(src.extractfile('package/package.json'))
        require(pkg['name'] == ID and pkg['version'] == VER and pkg['mguHmi'] == ['ID7'], 'Wrong app target')
        require(pkg['mguAppStartType'] == 'autostart' and 'package/' + pkg['main'] in names, 'Missing app entry point')
        require('package/' + pkg['oapAppSettings']['someipManifest'] in names, 'Missing signals')
        for f in ['javascript/LICENSE','javascript/NOTICE','rhmiData/application.json','javascript/kit/app-spec.json']:
            require('package/' + f in names, 'Missing ' + f)
    import gzip
    result = io.BytesIO()
    with gzip.GzipFile(fileobj=result, mode='wb', mtime=0) as gz:
        gz.write(dest.getvalue())
    return result.getvalue()


def validate_interfaces(file):
    db = json.loads(Path(file).read_text(encoding='utf-8-sig'))
    interfaces = db['interfaces']
    for name, cfg in SPEC['signals'].items():
        iface = interfaces[name]
        inst = cfg.get('_instances', '1')
        require(inst in db['instanceIDs'][name], 'Missing instance ' + inst)
        for key in cfg.get('_methods', []):
            require(key in iface['methods'], 'Missing ' + key)
        for key in cfg.get('_broadcasts', []):
            require(key in iface['events'], 'Missing ' + key)
        for field, mode in cfg.items():
            if field.startswith('_'):
                continue
            desc = iface['fields'][field]
            for flag, prop in [('r','getter'),('s','notifier')]:
                require(flag not in mode or desc.get(prop), 'No ' + prop + ' for ' + field)
    cp = interfaces['de.bmw.infotainment.a4a.carplay.CarPlayManager']['methods']
    media = interfaces['de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer']['methods']
    for method, params in [(cp['requestProjectedScreen'], ['url']), (cp['requestNativeScreen'], ['screenType']),
                           (media['sendButtonEvent'], ['button','action'])]:
        require([v['name'] for v in method['inputs']] == params, 'Signature changed for ' + str(params))
    for arg, names in [(media['sendButtonEvent']['inputs'][0], ['ROOT']),
                       (media['sendButtonEvent']['inputs'][1], ['PRESS','RELEASE']),
                       (cp['requestNativeScreen']['inputs'][0], ['MAIN'])]:
        require(all(v in db['datatypes'][arg['dataRef']]['items'] for v in names), 'Unsupported ' + str(names))
    print('Verified all app signal requests against', len(interfaces), 'interfaces')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', default='monitobeko/idrive7-home')
    parser.add_argument('--interfaces', type=Path, help='Optional local BMW interface catalogue')
    a = parser.parse_args()
    require(re.fullmatch(r'[A-Za-z0-9._-]+/[A-Za-z0-9._-]+', a.repo), 'Bad GitHub repository')
    require(ID == APP.name and re.fullmatch(r'\d+\.\d+\.\d+', VER), 'Bad id or version')
    if a.interfaces:
        validate_interfaces(a.interfaces)
    def run(*cmd):
        subprocess.run(cmd, check=True, cwd=ROOT)
    run('node', 'tests/controller.js')
    run(sys.executable, 'kit/tools/build.py', '--omit-sdk', ID)
    run('node', 'tests/packaged.js')
    run('node', 'tests/menu.js')
    name, icon = TAG + '.tgz', ID + '.png'
    data, img = normalize(ROOT / 'dist' / name), (APP / 'icon.png').read_bytes()
    require(0 < len(data) <= 32*1024*1024 and len(img) <= 128*1024, 'MGU size limit exceeded')
    require(img.startswith(b'\x89PNG\r\n\x1a\n'), 'Bad icon')
    info = dict(title=SPEC['title'], description=SPEC['description'], author=a.repo.split('/')[0],
                icon=icon, iconSha256=digest(img))

    def catalog(url):
        artifact = dict(name=name, size=len(data), sha256=digest(data), url=url)
        component = dict(info, id=ID, kind='app', version=VER, artifact=artifact,
                         uninstallable=True, mguHmi=SPEC['mguHmi'])
        return json_bytes(dict(schema=2, components=[component]))

    OUT.mkdir(exist_ok=True)
    gh = OUT / 'github'
    gh.mkdir(exist_ok=True)
    url = f'https://github.com/{a.repo}/releases/download/{TAG}/{name}'
    files = {name:data, icon:img, 'catalog.json':catalog(url), 'mgu-store.json':json_bytes({'apps':{ID:info}})}
    for fn, body in files.items():
        (gh / fn).write_bytes(body)
    files['catalog.json'] = catalog(name)
    usb = OUT / f'CarPlay-Home-{VER}-USB.zip'
    with zipfile.ZipFile(usb, 'w') as archive:
        for fn in (name, icon, 'catalog.json'):
            archive.writestr(zipfile.ZipInfo('mgu-repo/idrive7-home/' + fn, (2026,1,1,0,0,0)), files[fn])
    print('Store package', name, digest(data))
    print('USB', usb.name, digest(usb.read_bytes()))


if __name__ == '__main__':
    main()
