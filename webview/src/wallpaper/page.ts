// The wallpaper behind the chat, the sidebar and Notes (theme/ThemeExtras.kt themeWallpaper / pageWallpaper and
// PageWallpaperCache, theme/ChatWallpaper.kt): the user's own picture (Settings → Themes → Chat wallpaper), else the
// theme's own picture (a custom theme's), else its drawn art (art.ts); none in mode "none".
//
// One picture for every page: rendered once at the window's size (device pixels) and published as CSS variables
// (--wallpaper, --wallpaper-w, --wallpaper-h) with `html.has-wallpaper`; each page paints it fixed to the viewport, so
// they all show the same picture in the same place. Drawn again only when the theme, the picture, the fade or the
// window's width changes (or the window gets taller), like the app's.
import { createEffect, createRoot, createSignal, on } from 'solid-js';
import { contrast, resolveTheme, themeWallpaper, type AppTheme } from '../themes';
import { allThemes, currentTheme, uiPrefs } from '../theme';
import { readImage } from '../state/store';
import { drawArt } from './art';
import '../styles/wallpaper.css';

export type WallpaperMode = 'theme' | 'none' | 'picture';

/** Settings → Themes → Chat wallpaper (ChatWallpaper: mode, fade, soften). */
export interface ChatWallpaperPrefs {
  mode: WallpaperMode;
  /** How much the theme's background covers the user's picture, 0..0.95 (raised to what readability needs). */
  fade: number;
  /** The picture drawn from a small copy: soft, so text stays easy to read. */
  soften: boolean;
}

export function chatWallpaper(): ChatWallpaperPrefs {
  const p = (uiPrefs()?.chatWallpaper ?? {}) as Partial<ChatWallpaperPrefs>;
  const mode: WallpaperMode = p.mode === 'none' || p.mode === 'picture' ? p.mode : 'theme';
  const fade = typeof p.fade === 'number' && Number.isFinite(p.fade) ? Math.max(0, Math.min(0.95, p.fade)) : 0.55;
  return { mode, fade, soften: p.soften !== false };
}

/** The user's own picture (a JPEG data URL, at most 1280 px), when they chose one. */
export const userPicture = () => (typeof uiPrefs()?.chatWallpaperImage === 'string' ? (uiPrefs()!.chatWallpaperImage as string) : null);

/** A theme's own picture (a custom theme made with a picture: its file on disk, read through the host). */
const themePicturePath = (t: AppTheme) => (t.wallpaper === 'image' ? (t.wallpaperImage ?? null) : null);

// ------------------------------------------------------------------------------------------------ pictures

/** A loaded picture: the image, its tiny copy (the soft look) and its average color (for the fade's minimum). */
interface Picture {
  image: HTMLImageElement | HTMLCanvasElement;
  soft: HTMLCanvasElement;
  average: number;
}

/** The tiny copy is this many times smaller than the picture (ChatWallpaper.SOFT_DIVISOR). */
const SOFT_DIVISOR = 12;
/** Contrast the theme's text keeps against the picture's average under the fade (ChatWallpaper.TARGET_CONTRAST). */
const TARGET_CONTRAST = 7;

const pictures = new Map<string, Promise<Picture | null>>();

function loadPicture(src: string): Promise<Picture | null> {
  let p = pictures.get(src);
  if (!p) {
    p = new Promise<Picture | null>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w = Math.max(8, Math.floor(img.naturalWidth / SOFT_DIVISOR));
          const h = Math.max(8, Math.floor(img.naturalHeight / SOFT_DIVISOR));
          const soft = document.createElement('canvas');
          soft.width = w;
          soft.height = h;
          const ctx = soft.getContext('2d')!;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, w, h);
          const px = ctx.getImageData(0, 0, w, h).data;
          let r = 0;
          let g = 0;
          let b = 0;
          for (let i = 0; i < px.length; i += 4) {
            r += px[i];
            g += px[i + 1];
            b += px[i + 2];
          }
          const n = Math.max(1, px.length / 4);
          const average = (0xff000000 | (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n)) >>> 0;
          resolve({ image: img, soft, average });
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
    pictures.set(src, p);
    if (pictures.size > 6) pictures.delete(pictures.keys().next().value!);
  }
  return p;
}

/** a over b (ARGB numbers): the color the fade layer makes over the picture's average. */
function over(top: number, alpha: number, under: number): number {
  const mix = (s: number) => Math.round(((top >>> s) & 0xff) * alpha + ((under >>> s) & 0xff) * (1 - alpha));
  return (0xff000000 | (mix(16) << 16) | (mix(8) << 8) | mix(0)) >>> 0;
}

/** The least fade that keeps the theme's text readable over the picture (ChatWallpaper.minFade). */
export function minFade(average: number, bg: number, text: number, soften: boolean, wanted = TARGET_CONTRAST): number {
  const target = soften ? wanted : wanted + 1.5;
  for (let a = 0; a < 0.95; a = Math.fround(a + Math.fround(0.05))) {
    if (contrast(text, over(bg, a, average)) >= target) return a;
  }
  return 0.95;
}

