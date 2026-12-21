# Fjäder

Fjäder (repository `fjader`) is an open-source, local-first writing app for novels, short stories, manuscripts and scripts. It runs as an installable web app (PWA) on phones and desktops, works offline, exports the formats publishers and productions expect, and lets the writer work with AI models through their own OpenRouter key.

**Status:** being built. The app shell, tool chain and CI are in place. Three technical spikes have run (`docs/spikes/results/`); their phone checks are still open. The first phase, the prose-writing MVP, is specified as work packages in `docs/specs/`.

**Licence:** AGPL-3.0 (see `LICENSE`).

**Start here:** `docs/PLAN.md`, then `docs/specs/README.md`. The research behind the plan is in `docs/research/`.

## Development

You need [Bun](https://bun.sh) at the version named in `package.json` (`packageManager`).

```sh
bun install                 # install dependencies (CI uses --frozen-lockfile)
bun run dev                 # development server
bun run build               # production build into dist/
bun run preview             # serve dist/ with scripts/serve.ts (PORT, default 8080)
```

Checks, as CI runs them on every pull request:

```sh
bun run lint                # Biome lint and format check (bunx biome check --write . fixes)
bun run check:imports       # the import rule of docs/specs/architecture.md section 3
bun run check:playwright    # Playwright in package.json, bun.lock and the CI container agree
bun run typecheck           # tsc --noEmit
bun run test                # unit tests (bun test), next to the code as *.test.ts
```

Browser tests run against the production build, so build first. The update-flow tests also need a second build with another build id in `dist-b/` (`FJADER_BUILD_ID=second bun run build:second`). They need Playwright's browsers (`bunx playwright install chromium webkit`):

```sh
bun run test:e2e            # tests/e2e/*.e2e.ts in Chromium and WebKit
bun run test:perf           # tests/perf/*.perf.ts, the budgets of docs/PLAN.md section 6
```

Budget results are written to `tests/perf/results/`.

The layout of the repository, the import rule and the tool chain are described in `docs/specs/architecture.md` section 3.

## Self-hosting

Fjäder is static files plus a small Bun server (`scripts/serve.ts`); writers' projects stay in their browsers, so the server stores nothing. CI publishes a container image for every app change on `main`, `ghcr.io/christopherklint97/fjader:sha-<commit>` (linux/arm64). Run it with `compose.yaml` behind any HTTPS reverse proxy:

```sh
install -m 600 .env.example .env   # set FJADER_PORT (loopback port) and FJADER_URL (HTTPS address)
./scripts/deploy.sh --wait         # pull main's image, start it, check it; prints the rollback command
./scripts/deploy.sh --rollback     # put the previous image back
```

`docs/hosting.md` covers the host's requirements, the cache headers, why the address should never change, and serving `dist/` from a static host instead.
