import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { TanStackRouterVite } from '@tanstack/router-plugin/vite'
import tailwindcss from '@tailwindcss/vite'
import tsConfigPaths from 'vite-tsconfig-paths'
import { VitePWA } from 'vite-plugin-pwa'
import { lingui } from '@lingui/vite-plugin'
import path from 'path'
import { pwaRuntimeCaching } from './app/lib/pwa-runtime-caching'
import { findMonorepoRoot } from './vite.shared-root'
import { bookmarkletPlugin } from './vite-bookmarklet'

// See `vite.shared-root.ts` for why this walks up to `pnpm-workspace.yaml`
// instead of assuming `__dirname` is always exactly two levels below the
// monorepo root (this config is only ever loaded from its real on-disk
// location today, but `vitest.config.ts` needs the SAME computation for a
// location that does move — a Stryker mutation-testing sandbox — so both
// configs share one helper rather than one hardcoding `__dirname` and the
// other re-deriving the walk-up independently).
const monorepoRoot = findMonorepoRoot(__dirname)
if (!monorepoRoot) {
  throw new Error(
    `apps/web/vite.config.ts: could not find a "pnpm-workspace.yaml" entry walking up from ` +
      `${__dirname}. Refusing to guess a repo root — '@crm/shared' would resolve to a made-up ` +
      `path from here.`,
  )
}

