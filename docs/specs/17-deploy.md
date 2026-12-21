# Package 17: Deploy

## Goal

Every commit on `main` that changes the app is built once, by CI, into a container image that serves the app with the cache headers of `architecture.md` section 11. The owner's server pulls that image and runs it, reachable only on the owner's private network over HTTPS. This is the hosting decision of 2026-12-21 (decision 1 in `README.md`): self-hosted for now, public hosting later.

## User-visible behaviour

The app is reachable at one HTTPS address on the owner's private network. A new version reaches an open app through the update flow of package 02.

## Why the origin matters

Everything a writer stores lives in the browser under the app's **origin** (scheme, host and port). If the app later moves to another origin, the projects do not move with it: each writer would have to export backups from the old address and restore them at the new one. The permanent address should therefore be a domain the project controls, so that the host behind it can change without the origin changing.

Two addresses to avoid as the permanent origin for that reason:

- `<user>.github.io/<repository>/`: the origin is shared with every other site of the same account, and any of them could read the stored projects.
- a host's own subdomain (`*.pages.dev` and the like): the origin belongs to the host.

**The private address is not the permanent origin.** When public hosting arrives, the app will live at a different origin, and nothing stored at the private address follows it. Anyone who stores real work at the private address must move it by exporting a backup there and restoring it at the public address. Package 13 is what makes that possible: a backup holds the whole project, and restoring it creates the project at the new origin. The release notes for the move must say so, and the move should happen before more than the owner stores work in the app.

## Contracts provided

**The image.**

- `Dockerfile`, multi-stage. The build stage installs dependencies before copying the source (so the dependency layer is reused when only source changes), takes the build id as the build argument `FJADER_BUILD_ID`, and runs `bun run build`. The runtime stage is Bun's slim image with only `dist/`, `scripts/serve.ts` and `scripts/check-deploy.ts`, runs as a non-root user, starts `bun scripts/serve.ts dist`, and listens on `PORT` (default `8080`). It has a `HEALTHCHECK` that fetches `/healthz` with the image's own Bun.
- The server is `scripts/serve.ts` from package 00, unchanged in behaviour: the same file serves the tests and production, so the header table is implemented once. For production it also compresses responses with gzip when the request accepts it (HTML, JavaScript, CSS, JSON, the manifest and `.wasm`), sends `Vary: Accept-Encoding`, and keeps compressed bodies in memory. HTTPS is terminated in front of the container by whatever the server already uses for its private network; the container serves plain HTTP on its port.
- Labels: `org.opencontainers.image.source` (the repository), `org.opencontainers.image.revision` (the commit) and `org.opencontainers.image.licenses` (`AGPL-3.0-only`).

**CI.** The `release` job of `.github/workflows/ci.yml` (package 00) becomes the image job. It runs on pushes to `main` only, and is skipped for docs-only changes. It does not run any test suite again; those passed on the pull request.

- Runner: arm64. The image is built for `linux/arm64` only.
- `permissions: contents: read, packages: write` on this job only. It logs in to `ghcr.io` with the workflow's own `GITHUB_TOKEN`; no other credential exists.
- Builds with Buildx and pushes `ghcr.io/<owner>/fjader:sha-<commit>`, where `<commit>` is the first 7 characters of the commit hash, the same as the build id. No moving tag is needed; the server chooses which `sha-` tag to run.
- Docker layer cache: `cache-from` and `cache-to` a registry tag `ghcr.io/<owner>/fjader:buildcache` with `mode=max`. Only `main` writes it, which is the only place the job runs.
- Concurrency: one group per commit, as for every job on `main`.

**On the server.** The repository ships what the server needs; the server keeps its own environment file next to them, which is not in the repository.

- `compose.yaml`: one service, `fjader`, using `image: ghcr.io/<owner>/fjader:${FJADER_TAG}`, `restart: unless-stopped`, a read-only root file system, the published port bound to `${FJADER_BIND}:${FJADER_PORT}:8080` so that only the private network or a local reverse proxy reaches it, and the image's health check.
- `scripts/deploy.sh`:
  - `deploy.sh [--wait] [<tag>]` deploys `<tag>` (default: `sha-` plus the first 7 characters of the commit at the tip of `origin/main`). It records the tag now running as a rollback point (the last five are kept in a local history file), pulls the new image, runs `docker compose up -d`, and with `--wait` polls `/healthz` until it answers 200 with the expected build id, for at most 60 seconds. It then runs `scripts/check-deploy.ts` from inside the image against the HTTPS address in `FJADER_URL`. If either fails, it deploys the rollback point again and exits non-zero.
  - `deploy.sh --rollback [<tag>]` deploys the given earlier tag, or the most recent rollback point, and waits for health the same way.
  - It never needs a database snapshot: the server holds no writer data, which lives only in writers' browsers.
