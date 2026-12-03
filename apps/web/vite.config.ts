import { readFile } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin, type ViteUserConfig } from 'vitest/config'
import { UTCDate } from '@date-fns/utc'
import { lingui as linguiPlugin } from '@lingui/vite-plugin'
import solidPlugin from '@solidjs/vite-plugin'
import { VitePWA } from '@unplugin-pwa/vite'
import { isThursday, previousThursday, set } from 'date-fns'
import { minify } from 'html-minifier-next'

const manifestTemplate = fileURLToPath(new URL('./assets/manifest.webmanifest', import.meta.url))

export const localApiDevOrigin = 'http://localhost:3001'

export function createWebViteConfig(): ViteUserConfig {
  return {
    plugins: [
      solidPlugin({
        // Under Vitest, disable the solid-refresh HMR wrapper: it has no meaning
        // in a single test run and its component proxy breaks v8's source-mapped
        // coverage for thin wrapper components (and prefixes test names with
        // `[solid-refresh]`). Left on for `vite dev`, where HMR matters.
        refresh: process.env.VITEST == null,
      }),
      linguiPlugin({ macroTransform: true }),
      VitePWA({
        registerType: 'prompt',
        manifest: false,
        // Precache the app shell: index.html, the JS/CSS/font chunks Vite hashes into assets/,
        // and the images the app actually renders as page subresources (the favicon SVG; the
        // brand logo is inlined into the JS bundle under the 4 KB limit). The two globs split
        // those intents — code/fonts unconditionally, images minus the install artifacts below.
        //
        // Platform-install assets are subtracted by globIgnores: the manifest install icons, the
        // home-screen apple-touch icon, and the pre-WebView iOS launch screens all land in assets/
        // with Vite hashes too, but the OS/Safari fetch them out of SW scope at install time —
        // never as page subresources — so the SW can never serve them and precaching ~2 MB of them
        // is dead weight. The generated manifest.webmanifest and public/favicon.ico sit at the dist
        // root, out of the globs by path. index.html (literal, not *.html) keeps the search-console
        // verification file out. woff is omitted — every @font-face is woff2-first, so the woff
        // fallback is never fetched.
        buildSW: {
          swSrc: 'src/app/sw.ts',
          inlineWorkboxRuntime: true,
          globPatterns: ['index.html', 'assets/**/*.{js,css,woff2}', 'assets/**/*.{png,svg,jpg,jpeg,webp,avif,gif}'],
          globIgnores: ['**/icon-*', '**/apple-touch-icon-*', '**/apple-splash-*'],
        },
        strategies: 'buildSW',
        swType: 'module',
        filename: 'sw.js',
        devOptions: {
          enabled: false,
        },
      }),
      webManifest(),
      sitemap(),
      minifyHtml(),
    ],
    resolve: {
      alias: {
        '~': fileURLToPath(new URL('./src', import.meta.url)),
        '~test': fileURLToPath(new URL('./test', import.meta.url)),
        'styled-system': fileURLToPath(new URL('./styled-system', import.meta.url)),
      },
    },
    server: {
      proxy: {
        '/api': {
          target: localApiDevOrigin,
        },
      },
    },
    test: {
      environment: 'happy-dom',
      setupFiles: ['./vitest.setup.ts'],
      include: ['*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        // Type-only files, the bootstrap entry, the service worker (covered by
        // its own sw.test.ts), and the dev-only playground/fixtures are not
        // behavior we unit-test here. NB: do NOT blanket-exclude index.{ts,tsx} —
        // under FSD the component implementations live in `<Name>/index.tsx`
        // (and shared/ui/styling/index.ts holds real logic), so that glob would
        // drop the very files these tests cover. Pure re-export barrels stay in
        // and read ~100% once a test imports through them.
        exclude: ['src/**/*.d.ts', 'src/app/entry.tsx', 'src/app/sw.ts', 'src/**/dev/**'],
      },
    },
  }
}

// Keep the build on the maintained ESM minifier without the legacy CJS wrapper.
function minifyHtml(): Plugin {
  return {
    name: 'minify-html',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) =>
        minify(html, {
          removeComments: true,
          collapseWhitespace: true,
          collapseBooleanAttributes: true,
          removeAttributeQuotes: false,
          removeEmptyAttributes: true,
          minifyCSS: true,
          minifyJS: true,
          minifyURLs: true,
        }),
    },
  }
}