export default defineConfig({
  // Per-build cache buster for persistQueryClient (see __root.tsx CACHE_BUSTER):
  // each build gets a unique value so the IndexedDB persist cache invalidates on
  // deploy (prevents stale serialised query shapes). A deploy pipeline may set
  // VITE_BUILD_VERSION (e.g. the git sha) to override the timestamp default.
  define: {
    'import.meta.env.VITE_BUILD_VERSION': JSON.stringify(
      process.env.VITE_BUILD_VERSION ?? `b-${Date.now().toString(36)}`,
    ),
  },
  server: {
    port: 3000,
    // host: true listens on 0.0.0.0 so that an external tunnel can proxy to it.
    // allowedHosts is limited to serveo.net (the provider picked after LocalTunnel,
    // Cloudflare and ngrok failed on our network). Another provider needs its own
    // entry: by default Vite rejects a non-localhost Host header as "Blocked request".
    host: true,
    allowedHosts: ['.serveousercontent.com', '.serveo.net'],
    // Proxy /api → NestJS on 3001 in dev, identical to preview.proxy: the frontend
    // calls its own origin (http://localhost:3000/api/...) and Vite forwards to the
    // API. Without it dev login and every api.* browser request hit the SPA fallback
    // (Vite serves index.html for unknown paths).
    proxy: {
      '/api': {
        target: process.env['VITE_PROXY_API_TARGET'] ?? 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 3000,
    // Same as for server: listen on 0.0.0.0 and let the serveo tunnel through.
    host: true,
    allowedHosts: ['.serveousercontent.com', '.serveo.net'],
    // Proxy /api → NestJS on 3001. When a production build is served with
    // `vite preview`, the browser calls /api/... relative to its own origin (the
    // tunnel URL included), and this proxy forwards it to the local API. Without it
    // the API is unreachable through a tunnel.
    proxy: {
      '/api': {
        target: process.env['VITE_PROXY_API_TARGET'] ?? 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  resolve: {
    // One React copy for every importer, whatever pnpm's hoist layout holds.
    dedupe: ['react', 'react-dom'],
    alias: {
      '@crm/shared': path.resolve(monorepoRoot, 'packages/shared/src/index.ts'),
      // task-i18n-stage2 (Task 6) — see the matching alias + comment in
      // vitest.config.ts for why this is a SEPARATE alias (not a subpath of
      // '@crm/shared' above, which resolves to a FILE and breaks subpath
      // resolution) rather than a deep import off '@crm/shared'.
      '@crm/shared-i18n-locales': path.resolve(monorepoRoot, 'packages/shared/src/i18n/locales'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Strategy: split the 2.53 MB vendor bundle into themed chunks.
        // The order of the if-branches is critical: from specific to general.
        // scheduler/react-is/prop-types are peer deps of react-dom, kept in
        // vendor-react to remove Rollup's "Circular chunk" warning.
        // VitePWA reads this output object through configResolved, but manualChunks
        // as a function is applied correctly (checked with a debug build).
        manualChunks: (id: string): string | undefined => {
          // ── React core + peer dependencies ─────────────────────────────
          // scheduler, react-is and prop-types are inseparable from react-dom: without
          // them "Circular chunk: vendor-misc -> vendor-react -> vendor-misc" appears
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/') ||
            id.includes('node_modules/react-is/') ||
            id.includes('node_modules/prop-types/')
          ) {
            return 'vendor-react'
          }

          // ── TanStack ecosystem ──────────────────────────────────────────
          // router / query / form / virtual are updated together → one chunk
          if (id.includes('node_modules/@tanstack/')) {
            return 'vendor-tanstack'
          }

          // ── Drag-and-drop ───────────────────────────────────────────────
          if (id.includes('node_modules/@dnd-kit/')) {
            return 'vendor-dnd'
          }

          // ── Animations ──────────────────────────────────────────────────
          // `motion/react` is a thin re-export of `framer-motion` (a transitive
          // dependency of `motion`), so all four packages share one chunk.
          if (
            id.includes('node_modules/motion/') ||
            id.includes('node_modules/framer-motion/') ||
            id.includes('node_modules/motion-dom/') ||
            id.includes('node_modules/motion-utils/')
          ) {
            return 'vendor-motion'
          }

          // ── Charts (recharts + d3-* sub-dependencies) ───────────────────
          // The transitive deps of recharts v3 (redux/@reduxjs/toolkit/react-redux/
          // reselect/immer/redux-thunk: its internal animation store; eventemitter3:
          // the event bus; internmap: d3-array; decimal.js-light/es-toolkit: numeric
          // and utility helpers) matched NONE of the older rules and fell into the
          // vendor-misc catch-all. manualChunks works per physical file: if even one
          // module of vendor-misc is statically reachable from the entry
          // (axios/zod/sonner etc.), Vite marks the WHOLE file for modulepreload,
          // these transitive deps included, although recharts itself is used only in
          // FinanceChart (not on the first screen). So they need their OWN physical
          // chunk with no static path from the entry. Confirmed with `pnpm why <pkg>`:
          // recharts is the only consumer of each.
          if (
            id.includes('node_modules/recharts/') ||
            id.includes('node_modules/d3-') ||
            id.includes('node_modules/victory-vendor/') ||
            id.includes('node_modules/redux/') ||
            id.includes('node_modules/redux-thunk/') ||
            id.includes('node_modules/react-redux/') ||
            id.includes('node_modules/@reduxjs/') ||
            id.includes('node_modules/reselect/') ||
            id.includes('node_modules/immer/') ||
            id.includes('node_modules/eventemitter3/') ||
            id.includes('node_modules/internmap/') ||
            id.includes('node_modules/decimal.js-light/') ||
            id.includes('node_modules/es-toolkit/')
          ) {
            return 'vendor-charts'
          }

          // ── CodeMirror editor ───────────────────────────────────────────
          // Used only in documents/onboarding, so it isolates well.
          // @lezer/* (parser grammars) + crelt/style-mod/w3c-keyname/@marijn are
          // transitive deps of @codemirror/* under a DIFFERENT package name and also
          // fell into vendor-misc (confirmed with `pnpm why @lezer/common` etc.: the
          // codemirror stack is the only consumer of each).
          if (
            id.includes('node_modules/@codemirror/') ||
            id.includes('node_modules/@uiw/react-codemirror') ||
            id.includes('node_modules/@uiw/codemirror') ||
            id.includes('node_modules/codemirror/') ||
            id.includes('node_modules/@lezer/') ||
            id.includes('node_modules/crelt/') ||
            id.includes('node_modules/style-mod/') ||
            id.includes('node_modules/w3c-keyname/') ||
            id.includes('node_modules/@marijn/')
          ) {
            return 'vendor-codemirror'
          }

          // ── Heavy utilities ─────────────────────────────────────────────
          // libphonenumber-js ~600 KB, react-easy-crop.
          // country-flag-icons (country flags, ~230 KB unpacked!) and
          // input-format/classnames are transitive deps of react-phone-number-input
          // (the flags come through the `react-phone-number-input/flags` subpath, but
          // the country-flag-icons package resolves under its OWN name and did not
          // match the older rule). normalize-wheel is a transitive dep of
          // react-easy-crop (mouse-wheel handling on zoom). All confirmed with
          // `pnpm why`: these two packages are the only consumers.
          if (
            id.includes('node_modules/libphonenumber-js/') ||
            id.includes('node_modules/react-phone-number-input/') ||
            id.includes('node_modules/react-easy-crop/') ||
            id.includes('node_modules/country-flag-icons/') ||
            id.includes('node_modules/input-format/') ||
            id.includes('node_modules/classnames/') ||
            id.includes('node_modules/normalize-wheel/')
          ) {
            return 'vendor-heavy-utils'
          }

          // ── Radix UI primitives ─────────────────────────────────────────
          if (id.includes('node_modules/@radix-ui/')) {
            return 'vendor-radix'
          }

          // ── Icons (lucide) ──────────────────────────────────────────────
          if (id.includes('node_modules/lucide-react/')) {
            return 'vendor-icons'
          }

          // ── Calendar (react-day-picker) ─────────────────────────────────
          // Used only in date-picker.tsx → the legend route and the create-transaction
          // dialog (finance), not on the first screen. @date-fns/tz is a transitive dep
          // of react-day-picker (confirmed with `pnpm why`). Do NOT confuse it with
          // plain `date-fns`, which the app shell uses (notifications-bell) and which
          // stays in the shared vendor-misc.
          if (
            id.includes('node_modules/react-day-picker/') ||
            id.includes('node_modules/@date-fns/')
          ) {
            return 'vendor-calendar'
          }

          // ── Command palette (cmdk) ────────────────────────────────────────
          // Used only behind a dialog (country picker, HR chip fields, command
          // palette), never on the first screen.
          if (id.includes('node_modules/cmdk/')) {
            return 'vendor-cmdk'
          }

          // ── Markdown / diff / unified ecosystem ─────────────────────────
          // The tail of remark/rehype/hast transitive deps under DIFFERENT package
          // names (zwitch/bail/devlop: unified internals;
          // markdown-table/decode-named-character-reference/ccount/
          // longest-streak/trim-lines: micromark/mdast-util-gfm;
          // property-information/space-separated-tokens/comma-separated-tokens/
          // html-url-attributes/style-to-object/style-to-js/inline-style-parser/
          // is-plain-obj/estree-util-is-identifier-name/@ungap/structured-clone:
          // hast-util-to-jsx-runtime and mdast-util-to-hast). Confirmed with
          // `pnpm why`: react-markdown/remark-gfm is the only consumer of each.
          if (
            id.includes('node_modules/react-markdown/') ||
            id.includes('node_modules/diff/') ||
            id.includes('node_modules/remark') ||
            id.includes('node_modules/rehype') ||
            id.includes('node_modules/unified/') ||
            id.includes('node_modules/micromark') ||
            id.includes('node_modules/mdast') ||
            id.includes('node_modules/hast') ||
            id.includes('node_modules/vfile') ||
            id.includes('node_modules/unist') ||
            id.includes('node_modules/zwitch/') ||
            id.includes('node_modules/bail/') ||
            id.includes('node_modules/devlop/') ||
            id.includes('node_modules/markdown-table/') ||
            id.includes('node_modules/property-information/') ||
            id.includes('node_modules/space-separated-tokens/') ||
            id.includes('node_modules/comma-separated-tokens/') ||
            id.includes('node_modules/html-url-attributes/') ||
            id.includes('node_modules/trough/') ||
            id.includes('node_modules/decode-named-character-reference/') ||
            id.includes('node_modules/ccount/') ||
            id.includes('node_modules/longest-streak/') ||
            id.includes('node_modules/trim-lines/') ||
            id.includes('node_modules/is-plain-obj/') ||
            id.includes('node_modules/estree-util-is-identifier-name/') ||
            id.includes('node_modules/style-to-object/') ||
            id.includes('node_modules/style-to-js/') ||
            id.includes('node_modules/inline-style-parser/') ||
            id.includes('node_modules/@ungap/')
          ) {
            return 'vendor-markdown'
          }

          // ── Remaining node_modules → shared vendor ──────────────────────
          // axios, zod, date-fns, sonner, clsx, tailwind-merge,
          // class-variance-authority, tw-animate-css, idb-keyval etc.: everything
          // the first screen really needs (app shell, auth guard, toasts, query-client
          // persistence) or that has no chunk of its own.
          if (id.includes('node_modules/')) {
            return 'vendor-misc'
          }

          // App code: Rollup splits it by entry points (TanStack route chunks)
          return undefined
        },
      },
    },
  },
  plugins: [
    TanStackRouterVite({
      routesDirectory: './app/routes',
      generatedRouteTree: './app/routeTree.gen.ts',
      // Matched against each file or directory NAME under routes/. Non-route neighbours (tests,
      // `components/`, PascalCase components, `use-*` hooks, every `.ts` helper) would each warn "does
      // not export a Route" on every build. So a route file must be a lower-case `.tsx`.
      routeFileIgnorePattern:
        '^(__tests__|components)$|\\.(test|spec)\\.tsx$|^([A-Z]|use-).*\\.tsx$|\\.ts$',
      // Auto-split each route's component/loader into its own lazy chunk so the
      // entry graph no longer statically imports all 30 routes (which pulled
      // codemirror/recharts/markdown/etc. into the eager modulepreload set →
      // ~3.2 MB parsed on first paint → 9 s dashboard + main-thread jank).
      autoCodeSplitting: true,
    }),
    // Lingui macro BEFORE the React Compiler: compiler-first rewrites <Trans> children, so the
    // macro hashes a different message id and the catalog lookup falls back to the source text.
    react({
      babel: {
        plugins: ['@lingui/babel-plugin-lingui-macro', ['babel-plugin-react-compiler', {}]],
      },
    }),
    lingui(),
    tailwindcss(),
    tsConfigPaths(),
    bookmarkletPlugin(),
    VitePWA({
      // autoUpdate: the SW updates itself in the background, without a prompt
      registerType: 'autoUpdate',

      // script: the plugin generates a separate registerSW.js and loads it with
      // <script src="/registerSW.js"> in index.html.
      // Passes the prod CSP `script-src 'self'` with nothing inline, no nonce required.
      // Does not use virtual:pwa-register, which avoids Rollup resolver problems in a
      // pnpm workspace (zod is not hoisted to the root node_modules).
      injectRegister: 'script',

      // The SW is off in dev: no stale cache during development
      devOptions: { enabled: false },

      // The webmanifest in public/ already has every field we need.
      // manifest: false, so the plugin does NOT generate a duplicate.
      manifest: false,

      workbox: {
        // After the code split the largest chunk is < 2 MiB, so the limit went from
        // 5 MiB down to 2 MiB. That is also the workbox default; it is explicit here
        // to document the intent.
        maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,

        // Precache only the static frontend assets (hashed names are immutable)
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,webmanifest}'],

        // SPA fallback: every navigation request → index.html,
        // TanStack Router resolves the route on the client
        navigateFallback: '/index.html',

        // Do NOT intercept /api/*: auth and data must not be served from a navigation
        // cache. (This limits the navigation fallback only; XHR/fetch GETs to /api/*
        // from the SPA are not navigations and bypass the SW separately: see
        // runtimeCaching below, which no longer has ANY rule for /api/*.)
        navigateFallbackDenylist: [/^\/api\//],

        // Delete outdated caches when the SW updates.
        // IMPORTANT: this cleans only the versioned PRECACHE caches (workbox-precache-*,
        // whose name changes on every build). Runtime caches with a fixed name
        // (media-cache) are NOT affected: they live until deleted explicitly (logout,
        // see app/lib/use-logout.ts) or until `expiration` runs out. api-cache no
        // longer exists as a runtime cache at all, so what users already accumulated
        // is cleaned by a separate explicit step: see importScripts below.
        cleanupOutdatedCaches: true,

        // The SW takes control of all clients at once (including a page ALREADY LOADED
        // mid-session), paired with skipWaiting below.
        //
        // This is LEFT as is on purpose (not disabled). The reasoning, from the PR
        // "fix(web): stop routing API requests through the service worker":
        //   1. app/client.tsx is deliberately built around this pair:
        //      controllerchange → a full `window.location.reload()`
        //      (app/lib/sw-reload.ts, unit tests cover the decision) plus
        //      `vite:preloadError` → the same forced reload (app/lib/preload-reload.ts).
        //      Disabling clientsClaim would leave old tabs running a stale JS bundle
        //      until the next navigation (undermining registerType: 'autoUpdate') and
        //      also BREAK that tested mechanism, which is designed for a claim
        //      mid-session.
        //   2. The path that REALLY caused the 16.7s stall (see the PR) is /api/* GET
        //      through api-cache. With it removed, the only routes the SW still
        //      intercepts (respondWith) are the precache (JS/CSS/HTML, navigations) and
        //      media-cache (cross-origin images/PDF from S3/R2). The first is covered by
        //      item 1 (a forced reload instead of a stall). The second is low-frequency
        //      (lazy loading on demand, not 5 parallel calls on every app mount as
        //      /api/* was) and degrades softly (an image does not load at once; it does
        //      not block the whole UI the way stalled /api/* data did).
        clientsClaim: true,

        // The new SW activates without waiting for tabs to close
        skipWaiting: true,

        // An addition to the generated sw.js: a verbatim copy of the activate handler that deletes
        // the `api-cache`/`media-cache` LEFT on devices + the related
        // `workbox-expiration` IndexedDB records (the rules for these caches were
        // removed/narrowed below, but already installed SWs may have accumulated them:
        // see the comment in the file itself). The file lives in public/ (copied into
        // the build as is) and is loaded with importScripts() inside the generated SW,
        // the standard workbox-build mechanism for exactly this case (see its types:
        // "useful when you want to let Workbox create your top-level service worker
        // file, but want to include some additional code").
        //
        // security HIGH-1 (task-scan-cache-leak round 2, security-review PR #479): the
        // NAME of this file MUST be versioned on every change of its BEHAVIOUR (now v2;
        // the next is v3, and so on), and this value is updated in the SAME commit. The
        // file path falls under the nginx rule `*.js → immutable, 1y` (see the header of
        // the file itself), and the SW is registered without `updateViaCache` (default
        // 'imports'), so importScripts() imports go through the ORDINARY HTTP cache
        // and not always to the network, unlike sw.js itself.
        // An edit of THIS file under the SAME name is invisible to a device that has
        // cached the old body for a year: checked live in prod (v1 without a rename
        // reached no device at all). A rename is a guaranteed cache miss (the new URL
        // never resolved to a cached record), so delivery is guaranteed.
        importScripts: ['/sw-purge-v2.js'],

        // The matching rules live in app/lib/pwa-runtime-caching.ts, with the details
        // (including why there is no /api/* rule any more) and the regression test
        // pwa-runtime-caching.spec.ts.
        runtimeCaching: pwaRuntimeCaching,
      },
    }),
  ],
})
