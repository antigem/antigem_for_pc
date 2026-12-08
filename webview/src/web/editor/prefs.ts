// The editor's own settings (browser version), kept in this browser, changed from the editor's ⋯ menu: word wrap,
// minimap, sticky scroll (the class / function a scrolled line is in, pinned at the top), the diff layout and preview
// tabs (a single click opens a tab the next single click replaces).
import { createEffect, createRoot, createSignal } from 'solid-js';

// (2: the minimap is off unless turned on; the first key saved it as on for everyone. Wrap and the diff mode carry over.)
const PREFS = 'antigem-web-editor-prefs2';
const OLD_PREFS = 'antigem-web-editor-prefs';

interface Saved {
  wrap?: boolean;
  inline?: boolean;
  minimap?: boolean;
  sticky?: boolean;
  preview?: boolean;
}

const saved: Saved = (() => {
  try {
    const now = localStorage.getItem(PREFS);
    if (now) return JSON.parse(now) as Saved;
    const old = JSON.parse(localStorage.getItem(OLD_PREFS) ?? '{}') as Saved;
    localStorage.removeItem(OLD_PREFS);
    return { wrap: old.wrap, inline: old.inline };
  } catch {
    return {};
  }
})();

export const [wrap, setWrap] = createSignal(!!saved.wrap);
export const [inlineDiff, setInlineDiff] = createSignal(!!saved.inline);
/** Off unless turned on. */
export const [minimap, setMinimap] = createSignal(saved.minimap === true);
/** Off unless turned on. */
export const [stickyScroll, setStickyScroll] = createSignal(saved.sticky === true);
/** On unless turned off (as VS Code). */
export const [previewTabs, setPreviewTabs] = createSignal(saved.preview !== false);

createRoot(() =>
  createEffect(() => {
    const s: Saved = { wrap: wrap(), inline: inlineDiff(), minimap: minimap(), sticky: stickyScroll(), preview: previewTabs() };
    try {
      localStorage.setItem(PREFS, JSON.stringify(s));
    } catch {
      /* private mode */
    }
  }),
);
