# ============================================================
# Landing SPA builder
#
# Architecture decision: same as apps/web/Dockerfile — builder stage only.
# The nginx/Dockerfile COPYs --from=landing-builder dist/ to serve the landing
# page under cheekycheese.tech.
#
# No VITE_API_URL: the vacancy list and both public forms call the API through
# the same-origin /api proxy on cheekycheese.tech (nginx).
# ============================================================
FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@7.32.4 --activate

WORKDIR /app

# Optional: set a deterministic build version for cache busting.
ARG VITE_BUILD_VERSION=
ENV VITE_BUILD_VERSION=$VITE_BUILD_VERSION

# Cloudflare Turnstile site key of the contact and vacancy-apply forms, baked
# into the landing bundle at build time. A build whose forms must work needs a
# real key: without a token the forms refuse to submit. Kept in
# sync with the equivalent ARG in nginx/Dockerfile's landing-builder stage
# (the actual stage used by the production build in deploy.yml) — this file
# is a standalone build path for local/manual landing-only builds.
ARG VITE_TURNSTILE_SITE_KEY=
ENV VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY

# Workspace manifests first (layer-cache dependency install).
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/landing/package.json ./apps/landing/

RUN pnpm install --frozen-lockfile

COPY packages/shared/ ./packages/shared/
COPY apps/landing/ ./apps/landing/
COPY tsconfig.base.json lingui.config.ts ./

# Build @crm/shared (landing may import shared types for forms/validation).
# i18n (spec 2026-09-19): compile Lingui catalogs into packages/shared/src/i18n/locales/*/messages.ts
# (gitignored) BEFORE the shared build, so dist carries them and the Vite plugin finds lingui.config.ts.
RUN pnpm i18n:compile
RUN pnpm --filter @crm/shared build

# Build Landing SPA — outputs to apps/landing/dist/.
RUN pnpm --filter @crm/landing build
