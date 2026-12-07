// What VS Code shows in its own windows, shown in the page (browser version only): yes / no, a text, a choice between
// buttons, a folder of the server's computer, files to send, a command to run. Questions come from antigem-web
// (web.req, src/web/tabs.ts); the first tab to answer wins, the others close theirs (web.cancel).
import { createResource, createSignal, For, Match, Show, Switch } from 'solid-js';
import { Dialog, Icon } from '../ui/primitives';
import { showToast } from '../state/store';
import { ide, sendWeb } from './state';
import { chooseFiles, copyText } from './util';
import type { IdeNode, WebRequest } from '@shared/web';

interface Asked {
  id: string;
  req: WebRequest;
}

const [queue, setQueue] = createSignal<Asked[]>([]);
const [command, setCommand] = createSignal<{ command: string; cwd?: string | null } | null>(null);
interface ActionToast {
  key: number;
  message: string;
  level: string;
  label: string;
  run: () => void;
}
const [actionToasts, setActionToasts] = createSignal<ActionToast[]>([]);
let toastKey = 0;

export function answer(id: string, value: unknown) {
  sendWeb({ type: 'web.res', id, value });
  setQueue((q) => q.filter((a) => a.id !== id));
}

export function ask(a: Asked) {
  setQueue((q) => [...q.filter((x) => x.id !== a.id), a]);
}

export function cancelAsk(id: string) {
  setQueue((q) => q.filter((a) => a.id !== id));
}

export function showCommand(c: { command: string; cwd?: string | null }) {
  setCommand(c);
}

/** A pop-up with one button (web.notify with an action, or a link the browser would not open by itself). */
export function actionToast(message: string, level: string, label: string, run: () => void) {
  const key = ++toastKey;
  setActionToasts((l) => [...l.slice(-3), { key, message, level, label, run }]);
  setTimeout(() => setActionToasts((l) => l.filter((t) => t.key !== key)), 10_000);
}

export function WebDialogs() {
  const cur = () => queue()[0];
  return (
    <>
      <Show when={cur()} keyed>
        {(a) => <Asking asked={a} />}
      </Show>
      <Dialog
        open={!!command()}
        onClose={() => setCommand(null)}
        title="Run in a terminal"
        width={520}
        actions={
          <>
            <button class="text-btn" onClick={() => setCommand(null)}>
              Close
            </button>
            <button
              class="text-btn strong"
              onClick={() => {
                copyText(command()?.command ?? '');
                showToast('Command copied', 'success');
                setCommand(null);
              }}
            >
              Copy
            </button>
          </>
        }
      >
        <p class="wd-text">The browser has no terminal: copy the command and run it in one{command()?.cwd ? ' in this folder' : ''}.</p>
        <Show when={command()?.cwd}>
          <p class="wd-text wd-mono">{command()!.cwd}</p>
        </Show>
        <pre class="wd-command">{command()?.command}</pre>
      </Dialog>
      <div class="web-toasts">
        <For each={actionToasts()}>
          {(t) => (
            <div class={`web-toast ${t.level}`}>
              <span class="web-toast-text">{t.message}</span>
              <button
                class="text-btn strong"
                onClick={() => {
                  setActionToasts((l) => l.filter((x) => x.key !== t.key));
                  t.run();
                }}
              >
                {t.label}
              </button>
              <button class="icon-btn" title="Close" onClick={() => setActionToasts((l) => l.filter((x) => x.key !== t.key))}>
                <Icon name="close_o" size={16} />
              </button>
            </div>
          )}
        </For>
      </div>
    </>
  );
}

