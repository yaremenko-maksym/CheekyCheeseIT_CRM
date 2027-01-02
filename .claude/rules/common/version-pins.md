---
paths:
  - '**/package.json'
  - 'pnpm-lock.yaml'
  - 'pnpm-workspace.yaml'
  - '.nvmrc'
  - '.node-version'
  - 'docker-compose*.yml'
  - '**/Dockerfile*'
  - '.github/workflows/**'
---

# Rule: Version pins (canonical)

**Status:** Path-scoped (loads with package manifests, the lockfile, Node pins, Docker files, workflows). `pnpm add` or a bump through Bash triggers no load: read this file by hand first.
**Applies to:** All agents and contributors

> Rationale: `docs/architecture/rules-rationale/version-pins.md`

---

## The rule

Single source of truth for versions. **Do not duplicate in agent docs / README / package.json
comments** — link here.

### Runtime

- **Node:** 22 LTS (strict; raised 2026-09-19 for Lingui 6 — ESM-only, requires ≥ 22.19). Not 24.
  **Two things rest on this pin, not one:** `require(esm)` is available only from **22.12**, and
  `@rgrove/parse-xml` (below) resolves in `apps/api` through nothing else. A drop to Node 20 breaks
  both, and the second one breaks at runtime rather than at install.
  **One exception:** the `landing-builder` stage of `nginx/Dockerfile` runs the Node of the Playwright
  image (26).
- **pnpm:** 7.32.4 (strict). The `landing-builder` stage of `nginx/Dockerfile` also names the version, with
  a pinned sha512, because its image has no corepack. A pnpm bump changes both in the same PR as
  `packageManager`; `test-landing-playwright-image.sh` fails when that file and `packageManager` differ.

### Frontend

- **Vite:** `^6.4` (NOT 7.x).
- **TanStack Router** `1.170.46` + **`@tanstack/router-plugin`** `1.168.48` — **peer-matched pair,
  EXACT-pinned**. The plugin `peerDependencies` = react-router `^1.170.46`, i.e. the plugin number
  deliberately LAGS the lib — they do NOT match by number. Do NOT bump them separately and do NOT
  convert to a caret range; on upgrade, derive the pair anew from
  `npm view @tanstack/router-plugin peerDependencies`. A mismatch = a peer conflict in pnpm + broken
  route types (route `from` paths).
- **Tailwind:** v4 (CSS-first config, `@import "tailwindcss"` + `@theme inline`).
- **tw-animate-css:** v2 (needed for shadcn animations after the migration to Tailwind v4).
- **React (`apps/web`):** `react` / `react-dom` / `react-is` `^19.3`, `@types/react` / `@types/react-dom`
  `^19.3`. `react-is` is a direct dependency because `recharts` needs it as a peer at the React major
  (pnpm 7 does not install peers; the hoisted 17.x does not recognise React 19 elements).
  **`apps/landing` stays on React 18**; its `tsconfig.json` `paths` pin `react` / `react-dom` types to its
  own 18 copies, so shared deps' `.d.ts` do not pick up the hoisted 19 types. `apps/web/tsconfig.json`
  does the same in reverse (pins to web's 19 types): deps with no `@types/react` peer (cmdk,
  react-phone-number-input, `@tanstack/react-router`) otherwise resolve pnpm's hidden hoist, which can
  hold the 18 copy. At runtime, `pnpm.packageExtensions` gives `country-flag-icons` an optional `react`
  peer: it imports `react` with no peer declared, and the hidden hoist handed web a React 18 element.
- **React Compiler:** `babel-plugin-react-compiler` `^1.0`, in `@vitejs/plugin-react`'s Babel list
  **after** `@lingui/babel-plugin-lingui-macro` (compiler-first changes `<Trans>` message ids) in both
  `vite.config.ts` and `vitest.config.ts`. Lint: `eslint-plugin-react-hooks` `^7.1` (ships the compiler rules).
- **`@base-ui/react`:** `1.9.0`, EXACT-pinned in `apps/web` (the `Drawer` behind `ui/bottom-sheet.tsx`:
  snap points, swipe dismissal, virtual-keyboard provider). A bump re-runs
  `components/ui/__tests__/responsive-sheet.test.tsx` and a phone check of the sheet.
- **`motion`:** `^12.43.0` (`apps/web`; replaced the direct `framer-motion` dependency). Import from
  `motion/react` and render `m.*` under the root `<LazyMotion features={domMax} strict>`; ESLint bans
  `framer-motion` and the `motion` named export. `motion` depends on `framer-motion` of the same
  12.x, so that package stays in the lockfile as a transitive dependency. `apps/landing` still uses
  `framer-motion` directly.

### Backend

- **NestJS:** 11 (current LTS).
- **Fastify:** `^5.12.6` — forced via `pnpm.overrides` (conflict with `@fastify/helmet`).
- **Drizzle ORM:** `^0.45.0` + a compatible Drizzle Kit.
- **Zod:** v4 (NOT v3 — `.transform` / `.parse` syntax differs).
- **standardwebhooks:** `1.1.1` EXACT — signature semantics are protocol-critical and this version is
  verified against the meeting-recorder extension. Do not use a range.
- **`@rgrove/parse-xml`:** `5.0.0` EXACT (ISC) — the XML parser behind job-sourcing feed ingestion.
  Exact because the adoption verdict rests on one fact a minor release could remove: the library never parses a `<!DOCTYPE>` internal subset, so XXE/entity expansion are unreachable. Read the changelog before any bump; do not bump on green CI. **Two options are pinned by the wrapper, not by config**
  (so do not go looking for them in a config file): `ignoreUndefinedEntities` stays **`false`** — a
  drift gate, since `true` makes a feed with an undefined entity parse "successfully" into a literal
  `&x;` — and `resolveUndefinedEntity` is **never supplied**, that being the only route by which
  entity content can enter. **Recheck 2027-04-20**, or immediately on any advisory. ADR:
  `docs/architecture/2026-10-20-xml-parser-dependency-review.md`.

