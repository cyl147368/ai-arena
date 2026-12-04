import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@ai-arena/engine-core': path.resolve(rootDir, 'packages/engine-core/src/index.ts'),
      '@ai-arena/game-tank': path.resolve(rootDir, 'packages/game-tank/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/test/**/*.test.ts', 'apps/**/test/**/*.test.ts'],
    environment: 'node',
  },
})
