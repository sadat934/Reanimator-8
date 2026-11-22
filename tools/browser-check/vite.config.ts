// Dev server config used only by tools/browser-check/check.mjs.
// envDir points at an empty folder (CHECK_ENV_DIR) so the real .env is never read: the check must
// never reach a live provider. The caller also strips key variables from the process environment.
import { defineConfig } from 'vite';
import { devApiPlugin } from '../dev-api/vite-plugin.ts';

export default defineConfig({
  envDir: process.env.CHECK_ENV_DIR,
  plugins: [devApiPlugin()],
});
