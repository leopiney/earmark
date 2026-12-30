import { cp, readFile, rm, writeFile } from 'node:fs/promises'
import { build, context } from 'esbuild'

const mock = process.argv.includes('--mock')
const watch = process.argv.includes('--watch')
const outdir = mock ? 'dist-mock' : 'dist'
const port = 8787

const endpoints = mock
  ? { http: `http://127.0.0.1:${port}/eleven`, ws: `ws://127.0.0.1:${port}/eleven`, gateway: `http://127.0.0.1:${port}/gateway` }
  : { http: 'https://api.elevenlabs.io', ws: 'wss://api.elevenlabs.io', gateway: 'https://ai-gateway.vercel.sh' }

const options = {
  entryPoints: {
    background: 'src/background.ts',
    offscreen: 'src/offscreen/main.ts',
    content: 'src/content/main.ts',
    options: 'src/options/options.ts',
    page: 'src/content/page.css',
  },
  outdir,
  bundle: true,
  format: 'iife', // The content script is injected repeatedly, so it can't declare globals.
  target: 'chrome140',
  plugins: [
    {
      // Styles imported by a script go into its shadow root. Entry points stay stylesheets.
      name: 'css-text',
      setup: ({ onLoad }) =>
        onLoad({ filter: /content\/ui\.css$/ }, async ({ path }) => ({ contents: await readFile(path, 'utf8'), loader: 'text' })),
    },
  ],
  define: {
    __ELEVEN_HTTP__: JSON.stringify(endpoints.http),
    __ELEVEN_WS__: JSON.stringify(endpoints.ws),
    __GATEWAY__: JSON.stringify(endpoints.gateway),
  },
  logLevel: 'info',
}

await rm(outdir, { recursive: true, force: true })
await cp('public', outdir, { recursive: true })
if (mock) {
  const manifest = JSON.parse(await readFile('public/manifest.json', 'utf8'))
  // The mocked services, and a site whose access one test takes away and gives back. Chrome only lets a test do that
  // to sites listed here. The pages themselves are as out of reach as they are in the real thing.
  manifest.host_permissions = [`http://127.0.0.1:${port}/*`, '*://*.other.test/*']
  await writeFile(`${outdir}/manifest.json`, JSON.stringify(manifest))
}
if (watch) await (await context(options)).watch()
else await build(options)
