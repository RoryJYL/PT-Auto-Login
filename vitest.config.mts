import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        compatibilityFlags: [
          'enable_nodejs_inspector_module',
          'unhandled_rejection_after_microtask_checkpoint',
        ],
      },
    }),
  ],
})
