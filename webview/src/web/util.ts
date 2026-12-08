// Small helpers for the browser version's own UI (webview/src/web).
import type { WebUpload } from '@shared/web';
import { showToast } from '../state/store';

/** Copies text; the clipboard API needs a secure page (localhost is one), else the old way. */
export function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).catch(() => copyOldWay(text));
  } else copyOldWay(text);
}

function copyOldWay(text: string) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {
    /* nothing more to try */
  }
  ta.remove();
}

/** Saves bytes the server sent as a download. */
export function downloadBase64(name: string, base64: string, mime?: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A path from a file:// URI (null when there is none). */
export function uriPath(uri: string | null | undefined): string | null {
  if (!uri) return null;
  if (!uri.startsWith('file://')) return uri;
  try {
    return decodeURIComponent(new URL(uri).pathname);
  } catch {
    return null;
  }
}

/** [p] relative to [root] when inside it ('' = the root itself), else with ~ for the home folder. */
export function shortPath(p: string, root: string): string {
  const r = root.replace(/[\\/]+$/, '');
  if (r && (p === r || p.startsWith(r + '/'))) return p.slice(r.length + 1);
  return p.replace(/^\/home\/[^/]+(?=\/|$)/, '~').replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
}

/** Files bigger than this are not sent to the server. */
const UPLOAD_MAX = 100 * 1024 * 1024;

/** Opens the browser's file chooser; null when cancelled (or a file is too large). */
export function chooseFiles(multiple: boolean, accept?: string): Promise<WebUpload[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    if (accept) input.accept = accept;
    input.style.display = 'none';
    document.body.appendChild(input);
    let done = false;
    const finish = (v: WebUpload[] | null) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(v);
    };
    input.addEventListener('cancel', () => finish(null));
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      if (!files.length) return finish(null);
      const big = files.find((f) => f.size > UPLOAD_MAX);
      if (big) {
        showToast(`${big.name} is larger than 100 MB`, 'error');
        return finish(null);
      }
      Promise.all(files.map(readUpload)).then(finish, () => finish(null));
    });
    input.click();
  });
}

/** A file of this computer, read for sending to the server. */
export function readUpload(f: File): Promise<WebUpload> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: f.name, base64: String(r.result).replace(/^data:[^,]*,/, '') });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

/** A 1x1 spot at the pointer for a menu to open from (a right-click menu); remove it when the menu closes. */
export function pointAnchor(e: MouseEvent): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = `position:fixed;left:${e.clientX}px;top:${e.clientY}px;width:1px;height:1px;pointer-events:none`;
  document.body.appendChild(el);
  return el;
}
