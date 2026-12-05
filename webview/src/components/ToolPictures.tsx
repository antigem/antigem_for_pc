// ui/components/ToolPictures.kt: a tool's pictures, drawn like pictures in a reply. One is shown whole (no cropping) up
// to the height a reply's picture gets; several make a grid of two columns with their names, the rest behind a "+N"
// tile. A click opens the picture; several open in the viewer to go through them (← →).
import { createResource, createSignal, For, Show } from 'solid-js';
import type { ChatAttachment } from '@shared/model';
import { readImage } from '../state/store';
import { openImageGallery, openImageViewer } from './Media';
import { Icon } from '../ui/primitives';

/** Tiles shown before the rest of the pictures fold into a "+N" tile. */
const MAX_TILES = 4;

/** A picture's data: inline base64, a link, or a file the host reads. */
function srcOf(a: ChatAttachment): string | null {
  if (a.base64) return `data:${a.mimeType || 'image/png'};base64,${a.base64}`;
  if (a.url && /^(https?:|data:image\/)/i.test(a.url)) return a.url;
  return null;
}

function Picture(props: { image: ChatAttachment; name: string; whole: boolean; onOpen: () => void }) {
  const inline = () => srcOf(props.image);
  const [file] = createResource(
    () => (!inline() && props.image.path ? props.image.path : null),
    (p) => readImage(p),
  );
  const src = () => inline() ?? file() ?? null;
  const [failed, setFailed] = createSignal(false);
  const missing = () => failed() || (!inline() && !props.image.path) || (file.state === 'ready' && !file());
  return (
    <Show
      when={!missing()}
      fallback={
        <div class="tp-missing" classList={{ whole: props.whole }}>
          <Icon name="broken_image" size={18} />
          <span>Picture not available · {props.name}</span>
        </div>
      }
    >
      <button class="tp-pic" classList={{ whole: props.whole }} onClick={props.onOpen} title={props.name} aria-label={`Open ${props.name}`}>
        <Show when={src()} fallback={<span class="mini-spinner" />}>
          <img src={src()!} alt={props.name} draggable={false} onError={() => setFailed(true)} />
        </Show>
      </button>
    </Show>
  );
}

export function ToolPictures(props: { images: ChatAttachment[]; names: string[]; folder: string | null }) {
  const items = () => props.images.map((a, i) => ({ src: srcOf(a), path: srcOf(a) ? null : a.path || null, title: props.names[i] ?? a.name }));
  const open = (i: number) => {
    const list = items();
    if (list.length === 1) openImageViewer(list[0]);
    else openImageGallery(list, i);
  };
  const shown = () => (props.images.length > MAX_TILES ? MAX_TILES - 1 : props.images.length);
  return (
    <div class="tool-pictures">
      <Show
        when={props.images.length > 1}
        fallback={<Picture image={props.images[0]} name={props.names[0] ?? props.images[0].name} whole onOpen={() => open(0)} />}
      >
        {/* several from one folder: the folder once, the tiles show names only */}
        <Show when={props.folder}>
          <div class="tp-folder">{props.folder}</div>
        </Show>
        <div class="tp-grid">
          <For each={props.images.slice(0, shown())}>
            {(a, i) => (
              <div class="tp-cell">
                <Picture image={a} name={props.names[i()] ?? a.name} whole={false} onOpen={() => open(i())} />
                <div class="tp-name">{props.names[i()] ?? a.name}</div>
              </div>
            )}
          </For>
          <Show when={props.images.length > MAX_TILES}>
            <div class="tp-cell">
              <button class="tp-more" onClick={() => open(shown())} aria-label={`${props.images.length - shown()} more pictures`}>
                +{props.images.length - shown()}
              </button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
