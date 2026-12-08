// File and folder icons for the browser version (antigem-web), from the Material Icon Theme (MIT,
// https://github.com/material-extensions/vscode-material-icon-theme), as VS Code shows them with that theme.
//   node scripts/gen-file-icons.mjs <unpacked material-icon-theme package folder>
// (npm pack material-icon-theme, or its tarball from the npm registry, unpacked: the folder with icons/ and dist/.)
// Writes:
// - web-assets/file-icons/*.svg + LICENSE: the pictures, served as plain files by antigem-web (a picture loads only
//   when shown; the page's build stays as it was, VS Code never gets them);
// - webview/src/web/icons/fileIconMap.gen.ts: which picture a file / folder name gets, compacted (name variants the
//   theme adds by itself, like _src / .src / __src__, are worked out at run time).
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src || !fs.existsSync(path.join(src, 'dist', 'material-icons.json'))) {
  console.error('usage: node scripts/gen-file-icons.mjs <unpacked material-icon-theme package>');
  process.exit(2);
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
const m = JSON.parse(fs.readFileSync(path.join(src, 'dist', 'material-icons.json'), 'utf8'));

// VS Code finds most code files by their language, not their extension (the theme maps languages): the usual
// extensions of each language the theme has an icon for
const LANG_EXT = {
  typescript: 'ts mts cts',
  typescriptreact: 'tsx',
  javascript: 'js mjs cjs es6',
  javascriptreact: 'jsx',
  json: 'json webmanifest',
  jsonc: 'jsonc',
  python: 'py pyw pyi',
  java: 'java',
  kotlin: 'kt kts',
  go: 'go',
  rust: 'rs',
  c: 'c h',
  cpp: 'cpp cc cxx hpp hh hxx ino',
  csharp: 'cs csx',
  fsharp: 'fs fsi fsx',
  php: 'php phtml',
  ruby: 'rb rake gemspec',
  swift: 'swift',
  'objective-c': 'm',
  'objective-cpp': 'mm',
  dart: 'dart',
  lua: 'lua',
  perl: 'pl pm',
  r: 'r',
  scala: 'scala sc',
  groovy: 'groovy gradle',
  html: 'html htm xhtml',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  markdown: 'md markdown mdown mkd',
  yaml: 'yaml yml',
  xml: 'xml xsd xsl xslt plist',
  shellscript: 'sh bash zsh ksh fish',
  powershell: 'ps1 psm1 psd1',
  bat: 'bat cmd',
  sql: 'sql',
  dockerfile: 'dockerfile',
  makefile: 'mk',
  ini: 'ini cfg conf',
  properties: 'properties',
  toml: 'toml',
  diff: 'diff patch',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  graphql: 'graphql gql',
  handlebars: 'hbs handlebars',
  latex: 'tex',
  haskell: 'hs',
  elixir: 'ex exs',
  erlang: 'erl hrl',
  clojure: 'clj cljs cljc edn',
  julia: 'jl',
  zig: 'zig',
  nim: 'nim',
  vb: 'vb',
  coffeescript: 'coffee',
  pug: 'pug jade',
  razor: 'cshtml',
  terraform: 'tf tfvars',
  proto: 'proto',
  prisma: 'prisma',
  solidity: 'sol',
  'git-commit': 'gitcommit',
  log: 'log',
  plaintext: 'txt',
};

const icons = new Set(Object.keys(m.iconDefinitions));
/** name → icon, grouped by icon: "icon:a|b|c;icon2:d" (lower case). */
function pack(map, drop = () => false) {
  const by = new Map();
  for (const [name, icon] of Object.entries(map ?? {})) {
    if (!icons.has(icon) || drop(name, icon)) continue;
    const k = name.toLowerCase();
    if (!by.has(icon)) by.set(icon, new Set());
    by.get(icon).add(k);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([icon, names]) => `${icon}:${[...names].sort().join('|')}`)
    .join(';');
}

// extensions: the theme's own, plus the languages' (the theme's own win)
const ext = { ...(m.fileExtensions ?? {}) };
for (const [lang, list] of Object.entries(LANG_EXT)) {
  const icon = m.languageIds?.[lang];
  if (!icon) continue;
  for (const e of list.split(' ')) if (!(e in ext)) ext[e] = icon;
}

// folder name variants the theme writes out (_src, __src__, .src): looked up by the plain name at run time
const plain = (n) => n.toLowerCase().replace(/^[._]+/, '').replace(/_+$/, '');
const folderDrop = (map) => (name, icon) => name.toLowerCase() !== plain(name) && map[plain(name)] === icon;
// open folders: the theme's "<icon>-open" (checked: kept only when it does not follow that rule)
const openOdd = {};
for (const [name, icon] of Object.entries(m.folderNamesExpanded ?? {})) {
  const closed = m.folderNames?.[name];
  if (closed && icon !== `${closed}-open` && icons.has(icon)) openOdd[name] = icon;
}

const lightPart = (k) => pack(m.light?.[k], k === 'folderNames' ? folderDrop(m.light?.[k] ?? {}) : undefined);
const data = {
  v: pkg.version,
  file: m.file,
  folder: m.folder,
  folderOpen: m.folderExpanded,
  ext: pack(ext),
  names: pack(m.fileNames),
  folders: pack(m.folderNames, folderDrop(m.folderNames ?? {})),
  foldersOpenOdd: pack(openOdd),
  light: { ext: lightPart('fileExtensions'), names: lightPart('fileNames'), folders: lightPart('folderNames') },
};
if (Object.keys(openOdd).length) console.log(`${Object.keys(openOdd).length} open-folder icons do not follow <icon>-open`);

const outTs = path.join(root, 'webview/src/web/icons/fileIconMap.gen.ts');
fs.mkdirSync(path.dirname(outTs), { recursive: true });
fs.writeFileSync(
  outTs,
  `// Generated by scripts/gen-file-icons.mjs from material-icon-theme ${pkg.version} (MIT): do not edit.\n` +
    `// Each list: "icon:name|name;icon:name" (lower case). Pictures: web-assets/file-icons/<icon>.svg\n` +
    `export const ICON_MAP = ${JSON.stringify(data, null, 1)} as const;\n`,
);

const outDir = path.join(root, 'web-assets/file-icons');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
let n = 0;
for (const [name, def] of Object.entries(m.iconDefinitions)) {
  const file = path.resolve(path.join(src, 'dist'), def.iconPath);
  if (!fs.existsSync(file)) continue;
  const svg = fs.readFileSync(file, 'utf8');
  // pictures only: nothing that runs (they are shown with <img>, which never runs scripts, but keep them clean)
  if (/<script|on[a-z]+\s*=|javascript:/i.test(svg)) {
    console.warn(`skipped ${name}: not a plain picture`);
    continue;
  }
  fs.writeFileSync(path.join(outDir, `${name}.svg`), svg);
  n++;
}
fs.copyFileSync(path.join(src, 'LICENSE'), path.join(outDir, 'LICENSE'));
console.log(`${n} icons → ${path.relative(root, outDir)}, map → ${path.relative(root, outTs)} (${fs.statSync(outTs).size} bytes)`);