- **`fast-check`:** `4.11.1` EXACT, `apps/api` devDependency (the finance split and payout property
  specs, PR #1829). The specs run with a fixed seed and a fixed run count, so a CI failure replays
  locally; a different version can draw other cases from the same seed. Bump only by itself, and
  re-run the property specs after the bump.
- **`undici`:** 7.x, `apps/api`: the connection guard of the vacancy collector (`guardedFetch`). Not 8.x while
  Node is 22: the built-in `fetch` of Node 22 is undici 6, and undici 8 no longer accepts its handlers as a
  `dispatcher`. `guarded-fetch.spec.ts` runs the real pair.

### Standing advisory overrides

Root `pnpm.overrides` holds more entries than this file names. List them all with
`node -p "Object.keys(require('./package.json').pnpm.overrides).join('\n')"`. Recorded here (ranges live
in `package.json`):

- **`vite`:** no override any more. The floor for GHSA-698v-4r3x-3vcv is the `^6.4.6` specifier of `apps/web`
  and `apps/landing`: never lower it, and raise both together. After any lockfile change,
  `grep '^  /vite/' pnpm-lock.yaml` must show 6.x at or above that floor only (`vitest` alone accepts
  any `^6`, `^7` or `^8`).
- **`es-toolkit`:** GHSA-mc5p-3gj7-h877 (high, `compat` `template`). In the `apps/web` bundle through
  `recharts` only. Drop it when `npm view recharts@<locked version> dependencies.es-toolkit` shows a floor
  at or above the override's floor.

### Infra

- **PostgreSQL:** 16-alpine (Docker Compose).
- **Playwright:** one version for `apps/e2e`, `apps/landing` and the image tag of the `landing-builder`
  stage in `nginx/Dockerfile` (`mcr.microsoft.com/playwright:v<version>-noble`: the image holds the
  browsers of that version only). Bump all of them in one PR; `test-landing-playwright-image.sh` fails when
  the tag and `pnpm-lock.yaml` differ.

### i18n

- **`@lingui/*`:** `5.9.5` EXACT, **one version** across `@lingui/core`, `@lingui/react`,
  `@lingui/cli`, `@lingui/vite-plugin`, `@lingui/babel-plugin-lingui-macro` (peer-matched-pair
  discipline, like TanStack Router above). **NOT `6.7.0`** — why: Lingui 6 is ESM-only +
  `moduleResolution: Node` in `apps/api` / `packages/shared` does not resolve its types (TS2307); and
  moving api/shared to `node16` is blocked by the dual-package types of `drizzle-orm@0.45.2`.
  **Condition for upgrading to 6:** Drizzle with a single `.d.ts` (no dual CJS/ESM types) OR
  `apps/api` + `packages/shared` moved to `module: node16`.

### Type checking

- **`tsc-rs`:** `0.8.0` EXACT, root devDependency. It runs **only** the `typecheck` script of every
  package (`tsc-rs --noEmit`). It is an experimental, LLM-written Rust port of TypeScript 7
  (`pingdotgg/ts-rust`); its output matched `typescript@7.0.2` on this repo. `typescript` `^5.9.3`
  stays for emit (`nest build`, `@crm/shared` / `@crm/inference` builds), typescript-eslint,
  Vitest, Stryker and the IDE.
  - Its postinstall is disabled (`pnpm.neverBuiltDependencies`); the JS launcher still works. Do
    not remove that entry.
  - TS 7 removed `moduleResolution: node10`, which the CommonJS emit configs still need under 5.9.
    So `apps/api`, `packages/shared` and `packages/inference` type-check through
    `tsconfig.typecheck.json` (`module: preserve`, `moduleResolution: bundler`, `types: ["node"]`).
    (`module: commonjs` with `bundler` breaks drizzle-orm's dual types.) So an error that only
    CommonJS emit reports (`import.meta`, TS1343) passes `typecheck`. The TS 5.9 build (`pnpm build`,
    run in CI before `typecheck`) still fails on it, so CI catches it. Locally, pre-push does not.
  - Do not add `--fast`: its output can depend on the machine's core count.
  - Bump only after the same `pnpm typecheck` passes, and a known type error in each package is
    reported the same as by `tsc` 5.9.
  - Fallback if it misbehaves: `typescript@7.0.2` installed under an alias (its bin is also `tsc`,
    so call `node_modules/<alias>/bin/tsc`). It is about 3× slower here, but it is Microsoft's.

## Forbidden / risky overrides

- **Do NOT add** `pnpm.overrides` for `@tanstack/router-*` packages — it breaks the build (previous incident).
- **Do NOT update Vite to 7.x** without a separate Architect dispatch (breaking change for `@tanstack/router-plugin`).
- **Do NOT change the Node major version** without an explicit DevOps task + CI matrix update.
- **Do NOT replace Fastify with Express** in the API — `@nestjs/platform-fastify` baseline + helmet/CORS integration.
- **Do NOT widen `@rgrove/parse-xml` to a range, and do NOT bump it on green CI** — the pin carries a
  security verdict that green CI does not re-derive. Node ≥ 22.12 is a hard floor inside the Node 22 line.

## Why these pins

One line each (Vite 6 vs 7, TanStack match, Fastify override, Node 22, parse-xml falsifiable pin): rationale file.

## Related rules

- `.claude/rules/common/git-policy.md` — changing pins requires a separate commit with `vision:` for the CI matrix.
- `.claude/rules/common/zone-of-write.md` — `package.json` overrides — DevOps zone (not Coder).
