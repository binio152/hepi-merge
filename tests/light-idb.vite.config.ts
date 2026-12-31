import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const root=fileURLToPath(new URL('..',import.meta.url));
export default defineConfig({
  root,build:{rollupOptions:{input:resolve(root,'tests/light-idb-browser.html')},chunkSizeWarningLimit:1500}
});
