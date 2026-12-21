# Hosting Fjäder

Fjäder is a static web app: every writer's projects live in their own browser, and the server only hands out the app's files. Any host that meets the three requirements below can serve it. This page is for anyone who runs their own copy.

## What the host must do

1. **Serve the files over HTTPS.** Browsers allow a service worker, persistent storage and installation to the home screen only on a secure origin. (`localhost` counts as secure, for trying it out.)
2. **Answer a missing file with a real 404**, never with the app shell (`index.html`). A host that answers every unknown path with the shell breaks the update check, which must be able to tell a missing file from a present one.
3. **Serve `.wasm` as `application/wasm`.** The storage engine (SQLite compiled to WebAssembly) does not load otherwise.

Nothing else is required for correctness: the service worker keeps every build's files together and never mixes two builds (`docs/specs/architecture.md`, section 11).

## Cache headers, where the host allows them

These are a second layer of protection against stale files. `public/_headers` carries them in the format Cloudflare Pages and Netlify read, and the bundled server (`scripts/serve.ts`) applies the same file.

| Path | Header |
|---|---|
| `/assets/*` (hashed names) | `Cache-Control: public, max-age=31536000, immutable` |
| `/`, `/index.html` | `Cache-Control: no-store` |
| `/sw.js`, `/manifest.webmanifest` | `Cache-Control: no-cache` |
| any 404 | `Cache-Control: no-store` |

Do not send `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`: the app is built not to need cross-origin isolation (`docs/specs/architecture.md`, section 2), and the deploy check treats them as an error.

## Choose the address once

Everything a writer stores is kept by the browser under the app's **origin**: its scheme, host name and port. If the app moves to another address, the projects stay behind at the old one, and each writer has to export a backup there and restore it at the new address.

So pick an address you can keep, on a domain you control, so that the host behind it can change without the address changing. Avoid:

- `<user>.github.io/<repository>/`: that origin is shared with every other site of the same account, and any of them could read the stored projects.
- A host's own subdomain (`*.pages.dev`, `*.netlify.app` and the like): the origin belongs to the host, not to you.

If you do move, tell your writers to make a backup at the old address first, and to restore it at the new one.

## Run the published container image

Every change to the app on `main` is built into a container image for `linux/arm64`, published as `ghcr.io/christopherklint97/fjader:sha-<commit>`. The image serves the app with the headers above on port 8080 over plain HTTP; put any HTTPS reverse proxy in front of it (Caddy, nginx, Traefik, a tunnel). For another architecture, build the image yourself with the `Dockerfile` in the repository:

```sh
docker build --build-arg FJADER_BUILD_ID="$(git rev-parse --short=7 HEAD)" -t fjader:latest .
```

To run it with the repository's `compose.yaml`, in a checkout of the repository:

```sh
install -m 600 .env.example .env          # then set FJADER_PORT and FJADER_URL
docker pull ghcr.io/christopherklint97/fjader:sha-<commit>
docker tag ghcr.io/christopherklint97/fjader:sha-<commit> fjader:latest
docker compose up -d
curl http://127.0.0.1:<FJADER_PORT>/healthz   # {"ok":true,"buildId":"<first 7 characters of the commit>"}
```

`compose.yaml` publishes the container on the host's loopback address only, at `FJADER_PORT`; point the reverse proxy at `http://127.0.0.1:<FJADER_PORT>`. The container runs as a non-root user with a read-only file system and small resource limits; it stores nothing.

`scripts/deploy.sh` does the same for the checkout of `main` and checks the result: it waits for the image of the current commit, keeps the previous image as a rollback point, starts the new one, waits until `/healthz` reports the new build, and runs `scripts/check-deploy.ts` against `FJADER_URL`. If a check fails, it exits non-zero and prints the command that puts the previous image back (`./scripts/deploy.sh --rollback <tag>`); it does not roll back by itself. `./scripts/deploy.sh -h` lists its options; `./scripts/deploy.sh --rollback` returns to the newest rollback image.

To check any deployment by hand (it needs the build being served, in `dist/` or given with `--dist`):

```sh
bun scripts/check-deploy.ts https://your.address.example
```

## Serve `dist/` from a static host

`bun run build` writes the app to `dist/`. Any static host that meets the three requirements can serve that directory:

- **Cloudflare Pages, Netlify** and other hosts that read `_headers` apply the cache headers from `dist/_headers` by themselves. Make sure the host is not set to answer unknown paths with `index.html` (a "single-page app" fallback); the app does not need one.
- **GitHub Pages** cannot set headers, so the cache-header table does not apply there; the app is still correct, because the service worker does not rely on it. It does answer missing files with a real 404. Mind the origin warning above: serve it on your own domain, not under `<user>.github.io`.
