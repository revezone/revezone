import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin, splitVendorChunkPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import type { Plugin } from 'vite';

function excalidrawFonts(): Plugin {
  const require = createRequire(import.meta.url);
  const packageFonts = join(dirname(require.resolve('@excalidraw/excalidraw')), 'fonts');
  const fonts = new Map<string, string>();

  function collect(directory: string, url: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = `${url}/${entry.name}`;
      if (entry.isDirectory()) collect(path, name);
      else if (entry.isFile() && entry.name.endsWith('.woff2')) fonts.set(name, path);
    }
  }

  collect(packageFonts, 'excalidraw/fonts');

  return {
    name: 'revezone-excalidraw-fonts',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url?.split('?')[0].slice(1);
        const path = url && fonts.get(url);
        if (!path) return next();
        response.setHeader('Content-Type', 'font/woff2');
        createReadStream(path).pipe(response);
      });
    },
    generateBundle() {
      for (const [fileName, path] of fonts) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
      }
    }
  };
}

function tldrawExportFonts(): Plugin {
  const moduleId = 'virtual:revezone-tldraw-fonts';
  const require = createRequire(import.meta.url);
  const requireFromTldraw = createRequire(require.resolve('@tldraw/tldraw'));
  const families = {
    caveat: 'caveat-brush',
    source_code_pro: 'source-code-pro',
    source_sans_pro: 'source-sans-pro',
    crimson_pro: 'crimson-pro'
  };

  return {
    name: 'revezone-tldraw-fonts',
    resolveId(id) {
      if (id === moduleId) return '\0' + moduleId;
      return null;
    },
    load(id) {
      if (id !== '\0' + moduleId) return null;
      const fonts = Object.fromEntries(
        Object.entries(families).map(([key, family]) => {
          const file = requireFromTldraw.resolve(
            `@fontsource/${family}/files/${family}-latin-400-normal.woff`
          );
          return [key, readFileSync(file).toString('base64')];
        })
      );
      // Chromium's renderer cannot fetch a sibling file:// URL. A data URL
      // lets the SDK embed these fonts into exports from a packaged app.
      const data = Buffer.from(JSON.stringify({ fonts })).toString('base64');
      return `export default "data:application/json;base64,${data}";`;
    }
  };
}

function scopeTldrawKeyboard(): Plugin {
  // tldraw 1.x publishes a minified core bundle. Its canvas forwards all window key
  // events to every mounted board. In a background tab that can prevent sidebar form
  // submission. Pass the renderer's existing containerRef into the keyboard hook.
  const keyHook =
    'function vt(){let{inputs:r,callbacks:e}=R();yt.useEffect(()=>{let t=o=>{var i;(i=e.onKeyDown)==null||i.call(e,o.key,r.keydown(o),o)},n=o=>{var i;r.keyup(o),(i=e.onKeyUp)==null||i.call(e,o.key,r.keyup(o),o)};return window.addEventListener("keydown",t),window.addEventListener("keyup",n),()=>{window.removeEventListener("keydown",t),window.removeEventListener("keyup",n)}},[r,e])}';
  const canvasProps = 'hideGrid:Y,onBoundsChange:X,hideCursors:S})';
  const canvasHook = 'lt(M,B,t),bt(m,B),vt();';

  return {
    name: 'revezone-tldraw-keyboard',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/@tldraw/core/dist/index.mjs')) return null;
      if (![keyHook, canvasProps, canvasHook].every((part) => code.includes(part))) {
        this.error('The tldraw 1.x keyboard integration no longer matches @tldraw/core.');
      }

      return code
        .replace(canvasProps, 'hideGrid:Y,onBoundsChange:X,hideCursors:S,externalContainerRef})')
        .replace(canvasHook, 'lt(M,B,t),bt(m,B),vt(externalContainerRef??B);')
        .replace(
          keyHook,
          `function vt(containerRef) {
          const { inputs, callbacks } = R();
          yt.useEffect(() => {
            const pressed = new Set();
            const down = (event) => {
              if (!(event.target instanceof Node) || !containerRef.current?.contains(event.target)) return;
              pressed.add(event.code || event.key);
              callbacks.onKeyDown?.(event.key, inputs.keydown(event), event);
            };
            const up = (event) => {
              if (!pressed.delete(event.code || event.key)) return;
              const info = inputs.keyup(event);
              callbacks.onKeyUp?.(event.key, info, event);
            };
            window.addEventListener('keydown', down);
            window.addEventListener('keyup', up);
            return () => {
              window.removeEventListener('keydown', down);
              window.removeEventListener('keyup', up);
            };
          }, [inputs, callbacks, containerRef]);
        }`
        );
    }
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['electron-store'] })],
    build: {
      minify: true
    }
  },
  preload: {
    build: {
      minify: true,
      rollupOptions: {
        output: { inlineDynamicImports: true }
      }
    }
  },
  renderer: {
    optimizeDeps: {
      exclude: ['@tldraw/tldraw', '@tldraw/core']
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [
      excalidrawFonts(),
      tldrawExportFonts(),
      scopeTldrawKeyboard(),
      splitVendorChunkPlugin(),
      react(),
      process.env.ANALYZE_BUNDLE === '1' &&
        visualizer({
          emitFile: true,
          filename: 'stats.html'
        })
    ],
    build: {
      minify: 'esbuild',
      rollupOptions: {
        treeshake: true,
        output: {
          manualChunks: {
            antd: ['antd'],
            excalidraw: ['@excalidraw/excalidraw'],
            tldraw: ['@tldraw/tldraw']
          }
        }
      }
    }
  }
});
