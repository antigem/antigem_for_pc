// A Markdown file linked in the chat (browser version): shown rendered over the page, as the AntiGem app's viewer does,
// with Edit (the file in an editor tab), Copy and Close. Rendered by the chat's own Markdown renderer.
import { createResource, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '../ui/primitives';
import { showToast } from '../state/store';
import { MarkdownContent } from '../components/Markdown';
import { ide } from './state';
import { openFile } from './editor/store';
import { FileIcon } from './icons/fileIcons';
import { copyText } from './util';
import type { IdeFile } from '@shared/web';

const [path, setPath] = createSignal<string | null>(null);
const [reload, setReload] = createSignal(0);

/** Shows [p] rendered. */
export function openMdViewer(p: string) {
  setPath(p);
  setReload((n) => n + 1);
}

export function MdViewer() {
  const [file] = createResource(
    () => (path() ? { p: path()!, n: reload() } : null),
    ({ p }) => ide<IdeFile>({ op: 'read', path: p }),
  );
  const close = () => setPath(null);
  const edit = () => {
    const p = path();
    close();
    if (p) openFile(p);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && path()) {
      e.preventDefault();
      close();
    }
  };
  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => document.removeEventListener('keydown', onKey));
  const name = () => path()?.split(/[\\/]/).pop() ?? '';

  return (
    <Show when={path()}>
      <div class="mdv-scrim" onClick={close} />
      <div class="mdv" role="dialog" aria-label={name()}>
        <div class="mdv-head">
          <FileIcon name={name()} size={18} />
          <div class="mdv-title">
            <span class="mdv-name">{name()}</span>
            <span class="mdv-path" title={path()!}>
              <bdi dir="ltr">{path()}</bdi>
            </span>
          </div>
          <button class="mdv-edit" title="Open it in the editor to change it" onClick={edit}>
            <Icon name="edit" size={16} />
            Edit
          </button>
          <button
            class="icon-btn mdv-btn"
            title="Copy the text"
            disabled={!file()?.text}
            onClick={() => {
              copyText(file()?.text ?? '');
              showToast('Copied', 'success');
            }}
          >
            <Icon name="copy" size={17} />
          </button>
          <button class="icon-btn mdv-btn" title="Read it again" onClick={() => setReload((n) => n + 1)}>
            <Icon name="refresh" size={17} />
          </button>
          <button class="icon-btn mdv-btn" title="Close (Esc)" onClick={close}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div class="mdv-body">
          <Show when={!file.loading || file()} fallback={<div class="wv-note">Opening…</div>}>
            <Show when={!file.error} fallback={<div class="wv-note error">{file.error instanceof Error ? file.error.message : String(file.error)}</div>}>
              <Show when={file()?.text !== undefined} fallback={<div class="wv-note">This file cannot be shown as text.</div>}>
                <Show when={file()?.truncated}>
                  <div class="we-banner">Large file: only its start is shown.</div>
                </Show>
                <div class="mdv-page markdown-file">
                  <MarkdownContent text={file()!.text!} />
                </div>
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </Show>
  );
}