function Asking(props: { asked: Asked }) {
  const r = props.asked.req;
  const id = props.asked.id;
  const [text, setText] = createSignal(r.kind === 'prompt' ? r.value : '');
  const close = () => answer(id, r.kind === 'confirm' ? false : null);
  return (
    <Switch>
      <Match when={r.kind === 'confirm' && r}>
        {(c) => (
          <Dialog
            open
            onClose={close}
            actions={
              <>
                <button class="text-btn" onClick={close}>
                  Cancel
                </button>
                <button class="text-btn strong" classList={{ danger: /delete|discard|remove/i.test(c().action) }} onClick={() => answer(id, true)}>
                  {c().action}
                </button>
              </>
            }
          >
            <p class="wd-text">{c().message}</p>
          </Dialog>
        )}
      </Match>
      <Match when={r.kind === 'prompt' && r}>
        {(p) => (
          <Dialog
            open
            onClose={() => answer(id, null)}
            actions={
              <>
                <button class="text-btn" onClick={() => answer(id, null)}>
                  Cancel
                </button>
                <button class="text-btn strong" onClick={() => answer(id, text())}>
                  OK
                </button>
              </>
            }
          >
            <p class="wd-text">{p().message}</p>
            <input
              class="wd-input"
              value={text()}
              ref={(el) => requestAnimationFrame(() => (el.focus(), el.select()))}
              onInput={(e) => setText(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && answer(id, text())}
            />
          </Dialog>
        )}
      </Match>
      <Match when={r.kind === 'choose' && r}>
        {(c) => (
          <Dialog
            open
            onClose={() => answer(id, null)}
            actions={
              <>
                <button class="text-btn" onClick={() => answer(id, null)}>
                  Cancel
                </button>
                <For each={c().options}>
                  {(o) => (
                    <button class="text-btn strong" onClick={() => answer(id, o)}>
                      {o}
                    </button>
                  )}
                </For>
              </>
            }
          >
            <p class="wd-text">{c().message}</p>
          </Dialog>
        )}
      </Match>
      <Match when={r.kind === 'pickFiles' && r}>
        {(p) => (
          <Dialog
            open
            onClose={() => answer(id, null)}
            title={p().title || 'Choose files'}
            actions={
              <>
                <button class="text-btn" onClick={() => answer(id, null)}>
                  Cancel
                </button>
                <button
                  class="text-btn strong"
                  onClick={() => void chooseFiles(p().multiple, p().accept).then((files) => files && answer(id, files))}
                >
                  <Icon name="upload" size={16} />
                  Choose…
                </button>
              </>
            }
          >
            <p class="wd-text">Pick {p().multiple ? 'files' : 'a file'} from this device. They are copied to the computer AntiGem runs on.</p>
          </Dialog>
        )}
      </Match>
      <Match when={r.kind === 'pickFolder' && r}>{(p) => <FolderPicker start={p().start} onDone={(v) => answer(id, v)} />}</Match>
    </Switch>
  );
}

/** A folder of the computer AntiGem runs on (VS Code's folder dialog). */
function FolderPicker(props: { start: string; onDone: (path: string | null) => void }) {
  const [dir, setDir] = createSignal(props.start);
  const [typed, setTyped] = createSignal(props.start);
  const [data] = createResource(dir, (d) => ide<{ dir: string; parent: string | null; folders: IdeNode[] }>({ op: 'browse', dir: d }));
  const go = (d: string) => {
    setDir(d);
    setTyped(d);
  };
  return (
    <Dialog
      open
      onClose={() => props.onDone(null)}
      title="Choose a folder"
      width={520}
      actions={
        <>
          <button class="text-btn" onClick={() => props.onDone(null)}>
            Cancel
          </button>
          <button class="text-btn strong" disabled={!data.latest} onClick={() => props.onDone(data.latest?.dir ?? null)}>
            Use this folder
          </button>
        </>
      }
    >
      <input
        class="wd-input wd-mono"
        value={typed()}
        onInput={(e) => setTyped(e.currentTarget.value)}
        onKeyDown={(e) => e.key === 'Enter' && go(typed().trim())}
        spellcheck={false}
      />
      <div class="wd-folders">
        <Show when={data.error}>
          <div class="wf-note error">{(data.error as Error)?.message ?? 'Cannot open the folder'}</div>
        </Show>
        <Show when={data.latest?.parent} keyed>
          {(parent) => (
            <button class="wf-row dir" onClick={() => go(parent)}>
              <Icon name="arrow_back" size={16} class="wf-icon" />
              <span class="wf-name">..</span>
            </button>
          )}
        </Show>
        <For each={data.latest?.folders ?? []}>
          {(f) => (
            <button class="wf-row dir" onClick={() => go(f.path)}>
              <Icon name="folder" size={16} class="wf-icon" />
              <span class="wf-name">{f.name}</span>
            </button>
          )}
        </For>
      </div>
    </Dialog>
  );
}
