// The app's themes (theme/AppTheme.kt: ThemeTokens + BuiltInThemes, theme/ThemeManager.kt: resolve), ported as data:
// every built-in theme, the rules that work out dependent colors from a few seeds (Compose's lerp is in Oklab, so is
// this one), Material 3's baseline schemes for the slots a theme leaves unset, and custom themes (theme_mcp's JSON).
// The app's theme list itself is generated: scripts/gen-app-themes.mjs reads AppTheme.kt into themes.app.ts.
import { APP_RECOMMENDED_COUNT, APP_THEMES, type AppThemeSeed } from './themes.app';
import { hasArt } from './wallpaper/art';

export interface AppTheme {
  id: string;
  name: string;
  dark: boolean;
  about: string;
  builtIn: boolean;
  /** Custom themes: the theme they build on. */
  base?: string | null;
  /** token → 0xAARRGGBB */
  colors: Record<string, number>;
  /**
   * A custom theme's wallpaper: "art:<id>" (the drawn wallpaper of the built-in theme <id>) or "image" (its own
   * picture). Unset: none (a built-in theme's art goes by its id).
   */
  wallpaper?: string | null;
  /** How much the theme's background covers its wallpaper, 0..0.95 (raised to what readability needs). */
  wallpaperFade?: number | null;
  /** A custom theme's own picture ("image"): its file, kept by the host (theme_mcp wallpaper_image). */
  wallpaperImage?: string | null;
}

/** A custom theme as theme_mcp / the host stores it: hex colors. */
export interface CustomThemeJson {
  id: string;
  name: string;
  dark: boolean;
  about?: string;
  base?: string | null;
  colors: Record<string, string>;
  wallpaper?: string | null;
  wallpaper_image?: string | null;
  wallpaper_fade?: number | null;
}

export const LIGHT_DEFAULT = 'antigem_light';
/** The dark theme a new install uses (Auto / Dark mode): VS Code's own default dark. */
export const DARK_DEFAULT = 'vs_dark_modern';
/** The dark theme custom themes build on and take missing colors from (unchanged, so they keep their look). */
export const DARK_BASE = 'midnight_aurora';

// ------------------------------------------------------------------------------------------------ color math

const ch = (c: number, shift: number) => ((c >>> shift) & 0xff) / 255;
const toArgb = (r: number, g: number, b: number, a = 1) =>
  ((Math.round(clamp(a) * 255) << 24) | (Math.round(clamp(r) * 255) << 16) | (Math.round(clamp(g) * 255) << 8) | Math.round(clamp(b) * 255)) >>> 0;
function clamp(x: number) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

function toOklab(c: number): [number, number, number, number] {
  const r = toLinear(ch(c, 16));
  const g = toLinear(ch(c, 8));
  const b = toLinear(ch(c, 0));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ch(c, 24),
  ];
}

function fromOklab(L: number, A: number, B: number, alpha: number): number {
  const l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3);
  const m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3);
  const s = Math.pow(L - 0.0894841775 * A - 1.291485548 * B, 3);
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return toArgb(toGamma(clamp(r)), toGamma(clamp(g)), toGamma(clamp(b)), alpha);
}

/** androidx.compose.ui.graphics.lerp: interpolation in Oklab. */
export function lerp(a: number, b: number, t: number): number {
  const x = toOklab(a);
  const y = toOklab(b);
  return fromOklab(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t, x[3] + (y[3] - x[3]) * t);
}

export function luminance(c: number): number {
  return 0.2126 * toLinear(ch(c, 16)) + 0.7152 * toLinear(ch(c, 8)) + 0.0722 * toLinear(ch(c, 0));
}

export function contrast(a: number, b: number): number {
  const la = luminance(a) + 0.05;
  const lb = luminance(b) + 0.05;
  return la > lb ? la / lb : lb / la;
}

export function hex(c: number): string {
  const a = (c >>> 24) & 0xff;
  const rgb = (c & 0xffffff).toString(16).padStart(6, '0');
  return a === 0xff ? `#${rgb}` : `#${rgb}${a.toString(16).padStart(2, '0')}`;
}

