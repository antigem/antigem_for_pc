// Settings search (the app's ui/settings/search): a box at the top of the Settings root. The host's pages come from its
// index (src/core/settingsIndex.ts, walked when the box gets focus); the pages this view draws itself are listed here.
// A result opens its page, scrolls to the setting and flashes it once: host settings carry data-setting-id, the view's own
// pages are matched by the row's title text.
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { SettingsIndexEntry } from '@shared/protocol';
import { searchIndex } from '@shared/settingsSearch';
import { LOCAL_APPEARANCE, LOCAL_PETS, LOCAL_TEAMS, LOCAL_THEMES, pushPage, requestSettingsIndex, settingsIndex } from '../state/settings';
import { Icon } from '../ui/primitives';
import { LOCAL_JARVIS_LOOK } from './JarvisAvatarUi';
import { T as PET_TEXTS } from '../pets/texts';
import { T as TEAM_TEXTS } from '../teams/texts';

/** What the user typed (the root hides its rows while there is a query). */
export const [searchQuery, setSearchQuery] = createSignal('');

/** The pages this view draws itself, and their settings (item = the row's title on that page). */
function localEntries(): SettingsIndexEntry[] {
  const page = (id: string, title: string, description: string, items: [string, string?][] = []): SettingsIndexEntry[] => [
    { page: id, pageTitle: title, trail: [], item: null, label: title, description },
    ...items.map(([label, d]) => ({ page: id, pageTitle: title, trail: [title], item: label, label, description: d ?? null })),
  ];
  const ts = TEAM_TEXTS.settings;
  return [
    ...page(LOCAL_THEMES, 'Themes', 'Light and dark mode, the theme gallery, wallpapers', [['Chat wallpaper', 'A picture behind the chat']]),
    ...page(LOCAL_APPEARANCE, 'Appearance', 'Text size, agent steps and message stats', [
      ['App Text Size', 'Settings, lists, menus and dialogs. Font size zoom.'],
      ['Chat Text Scaling', 'Scales messages, markdown, and code blocks. Font size.'],
      ['Group Agent Steps', 'Fold thinking and tool calls into one pill'],
      ['Show Message Stats', 'Tokens and time under replies'],
      ['Show cost', 'The cost of each reply'],
    ]),
    ...page(LOCAL_PETS, PET_TEXTS.pets.settings.title, PET_TEXTS.pets.settings.subtitle),
    ...page(LOCAL_TEAMS, TEAM_TEXTS.screen.teams, 'Members, teams, fresh chats', [
      [ts.showTeamChatsInTheChat],
      [ts.freshChats],
      [ts.dailyBudget],
      [ts.fewerQuestionsForAWhile],
      [ts.growth],
    ]),
    { page: 'stem', pageTitle: 'STEM & diagrams', trail: [], item: null, label: 'STEM & diagrams', description: 'Chemistry, graphs, geometry, simulations and circuits in chats' },
    // Jarvis → Screen & look (JarvisAvatarUi.tsx; the host's Jarvis page links it, the index skips local pages)
    ...page(LOCAL_JARVIS_LOOK, 'Screen & look', 'Jarvis avatar picture', [
      ['Custom avatar', 'Your own picture instead of the robot. Picture image photo face orb'],
      ['Picture size in the orb', 'Avatar scale'],
      ['Import a folder', 'Avatar pictures images'],
    ]).map((e) => ({ ...e, trail: ['Jarvis', ...e.trail] })),
  ];
}

/** Opens a result: its page, then (once drawn) scrolls to the setting and flashes it. */
export function openResult(e: SettingsIndexEntry) {
  setSearchQuery('');
  // the pages above it as the subtitle (the trail ends with the page itself for a setting)
  const above = e.item && e.trail[e.trail.length - 1] === e.pageTitle ? e.trail.slice(0, -1) : e.trail;
  pushPage({ id: e.page, title: e.pageTitle, subtitle: above.length ? above.join(' › ') : undefined });
  if (e.item) flashWhenShown(e.item);
}

/** Waits (≤ 5 s) for the setting on the page on top, then scrolls it to the middle and flashes it. */
function flashWhenShown(item: string) {
  const end = Date.now() + 5_000;
  const find = (): HTMLElement | null => {
    const pages = document.querySelectorAll('.settings-page');
    const top = pages[pages.length - 1];
    if (!top) return null;
    const byId = top.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(item)}"]`);
    if (byId) return byId;
    // the view's own pages: the row whose title is the setting's name
    const want = item.trim().toLowerCase();
    for (const el of top.querySelectorAll<HTMLElement>('.item-title, .settings-label, .tm-switch-title, .tm-set-title, .tm-row-title'))
      if ((el.textContent ?? '').trim().toLowerCase().startsWith(want))
        return el.closest<HTMLElement>('.settings-card, .tm-set-row, .setting-item, .scale-head, .tm-card') ?? el;
    // an action without a row of its own ("Import a folder"): its button
    for (const el of top.querySelectorAll<HTMLElement>('button')) if ((el.textContent ?? '').trim().toLowerCase().startsWith(want)) return el;
    return null;
  };
  const tick = () => {
    const el = find();
    if (!el) {
      if (Date.now() < end) setTimeout(tick, 120);
      return;
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('search-flash');
    void el.offsetWidth;
    el.classList.add('search-flash');
    setTimeout(() => el.classList.remove('search-flash'), 1_800);
  };
  // after the page has slid in
  setTimeout(tick, 280);
}

export function SettingsSearchBox() {
  let input: HTMLInputElement | undefined;
  const all = createMemo(() => [...localEntries(), ...(settingsIndex() ?? [])]);
  const results = createMemo(() => searchIndex(all(), searchQuery()));
  const loading = () => settingsIndex() === null;
  return (
    <div class="settings-search">
      <label class="settings-search-box">
        <Icon name="search" size={18} />
        <input
          ref={input}
          type="search"
          placeholder="Search settings"
          aria-label="Search settings"
          value={searchQuery()}
          onFocus={requestSettingsIndex}
          onInput={(e) => (requestSettingsIndex(), setSearchQuery(e.currentTarget.value))}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && searchQuery()) {
              e.stopPropagation();
              setSearchQuery('');
            } else if (e.key === 'Enter' && results()[0]) openResult(results()[0]);
          }}
        />
        <Show when={searchQuery()}>
          <button class="settings-search-clear" title="Clear" onClick={() => (setSearchQuery(''), input?.focus())}>
            <Icon name="close" size={16} />
          </button>
        </Show>
      </label>
      <Show when={searchQuery().trim()}>
        <div class="row-group settings-search-results">
          <For each={results()} fallback={<div class="settings-search-empty">{loading() ? 'Looking through the pages…' : 'Nothing found.'}</div>}>
            {(e) => (
              <button class="settings-row settings-search-row" onClick={() => openResult(e)}>
                <span class="row-text">
                  <span class="row-title">{e.label}</span>
                  <span class="settings-search-where">{[...e.trail, ...(e.section && e.section !== e.label ? [e.section] : [])].join(' › ') || 'Settings'}</span>
                </span>
                <Icon name="chevron_right" size={20} class="row-chev" />
              </button>
            )}
          </For>
          <Show when={loading() && results().length}>
            <div class="settings-search-empty">Still looking through the agents' pages…</div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
