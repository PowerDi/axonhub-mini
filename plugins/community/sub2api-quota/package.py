#!/usr/bin/env python3
"""Create a universal axplugin. Configure the gateway after installation."""
import argparse
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent


def package(output):
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    output = Path(output).resolve()
    if output == ROOT or ROOT in output.parents:
        raise ValueError('Output must be outside the plugin source directory')
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
        archive.write(ROOT / 'plugin.js', 'plugin.js')
        for directory in ('lib', 'ui'):
            for path in sorted((ROOT / directory).rglob('*')):
                if path.is_file():
                    relative = path.relative_to(ROOT).as_posix()
                    archive.write(path, relative)
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default=str(ROOT.parent / 'sub2api-quota.axplugin'))
    args = parser.parse_args()
    try:
        print(package(args.output))
    except ValueError as error:
        parser.error(str(error))
