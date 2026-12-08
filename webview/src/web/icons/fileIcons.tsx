// File and folder icons as VS Code shows them with the Material Icon Theme (browser version only): the explorer, the
// editor's tabs, Go to file, Changes. The name → icon table is generated (fileIconMap.gen.ts); the pictures are plain
// files the server sends (web-assets/file-icons), each loaded once, when first shown, then kept by the browser.
import { themeMode } from '../../theme';
import { ICON_MAP } from './fileIconMap.gen';

type Table = Map<string, string>;
interface Tables {
  ext: Table;
  names: Table;
  folders: Table;
  foldersOpenOdd: Table;
  light: { ext: Table; names: Table; folders: Table };
}

function unpack(s: string): Table {
  const t: Table = new Map();
  if (!s) return t;
  for (const group of s.split(';')) {
    const i = group.indexOf(':');
    const icon = group.slice(0, i);
    for (const name of group.slice(i + 1).split('|')) t.set(name, icon);
  }
  return t;
}

let tables: Tables | null = null;
/** Unpacked on first use. */
function t(): Tables {
  tables ??= {
    ext: unpack(ICON_MAP.ext),
    names: unpack(ICON_MAP.names),
    folders: unpack(ICON_MAP.folders),
    foldersOpenOdd: unpack(ICON_MAP.foldersOpenOdd),
    light: { ext: unpack(ICON_MAP.light.ext), names: unpack(ICON_MAP.light.names), folders: unpack(ICON_MAP.light.folders) },
  };
  return tables;
}

const memo = new Map<string, string>();

/** The icon of a file named [name] (no folders in it). */
export function fileIcon(name: string, light = themeMode() === 'light'): string {
  const lower = name.toLowerCase();
  const key = `${light ? 'l' : 'd'}f:${lower}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const tb = t();
  const find = (k: 'names' | 'ext', v: string) => (light ? tb.light[k].get(v) : undefined) ?? tb[k].get(v);
  let icon = find('names', lower);
  if (!icon) {
    // the longest extension first: "app.spec.ts" → spec.ts, then ts
    const parts = lower.split('.');
    for (let i = 1; i < parts.length && !icon; i++) icon = find('ext', parts.slice(i).join('.'));
  }
  icon ??= ICON_MAP.file;
  memo.set(key, icon);
  return icon;
}

/** The icon of a folder named [name], open or closed. */
export function folderIcon(name: string, open: boolean, light = themeMode() === 'light'): string {
  const lower = name.toLowerCase();
  const key = `${light ? 'l' : 'd'}${open ? 'o' : 'c'}:${lower}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const tb = t();
  // the theme writes out _src, .src, __src__ for src: looked up by the plain name
  const plain = lower.replace(/^[._]+/, '').replace(/_+$/, '');
  const closed = (light ? (tb.light.folders.get(lower) ?? tb.light.folders.get(plain)) : undefined) ?? tb.folders.get(lower) ?? tb.folders.get(plain);
  let icon: string;
  if (!closed) icon = open ? ICON_MAP.folderOpen : ICON_MAP.folder;
  else icon = open ? (tb.foldersOpenOdd.get(lower) ?? `${closed}-open`) : closed;
  memo.set(key, icon);
  return icon;
}

export const iconUrl = (icon: string) => `/web-assets/file-icons/${icon}.svg?v=${ICON_MAP.v}`;

const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

/** A file's (or a folder's) icon; [name] may be a whole path. */
export function FileIcon(props: { name: string; dir?: boolean; open?: boolean; size?: number; class?: string }) {
  const src = () => iconUrl(props.dir ? folderIcon(baseName(props.name), !!props.open) : fileIcon(baseName(props.name)));
  return (
    <img
      class={`ficon${props.class ? ` ${props.class}` : ''}`}
      src={src()}
      width={props.size ?? 16}
      height={props.size ?? 16}
      alt=""
      draggable={false}
      decoding="async"
      aria-hidden="true"
    />
  );
}
