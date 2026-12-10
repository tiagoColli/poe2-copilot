import { join } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

export const DEFAULT_CHAT_PORT = 8789

/** The repo `.env`, two levels up; only `CHAT_` keys are read from it. */
export function readChatEnv(dir: string, mode: string): Record<string, string> {
  return loadEnv(mode, dir, 'CHAT_')
}

/** Where the dev server forwards `/api`. An empty `CHAT_PORT` is unset. */
export function chatTarget(env: Record<string, string | undefined>): string {
  const raw = env.CHAT_PORT ?? ''
  if (raw === '') return `http://127.0.0.1:${String(DEFAULT_CHAT_PORT)}`
  const port = /^\d+$/.test(raw) ? Number(raw) : 0
  if (port < 1 || port > 65_535)
    throw new Error('CHAT_PORT must be a port number')
  return `http://127.0.0.1:${String(port)}`
}

export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: { tsconfigPaths: true },
  build: { assetsInlineLimit: 0 },
  server: {
    proxy: {
      '/api': chatTarget(readChatEnv(join(import.meta.dirname, '../..'), mode)),
    },
  },
  test: {
    name: 'apps/web',
    environment: 'jsdom',
    // Above `asyncUtilTimeout` (test-setup.ts), so a slow first load does not end the whole test.
    testTimeout: 20_000,
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', '*.test.ts'],
  },
}))
