// A library's stylesheet added to the page when its code loads (see injectLibCss in vite.config.ts).
export function injectCss(css: string) {
  const el = document.createElement('style');
  el.textContent = css;
  document.head.appendChild(el);
}