/** "#RRGGBB", "#AARRGGBB", "RRGGBB" or "0xAARRGGBB" (ThemeTokens.parse). */
export function parseHex(text: string): number | null {
  const t = text.trim().replace(/^#/, '').replace(/^0x/i, '');
  if (!/^([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(t)) return null;
  const v = parseInt(t, 16) >>> 0;
  return t.length === 6 ? (0xff000000 | v) >>> 0 : v;
}

// ------------------------------------------------------------------------------------------------ tokens + rules

const WHITE = 0xffffffff;
const BLACK = 0xff111111; // ThemeTokens' "near black"
const PURE_BLACK = 0xff000000;

export const MATERIAL_KEYS = new Set([
  'primary', 'on_primary', 'primary_container', 'on_primary_container', 'secondary', 'on_secondary', 'secondary_container',
  'on_secondary_container', 'tertiary', 'on_tertiary', 'tertiary_container', 'on_tertiary_container', 'background',
  'on_background', 'surface', 'on_surface', 'surface_variant', 'on_surface_variant', 'surface_container_lowest',
  'surface_container_low', 'surface_container', 'surface_container_high', 'surface_container_highest', 'outline',
  'outline_variant', 'error', 'on_error', 'error_container', 'on_error_container', 'inverse_surface', 'inverse_on_surface',
  'inverse_primary',
]);

/** Text color for a fill: whichever of near-black and white reads better on it. */
const on = (c: number) => (contrast(c, BLACK) >= contrast(c, WHITE) ? BLACK : WHITE);

type Rule = [key: string, sources: string[], compute: (m: Record<string, number>, d: boolean) => number];

const RULES: Rule[] = [
  ['on_primary', ['primary'], (m) => on(m.primary)],
  ['primary_container', ['primary', 'surface'], (m, d) => lerp(m.surface, m.primary, d ? 0.3 : 0.18)],
  ['on_primary_container', ['primary'], (m, d) => lerp(m.primary, d ? WHITE : BLACK, d ? 0.35 : 0.45)],
  ['inverse_primary', ['primary'], (m) => m.primary],
  ['on_secondary', ['secondary'], (m) => on(m.secondary)],
  ['secondary_container', ['secondary', 'surface'], (m, d) => lerp(m.surface, m.secondary, d ? 0.3 : 0.18)],
  ['on_secondary_container', ['secondary'], (m, d) => lerp(m.secondary, d ? WHITE : BLACK, d ? 0.35 : 0.45)],
  ['on_tertiary', ['tertiary'], (m) => on(m.tertiary)],
  ['tertiary_container', ['tertiary', 'surface'], (m, d) => lerp(m.surface, m.tertiary, d ? 0.3 : 0.18)],
  ['on_tertiary_container', ['tertiary'], (m, d) => lerp(m.tertiary, d ? WHITE : BLACK, d ? 0.35 : 0.45)],
  ['on_surface', ['on_background'], (m) => m.on_background],
  ['text_secondary', ['on_surface_variant'], (m) => m.on_surface_variant],
  ['outline', ['on_surface_variant', 'background'], (m) => lerp(m.on_surface_variant, m.background, 0.25)],
  ['outline_variant', ['on_background', 'background'], (m, d) => lerp(m.background, m.on_background, d ? 0.18 : 0.14)],
  ['surface_container_lowest', ['background'], (m, d) => lerp(m.background, d ? PURE_BLACK : WHITE, d ? 0.3 : 0.6)],
  ['surface_container_low', ['background', 'card'], (m) => lerp(m.background, m.card, 0.5)],
  ['surface_container', ['card'], (m) => m.card],
  ['surface_container_high', ['card', 'on_background'], (m, d) => lerp(m.card, m.on_background, d ? 0.06 : 0.04)],
  ['surface_container_highest', ['card', 'on_background'], (m, d) => lerp(m.card, m.on_background, d ? 0.1 : 0.07)],
  ['inverse_surface', ['on_background'], (m) => m.on_background],
  ['inverse_on_surface', ['background'], (m) => m.background],
  ['error', ['danger'], (m) => m.danger],
  ['on_error', ['danger'], (m) => on(m.danger)],
  ['error_container', ['danger', 'surface'], (m, d) => lerp(m.surface, m.danger, d ? 0.28 : 0.15)],
  ['on_error_container', ['danger'], (m, d) => lerp(m.danger, d ? WHITE : BLACK, d ? 0.3 : 0.4)],
  ['user_bubble', ['surface_variant'], (m) => m.surface_variant],
  ['thinking_bg', ['surface_variant', 'background'], (m) => lerp(m.surface_variant, m.background, 0.45)],
  ['code_text', ['code_bg'], (m) => (luminance(m.code_bg) < 0.5 ? 0xffe6e6e6 : 0xff1f2328)],
  ['accent_alt', ['tertiary'], (m) => m.tertiary],
  ['syntax_control', ['syntax_keyword'], (m) => m.syntax_keyword],
  ['syntax_tag', ['syntax_function'], (m) => m.syntax_function],
  ['syntax_attribute', ['syntax_type'], (m) => m.syntax_type],
  ['border', ['card', 'on_background'], (m, d) => lerp(m.card, m.on_background, d ? 0.14 : 0.11)],
  ['fill', ['card', 'on_background'], (m, d) => lerp(m.card, m.on_background, d ? 0.07 : 0.05)],
  ['success_container', ['success', 'surface'], (m, d) => lerp(m.surface, m.success, d ? 0.18 : 0.12)],
  ['warning_container', ['warning', 'surface'], (m, d) => lerp(m.surface, m.warning, d ? 0.18 : 0.12)],
  ['danger_container', ['danger', 'surface'], (m, d) => lerp(m.surface, m.danger, d ? 0.18 : 0.12)],
  ['info_container', ['info', 'surface'], (m, d) => lerp(m.surface, m.info, d ? 0.18 : 0.12)],
  ['accent_indigo', ['info', 'accent_alt'], (m) => lerp(m.info, m.accent_alt, 0.5)],
  ['accent_teal', ['info', 'success'], (m) => lerp(m.info, m.success, 0.45)],
  ['accent_pink', ['danger', 'accent_alt'], (m) => lerp(m.danger, m.accent_alt, 0.4)],
  ['editor_bg', ['code_bg'], (m) => m.code_bg],
  ['editor_text', ['code_text'], (m) => m.code_text],
  ['editor_panel', ['editor_bg', 'editor_text'], (m) => lerp(m.editor_bg, m.editor_text, 0.05)],
  ['editor_line', ['editor_bg', 'editor_text'], (m) => lerp(m.editor_bg, m.editor_text, 0.08)],
  ['editor_border', ['editor_bg', 'editor_text'], (m) => lerp(m.editor_bg, m.editor_text, 0.15)],
  ['editor_muted', ['editor_bg', 'editor_text'], (m) => lerp(m.editor_bg, m.editor_text, 0.5)],
  ['editor_selection', ['editor_bg', 'primary'], (m) => lerp(m.editor_bg, m.primary, 0.32)],
  ['editor_added_bg', ['editor_bg', 'success'], (m) => lerp(m.editor_bg, m.success, 0.22)],
  ['editor_added_text', ['editor_text', 'success'], (m) => lerp(m.success, m.editor_text, 0.5)],
  ['editor_removed_bg', ['editor_bg', 'danger'], (m) => lerp(m.editor_bg, m.danger, 0.22)],
  ['editor_removed_text', ['editor_text', 'danger'], (m) => lerp(m.danger, m.editor_text, 0.5)],
  ['editor_info_bg', ['editor_bg', 'info'], (m) => lerp(m.editor_bg, m.info, 0.18)],
  ['editor_info_text', ['editor_text', 'info'], (m) => lerp(m.info, m.editor_text, 0.3)],
  ['terminal_bg', ['code_bg'], (m) => m.code_bg],
  ['terminal_fg', ['code_text'], (m) => m.code_text],
  ['terminal_cursor', ['primary'], (m) => m.primary],
];

/** ThemeTokens.derive: works out again every color that depends on a changed one, in rule order. */
export function derive(map: Record<string, number>, changed: Set<string>, dark: boolean) {
  const touched = new Set(changed);
  for (const [key, sources, compute] of RULES) {
    if (changed.has(key)) continue;
    if (!sources.some((s) => touched.has(s))) continue;
    if (sources.some((s) => map[s] === undefined)) continue;
    map[key] = compute(map, dark);
    touched.add(key);
  }
}

// Material 3's baseline schemes: the slots a theme leaves unset (lightColorScheme() / darkColorScheme())
const M3_LIGHT: Record<string, number> = {
  primary: 0xff6750a4, on_primary: 0xffffffff, primary_container: 0xffeaddff, on_primary_container: 0xff4f378b,
  inverse_primary: 0xffd0bcff, secondary: 0xff625b71, on_secondary: 0xffffffff, secondary_container: 0xffe8def8,
  on_secondary_container: 0xff4a4458, tertiary: 0xff7d5260, on_tertiary: 0xffffffff, tertiary_container: 0xffffd8e4,
  on_tertiary_container: 0xff633b48, background: 0xfffef7ff, on_background: 0xff1d1b20, surface: 0xfffef7ff,
  on_surface: 0xff1d1b20, surface_variant: 0xffe7e0ec, on_surface_variant: 0xff49454f, inverse_surface: 0xff322f35,
  inverse_on_surface: 0xfff5eff7, error: 0xffb3261e, on_error: 0xffffffff, error_container: 0xfff9dedc,
  on_error_container: 0xff8c1d18, outline: 0xff79747e, outline_variant: 0xffcac4d0, surface_container_lowest: 0xffffffff,
  surface_container_low: 0xfff7f2fa, surface_container: 0xfff3edf7, surface_container_high: 0xffece6f0,
  surface_container_highest: 0xffe6e0e9,
};
const M3_DARK: Record<string, number> = {
  primary: 0xffd0bcff, on_primary: 0xff381e72, primary_container: 0xff4f378b, on_primary_container: 0xffeaddff,
  inverse_primary: 0xff6750a4, secondary: 0xffccc2dc, on_secondary: 0xff332d41, secondary_container: 0xff4a4458,
  on_secondary_container: 0xffe8def8, tertiary: 0xffefb8c8, on_tertiary: 0xff492532, tertiary_container: 0xff633b48,
  on_tertiary_container: 0xffffd8e4, background: 0xff141218, on_background: 0xffe6e0e9, surface: 0xff141218,
  on_surface: 0xffe6e0e9, surface_variant: 0xff49454f, on_surface_variant: 0xffcac4d0, inverse_surface: 0xffe6e0e9,
  inverse_on_surface: 0xff322f35, error: 0xfff2b8b5, on_error: 0xff601410, error_container: 0xff8c1d18,
  on_error_container: 0xfff9dedc, outline: 0xff938f99, outline_variant: 0xff49454f, surface_container_lowest: 0xff0f0d13,
  surface_container_low: 0xff1d1b20, surface_container: 0xff211f26, surface_container_high: 0xff2b2930,
  surface_container_highest: 0xff36343b,
};

// ------------------------------------------------------------------------------------------------ built-in themes

const SYNTAX_KEYS = ['syntax_keyword', 'syntax_type', 'syntax_string', 'syntax_number', 'syntax_comment', 'syntax_function', 'syntax_annotation', 'syntax_punctuation'];
const ONE_DARK = [0xffc678dd, 0xffe5c07b, 0xff98c379, 0xffd19a66, 0xff7f848e, 0xff61afef, 0xffe5c07b, 0xffabb2bf];

/** The original AntiGem look ("Porcelain" light / "Amber Night" dark). */
function antigem(dark: boolean): AppTheme {
  const c: Record<string, number> = { primary: 0xffd97706, secondary: 0xffb45309, on_primary: 0xffffffff };
  if (dark) {
    Object.assign(c, { background: 0xff181816, surface: 0xff181816, on_background: 0xfff5f5f4, on_surface: 0xfff5f5f4, surface_variant: 0xff32312d, card: 0xff232320, text_secondary: 0xffa8a29e, user_bubble: 0xff32312d, thinking_bg: 0xff282724 });
  } else {
    Object.assign(c, { background: 0xfff9f9fb, surface: 0xfff9f9fb, on_background: 0xff1c1917, on_surface: 0xff1c1917, surface_variant: 0xffe8eaed, card: 0xffffffff, text_secondary: 0xff78716c, user_bubble: 0xffe8eaed, thinking_bg: 0xfff1f3f5 });
  }
  Object.assign(c, { code_bg: 0xff1e1e1c, code_text: 0xfff5f5f4, success: 0xff16a34a, warning: 0xffd97706, danger: 0xffdc2626, info: 0xff3b82f6, accent_alt: 0xff8b5cf6 });
  SYNTAX_KEYS.forEach((k, i) => (c[k] = ONE_DARK[i]));
  Object.assign(c, { syntax_control: 0xffc678dd, syntax_tag: 0xffe06c75, syntax_attribute: 0xffd19a66 });
  if (dark) {
    Object.assign(c, { border: 0xff34332f, fill: 0xff2c2c2a, success_container: 0xff143324, warning_container: 0xff451a03, danger_container: 0xff381919, info_container: 0xff1e2a44 });
  } else {
    Object.assign(c, { border: 0xffe5e7eb, fill: 0xfff3f4f6, success_container: 0xffe8f5e9, warning_container: 0xfffff3e0, danger_container: 0xfffef2f2, info_container: 0xffe3f2fd });
  }
  Object.assign(c, {
    accent_indigo: 0xff6366f1, accent_teal: 0xff00acc1, accent_pink: 0xffec4899,
    editor_bg: 0xff1e1e1e, editor_panel: 0xff252526, editor_text: 0xffd4d4d4, editor_muted: 0xff888888, editor_border: 0xff3c3c3c,
    editor_selection: 0xff264f78, editor_line: 0xff2d2d2d, editor_added_bg: 0xff1b4728, editor_added_text: 0xffb9f6ca,
    editor_removed_bg: 0xff4b1e1e, editor_removed_text: 0xffffcdd2, editor_info_bg: 0xff1e293b, editor_info_text: 0xff90caf9,
    terminal_bg: 0xff000000, terminal_fg: 0xffffffff, terminal_cursor: 0xffffffff,
  });
  return {
    id: dark ? 'antigem_dark' : LIGHT_DEFAULT,
    name: dark ? 'Amber Night' : 'Porcelain',
    dark,
    builtIn: true,
    about: dark ? "AntiGem's original warm dark look with the amber accent" : "AntiGem's original clean light look with the amber accent",
    colors: c,
  };
}

function midnightAurora(): AppTheme {
  const c: Record<string, number> = {
    primary: 0xffa78bfa, on_primary: 0xff14102b, primary_container: 0xff373256, on_primary_container: 0xffc4b5fe,
    secondary: 0xff7c6ae6, on_secondary: 0xff111111, secondary_container: 0xff2c2a52, on_secondary_container: 0xffa6a0f2,
    tertiary: 0xff5eead4, on_tertiary: 0xff111111, tertiary_container: 0xff28494d, on_tertiary_container: 0xffa2f2e3,
    background: 0xff0a0b14, on_background: 0xffe8eaf6, surface: 0xff0f111c, on_surface: 0xffe8eaf6,
    surface_variant: 0xff1c2033, on_surface_variant: 0xff9aa1bf, surface_container_lowest: 0xff030408,
    surface_container_low: 0xff0f111d, surface_container: 0xff151826, surface_container_high: 0xff1f2231,
    surface_container_highest: 0xff262938, outline: 0xff3a4066, outline_variant: 0xff23283f, error: 0xfffb7185,
    on_error: 0xff111111, error_container: 0xff492b38, on_error_container: 0xffff9ea9, inverse_surface: 0xffe8eaf6,
    inverse_on_surface: 0xff0a0b14, inverse_primary: 0xffa78bfa, card: 0xff151826, text_secondary: 0xff9aa1bf,
    user_bubble: 0xff252a47, thinking_bg: 0xff12152a, code_bg: 0xff0c0e19, code_text: 0xffd6dbf5, success: 0xff4ade80,
    warning: 0xfffbbf24, danger: 0xfffb7185, info: 0xff60a5fa, accent_alt: 0xffc084fc, syntax_keyword: 0xffc4a7ff,
    syntax_type: 0xff5eead4, syntax_string: 0xff9ae6b4, syntax_number: 0xffffb86b, syntax_comment: 0xff5b6285,
    syntax_function: 0xff7db5ff, syntax_annotation: 0xfff4a9d8, syntax_punctuation: 0xff8991b3, syntax_control: 0xffc4a7ff,
    syntax_tag: 0xff7db5ff, syntax_attribute: 0xff5eead4, border: 0xff2d313f, fill: 0xff212432,
    success_container: 0xff1c302e, warning_container: 0xff322d27, danger_container: 0xff34222e, info_container: 0xff1d283e,
    accent_indigo: 0xff818cf8, accent_teal: 0xff2dd4bf, accent_pink: 0xfff472b6, editor_bg: 0xff0c0e19,
    editor_panel: 0xff141622, editor_text: 0xffd6dbf5, editor_muted: 0xff676b7e, editor_border: 0xff252735,
    editor_selection: 0xff373258, editor_line: 0xff191b27, editor_added_bg: 0xff1c3530, editor_added_text: 0xff9cdebd,
    editor_removed_bg: 0xff39232f, editor_removed_text: 0xffefaabd, editor_info_bg: 0xff1a253b, editor_info_text: 0xff86b6fa,
    terminal_bg: 0xff0c0e19, terminal_fg: 0xffd6dbf5, terminal_cursor: 0xffa78bfa,
  };
  return { id: DARK_BASE, name: 'Midnight Aurora', dark: true, builtIn: true, about: 'Deep ink-blue midnight with luminous violet, aurora teal and rose accents', colors: c };
}

/** A full theme from a few colors; everything else is worked out (BuiltInThemes.seeded). */
function seeded(
  id: string, name: string, about: string, dark: boolean,
  [bg, surface, card, variant, text, muted, primary, secondary, tertiary, success, warning, danger, info, codeBg]: number[],
  syntax: number[],
): AppTheme {
  const m: Record<string, number> = {
    background: bg, surface, card, surface_variant: variant, on_background: text, on_surface_variant: muted, primary,
    secondary, tertiary, success, warning, danger, info, code_bg: codeBg,
  };
  SYNTAX_KEYS.forEach((k, i) => (m[k] = syntax[i]));
  derive(m, new Set(Object.keys(m)), dark);
  return { id, name, about, dark, builtIn: true, colors: m };
}

/**
 * Themes only VS Code has: the looks of VS Code's own dark themes and other popular editor themes (most people want
 * the chat to match their editor). Dark Modern, VS Code's default dark, is the default dark here (user decision).
 */
const VSCODE_ONLY: Record<string, AppTheme> = {
  vs_dark_modern: seeded('vs_dark_modern', 'Dark Modern', "VS Code's default dark: near-black side bar with a bright blue accent", true,
    [0xff181818, 0xff181818, 0xff1f1f1f, 0xff2b2b2b, 0xffcccccc, 0xff9d9d9d, 0xff4daafc, 0xff0078d4, 0xffc586c0, 0xff2ea043, 0xffcca700, 0xfff85149, 0xff4daafc, 0xff1f1f1f],
    [0xffc586c0, 0xff4ec9b0, 0xffce9178, 0xffb5cea8, 0xff6a9955, 0xffdcdcaa, 0xff9cdcfe, 0xffcccccc]),
  vs_dark: seeded('vs_dark', 'Visual Studio Dark', "VS Code's Dark (Visual Studio): grey side bar, classic blue accents", true,
    [0xff252526, 0xff252526, 0xff2d2d2d, 0xff3c3c3c, 0xffcccccc, 0xff9d9d9d, 0xff3794ff, 0xff007acc, 0xffc586c0, 0xff89d185, 0xffcca700, 0xfff48771, 0xff75beff, 0xff1e1e1e],
    [0xff569cd6, 0xff4ec9b0, 0xffce9178, 0xffb5cea8, 0xff6a9955, 0xffd4d4d4, 0xffdcdcaa, 0xffd4d4d4]),
  vs_dark_plus: seeded('vs_dark_plus', 'Dark+', "VS Code's Dark+: grey side bar with Dark+ code colors", true,
    [0xff252526, 0xff252526, 0xff2d2d2d, 0xff37373d, 0xffcccccc, 0xff9d9d9d, 0xff3794ff, 0xff0e639c, 0xffc586c0, 0xff89d185, 0xffcca700, 0xfff48771, 0xff75beff, 0xff1e1e1e],
    [0xffc586c0, 0xff4ec9b0, 0xffce9178, 0xffb5cea8, 0xff6a9955, 0xffdcdcaa, 0xff9cdcfe, 0xffd4d4d4]),
  one_dark_pro: seeded('one_dark_pro', 'One Dark Pro', "Atom's One Dark: soft blue-grey with pastel accents", true,
    [0xff21252b, 0xff21252b, 0xff282c34, 0xff3e4451, 0xffabb2bf, 0xff7f848e, 0xff61afef, 0xffc678dd, 0xffe5c07b, 0xff98c379, 0xffe5c07b, 0xffe06c75, 0xff56b6c2, 0xff282c34],
    ONE_DARK),
  github_dark: seeded('github_dark', 'GitHub Dark', "GitHub's dark default: deep blue-black with GitHub's blue", true,
    [0xff010409, 0xff010409, 0xff0d1117, 0xff161b22, 0xffe6edf3, 0xff8d96a0, 0xff4493f8, 0xffa371f7, 0xfff778ba, 0xff3fb950, 0xffd29922, 0xfff85149, 0xff58a6ff, 0xff0d1117],
    [0xffff7b72, 0xffffa657, 0xffa5d6ff, 0xff79c0ff, 0xff8b949e, 0xffd2a8ff, 0xffffa657, 0xffe6edf3]),
  monokai: seeded('monokai', 'Monokai', 'The classic olive-black with neon pink, green and yellow', true,
    [0xff1e1f1c, 0xff1e1f1c, 0xff272822, 0xff3e3d32, 0xfff8f8f2, 0xffa59f85, 0xff66d9ef, 0xfff92672, 0xffae81ff, 0xffa6e22e, 0xffe6db74, 0xfff92672, 0xff66d9ef, 0xff272822],
    [0xfff92672, 0xff66d9ef, 0xffe6db74, 0xffae81ff, 0xff88846f, 0xffa6e22e, 0xfffd971f, 0xfff8f8f2]),
};

/** Red buttons (Exit, Delete) with white text on a deep red (BuiltInThemes.whiteOnRedButtons). */
function whiteOnRedButtons(t: AppTheme): AppTheme {
  return { ...t, colors: { ...t.colors, error: 0xffda373c, on_error: 0xffffffff } };
}

/**
 * A light terminal for the light themes with a wallpaper (BuiltInThemes.lightTerminal): the theme's background and
 * text, and program colors from the theme's own red, green, yellow, blue and teal (and a magenta), darkened until they
 * read on that background.
 */
function lightTerminal(t: AppTheme): AppTheme {
  const c = t.colors;
  const bg = c.background;
  const fg = c.on_background;
  const readable = (color: number) => {
    let out = color;
    let step = 0;
    // (Kotlin adds 0.04f to a float: the same steps)
    while (contrast(out, bg) < 5 && step < 1) {
      step = Math.fround(step + Math.fround(0.04));
      out = lerp(color, PURE_BLACK, step);
    }
    return out;
  };
  const red = readable(c.danger);
  const green = readable(c.success);
  const yellow = readable(c.warning);
  const blue = readable(c.info);
  const magenta = readable(0xffa626a4);
  const cyan = readable(c.accent_teal);
  const ansi = [fg, red, green, yellow, blue, magenta, cyan, readable(c.on_surface_variant), lerp(fg, bg, 0.45), red, green, yellow, blue, magenta, cyan, fg];
  const m: Record<string, number> = { ...c, terminal_bg: c.background, terminal_fg: c.on_background, terminal_cursor: c.primary };
  ansi.forEach((v, i) => (m[`ansi_${i}`] = v >>> 0));
  return { ...t, colors: m };
}

const hexes = (list: string[] | undefined) => (list ?? []).map((h) => parseHex(h)!);

/** One of the app's built-in themes from its generated seeds (themes.app.ts, made from AppTheme.kt). */
function fromApp(s: AppThemeSeed): AppTheme {
  let t: AppTheme;
  if (s.kind === 'antigem') t = antigem(!!s.dark);
  else if (s.kind === 'midnightAurora') t = midnightAurora();
  else if (s.kind === 'seeded') t = seeded(s.id!, s.name!, s.about ?? '', !!s.dark, hexes(s.seeds), hexes(s.syntax));
  else {
    // hand-set colors (Discord): everything else worked out from them
    const m: Record<string, number> = {};
    for (const [k, v] of Object.entries(s.colors ?? {})) m[k] = parseHex(v)!;
    derive(m, new Set(Object.keys(m)), !!s.dark);
    t = { id: s.id!, name: s.name!, about: s.about ?? '', dark: !!s.dark, builtIn: true, colors: m };
  }
  if (s.whiteOnRed) t = whiteOnRedButtons(t);
  if (s.lightTerminal) t = lightTerminal(t);
  return t;
}

/**
 * Every built-in theme: the app's (in its order: light best first, then dark) with VS Code's own: Dark Modern first
 * among the dark ones (the default), the other VS Code looks after the app's dark themes with a wallpaper.
 */
export const BUILT_IN: AppTheme[] = (() => {
  const app = APP_THEMES.map(fromApp);
  const light = app.filter((t) => !t.dark);
  const dark = app.filter((t) => t.dark);
  // after the last of the app's dark "worlds" (themes with a drawn wallpaper)
  let at = 0;
  dark.forEach((t, i) => {
    if (hasArt(t.id)) at = i + 1;
  });
  const { vs_dark_modern, ...others } = VSCODE_ONLY;
  return [...light, vs_dark_modern, ...dark.slice(0, at), ...Object.values(others), ...dark.slice(at)];
})();

/** The app's three recommended themes per side (BuiltInThemes.recommendedRank): the first of each side is its default. */
export const APP_RECOMMENDED = APP_RECOMMENDED_COUNT;

/** Whether a theme has a wallpaper of its own: a built-in one's drawn art, or a custom theme's "art:<id>" or picture. */
export function themeWallpaper(t: AppTheme): { art: string } | { image: true } | null {
  if (t.wallpaper?.startsWith('art:') && hasArt(t.wallpaper.slice(4))) return { art: t.wallpaper.slice(4) };
  if (t.wallpaper === 'image') return { image: true };
  if (t.builtIn && hasArt(t.id)) return { art: t.id };
  return null;
}

// ------------------------------------------------------------------------------------------------ the VS Code theme

/** The "VS Code" mode's theme id (not in BUILT_IN: it is made from the editor's colors, live). */
export const VSCODE_THEME_ID = 'vscode';

/** A CSS color as VS Code writes its --vscode-* variables (#rgb, #rgba, #rrggbb, #rrggbbaa, rgb[a]()), or null. */
function cssColor(text: string): number | null {
  const t = text.trim();
  let m = /^#([0-9a-f]{3,8})$/i.exec(t);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length === 6) return (0xff000000 | parseInt(h, 16)) >>> 0;
    if (h.length === 8) return ((parseInt(h.slice(6), 16) << 24) | parseInt(h.slice(0, 6), 16)) >>> 0;
    return null;
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(t);
  if (m) {
    const a = m[4] == null ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    const ch = (v: string) => Math.max(0, Math.min(255, Math.round(Number(v))));
    return ((Math.round(Math.max(0, Math.min(1, a)) * 255) << 24) | (ch(m[1]) << 16) | (ch(m[2]) << 8) | ch(m[3])) >>> 0;
  }
  return null;
}

/** [c] laid over the opaque [under] (VS Code colors may be see-through). */
function over(c: number, under: number): number {
  const a = ((c >>> 24) & 0xff) / 255;
  if (a >= 1) return c;
  const mix = (sh: number) => Math.round(((c >>> sh) & 0xff) * a + ((under >>> sh) & 0xff) * (1 - a));
  return (0xff000000 | (mix(16) << 16) | (mix(8) << 8) | mix(0)) >>> 0;
}

/**
 * The editor's look as a theme: VS Code's own theme colors (the --vscode-* variables it gives every webview, updated
 * live when the user switches themes) as the seeds, everything else worked out like a built-in theme. [read] returns a
 * variable's value ('' when unset); [surface] = where the chat is (side bar or an editor tab). Null when the variables
 * are missing (not inside VS Code).
 */
export function vscodeTheme(dark: boolean, read: (name: string) => string, surface: 'sidebar' | 'editor'): AppTheme | null {
  const get = (...names: string[]): number | null => {
    for (const n of names) {
      const c = cssColor(read(`--vscode-${n}`));
      if (c != null) return c;
    }
    return null;
  };
  const editorBg = get('editor-background');
  const fg = get('foreground', 'editor-foreground');
  if (editorBg == null || fg == null) return null;
  const bg = over(surface === 'sidebar' ? (get('sideBar-background', 'panel-background') ?? editorBg) : editorBg, dark ? 0xff000000 : 0xffffffff);
  const o = (c: number | null, fallback: number) => over(c ?? fallback, bg);
  const text = o(fg, dark ? 0xffcccccc : 0xff3b3b3b);
  const accent = o(get('textLink-foreground', 'button-background', 'focusBorder'), dark ? 0xff3794ff : 0xff005fb8);
  const seeds: Record<string, number> = {
    background: bg,
    surface: bg,
    card: o(get('editorWidget-background', 'input-background', 'dropdown-background'), bg),
    surface_variant: o(get('input-background', 'list-hoverBackground', 'editorWidget-background'), bg),
    on_background: text,
    on_surface_variant: o(get('descriptionForeground', 'disabledForeground'), text),
    primary: accent,
    secondary: o(get('button-background', 'focusBorder'), accent),
    tertiary: o(get('terminal-ansiMagenta', 'charts-purple'), dark ? 0xffc586c0 : 0xffaf00db),
    success: o(get('testing-iconPassed', 'terminal-ansiGreen', 'charts-green'), dark ? 0xff89d185 : 0xff388a34),
    warning: o(get('editorWarning-foreground', 'charts-yellow', 'terminal-ansiYellow'), dark ? 0xffcca700 : 0xffbf8803),
    danger: o(get('errorForeground', 'editorError-foreground', 'charts-red'), dark ? 0xfff48771 : 0xffe51400),
    info: o(get('editorInfo-foreground', 'charts-blue', 'terminal-ansiBlue'), accent),
    code_bg: over(get('textCodeBlock-background', 'editor-background') ?? editorBg, editorBg),
  };
  // webviews do not get the editor's token colors: the terminal palette is the closest the theme gives
  const ansi = (n: string, fallback: number) => o(get(`terminal-ansi${n}`), fallback);
  const syntax = dark
    ? [ansi('BrightMagenta', 0xffc586c0), ansi('BrightCyan', 0xff4ec9b0), ansi('Yellow', 0xffce9178), ansi('BrightGreen', 0xffb5cea8), o(get('editorLineNumber-foreground'), 0xff6a9955), ansi('BrightBlue', 0xffdcdcaa), ansi('BrightYellow', 0xff9cdcfe), text]
    : [ansi('Magenta', 0xffaf00db), ansi('Cyan', 0xff267f99), ansi('Red', 0xffa31515), ansi('Green', 0xff098658), o(get('editorLineNumber-foreground'), 0xff008000), ansi('Blue', 0xff795e26), ansi('Yellow', 0xff001080), text];
  SYNTAX_KEYS.forEach((k, i) => (seeds[k] = syntax[i]));
  derive(seeds, new Set(Object.keys(seeds)), dark);
  return { id: VSCODE_THEME_ID, name: 'VS Code', about: 'Your VS Code theme\'s colors', dark, builtIn: true, colors: seeds };
}

export const defaultTheme = (dark: boolean) => BUILT_IN.find((t) => t.id === (dark ? DARK_DEFAULT : LIGHT_DEFAULT))!;
/** What custom themes build on and every theme takes missing colors from. */
export const baseTheme = (dark: boolean) => BUILT_IN.find((t) => t.id === (dark ? DARK_BASE : LIGHT_DEFAULT))!;

export function customFromJson(j: CustomThemeJson): AppTheme | null {
  if (!j || !j.name?.trim()) return null;
  const colors: Record<string, number> = {};
  for (const [k, v] of Object.entries(j.colors ?? {})) {
    const c = parseHex(String(v));
    if (c !== null) colors[k] = c;
  }
  const fade = typeof j.wallpaper_fade === 'number' && Number.isFinite(j.wallpaper_fade) ? Math.max(0, Math.min(0.95, j.wallpaper_fade)) : null;
  return {
    id: j.id || `custom_${j.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    name: j.name.slice(0, 40),
    dark: !!j.dark,
    about: j.about ?? '',
    base: j.base ?? null,
    builtIn: false,
    colors,
    ...(j.wallpaper ? { wallpaper: j.wallpaper } : {}),
    ...(j.wallpaper === 'image' && j.wallpaper_image ? { wallpaperImage: j.wallpaper_image } : {}),
    ...(fade != null ? { wallpaperFade: fade } : {}),
  };
}

// ------------------------------------------------------------------------------------------------ resolving

const resolvedCache = new Map<AppTheme, Record<string, number>>();

/** Every token of a theme (ThemeManager.resolveMap + ThemeTokens.scheme's Material fallbacks). */
export function resolveTheme(theme: AppTheme, all: AppTheme[], depth = 0): Record<string, number> {
  const hit = resolvedCache.get(theme);
  if (hit) return hit;
  let m: Record<string, number>;
  if (theme.builtIn || depth > 5) {
    m = { ...theme.colors };
  } else {
    const base = all.find((t) => t.id === theme.base && t.id !== theme.id) ?? baseTheme(theme.dark);
    m = { ...resolveTheme(base, all, depth + 1), ...theme.colors };
    derive(m, new Set(Object.keys(theme.colors)), theme.dark);
  }
  const def = baseTheme(theme.dark);
  if (theme.id !== def.id) {
    for (const [k, v] of Object.entries(def.colors)) if (!MATERIAL_KEYS.has(k) && m[k] === undefined) m[k] = v;
  }
  const m3 = theme.dark ? M3_DARK : M3_LIGHT;
  for (const k of MATERIAL_KEYS) if (m[k] === undefined) m[k] = m3[k];
  if (resolvedCache.size > 60) resolvedCache.clear();
  resolvedCache.set(theme, m);
  return m;
}

/** Tokens the stylesheet reads (token → CSS custom property). */
const CSS_TOKENS = [
  'primary', 'on_primary', 'primary_container', 'on_primary_container', 'secondary', 'tertiary', 'background', 'on_background',
  'surface', 'on_surface', 'surface_variant', 'on_surface_variant', 'surface_container_lowest', 'surface_container_low',
  'surface_container', 'surface_container_high', 'surface_container_highest', 'outline', 'outline_variant', 'error',
  'on_error', 'error_container', 'on_error_container', 'inverse_surface', 'inverse_on_surface', 'card', 'text_secondary',
  'user_bubble', 'thinking_bg', 'code_bg', 'code_text', 'success', 'warning', 'danger', 'info', 'accent_alt',
  ...SYNTAX_KEYS, 'border', 'fill', 'success_container', 'warning_container', 'danger_container', 'info_container',
  'accent_teal', 'accent_indigo', 'accent_pink', 'editor_bg', 'editor_panel', 'editor_text', 'editor_muted', 'editor_border',
  'editor_added_bg', 'editor_added_text', 'editor_removed_bg', 'editor_removed_text', 'editor_info_bg', 'editor_info_text',
  'terminal_bg',
];

/** The theme as CSS custom properties (set on :root from JS: CSP-safe, no style element). */
/**
 * Inline code's text (`code` in chats: markdown.css .md-code, on the text color at 9%): the theme's primary, moved
 * toward the text color only as far as it takes to read at 7:1 (WCAG AAA) on that chip over the background, and 4.5:1
 * over a user bubble. A theme's primary alone is often too faint there (Porcelain's amber: 2.6:1).
 */
function inlineCode(m: Record<string, number>): number | undefined {
  if (m.primary === undefined || m.on_background === undefined || m.background === undefined) return undefined;
  const tint = ((Math.round(0.09 * 255) << 24) | (m.on_background & 0xffffff)) >>> 0; // color-mix(on-background 9%, transparent)
  const page = over(tint, m.background);
  const bubble = over(tint, m.user_bubble ?? m.background);
  for (let i = 0; i <= 20; i++) {
    const c = lerp(m.primary, m.on_background, i / 20);
    if (contrast(c, page) >= 7 && contrast(c, bubble) >= 4.5) return c;
  }
  return m.on_background;
}

export function cssVars(theme: AppTheme, all: AppTheme[]): Record<string, string> {
  const m = resolveTheme(theme, all);
  const out: Record<string, string> = {};
  for (const k of CSS_TOKENS) if (m[k] !== undefined) out[`--${k.replace(/_/g, '-')}`] = hex(m[k]);
  const code = inlineCode(m);
  if (code !== undefined) out['--inline-code'] = hex(code);
  out['--composer-border'] = theme.dark ? 'rgba(255, 255, 255, 0.08)' : `color-mix(in srgb, ${hex(m.on_surface)} 12%, transparent)`;
  out['--swatch-ring'] = theme.dark ? 'rgba(255, 255, 255, 0.5)' : 'rgba(0, 0, 0, 0.25)';
  out['--is-dark'] = theme.dark ? '1' : '0';
  return out;
}
