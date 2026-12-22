# FileDrop PoC

A proof of concept that MongoDB can act as a local file and document store. Files up to 100 MB stream straight into GridFS, the upload returns as soon as the bytes are saved, and a RabbitMQ-driven worker adds a one-line description in the background. A React UI shows it all live.

- **Requirements:** [`../Requirements - FileDrop PoC.md`](../Requirements%20-%20FileDrop%20PoC.md)
- **REST API reference:** [`docs/REST-API.md`](docs/REST-API.md)
- **Design:** [`../PoC MongoDB file and document store with React UI, REST API and RabbitMQ.md`](../PoC%20MongoDB%20file%20and%20document%20store%20with%20React%20UI%2C%20REST%20API%20and%20RabbitMQ.md)

## What it does

- Upload files by drag and drop, with an optional description per file (generated if left empty)
- Duplicate content is refused with a message naming the existing file
- Search by name and description, filter by status, sort by date or size
- Download (with resume), rename, edit description, permanently delete
- Status badges update live over Server-Sent Events; failed jobs can be retried

## Architecture

```text
Browser ──► Nginx (web, :8080) ──► API (Fastify) ──► MongoDB (GridFS "originals" + "documents")
                │  adds API key        │
                │                      └─ publish job ──► RabbitMQ ──► Worker ──► MongoDB
                └─ /api/events (SSE) ◄── MongoDB change stream ◄────────────────────┘
```

| Service | Tech | Role |
| --- | --- | --- |
| `web` | React 19, Vite, TanStack Query, Nginx | UI; Nginx serves it and proxies `/api` (adds the API key) |
| `api` | Node.js, TypeScript, Fastify | Streaming upload, REST, SSE, health, queue sweeper |
| `worker` | Node.js, TypeScript, `amqplib` | Consumes the `describe` queue, writes descriptions, retries |
| `mongo` | MongoDB 8.0, single-member replica set | GridFS bytes and metadata; replica set enables change streams |
| `rabbitmq` | RabbitMQ 4 with management plugin | Quorum queues, 30 s retry queue, dead-letter queue |

The datastore is MongoDB, not PostgreSQL.

## Project structure

```text
filedrop-poc/
├─ docker-compose.yml          # the five services
├─ docker-compose.dev.yml      # publishes MongoDB and RabbitMQ ports for local development
├─ .env.example                # copy to .env
├─ package.json                # npm workspaces
├─ tsconfig.base.json
├─ docs/REST-API.md            # API reference
├─ packages/
│  └─ shared/                  # zod schemas, types, limits, RabbitMQ topology (used by api, worker, web)
└─ apps/
   ├─ api/                     # Fastify REST API
   │  └─ src/ app.ts · index.ts · config.ts · db.ts · mq.ts · jobs.ts · util.ts
   │          routes/ files.ts · events.ts · health.ts
   ├─ worker/                  # description worker
   │  └─ src/ index.ts · describe.ts
   └─ web/                     # React UI
      ├─ nginx.conf.template   # serves the build, proxies /api, adds X-API-Key
      └─ src/ pages/Library.tsx · components/ · hooks/ · api/client.ts
```

## Run with Docker (recommended)

**Prerequisites:** Docker Desktop (or Docker Engine) with Compose v2, and about 2 GB of free disk. Node.js is not needed for this route.

1. **Create your settings file**

   ```bash
   cp .env.example .env
   ```

   Open `.env` and change `RABBIT_PW` and `API_KEY`. Set `TZ` to your time zone (used in generated descriptions).

2. **Build and start everything**

   ```bash
   docker compose up --build -d
   ```

   The first run downloads images and builds three Node images; allow a few minutes. MongoDB initialises its replica set on first start, and the API and worker wait for MongoDB and RabbitMQ to be healthy.

3. **Check that all services are healthy**

   ```bash
   docker compose ps
   curl http://localhost:8080/api/health
   # {"status":"ok","mongo":"up","rabbitmq":"up"}
   ```

4. **Open the app**

   | What | URL |
   | --- | --- |
   | FileDrop UI | http://localhost:8080 |
   | RabbitMQ console | http://localhost:15672 (user `app`, password = `RABBIT_PW`) |

   Only these two ports are published, and the RabbitMQ console is bound to this machine only. MongoDB and the API are reachable only inside the Compose network.

5. **Try it.** Click **Upload**, drop a few files, type a description for one of them, and press **Upload**. Rows appear immediately with a "Processing" badge, then the generated description fills in on its own. Upload the same file again to see the duplicate message.

### Everyday commands

| Task | Command |
| --- | --- |
| Follow logs | `docker compose logs -f api worker` |
| Restart one service | `docker compose restart worker` |
| Rebuild after code changes | `docker compose up --build -d` |
| Stop, keep data | `docker compose down` |
| Stop and **erase all files and queues** | `docker compose down -v` |

Data lives in two named volumes (`mongo-data`, `rabbit-data`) and survives `down` and restarts.

