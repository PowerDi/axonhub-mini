import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("one universal package contains no gateway defaults or packaging-time address", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "sub2api-package-"));
  try {
    const output = path.join(directory, "quota.axplugin");
    execFileSync("python3", [path.join(import.meta.dirname, "package.py"), "--output", output]);
    const inspect = `import json,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as bundle:
 assert bundle.testzip() is None
 data=json.loads(bundle.read('manifest.json'))
 assert data['version']=='0.3.0'
 assert 'default' not in data['configSchema']['properties']['gateway']
 assert 'default' not in data['configSchema']['properties']['adminKey']
 assert all(r['originConfig']=='gateway' and r['pathRegex'].startswith('^/') for r in data['network'])
 assert 'lib/gateway.js' not in bundle.namelist()
 assert not any(n.endswith(('.py','.mjs','.md','.pyc')) for n in bundle.namelist())
 assert 'DEFAULT_GATEWAY' not in bundle.read('lib/client.js').decode()
 print('universal package verified')`;
    assert.match(execFileSync("python3", ["-c", inspect, output], { encoding: "utf8" }), /universal package verified/);
    const help = execFileSync("python3", [path.join(import.meta.dirname, "package.py"), "--help"], { encoding: "utf8" });
    assert.doesNotMatch(help, /--gateway/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
