// The browser version's Terminal panel: tabs of real shells (sessions.ts), at the bottom, at a side, maximized or
// floating over the page. Loaded the first time the terminal opens.
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { DropdownMenu, Icon, type MenuItem } from '../../ui/primitives';
import { showToast } from '../../state/store';
import { layout, setTermFloat, setTermMax, setTermPos, setTermRect, termFloat, termMax, termOpen, termPos, toggleTerminal } from '../state';
import { startPartDrag } from '../partDrag';
import { copyText, pointAnchor } from '../util';
import {
  activateTerminal,
  attach,
  clearTerminal,
  closeAllTerminals,
  closeTerminal,
  ensureTerminal,
  fitNow,
  focusTerminal,
  newTerminal,
  pasteInto,
  renameTerminal,
  restoreTerminals,
  selectAll,
  selectionOf,
  setTerminalCwd,
  terminalColors,
  terms,
} from './sessions';

export default function TerminalPanel(props: { cwd: () => string }) {
  // new shells start in the chat's project (set before anything here can start one)
  setTerminalCwd(props.cwd);
  const rect = () => layout().term;
  let body!: HTMLDivElement;
  let strip!: HTMLDivElement;
  const [moreOpen, setMoreOpen] = createSignal(false);
  let moreBtn!: HTMLButtonElement;
  const [ctx, setCtx] = createSignal<{ id: string; el: HTMLElement } | null>(null);
  let ctxAnchor: HTMLElement | null = null;
  const closeCtx = () => {
    setCtx(null);
    ctxAnchor?.remove();
    ctxAnchor = null;
  };
  const [renaming, setRenaming] = createSignal<string | null>(null);

  onMount(() => void restoreTerminals());
  // shown again (or opened empty): a shell when there is none, the active one fitted and focused
  createEffect(
    on(termOpen, (open) => {
      if (!open) return;
      ensureTerminal();
      requestAnimationFrame(() => {
        if (terms.active) {
          fitNow(terms.active);
          focusTerminal(terms.active);
        }
      });
    }),
  );
  createEffect(
    on(
      () => terms.active,
      (id) => {
        if (!id) return;
        requestAnimationFrame(() => {
          fitNow(id);
          if (termOpen()) focusTerminal(id);
          const el = strip?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
          if (el && strip) {
            const l = el.offsetLeft;
            const r = l + el.offsetWidth;
            if (l < strip.scrollLeft) strip.scrollLeft = l - 8;
            else if (r > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = r - strip.clientWidth + 8;
          }
        });
      },
    ),
  );
  // the panel's size changes (a drag, the window, another place): the shell gets its new size
  onMount(() => {
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => terms.active && fitNow(terms.active));
    });
    ro.observe(body);
    onCleanup(() => ro.disconnect());
  });

  // floating: the header moves it, the corner resizes it
  const startFloatMove = (e: PointerEvent) => {
    if (!termFloat()) return startPartDrag('terminal', e);
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, [role="tab"]')) return;
    const r = rect();
    if (!r) return;
    e.preventDefault();
    const sx = e.clientX - r.x;
    const sy = e.clientY - r.y;
    const move = (ev: PointerEvent) => setTermRect({ x: ev.clientX - sx, y: ev.clientY - sy, w: r.w, h: r.h });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const startFloatResize = (e: PointerEvent) => {
    const r = rect();
    if (!r) return;
    e.preventDefault();
    e.stopPropagation();
    document.body.classList.add('web-resizing');
    const move = (ev: PointerEvent) => setTermRect({ x: r.x, y: r.y, w: Math.max(320, r.w + ev.clientX - e.clientX), h: Math.max(160, r.h + ev.clientY - e.clientY) });
    const up = () => {
      document.body.classList.remove('web-resizing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onWheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    strip.scrollLeft += e.deltaY;
    e.preventDefault();
  };

  const more = (): MenuItem[] => {
    const items: MenuItem[] = [{ label: 'New terminal', icon: 'add', description: 'Ctrl+Shift+`', onClick: () => newTerminal() }];
    const place = (label: string, active: boolean, run: () => void): MenuItem => ({ label: (active ? '✓ ' : '') + label, onClick: run });
    items.push(
      { ...place('At the bottom', !termFloat() && termPos() === 'bottom', () => (setTermFloat(false), setTermPos('bottom'))), divider: true },
      place('On the left', !termFloat() && termPos() === 'left', () => (setTermFloat(false), setTermPos('left'))),
      place('On the right', !termFloat() && termPos() === 'right', () => (setTermFloat(false), setTermPos('right'))),
      place('Floating', termFloat(), () => (setTermMax(false), setTermFloat(true))),
    );
    if (terms.active) {
      const id = terms.active;
      items.push(
        { label: 'Rename', icon: 'edit_o', divider: true, onClick: () => setRenaming(id) },
        { label: 'Clear', icon: 'delete_o', onClick: () => clearTerminal(id) },
      );
    }
    if (terms.tabs.length > 1) items.push({ label: 'Close all terminals', icon: 'close', description: 'Their shells end', onClick: () => closeAllTerminals() });
    return items;
  };

  const ctxItems = (): MenuItem[] => {
    const c = ctx();
    if (!c) return [];
    return [
      {
        label: 'Copy',
        icon: 'copy',
        onClick: () => {
          const t = selectionOf(c.id);
          if (t) copyText(t);
        },
      },
      {
        label: 'Paste',
        onClick: () => {
          navigator.clipboard
            ?.readText()
            .then((t) => pasteInto(c.id, t))
            .catch(() => showToast('The browser did not allow reading the clipboard: use Ctrl+Shift+V', 'warning'));
        },
      },
      { label: 'Select all', icon: 'select_all', onClick: () => selectAll(c.id) },
      { label: 'Clear', icon: 'delete_o', onClick: () => clearTerminal(c.id) },
      { label: 'Close this terminal', icon: 'close', divider: true, onClick: () => void closeTerminal(c.id) },
    ];
  };

  return (
    <section
      class="wt"
      classList={{ shown: termOpen() && !!rect(), float: termFloat(), [`at-${rect()?.mode ?? 'bottom'}`]: true }}
      style={rect() ? { left: `${rect()!.x}px`, top: `${rect()!.y}px`, width: `${rect()!.w}px`, height: `${rect()!.h}px`, '--wt-bg': terminalColors().bg, '--wt-fg': terminalColors().fg } : undefined}
      aria-hidden={!termOpen()}
    >
      <div class="wt-head" onPointerDown={startFloatMove} title={termFloat() ? 'Drag to move' : 'Drag to move the terminal'}>
        <Icon name="terminal_o" size={16} class="wt-head-icon" />
        <div class="wt-tabs" ref={strip} onWheel={onWheel} role="tablist">
          <For each={terms.tabs}>
            {(t) => (
              <div
                class="wt-tab"
                classList={{ on: terms.active === t.id, ended: t.status === 'ended' || t.status === 'error', waiting: t.status === 'connecting' }}
                data-id={t.id}
                role="tab"
                aria-selected={terms.active === t.id}
                title={t.status === 'connecting' ? 'Connecting…' : t.status === 'ended' ? `Ended (code ${t.exitCode})` : 'Double-click to rename'}
                onClick={() => activateTerminal(t.id)}
                onDblClick={() => setRenaming(t.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) void closeTerminal(t.id);
                }}
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              >
                <Show
                  when={renaming() === t.id}
                  fallback={<span class="wt-tab-name">{t.title}</span>}
                >
                  <input
                    class="wt-rename"
                    value={t.title}
                    ref={(el) => requestAnimationFrame(() => (el.focus(), el.select()))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        renameTerminal(t.id, e.currentTarget.value);
                        setRenaming(null);
                      } else if (e.key === 'Escape') setRenaming(null);
                      e.stopPropagation();
                    }}
                    onBlur={(e) => {
                      renameTerminal(t.id, e.currentTarget.value);
                      setRenaming(null);
                    }}
                  />
                </Show>
                <button
                  class="wt-tab-x"
                  title="Close (ends the shell)"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTerminal(t.id);
                  }}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            )}
          </For>
        </div>
        <button class="icon-btn wt-btn" title="New terminal (Ctrl+Shift+`)" onClick={() => newTerminal()}>
          <Icon name="add" size={18} />
        </button>
        <Show when={!termFloat()}>
          <button class="icon-btn wt-btn" title={termMax() ? 'Restore the size' : 'Maximize'} onClick={() => setTermMax((x) => !x)}>
            <Icon name={termMax() ? 'close_fullscreen' : 'open_in_full'} size={15} />
          </button>
        </Show>
        <button
          class="icon-btn wt-btn"
          title={termFloat() ? 'Put it back in the layout' : 'Float over the page'}
          onClick={() => {
            setTermMax(false);
            setTermFloat((f) => !f);
          }}
        >
          <Icon name="picture_in_picture" size={16} />
        </button>
        <button class="icon-btn wt-btn" ref={moreBtn} title="More" onClick={() => setMoreOpen((o) => !o)}>
          <Icon name="more_vert" size={17} />
        </button>
        <button class="icon-btn wt-btn" title="Hide the terminal (Ctrl+`; the shells keep running)" onClick={() => toggleTerminal(false)}>
          <Icon name="close" size={17} />
        </button>
        <DropdownMenu anchor={() => moreBtn} open={moreOpen()} onClose={() => setMoreOpen(false)} items={more()} align="end" minWidth={220} />
      </div>
      <div class="wt-body" ref={body}>
        <For each={terms.tabs}>
          {(t) => (
            <div
              class="wt-term"
              classList={{ on: terms.active === t.id }}
              ref={(el) => queueMicrotask(() => attach(t.id, el))}
              onContextMenu={(e) => {
                e.preventDefault();
                ctxAnchor?.remove();
                ctxAnchor = pointAnchor(e);
                setCtx({ id: t.id, el: ctxAnchor });
              }}
            />
          )}
        </For>
        <Show when={!terms.tabs.length}>
          <div class="wv-note">No terminal</div>
        </Show>
      </div>
      <Show when={termFloat()}>
        <div class="wt-grip" onPointerDown={startFloatResize} title="Drag to resize" />
      </Show>
      <DropdownMenu anchor={() => ctx()?.el} open={!!ctx()} onClose={closeCtx} items={ctxItems()} minWidth={180} />
    </section>
  );
}
