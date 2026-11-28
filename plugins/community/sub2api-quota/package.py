#!/usr/bin/env python3
"""Create a gateway-specific axplugin with explicit host/port network grants."""
import argparse
import ipaddress
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
import zipfile

ROOT = Path(__file__).resolve().parent


def package(gateway, output):
    gateway = gateway.strip().rstrip('/')
    if '://' not in gateway:
        gateway = 'http://' + gateway
    url = urlsplit(gateway)
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.path or url.query or url.fragment:
        raise ValueError('Gateway must be http://IP:port or an HTTPS origin, without a path or credentials')
    if url.port is not None and not 1 <= url.port <= 65535:
        raise ValueError('Invalid port')
    if url.scheme == 'http':
        ipaddress.ip_address(url.hostname)
        if url.port is None:
            raise ValueError('HTTP requires an explicit port')
    # Go regexp.QuoteMeta: escape RE2 metacharacters only, not colons or hyphens.
    escaped = re.sub(r'([\\.+*?()|\[\]{}^$])', r'\\\1', gateway)
    base = '^' + escaped + '/api/v1/admin'
    rules = [base + r'/accounts(/[1-9][0-9]*|/usage/batch|/[1-9][0-9]*/usage|/[1-9][0-9]*/claude/reset-credits(/redeem)?)?$',
             base + r'/openai/accounts/[1-9][0-9]*/(quota|reset-quota)$']
    if any(len(rule) > 256 for rule in rules):
        raise ValueError('Gateway makes network rules exceed the host limit of 256 characters')
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    manifest['network'] = [{'regex': rule} for rule in rules]
    manifest['configSchema']['properties']['gateway']['default'] = gateway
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
                    if relative == 'lib/gateway.js':
                        archive.writestr(relative, 'export const DEFAULT_GATEWAY = ' + json.dumps(gateway) + ';\n')
                    else:
                        archive.write(path, relative)
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--gateway', required=True, help='Sub2API IP:port or HTTPS origin')
    parser.add_argument('--output', default=str(ROOT.parent / 'sub2api-quota.axplugin'))
    args = parser.parse_args()
    try:
        print(package(args.gateway, args.output))
    except ValueError as error:
        parser.error(str(error))
