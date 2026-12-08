import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const monacoEsm = fileURLToPath(new URL('../node_modules/monaco-editor/esm/vs', import.meta.url));

/** KaTeX's stylesheet lists every font as woff2, woff and ttf; webviews (Chromium) only need woff2. */
function katexWoff2Only(): Plugin {
  return {
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!/katex[\\/]dist[\\/]katex(\.min)?\.css/.test(id)) return null;
      return code.replace(/,\s*url\([^)]*\.(?:woff|ttf)\)\s*format\("(?:woff|truetype)"\)/g, '');
    },
  };
}

/**
 * The browser version's editor (Monaco) and terminal (xterm.js) bring their own stylesheets. The build puts every
 * stylesheet into index.css (cssCodeSplit off), which VS Code loads too: theirs are added to the page instead, only when
 * the editor or the terminal loads (a <style> made from the text; the browser version has no CSP).
 */
function injectLibCss(): Plugin {
  const PREFIX = '\0inject-css:';
  const injector = fileURLToPath(new URL('./src/web/injectCss.ts', import.meta.url));
  const ours = (p: string) => /[\\/]node_modules[\\/](monaco-editor|@xterm)[\\/]/.test(p);
  return {
    name: 'inject-lib-css',
    enforce: 'pre',
    // the module's id must not end in .css (Vite would treat it as a stylesheet)
    async resolveId(source, importer, options) {
      if (!source.endsWith('.css')) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      return r && !r.external && ours(r.id) ? `${PREFIX}${r.id}.js` : null;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const file = id.slice(PREFIX.length, -3);
      return `import css from ${JSON.stringify(file + '?inline')};\nimport { injectCss } from ${JSON.stringify(injector)};\ninjectCss(css);\n`;
    },
  };
}

export default defineConfig({
  root,
  // relative URLs: the webview loads dist/webview/* from its own resource root, not from "/"
  base: './',
  plugins: [katexWoff2Only(), injectLibCss(), solid()],
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
      // Monaco's own modules (the package's exports map lists no stylesheets)
      'monaco-esm': monacoEsm,
    },
  },
  worker: { format: 'es' },
  server: { port: 5173, host: '127.0.0.1' },
  build: {
    outDir: fileURLToPath(new URL('../dist/webview', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: false,
    chunkSizeWarningLimit: 2000,
    // small assets inline; fonts stay files (index.css stays small, a font loads only when used)
    assetsInlineLimit: (file: string, content: Buffer) => !/\.(woff2?|ttf|otf|eot)$/i.test(file) && content.length < 100_000,
    rollupOptions: {
      output: {
        entryFileNames: 'index.js',
        chunkFileNames: 'chunk-[name]-[hash].js',
        assetFileNames: (info) => (info.names?.[0]?.endsWith('.css') ? 'index.css' : 'asset-[name]-[hash][extname]'),
      },
    },
  },
});