// ------------------------------------------------------------------------------------------------ rendering

const css = (c: number) => `rgba(${(c >>> 16) & 0xff}, ${(c >>> 8) & 0xff}, ${c & 0xff}, ${((c >>> 24) & 0xff) / 255})`;

/** The picture covering [w]×[h] from its center, under [fade] of [base] (ThemeExtras pictureWallpaper). */
function drawPicture(ctx: CanvasRenderingContext2D, pic: Picture, soften: boolean, base: number, fade: number, w: number, h: number) {
  const src = soften ? pic.soft : pic.image;
  const iw = src instanceof HTMLImageElement ? src.naturalWidth : src.width;
  const ih = src instanceof HTMLImageElement ? src.naturalHeight : src.height;
  const scale = Math.max(w / iw, h / ih);
  const sw = Math.min(iw, w / scale);
  const sh = Math.min(ih, h / scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, Math.floor((iw - sw) / 2), Math.floor((ih - sh) / 2), Math.max(1, Math.floor(sw)), Math.max(1, Math.floor(sh)), 0, 0, w, h);
  ctx.fillStyle = css((base & 0xffffff) | (Math.round(fade * 255) << 24));
  ctx.fillRect(0, 0, w, h);
}

/** Whether something is drawn behind the chat now (hasThemeWallpaper): its parts then let it show through. */
export const [hasWallpaper, setHasWallpaper] = createSignal(false);

let lastKey = '';
let lastUrl: string | null = null;
let size = { w: 0, h: 0 };

function publish(url: string | null, w: number, h: number, dpr: number) {
  const root = document.documentElement;
  if (lastUrl && lastUrl !== url) URL.revokeObjectURL(lastUrl);
  lastUrl = url;
  if (!url) {
    root.classList.remove('has-wallpaper');
    root.style.removeProperty('--wallpaper');
    setHasWallpaper(false);
    return;
  }
  root.style.setProperty('--wallpaper', `url("${url}")`);
  root.style.setProperty('--wallpaper-w', `${w / dpr}px`);
  root.style.setProperty('--wallpaper-h', `${h / dpr}px`);
  root.classList.add('has-wallpaper');
  setHasWallpaper(true);
}

/** What to draw now, drawn when it changed. */
async function render() {
  const theme = currentTheme();
  const prefs = chatWallpaper();
  const own = themeWallpaper(theme);
  const user = prefs.mode === 'picture' ? userPicture() : null;
  if (prefs.mode === 'none' || (!user && !own)) {
    lastKey = '';
    publish(null, 0, 0, 1);
    return;
  }
  const m = resolveTheme(theme, allThemes());
  const base = m.background;
  const text = m.on_background;
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const w = Math.max(1, Math.round(size.w * dpr));
  const h = Math.max(1, Math.round(size.h * dpr));
  // the user's picture, else the theme's own picture (read through the host), else its art
  const ownPath = !user ? themePicturePath(theme) : null;
  const src = user ?? (ownPath ? await readImage(ownPath) : null);
  const art = !src && own && 'art' in own ? own.art : null;
  const key = JSON.stringify([theme.id, theme.wallpaper ?? null, theme.wallpaperFade ?? null, prefs, src ? src.length + src.slice(-64) : null, art, base, text, w, h]);
  if (key === lastKey) return;
  lastKey = key;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = css(base);
  ctx.fillRect(0, 0, w, h);
  if (src) {
    const pic = await loadPicture(src);
    if (key !== lastKey) return;
    if (!pic) {
      // a picture that can't be read: the theme's own art, or nothing
      if (own && 'art' in own) drawArt(ctx, own.art, w, h, dpr);
      else return publish(null, 0, 0, 1);
    } else {
      const chosen = user ? prefs.fade : (theme.wallpaperFade ?? 0.5);
      const fade = Math.min(0.95, Math.max(chosen, minFade(pic.average, base, text, prefs.soften)));
      drawPicture(ctx, pic, prefs.soften, base, fade, w, h);
    }
  } else if (art) {
    drawArt(ctx, art, w, h, dpr);
  }
  canvas.toBlob(
    (blob) => {
      if (!blob || key !== lastKey) return;
      publish(URL.createObjectURL(blob), w, h, dpr);
    },
    'image/png',
  );
}

/** Starts following the theme, the prefs and the window's size (main.tsx). */
export function initWallpaper() {
  const measure = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // only a new width or a taller window draws it again (a shorter one keeps the full picture, its bottom hidden)
    if (w !== size.w || h > size.h) {
      size = { w, h };
      setSizeTick((n) => n + 1);
    }
  };
  const [sizeTick, setSizeTick] = createSignal(0);
  let timer: number | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = window.setTimeout(measure, 150);
  });
  measure();
  createRoot(() => {
    createEffect(
      on([currentTheme, allThemes, () => uiPrefs()?.chatWallpaper, () => uiPrefs()?.chatWallpaperImage, sizeTick], () => {
        void render();
      }),
    );
  });
}