// The OS installer reads the web manifest as a static JSON file, so neither Vite's index.html
// asset rewriting nor the PWA plugin ever content-hashes its icon paths (the plugin is
// left `manifest: false` on purpose — its generateWebManifestFile is `JSON.stringify(manifest)`
// verbatim, so it would ship un-busted icon URLs). This one plugin owns the manifest end to end
// from a single template read: at build it routes each icon through Vite's asset pipeline
// (this.resolve → emitFile → getFileName) and emits the manifest with the hashed paths; in dev,
// where that bundle does not exist, it serves the template with each icon rebased onto the path
// Vite serves the source file from. It computes no hash itself — Vite owns cache-busting end to
// end, exactly as for the index.html-referenced assets. The template references its icons by
// ordinary relative paths and carries every non-icon field verbatim.
function webManifest(): Plugin {
  const refs = new Map<string, string>()
  let manifest: ManifestTemplate
  let root: string
  let isBuild = false
  return {
    name: 'web-manifest',
    configResolved(config) {
      root = config.root
      isBuild = config.command === 'build'
    },
    // dev: the build bundle does not exist, so serve the template directly. Vite serves source
    // files from the project root, so an icon at assets/icons/x.png is reachable at the path it
    // sits at relative to root — derive that instead of assuming a fixed `/assets/` prefix.
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', async (_req, res) => {
        const template = await loadManifestTemplate()
        const icons = template.icons.map((icon) => ({ ...icon, src: devIconUrl(icon.src) }))
        res.setHeader('Content-Type', 'application/manifest+json')
        res.end(JSON.stringify({ ...template, icons }, null, 2))
      })
    },
    // build: resolve and emit each icon so Vite content-hashes it, recording its reference id.
    // buildStart also fires in serve, where emitFile is unsupported — dev is handled by the
    // middleware above, so there's nothing to do.
    async buildStart() {
      if (!isBuild) return
      refs.clear()
      manifest = await loadManifestTemplate()
      for (const icon of manifest.icons) {
        const resolved = await this.resolve(icon.src, manifestTemplate)
        if (!resolved) throw new Error(`web-manifest: cannot resolve icon "${icon.src}"`)
        const source = await readFile(resolved.id)
        refs.set(icon.src, this.emitFile({ type: 'asset', name: basename(resolved.id), source }))
      }
    },
    generateBundle() {
      const icons = manifest.icons.map((icon) => ({
        ...icon,
        src: `/${this.getFileName(refs.get(icon.src) ?? '')}`,
      }))
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: JSON.stringify({ ...manifest, icons }, null, 2),
      })
    },
  }

  function devIconUrl(src: string): string {
    const fromRoot = relative(root, resolve(dirname(manifestTemplate), src))
    return `/${fromRoot.split(sep).join('/')}`
  }
}

// The sitemap is generated, not a public/ file, so <lastmod> can carry the most
// recent Reset (Thursday 11:00 UTC) — the moment the page content actually
// changed — rather than a commit or build date. Same dev/build split as
// webManifest: middleware in serve, emitFile in build.
function sitemap(): Plugin {
  const lastReset = (): Date => {
    const now = new UTCDate()
    const reset = set(isThursday(now) ? now : previousThursday(now), {
      hours: 11,
      minutes: 0,
      seconds: 0,
      milliseconds: 0,
    })
    return reset > now ? previousThursday(reset) : reset
  }
  const source = (): string =>
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      '  <url>',
      '    <loc>https://hoxxes-briefing.vercel.app/</loc>',
      `    <lastmod>${lastReset().toISOString().slice(0, 10)}</lastmod>`,
      '  </url>',
      '</urlset>',
      '',
    ].join('\n')
  return {
    name: 'sitemap',
    configureServer(server) {
      server.middlewares.use('/sitemap.xml', (_req, res) => {
        res.setHeader('Content-Type', 'application/xml')
        res.end(source())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: source() })
    },
  }
}

type ManifestTemplate = { icons: Array<{ src: string }>; [field: string]: unknown }

async function loadManifestTemplate(): Promise<ManifestTemplate> {
  return JSON.parse(await readFile(manifestTemplate, 'utf8'))
}

export default defineConfig(createWebViteConfig())
