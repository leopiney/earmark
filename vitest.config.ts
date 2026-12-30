import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['test/unit/**/*.test.ts'] },
  define: { __ELEVEN_HTTP__: '"http://eleven"', __ELEVEN_WS__: '"ws://eleven"', __GATEWAY__: '"http://gateway"' },
})
