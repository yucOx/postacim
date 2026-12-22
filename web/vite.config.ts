import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// MediaPipe 0.10.14 inserts a classic script via script.src, blocked by Trusted
// Types. Import the two packaged loaders as modules instead. Vite also hashes
// and emits their WASM binaries, so no CDN, CSP exception or public JS copy.
function localVision(): Plugin {
  return {
    name: 'local-vision',
    enforce: 'pre',
    transform(code, id) {
      const path = id.split('?')[0];
      if (/\/@mediapipe\/tasks-vision\/wasm\/vision_wasm(_nosimd)?_internal\.js$/.test(path)) {
        // The classic script's block-scoped custom_dbg fallback is not
        // hoisted in strict ESM. Supply its optional log sink explicitly.
        const factory = code.split("if (typeof exports === 'object'")[0];
        return `
          const require = () => { throw new Error("Node is unavailable") };
          const dbg = console.warn.bind(console);
          ${factory}
          export default ModuleFactory;
        `;
      }
      if (!path.endsWith('/@mediapipe/tasks-vision/vision_bundle.mjs')) return;
      const resolver = 'Xo.forVisionTasks=function(t){return Vo("vision",t)}';
      if (!code.includes(resolver)) this.error('Review local MediaPipe file loading for this version');
      return code.replace(resolver, `Xo.forVisionTasks=async function(){
        const [loader, binary] = await (await Xo.isSimdSupported()
          ? Promise.all([import('./wasm/vision_wasm_internal.js'), import('./wasm/vision_wasm_internal.wasm?url')])
          : Promise.all([import('./wasm/vision_wasm_nosimd_internal.js'), import('./wasm/vision_wasm_nosimd_internal.wasm?url')]));
        self.ModuleFactory = loader.default;
        return {wasmLoaderPath:"", wasmBinaryPath:binary.default};
      }`);
    },
  };
}

export default defineConfig({
  plugins: [localVision(), react(), tailwindcss()],
  optimizeDeps: { exclude: ['@livekit/track-processors', '@mediapipe/tasks-vision'] },
  server: {
    proxy: {
      // PGV_API_TARGET ile başka port/tarayıcıya yönlenir (ör. docker API
      // 4000'teyken dev sunucuyu 4010'da çalıştırma senaryosu)
      '/api': process.env.PGV_API_TARGET ?? 'http://localhost:4000',
      '/ws': { target: process.env.PGV_WS_TARGET ?? 'ws://localhost:4000', ws: true },
    },
  },
});