### Try the resilience features

```bash
docker compose stop rabbitmq     # uploads still succeed; files show "Processing" (status queue_pending)
docker compose start rabbitmq    # within about a minute the sweeper queues them and they become Ready
docker compose kill worker       # queued jobs wait; `docker compose start worker` drains them
```

## Run for development (without Docker for the Node apps)

**Prerequisites:** Node.js 22 or newer, plus Docker for MongoDB and RabbitMQ.

```bash
cp .env.example .env              # then edit RABBIT_PW and API_KEY
npm install
npm run dev:infra                 # MongoDB and RabbitMQ in Docker, ports published on 127.0.0.1
npm run build -w packages/shared  # once, and again after editing packages/shared

# three terminals:
npm run dev:api                   # http://localhost:3000
npm run dev:worker
npm run dev:web                   # http://localhost:5173 (proxies /api and adds the API key)
```

The dev scripts read `.env` from the repository root. Defaults point at `localhost`, so no other settings are needed. The dev MongoDB URL uses `directConnection=true`, which is why the replica set (needed for change streams) works from outside the Compose network.

### Useful scripts

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Type-check shared, api, worker and web |
| `npm test` | Unit tests (Vitest) for the API helpers and the description builder |
| `npm run build` | Build everything |

## Configuration

Set in `.env`; Compose passes them to the services.

| Variable | Default | Description |
| --- | --- | --- |
| `RABBIT_PW` | required | Password of the RabbitMQ `app` user |
| `API_KEY` | required | Static key (min 8 characters) the API expects in `X-API-Key`; Nginx injects it for the UI |
| `MAX_UPLOAD_MB` | `100` | Maximum file size |
| `TZ` | `UTC` | Time zone for generated descriptions |

Advanced (API container): `SWEEP_INTERVAL_MS` (default 60000), `CLEANUP_INTERVAL_MS` (orphaned-file cleanup, default 24 h), `LOG_LEVEL`, `PORT`. Worker: `WORKER_PREFETCH` (default 10).

## Try the API from the command line

```bash
# upload with a description, and one without
curl -F description="Q4 invoice" -F file=@invoice.pdf -F file=@photo.png http://localhost:8080/api/files

# list, search, download
curl "http://localhost:8080/api/files?q=invoice"
curl -OJ http://localhost:8080/api/files/<id>/content
```

Port 8080 adds the API key for you. To call the API container directly (development, port 3000), add `-H "X-API-Key: <your key>"`. Every endpoint, parameter and error is described in [`docs/REST-API.md`](docs/REST-API.md).

## What has been verified

Checked on a Windows laptop with Docker Desktop, using the Compose stack:

- All five services start healthy from a clean `docker compose up --build`
- Upload (single and multi-file), user description, generated description arriving through the worker, search, edit, delete (idempotent), range download, and SSE events
- Duplicate refused with `409`; blocked type with `415`; 105 MB file refused with `413`; 90 MB file uploaded and downloaded with identical bytes
- RabbitMQ stopped during an upload: the upload succeeded as `queue_pending`, and the sweeper delivered it after RabbitMQ returned
- API 51 MB and worker 32 MB of memory after those tests
- Type check passes; 24 unit tests pass; `npm audit` reports 0 vulnerabilities

Not yet done: the load, chaos and integrity scripts from the plan (`scripts/`), integration tests with Testcontainers, end-to-end tests, and the success-criteria measurements (10 MB upload time, 500-file batch, 3 concurrent 100 MB uploads). The UI was built and served, but it has not been clicked through in a browser.

## Known PoC limitations

- No authentication on MongoDB, no TLS, one RabbitMQ user. Replace before any home-lab build.
- Anyone who can reach port 8080 acts as the demo user (Nginx adds the key).
- A duplicate or disallowed file is detected after its bytes arrive, so a refused large file still costs the transfer.
- Search matches whole words, not partial words.
- No OpenAPI/Swagger output yet; the API is documented in `docs/REST-API.md`.
- Docker images keep dev dependencies to stay simple; they are larger than necessary.
- Uploads are single requests; there is no resumable upload.

## Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| `docker compose` says `Set RABBIT_PW in .env` | You have not created `.env`; run `cp .env.example .env` |
| Docker error about `dockerDesktopLinuxEngine` | Docker Desktop is not running; start it |
| API stays "unhealthy" | `docker compose logs api`; usually MongoDB is still electing a primary on first start, wait a minute |
| Rows stay "Processing" | Check the worker: `docker compose logs worker`; check queue depth in the RabbitMQ console. After a RabbitMQ outage, files become Ready within about a minute |
| Upload rejected with 415 | The file's real type is not on the allowlist (see the API doc); renaming does not help |
| Upload rejected with 409 | Identical content is already stored; open the existing file from the message |
| Port 8080 or 15672 already in use | Change the left side of the `ports` entry in `docker-compose.yml` |
| Start fresh | `docker compose down -v`, then `docker compose up --build -d` |