- `/healthz` is the health endpoint: 200, `Cache-Control: no-store`, `{ "buildId": "…" }`.

**`scripts/check-deploy.ts <url>`** fetches the running site and fails unless all of the following hold. It runs on the server after each deploy, because CI cannot reach the private network. If the app is later also published somewhere CI can reach, the same script runs from CI there.

1. `index.html` contains the build id of the commit being deployed, and so does `/healthz`.
2. A request for `/assets/does-not-exist.js` returns status 404 and a body that is not the app shell.
3. The `.wasm` file is served as `application/wasm`.
4. Every file in the build's precache list returns 200.
5. `index.html` has `Cache-Control: no-store`, `sw.js` has `no-cache`, a file under `/assets/` has `immutable`, and the 404 has `no-store`.
6. No response carries `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`.
7. The address is HTTPS and its certificate is valid (the runtime's default verification; there is no option to skip it). The only exception is a `localhost` URL, which the script accepts over plain HTTP for local runs.

**`docs/hosting.md`**, host-agnostic, for anyone who runs their own copy: the three requirements of `architecture.md` section 11, the header table, the warning about origins above, how to run the published image with `compose.yaml` behind any HTTPS reverse proxy, and how a static host that reads `public/_headers` (Cloudflare Pages, Netlify) or one that does not (GitHub Pages, where check 5 does not apply) can serve `dist/` instead. It names no particular server, network or address.

## Contracts consumed

- Package 00: the workflow and its `release` job, the plan step, `scripts/serve.ts`, the build id.
- Package 02: `public/_headers`, `public/404.html`, the precache list.
- Package 13: backup and restore, for the move to the public origin.

## Data model changes

None.

## Acceptance criteria

1. A merge to `main` that changes application code produces exactly one image, `ghcr.io/<owner>/fjader:sha-<commit>`, for `linux/arm64`, and the run contains no lint, unit, end-to-end or performance step.
2. A docs-only merge builds and pushes nothing.
3. Running the image locally with `docker run` and requesting `/healthz` returns the commit's build id; `scripts/check-deploy.ts` against its `localhost` URL passes.
4. The checks of `scripts/check-deploy.ts` are unit-tested against `scripts/serve.ts` with deliberately wrong configurations: a server that returns the shell for missing files, a wrong MIME type for `.wasm`, a stale `index.html`, a missing header, and a COOP header. Each makes the script fail.
5. `deploy.sh --wait` with a tag whose `/healthz` never reports the expected build id (simulated with a wrong tag) rolls back to the previous tag and exits non-zero; with a good tag it exits 0 and the site serves that build. `deploy.sh --rollback` returns to the previous tag. Tested on a local Docker host with a throwaway compose project, and the run recorded in the pull request.
6. A second build of the same commit with no source change reuses the dependency layers from `:buildcache` (the job log shows them as cached).
7. With the site open on build A in a browser, deploying build B and then hiding and showing the page loads build B, and no document ever loads files from two builds. Done once by hand on a desktop browser and recorded in the pull request; the same check on an installed phone app is an open phone check (`README.md`) that gates the first release to writers.
8. Rolling back to an earlier tag works, and a project already migrated by a newer build is then refused by the older build with the "newer version" message and is not modified (`architecture.md` section 5).
9. No credential other than the workflow's `GITHUB_TOKEN` is used in CI, and none appears in the workflow file, logs, the image or its labels. The image contains no `.env` file, no `.git` directory and no source outside `dist/` and the two scripts.
10. Pull requests, including those from forks, cannot push images: the job runs only for pushes to `main`.

## Performance budgets

- The image job takes at most six minutes with a warm layer cache.
- Contributes to cold open: `scripts/check-deploy.ts` records the transfer size of the initial files (the shell, the entry script and style, the storage worker and the SQLite WASM file) with the server's compression. The total must not exceed 1.2 MB compressed; Spike B measured 408 KB for the WASM file and 122 KB for a worker bundling Yjs.
- The pull request records the image's compressed size.

## Accessibility and mobile

None beyond a valid HTTPS certificate on the address, which installation to a home screen requires.

## Out of scope

Public hosting and its domain (a later decision; the move goes through backup and restore). Preview deployments for pull requests. Deploying from CI to the server. Analytics and error reporting. A marketing site. Any server component beyond the static server.

## Dependencies

Packages 00 and 02. Package 13 must be merged before anyone other than the owner stores work at the private address.
