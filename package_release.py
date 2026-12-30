"""Builds dist/Parallax-Easy-Install-<version>.zip, the download for friends."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib
import json

root = Path(__file__).resolve().parent
manifest = json.loads((root / 'extension/manifest.json').read_text(encoding='utf-8-sig'))
version = manifest['version']
for page in ('extension/popup.html', 'installer/START HERE.html'):
    assert version in (root / page).read_text(encoding='utf-8'), page + ' shows another version'
files = {'Parallax/' + f.relative_to(root / 'extension').as_posix(): f
         for f in (root / 'extension').rglob('*') if f.is_file()}
files.update({f.name: f for f in (root / 'installer').iterdir()})
files['PRIVACY.md'] = root / 'PRIVACY.md'
for entry in manifest['content_scripts']:
    for name in entry['js'] + entry.get('css', []):
        assert 'Parallax/' + name in files, name
archive = root / 'dist' / f'Parallax-Easy-Install-{version}.zip'
archive.parent.mkdir(exist_ok=True)
with ZipFile(archive, 'w', ZIP_DEFLATED) as out:
    for name, path in sorted(files.items()):
        out.write(path, 'Parallax for X/' + name)
with ZipFile(archive) as out:
    assert not out.testzip()
print(archive, len(files), hashlib.sha256(archive.read_bytes()).hexdigest())
