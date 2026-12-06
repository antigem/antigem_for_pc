// The wallpaper parts of Settings → Themes and the one-time intro: ui/settings/ChatWallpaperCard.kt (Theme's / None /
// My picture, the picture's fade with its readability minimum, Soften), ui/settings/WallpaperThemesIntro.kt, and the
// small drawn previews (ThemeExtras themeArtPreview / themeCardWallpaper).
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { securityReviewDue } from './SecurityReview';
import { resolveTheme, themeWallpaper, type AppTheme } from '../themes';
import { allThemes, currentTheme, darkThemeId, lightThemeId, themeMode, themeModeSetting, uiPrefs } from '../theme';
import { setUiPref } from '../state/settings';
import { showToast } from '../state/store';
import { Dialog, Icon } from '../ui/primitives';
import { drawArt } from '../wallpaper/art';
import { chatWallpaper, minFade, userPicture, type ChatWallpaperPrefs } from '../wallpaper/page';
import { pickTheme } from './Themes';
import '../styles/wallpaper.css';

const css = (c: number) => `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;

/**
 * A theme's drawn wallpaper scaled to cover this element (themeArtPreview): drawn at a window's size on the theme's
 * background, then shrunk, so it shows the same scene as behind the chat. Nothing for a theme without art.
 */
export function ArtThumb(props: { theme: AppTheme; class?: string }) {
  let el!: HTMLCanvasElement;
  const draw = () => {
    const own = themeWallpaper(props.theme);
    if (!el || !own || !('art' in own)) return;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    // the scene at a phone-sized window (360 × 760 dp), scaled to cover the thumbnail from the top
    const sceneW = 360;
    const sceneH = 760;
    const scale = Math.max(w / sceneW, h / sceneH);
    el.width = Math.round(w * dpr);
    el.height = Math.round(h * dpr);
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const bg = resolveTheme(props.theme, allThemes()).background;
    ctx.fillStyle = css(bg);
    ctx.fillRect(0, 0, el.width, el.height);
    ctx.save();
    ctx.scale(dpr * scale, dpr * scale);
    ctx.translate((w / scale - sceneW) / 2, 0);
    drawArt(ctx, own.art, sceneW, sceneH, 1);
    ctx.restore();
  };
  onMount(() => requestAnimationFrame(draw));
  createEffect(on(() => props.theme, () => requestAnimationFrame(draw), { defer: true }));
  return <canvas ref={el} class={props.class ?? 'art-thumb'} aria-hidden="true" />;
}

/** Downscales a chosen picture to at most 1280 px and keeps it as a JPEG data URL (ChatWallpaper: "small files"). */
function readPicture(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const max = 1280;
        const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * s));
        c.height = Math.max(1, Math.round(img.naturalHeight * s));
        const ctx = c.getContext('2d')!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.86));
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('not a picture'));
    };
    img.src = url;
  });
}

const setPrefs = (patch: Partial<ChatWallpaperPrefs>) => setUiPref('chatWallpaper', { ...chatWallpaper(), ...patch });

/** Settings → Themes → Chat wallpaper. */
export function ChatWallpaperCard() {
  let input!: HTMLInputElement;
  const prefs = createMemo(chatWallpaper);
  const choose = () => input.click();
  const onFile = async () => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      const data = await readPicture(f);
      setUiPref('chatWallpaperImage', data);
      setPrefs({ mode: 'picture' });
    } catch {
      showToast("Couldn't open that picture", 'error');
    }
  };
  // the least fade the theme's text needs on the picture (its average color)
  const [least, setLeast] = createSignal(0);
  createEffect(
    on([userPicture, currentTheme, () => prefs().soften], ([src, theme, soften]) => {
      if (!src) return setLeast(0);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 16;
        c.height = 16;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0, 16, 16);
        const px = ctx.getImageData(0, 0, 16, 16).data;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let i = 0; i < px.length; i += 4) {
          r += px[i];
          g += px[i + 1];
          b += px[i + 2];
        }
        const avg = (0xff000000 | (Math.round(r / 256) << 16) | (Math.round(g / 256) << 8) | Math.round(b / 256)) >>> 0;
        const m = resolveTheme(theme, allThemes());
        setLeast(minFade(avg, m.background, m.on_background, soften));
      };
      img.src = src;
    }),
  );
  const shown = () => Math.max(prefs().fade, least());
  const themeHasNone = () => prefs().mode === 'theme' && !themeWallpaper(currentTheme());
  return (
    <div class="cw-card">
      <div class="cw-title">Chat wallpaper</div>
      <div class="cw-hint">Behind the chat and the sidebar. Text stays readable on any picture</div>
      <div class="cw-choices" role="radiogroup" aria-label="Chat wallpaper">
        <button class="cw-choice" classList={{ on: prefs().mode === 'theme' }} role="radio" aria-checked={prefs().mode === 'theme'} onClick={() => setPrefs({ mode: 'theme' })}>
          Theme's
        </button>
        <button class="cw-choice" classList={{ on: prefs().mode === 'none' }} role="radio" aria-checked={prefs().mode === 'none'} onClick={() => setPrefs({ mode: 'none' })}>
          None
        </button>
        <button
          class="cw-choice"
          classList={{ on: prefs().mode === 'picture' }}
          role="radio"
          aria-checked={prefs().mode === 'picture'}
          // no picture yet: pick one first (the mode switches once it is kept)
          onClick={() => (userPicture() ? setPrefs({ mode: 'picture' }) : choose())}
        >
          My picture
        </button>
      </div>
      <input ref={input} type="file" accept="image/*" hidden onChange={onFile} />
      <Show when={themeHasNone()}>
        <div class="cw-hint cw-gap">This theme has no wallpaper of its own: the themes with one have a picture badge on their card</div>
      </Show>
      <Show when={prefs().mode === 'picture' && userPicture()}>
        <div class="cw-picture">
          {/* the look as the chat shows it: the picture under its fade, with lines of "text" on it */}
          <button class="cw-preview" title="Change picture" onClick={choose} style={{ 'background-image': `url("${userPicture()}")` }}>
            <span class="cw-preview-fade" style={{ opacity: shown() }} />
            <span class="cw-preview-lines">
              <span />
              <span />
              <span class="short" />
            </span>
          </button>
          <button class="outlined-btn" onClick={choose}>
            Change picture
          </button>
        </div>
        <div class="cw-fade">Fade {Math.round(shown() * 100)}%</div>
        <input
          class="cw-slider"
          type="range"
          min="0"
          max="0.95"
          step="0.01"
          value={prefs().fade}
          aria-label="Fade"
          onInput={(e) => setPrefs({ fade: Number(e.currentTarget.value) })}
        />
        <Show when={least() > prefs().fade}>
          <div class="cw-hint">At least {Math.round(least() * 100)}% on this picture, so the text stays readable</div>
        </Show>
        <label class="cw-switch-row">
          <span class="cw-switch-text">
            <span class="cw-switch-title">Soften the picture</span>
            <span class="cw-hint">A light blur, so a busy picture doesn't compete with the text</span>
          </span>
          <input type="checkbox" class="cw-switch" checked={prefs().soften} onChange={(e) => setPrefs({ soften: e.currentTarget.checked })} />
        </label>
      </Show>
    </div>
  );
}

/**
 * Once per install (WallpaperThemesIntro.kt): themes can have a wallpaper now, with previews of the ones for the side on
 * screen. A tap uses it at once; Keep it keeps it, Not now puts back the theme from before. Opens a calm moment after
 * start and is marked shown when it opens, so it never comes back.
 */
export function WallpaperThemesIntro() {
  const [open, setOpen] = createSignal(false);
  const [picked, setPicked] = createSignal<AppTheme | null>(null);
  let before: { light: string; dark: string; mode: string; wallpaper: unknown } | null = null;
  let timer: number | undefined;
  createEffect(
    on(uiPrefs, (p) => {
      // (after the security review: one thing at a time)
      if (!p || p.wallpaperIntroShown === true || open() || timer || securityReviewDue()) return;
      timer = window.setTimeout(() => {
        if (uiPrefs()?.wallpaperIntroShown === true) return;
        setUiPref('wallpaperIntroShown', true);
        before = { light: lightThemeId(), dark: darkThemeId(), mode: themeModeSetting(), wallpaper: uiPrefs()?.chatWallpaper };
        setOpen(true);
      }, 2500);
    }),
  );
  onCleanup(() => clearTimeout(timer));
  const themes = createMemo(() => allThemes().filter((t) => t.builtIn && t.dark === (themeMode() === 'dark') && !!themeWallpaper(t)));
  const close = (keep: boolean) => {
    if (!keep && before) {
      setUiPref('lightTheme', before.light);
      setUiPref('darkTheme', before.dark);
      setUiPref('theme', before.mode);
      setUiPref('chatWallpaper', before.wallpaper);
    }
    setOpen(false);
  };
  return (
    <Dialog open={open()} onClose={() => close(picked() != null)} title="New: themes with a wallpaper ✨" width={520}>
      <div class="wi-body">Some themes now have a picture behind the chat and the sidebar. Click one to try it: AntiGem changes right away.</div>
      <div class="wi-list">
        <For each={themes()}>
          {(t) => (
            <button
              class="wi-theme"
              classList={{ on: picked()?.id === t.id }}
              title={t.about}
              onClick={() => {
                setPicked(t);
                pickTheme(t);
                // the theme's own wallpaper shows (not the user's picture or none)
                if (chatWallpaper().mode !== 'theme') setPrefs({ mode: 'theme' });
              }}
            >
              <ArtThumb theme={t} class="wi-thumb" />
              <span class="wi-name">{t.name}</span>
            </button>
          )}
        </For>
      </div>
      <div class="wi-note">
        On a wallpaper some text can be a little harder to read. If it is, pick a plain theme, or turn the wallpaper off in
        Settings → Themes → Chat wallpaper. Every theme is in Settings → Themes.
      </div>
      <div class="wi-actions">
        <button class="text-btn" onClick={() => close(false)}>
          Not now
        </button>
        <button class="filled-btn" onClick={() => close(true)}>
          Keep it
        </button>
      </div>
    </Dialog>
  );
}

/** The badge a theme card shows in its preview's corner: the default's star, a wallpaper's landscape, a custom theme's brush. */
export function themeBadge(t: AppTheme, isDefault: boolean): { icon: 'star' | 'landscape' | 'brush'; title: string } | null {
  if (isDefault) return { icon: 'star', title: 'Default theme' };
  if (themeWallpaper(t)) return { icon: 'landscape', title: 'With a wallpaper' };
  if (!t.builtIn) return { icon: 'brush', title: 'Custom theme' };
  return null;
}

