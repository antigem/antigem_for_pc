// Packages antigem-web (AntiGem in a browser tab, src/web) for one computer type: a .tar.gz (Linux, macOS) or .zip
// (Windows) that install-web.sh / install-web.ps1 unpack to ~/.antigem-web/app, each with only its own bridge program.
// The GitHub release workflow (.github/workflows/web-release.yml) runs this; the installers download from the release.
// Usage: npm run build && node scripts/package-web.mjs <linux-x64|linux-arm64|darwin-x64|darwin-arm64|win32-x64|all>
// (needs the bridge programs in bin/: npm run build:bridge)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'];
const arg = process.argv[2];
const targets = arg === 'all' ? TARGETS : TARGETS.includes(arg) ? [arg] : null;
if (!targets) {
  console.error(`Usage: node scripts/package-web.mjs <${TARGETS.join('|')}|all>`);
  process.exit(1);
}

const root = process.cwd();
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const need = ['dist/web-server.js', 'dist/webview/index.html', 'dist/proto', 'dist/plugin-runtime', 'dist/plugin-sdk'];
for (const n of need) {
  if (!fs.existsSync(path.join(root, n))) {
    console.error(`Missing ${n}: run "npm run build" first.`);
    process.exit(1);
  }
}
if (!fs.existsSync(path.join(root, 'dist/chrome-extension/manifest.json')))
  console.warn('! dist/chrome-extension is missing: Settings → Browser will say the Chrome extension is not there');

const outDir = path.join(root, 'web-release');
fs.mkdirSync(outDir, { recursive: true });
const noMaps = (src) => !src.endsWith('.map');

/** The launchers inside the package (the installers write their own; these are for running it in place). */
const launcher = `#!/bin/sh
# AntiGem in your browser: runs the server of this folder (see antigem --help)
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
command -v node >/dev/null 2>&1 || { echo "antigem needs Node.js 20 or newer: https://nodejs.org" >&2; exit 1; }
exec node "$DIR/dist/web-server.js" "$@"
`;
const launcherCmd = `@echo off\r
rem AntiGem in your browser: runs the server of this folder (see antigem --help)\r
where node >nul 2>nul || (echo antigem needs Node.js 20 or newer: https://nodejs.org & exit /b 1)\r
node "%~dp0dist\\web-server.js" %*\r
`;

for (const target of targets) {
  const win = target.startsWith('win32');
  const bin = `antigem-bridge-${target}${win ? '.exe' : ''}`;
  if (!fs.existsSync(path.join(root, 'bin', bin))) {
    console.error(`Missing bin/${bin}: run "npm run build:bridge" first.`);
    process.exit(1);
  }
  const name = `antigem-web-${target}`;
  const stage = path.join(outDir, name);
  fs.rmSync(stage, { recursive: true, force: true });
  const copy = (from, to = from) => fs.cpSync(path.join(root, from), path.join(stage, to), { recursive: true, filter: noMaps });
  copy('dist/web-server.js');
  copy('dist/webview');
  copy('dist/proto');
  copy('dist/plugin-runtime');
  copy('dist/plugin-sdk');
  if (fs.existsSync(path.join(root, 'dist/chrome-extension'))) copy('dist/chrome-extension');
  // browser-only files (the terminal's icon font): not in the page's build, so the VS Code extension does not carry them
  copy('web-assets');
  copy(`bin/${bin}`);
  fs.chmodSync(path.join(stage, 'bin', bin), 0o755);
  if (fs.existsSync(path.join(root, 'LICENSE'))) copy('LICENSE');
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: 'antigem-web', version, private: true, license: 'GPL-3.0' }, null, 2) + '\n');
  if (win) fs.writeFileSync(path.join(stage, 'antigem.cmd'), launcherCmd);
  else fs.writeFileSync(path.join(stage, 'antigem'), launcher, { mode: 0o755 });
  const tarball = path.join(outDir, `${name}.${win ? 'zip' : 'tar.gz'}`);
  fs.rmSync(tarball, { force: true });
  if (win) execFileSync('zip', ['-qr', tarball, name], { cwd: outDir, stdio: 'inherit' });
  else execFileSync('tar', ['-czf', tarball, '-C', outDir, name], { stdio: 'inherit' });
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(`==> ${path.relative(root, tarball)} (${(fs.statSync(tarball).size / 1048576).toFixed(1)} MB)`);
}
console.log(`\nPackages for v${version} are in web-release/ (the release workflow attaches them to the GitHub release).`);
