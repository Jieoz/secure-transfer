#!/usr/bin/env python3
"""Publish local browser dependencies together, with the HTML switched last."""
import argparse
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parents[1]
SOURCES = ('ui.css', 'vendor/libsodium-0.9.0.js', 'vendor/libsodium-wrappers-0.9.0.js',
           'stream-crypto.js', 'crypto.js', 'app.js', 'pairing.js', 'pairing.css', 'qrcode.js', 'workspace-ui.js',
           'vendor/libsodium-NOTICES', 'LICENSE-qrcode.txt')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('generation', help='new directory name, e.g. cipheroom-20261230-v8')
    args = parser.parse_args()
    if not re.fullmatch(r'cipheroom-\d{8}-v[1-9]\d*', args.generation):
        parser.error('invalid generation')
    parent = ROOT / 'assets'
    target = parent / args.generation
    if parent.is_symlink() or target.is_symlink() or not parent.is_dir():
        parser.error('expected a local assets directory')
    index = ROOT / 'index.html'
    html = index.read_text(encoding='utf-8')
    for relative in SOURCES:
        source = ROOT / relative
        if not source.is_file() or source.is_symlink() or source.resolve().parent not in (ROOT, ROOT / 'vendor'):
            parser.error('missing canonical asset: ' + relative)
        if source.suffix not in ('.css', '.js'):
            continue
        attr = 'href' if source.suffix == '.css' else 'src'
        pattern = rf'\b{attr}="(?:(?:assets/cipheroom-\d{{8}}-v\d+/|vendor/))?{re.escape(source.name)}"'
        html, count = re.subn(pattern, f'{attr}="assets/{args.generation}/{source.name}"', html)
        if count != 1:
            parser.error('expected a single local reference to ' + source.name)
    if target.exists():
        parser.error('generation already exists; use a new generation for a new release')
    target.mkdir()
    try:
        for relative in SOURCES:
            source = ROOT / relative
            shutil.copyfile(source, target / source.name)
        index.write_text(html, encoding='utf-8')
    except BaseException:
        shutil.rmtree(target)
        raise


if __name__ == '__main__':
    main()
