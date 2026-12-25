# Self-Hosting Guide

This guide covers running Owlgarth Finances from the published release images
(`ghcr.io/owlgarth/finances-backend`, `ghcr.io/owlgarth/finances-ui`) with the
compose file in [`prod/`](../prod/docker-compose.yml). For local development
see [Quick Start](../README.md#quick-start).

One caveat up front: the stack ships no TLS termination and no domain routing.
That layer is deliberately deferred (see
[TLS and the reverse proxy](#tls-and-the-reverse-proxy-deferred)); on a LAN or
VPN the quick start below is the whole story, and a public HTTPS deployment
fronts the stack with your own reverse proxy.

## Prerequisites

- Docker and Docker Compose (v2 - `docker compose`, with a space).
- A published release tag: `APP_VERSION` must name a `vX.Y.Z` tag that exists
  on the GHCR packages
  ([finances-backend](https://github.com/Owlgarth/finances/pkgs/container/finances-backend),
  [finances-ui](https://github.com/Owlgarth/finances/pkgs/container/finances-ui)).
  Tags are cut by the release pipeline and both amd64 and arm64 images are
  published per tag (see [Releasing](workflow.md#releasing)).
- A clone of this repository: the compose file and the `.env` template live
  in `prod/`.

## Quick start

```bash
git clone https://github.com/Owlgarth/finances.git
cd finances/prod
cp .env.example .env   # .env is gitignored (*.env); real secrets live here
# edit .env: replace every change-me-* secret, pin APP_VERSION to a published tag
# also set API_URL if you browse from another machine (see below)
docker compose up -d
docker compose ps      # 7 long-running services; storage-init chowns once and exits 0
```

Open `http://<server-host>:80` (or the port you set in `UI_PORT`) and register
the first account - it becomes the owner of a workspace with starter fixtures
(see [Starter & Demo Fixtures](../backend/README.md#starter--demo-fixtures)).

On every boot the backend entrypoint migrates the database, seeds the currency
catalog and legal documents, creates the storage buckets, collects static
files and compiles translations - each step idempotent, so restarts and
upgrades are safe. The one-shot `storage-init` service exists only to fix
storage-volume ownership on first start and needs no attention.

## Configuration

The complete template with inline comments is
[`prod/.env.example`](../prod/.env.example); this section is the highlights.

### Secrets

Five placeholders must change before any real use: `SECRET_KEY` and
`JWT_SECRET_KEY` (two different random 64-character strings),
`POSTGRES_PASSWORD`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`.

### Origins that must match the real deployment

`ALLOWED_HOSTS` (the names the API answers on), `CORS_ALLOWED_ORIGINS` (the
exact origin the UI is served from, scheme included) and `FRONTEND_URL` (the
frontend origin the backend uses when building links back to the UI, for
example in emails) are placeholders for the project's own domain. They must
match where browsers actually reach your deployment - a mismatch surfaces as
CORS errors or rejected requests, not as a clear configuration warning.

`API_URL` is the browser-facing half of the same rule: the URL the SPA
calls. It must be one the browser can actually reach - see
[The ui image and API_URL](#the-ui-image-and-api_url).

### Email

Leave `EMAIL_HOST` empty and the backend prints emails to the `api` container
logs - fine for a first look, but account verification needs a real relay:
fill `EMAIL_HOST`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD` (ports and TLS
flags are in the template).

### Legal documents (GDPR)

`LEGAL_OPERATOR_NAME`, `LEGAL_OPERATOR_TYPE`, `LEGAL_CONTACT_EMAIL`,
`LEGAL_CONTACT_ADDRESS`, `LEGAL_JURISDICTION` feed the seeded privacy policy
and terms of service; see [GDPR Compliance](../README.md#gdpr-compliance).

### Everything else

`API_PORT` and `UI_PORT` are the only published host ports; `DEMO_MODE` stays
`false` on a private instance (true disables registration); data import takes
the export as a file upload capped at `DATA_IMPORT_MAX_MB` MB (default 200);
the remaining database/Redis/storage values point at compose service names and
need no changes.

## The ui image and API_URL

The SPA needs to know where the API is. At startup the `ui` container
generates `/config.js` from the `API_URL` and `DEMO_MODE` values in `.env`;
the app reads that file before the bundle loads. To change either value:
edit `.env`, then `docker compose up -d` (or `docker compose up -d ui`) -
compose recreates the container and the new values apply on the next page
load. The published image is domain-agnostic; a different URL is never a
reason to rebuild it.

When `API_URL` is unset it defaults to `http://localhost:<API_PORT>/api`
(`http://localhost:8000/api` with the default port), which only works while
the browser runs on the same machine as the server. A browser anywhere else -
on your LAN, behind your reverse proxy - needs `API_URL` set to a URL it can
actually reach, for example `http://192.168.1.10:8000/api` or the public HTTPS
URL a proxy fronts.

If your API is not reachable at the URL in `API_URL`, the SPA silently calls
the wrong backend - check the browser's network tab before suspecting your
`ALLOWED_HOSTS` or CORS setup. `CORS_ALLOWED_ORIGINS` and `ALLOWED_HOSTS`
must still match the real origin (see [Origins that must match the real
deployment](#origins-that-must-match-the-real-deployment)).

## The browser reaches the API directly

The ui image's nginx serves the static SPA and nothing else - there is no
`/api` proxy in that image - so the browser talks to the backend directly on
`API_PORT`. Whatever route a browser takes to reach `UI_PORT` and `API_PORT`
(host, scheme, port) must be consistent with `CORS_ALLOWED_ORIGINS` and
`ALLOWED_HOSTS`, and a reverse proxy must expose both separately (see
[TLS and the reverse proxy](#tls-and-the-reverse-proxy-deferred)).

In development the Vite dev server proxies nothing either - the
direct-browser posture is the same as production.

## Storage and S3_EXTERNAL_URL

Two URLs, two audiences (see [Deployment](architecture.md#deployment)):
`S3_ENDPOINT_URL` (`http://storage:9000`) is what the backend uses
server-side inside the compose network - never change it; `S3_EXTERNAL_URL`
is what gets rendered into browser-facing URLs (Django admin static files,
plus the admin's own download links for receipt attachments and receipt
photos; user-facing receipt downloads stream through the authenticated API).

The prod compose publishes no host port for storage. Until you front storage
with your reverse proxy - or publish a port yourself in an override file -
browser-facing storage URLs point at a host the browser cannot reach: the SPA
itself works (attachment and receipt downloads stream through the authenticated
API), but the Django admin loads unstyled and its storage links do not open.

The scheme matters: an `http://` `S3_EXTERNAL_URL` on an HTTPS page is blocked
by the browser as mixed content. Changing `S3_EXTERNAL_URL` needs only a
restart of the backend services - no re-collectstatic
([Deployment](architecture.md#deployment) has the details).

The `storage-data` volume behind these URLs also holds the photos of
unsaved receipts, which are kept until someone saves or deletes them (see
[Optional receipt parser](#optional-receipt-parser)).

## Optional receipt parser

Extraction is pluggable: any service implementing the
[Parser Contract](parser-contract.md) works. Point the backend at yours with
`PARSER_URL` in `prod/.env`; leave it empty and the backend reports extraction
as disabled: the create page's scan action and attachment extraction are hidden,
while receipts already stored stay reachable through the Receipts entry points,
to be checked, filled in by hand and saved, or deleted.

When the parser runs in its own compose project, it sits on a Docker
network the backend containers do not share. In the dev stack, set
`PARSER_NETWORK` in the root `.env` (next to `PARSER_URL`; documented in
`example.env`) and the dev compose attaches `api`, `worker` and `beat`
to that external network at their next recreate - no manual `docker
network connect`, and the join survives later recreates. This works
because `./dev.sh` derives the compose external-network flag from the
setting: run `docker compose up` directly with `PARSER_NETWORK` set and
that flag is never exported, so compose creates a local network of that
name instead of joining the parser's network and the backend silently
cannot reach the parser - start the stack through `./dev.sh`. The prod compose
carries the same optional network declaratively: set `PARSER_NETWORK` to
the parser network's name and `PARSER_NETWORK_EXTERNAL=true` in
`prod/.env` (both documented in `prod/.env.example`) and `docker compose
up -d` attaches `api`, `worker` and `beat` to it - a join that survives
later recreates. Unlike the dev stack there is no wrapper deriving the
external flag, so the two variables must be set together: a name without
the flag creates a local network of that name that nothing uses. Leave
both unset and the prod stack behaves exactly as before.

Receipt photos are stored before they are read, so uploading one and saving
it as a transaction by hand work whether or not a parser is configured: with
`PARSER_URL` empty, or while your parser is off, an uploaded receipt waits
(`waiting`) instead of failing. When the parser is reachable again, the `beat`
service's `resume-waiting-receipts` job - every 15 minutes - re-queues
waiting receipts for reading, oldest first, at most
`RECEIPT_RESUME_BATCH_SIZE` per run.

Unsaved receipt photos are kept until someone saves them as a transaction
(the photo then belongs to that transaction) or deletes them; nothing is
removed automatically, so the storage volume grows with the receipts queue.
Each upload is capped at 15 MB.

The remaining client knobs (`PARSER_API_TOKEN`, timeouts, retries) and
`RECEIPT_RESUME_BATCH_SIZE` (default `50`) are dev-template variables: their
defaults live in `backend/config/settings.py`, and the full list is
documented in the root `example.env`.

## Backups

The durable state lives in two named volumes: `db-data` (PostgreSQL - all
business data) and `storage-data` (receipt attachments, unsaved receipt
photos and collected static files). `redis-data` holds Celery broker/result
state only - losing it loses no business data.

Run the examples from `prod/`; the compose project name is the directory, so
the volumes are `prod_db-data` / `prod_storage-data` (check with
`docker volume ls`):

```bash
docker compose exec db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > backup-$(date +%F).sql
docker run --rm -v prod_storage-data:/data -v "$PWD":/backup \
  busybox tar czf /backup/storage-$(date +%F).tgz -C /data .
```

Test the restore path before you need it - an untested backup is an
assumption, not a recovery plan.

## Upgrades

```bash
# edit prod/.env: APP_VERSION=vX.Y.Z (the newer published tag)
docker compose pull
docker compose up -d
```

The boot-time entrypoint applies migrations idempotently, so an upgrade is:
pin the new tag, pull, restart. How tags are produced and what a `vX.Y.Z` tag
guarantees (test gate, dual-arch images) is in
[Releasing](workflow.md#releasing).

This update ships privacy policy 2.10: transfers can now name the person money
was sent to or received from, and those names are personal data. Run
`seed_legal_documents` after updating - the boot-time entrypoint does it on
every boot, so the restart above puts the new policy in place (or run
`docker compose exec api python manage.py seed_legal_documents` by hand); every
user is then asked to accept the new policy at next sign-in.

The previous update shipped privacy policy 2.9 and the reminders feature, with two follow-ups:

- The privacy policy became version 2.9. The boot-time entrypoint seeds legal
  documents, so the restart above puts it in place (or run `docker compose exec api
  python manage.py seed_legal_documents` by hand); every user is then asked to accept
  the new policy at next sign-in.
- Reminders about payments, budgets and balances need the `beat` service running -
  the compose file already defines it, and its `send-notifications` job runs every
  15 minutes.

## TLS and the reverse proxy (deferred)

Nothing in this stack terminates TLS or routes domains - that layer is
deliberately deferred. On a LAN or VPN the quick start is the whole story.
For a public HTTPS deployment, front three targets with your own reverse
proxy: the `ui` container (the SPA on `UI_PORT`), the `api` container (the
browser calls it directly - there is no `/api` proxy to collapse the two onto
one host), and the `storage` container (so `S3_EXTERNAL_URL` resolves in
browsers). With the proxy in place, set `ALLOWED_HOSTS`,
`CORS_ALLOWED_ORIGINS`, `FRONTEND_URL` and `S3_EXTERNAL_URL` to the real
public URLs, and set `API_URL` to the public API URL (see
[The ui image and API_URL](#the-ui-image-and-api_url)). Behind a
proxy, the backend's client-IP parsing expects `TRUSTED_PROXY_COUNT`
(documented in the environment table in
[Architecture](architecture.md#environment-configuration)); it is not in
`prod/.env.example` - add it to your `.env` when your proxy chain is nonzero.
The proxy must also allow large uploads: a data import sends the export file
to the api container as one request, up to `DATA_IMPORT_MAX_MB` MB (default
200; in nginx, `client_max_body_size`).
Backups, monitoring and a deploy runbook remain yours to own; this guide
documents the mechanics, not an opinionated hardening checklist.
