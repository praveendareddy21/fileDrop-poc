# FileDrop REST API

Reference for the backend API (`apps/api`, Fastify). Every example below was run against the Docker Compose stack.

## 1. Overview

| Item | Value |
| --- | --- |
| Base URL (Docker) | `http://localhost:8080/api` (Nginx forwards to the API and adds the API key for you) |
| Base URL (direct, dev) | `http://localhost:3000/api` |
| Format | JSON, except file bodies (multipart upload, binary download) and the event stream |
| Authentication | Static API key in the `X-API-Key` header (see section 2) |
| Versioning | None in the PoC |
| Source of truth for types | `packages/shared/src/index.ts` (`zod` schemas shared by API, worker and UI) |

### Endpoints at a glance

| Method | Path | Purpose | Success |
| --- | --- | --- | --- |
| `POST` | `/api/files` | Upload one or more files (multipart) | `201` |
| `GET` | `/api/files` | List and search files | `200` |
| `GET` | `/api/files/:id` | Get one file's record | `200` |
| `GET` | `/api/files/:id/content` | Download the original (supports `Range`) | `200` / `206` |
| `PATCH` | `/api/files/:id` | Rename and/or edit the description | `200` |
| `DELETE` | `/api/files/:id` | Permanently delete the file and record | `204` |
| `POST` | `/api/files/:id/reprocess` | Re-queue description for a failed file | `202` |
| `GET` | `/api/events` | Live status changes (Server-Sent Events) | `200` stream |
| `GET` | `/api/health` | Liveness and readiness | `200` / `503` |

## 2. Authentication

Send the key from your `.env` (`API_KEY`) with every request except `/api/health`:

```bash
curl -H "X-API-Key: $API_KEY" http://localhost:3000/api/files
```

Through the web container (port 8080) you do not need the header: Nginx adds it. That means anyone who can reach port 8080 has the demo user's access, which is acceptable for a single-user PoC on a laptop but is the first thing to replace before exposing the app.

A missing or wrong key returns `401`:

```json
{ "error": { "code": "UNAUTHORIZED", "message": "Missing or invalid X-API-Key header" } }
```

## 3. Conventions

### 3.1 The file record

Every endpoint that returns a file uses this shape (`FileDto`):

```json
{
  "id": "6b2a9e3e636322747c40cde0",
  "name": "doc.pdf",
  "mimeType": "application/pdf",
  "size": 2483211,
  "sha256": "5a838678058f6de375e8635b5f2fea47a4e5f07cb1a882a44b10f39abc6f34ff",
  "status": "ready",
  "description": "PDF document, 2.4 MB, uploaded 22 Dec 2026 10:58",
  "createdAt": "2026-12-22T15:58:54.148Z",
  "updatedAt": "2026-12-22T15:58:54.201Z"
}
```

| Field | Notes |
| --- | --- |
| `id` | 24-character hex string |
| `mimeType` | Detected from the file's content, not from what the client claimed |
| `size` | Bytes |
| `sha256` | Hex digest of the content; unique across all files (used to refuse duplicates) |
| `description` | `null` until generated or supplied |
| `createdAt`, `updatedAt` | ISO 8601, UTC |

### 3.2 Status values

| `status` | Meaning | UI label |
| --- | --- | --- |
| `uploaded` | Bytes stored; waiting for the worker to write the description | Processing |
| `queue_pending` | Bytes stored but the job could not be queued (RabbitMQ was down); the sweeper retries every minute | Processing |
| `ready` | Has a description (generated or user-written) | Ready |
| `failed` | The worker gave up after 3 attempts; the file is still downloadable; use `reprocess` | Failed |

Typical life cycle: `uploaded` → `ready`. A file uploaded with a user description starts at `ready` and never goes through the queue.

### 3.3 Errors

All errors use one envelope:

```json
{ "error": { "code": "FILE_TOO_LARGE", "message": "File exceeds the 100 MB limit" } }
```

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Bad id, bad query or body, description too long, empty file, bad cursor |
| 400 | `BAD_REQUEST` | Request is not multipart on upload, or contains no file |
| 401 | `UNAUTHORIZED` | Missing or wrong `X-API-Key` |
| 404 | `NOT_FOUND` | No such file, or unknown route |
| 409 | `DUPLICATE_FILE` | Upload has the same content as a stored file (response includes `existing`) |
| 409 | `INVALID_STATE` | Reprocess requested for a file that is not `failed` |
| 413 | `FILE_TOO_LARGE` | File is over `MAX_UPLOAD_MB` (default 100) |
| 415 | `UNSUPPORTED_TYPE` | Content type not in the allowlist, or could not be verified |
| 416 | `RANGE_NOT_SATISFIABLE` | Invalid `Range` on download |
| 500 | `INTERNAL_ERROR` | Unexpected server error (details are in the API log only) |

### 3.4 Allowed file types

The type is decided by sniffing the first bytes, so renaming `virus.exe` to `report.pdf` does not get it in.

| Kind | MIME types |
| --- | --- |
| Documents | `application/pdf`, Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx` (`application/vnd.openxmlformats-officedocument.*`) |
| Images | `image/jpeg`, `image/png`, `image/gif`, `image/webp` |
| Archives | `application/zip` |
| Text | `text/plain`, `text/csv`, `text/markdown`. These have no magic bytes, so they are accepted by extension (`.txt`, `.csv`, `.md`) when the content has no NUL bytes |

Legacy Office files (`.doc`, `.xls`, `.ppt`) are not accepted in the PoC.

## 4. Endpoints

### 4.1 Upload files

`POST /api/files` · `Content-Type: multipart/form-data`

Streams each file straight into GridFS (nothing is buffered on disk or fully in memory), computes the SHA-256, checks the real type and refuses duplicates. It returns once the bytes are stored and the follow-up job is queued; it does not wait for the description.

**Form fields**

| Part | Required | Description |
| --- | --- | --- |
| `file` | yes, repeatable | The file. Send as many as you like (max 50 per request). |
| `description` | no | Up to 1,000 characters. It applies to the **next** `file` part, so it must be sent **before** its file. If empty or omitted, the worker generates one. |

```bash
# One file with its own description, then one without
curl -H "X-API-Key: $API_KEY" \
  -F description="Q4 invoice for ACME" -F file=@invoice.pdf \
  -F file=@photo.png \
  http://localhost:3000/api/files
```

**Behaviour per file**

| Situation | Result |
| --- | --- |
| Description given | Record created with `status: "ready"`; no job is queued |
| No description | Record created with `status: "uploaded"`; a `file.uploaded` job is published; the worker fills in the description |
| RabbitMQ down | Upload still succeeds; record is `queue_pending` until the sweeper republishes |
| Same SHA-256 as a stored file | Refused (`DUPLICATE_FILE`), nothing stored |

Each file succeeds or fails on its own, so one bad file does not stop the others in the same request.

**Response**

- `201 Created` if at least one file was stored. Body is `{ "results": [...] }`, one entry per file in request order.
- If every file failed, the status is the first file's error status (`409`, `413`, `415`, `400`) and the body also carries a top-level `error` copy of the first failure.

```json
{
  "results": [
    {
      "ok": true,
      "file": {
        "id": "6b2a9e3e636322747c40cddd",
        "name": "invoice.pdf",
        "mimeType": "application/pdf",
        "size": 1048576,
        "sha256": "97be9d25…",
        "status": "ready",
        "description": "Q4 invoice for ACME",
        "createdAt": "2026-12-22T15:58:54.129Z",
        "updatedAt": "2026-12-22T15:58:54.129Z"
      }
    },
    {
      "ok": false,
      "name": "photo.png",
      "error": {
        "code": "DUPLICATE_FILE",
        "message": "Identical to existing file 'logo.png'",
        "existing": { "id": "6b2a9e3e636322747c40cde3", "name": "logo.png", "createdAt": "2026-12-20T09:01:12.000Z" }
      }
    }
  ]
}
```

**Notes**

- A duplicate or disallowed file is detected after its bytes have been streamed, so a refused 100 MB file still costs the transfer time.
- Two identical files uploaded at the same moment: exactly one is stored (a unique index on `sha256` decides), the other gets `DUPLICATE_FILE`.
- Once a file is deleted, the same content can be uploaded again.
- The browser UI sends one request per file so it can show per-file progress.

### 4.2 List and search files

`GET /api/files`

| Query | Default | Description |
| --- | --- | --- |
| `q` | none | Text search on name and description. Matches whole words (case-insensitive, stemmed): `invoice` finds `invoice-2026-12.pdf` and "Q4 invoice for ACME", but not `invoic`. |
| `status` | none | One of `uploaded`, `queue_pending`, `ready`, `failed` |
| `sort` | `createdAt` | `createdAt` or `size` |
| `order` | `desc` | `asc` or `desc` |
| `limit` | `50` | 1 to 200 |
| `cursor` | none | `nextCursor` from the previous page |

```bash
curl -H "X-API-Key: $API_KEY" "http://localhost:3000/api/files?q=invoice&status=ready&limit=20"
```

```json
{
  "items": [ { "id": "…", "name": "invoice-2026-12.pdf", "status": "ready", "…": "…" } ],
  "nextCursor": "eyJ2IjoiMjAyNi0xMi0yMlQxNTo1ODo1NC4xODNaIiwiaWQiOiI2YjJh…"
}
```

**Pagination.** Keyset (cursor) pagination, stable while files are added or removed. Pass `nextCursor` back unchanged with the **same** `q`, `status`, `sort` and `order`. `nextCursor` is `null` on the last page. Cursors are opaque; do not build them yourself. A malformed cursor returns `400`.

### 4.3 Get one file

`GET /api/files/:id` → `200` with a file record, or `404` `NOT_FOUND`. A malformed id returns `400`.

```bash
curl -H "X-API-Key: $API_KEY" http://localhost:3000/api/files/6b2a9e3e636322747c40cde0
```

### 4.4 Download the original

`GET /api/files/:id/content`

Streams the stored bytes. Always sent as an attachment with `X-Content-Type-Options: nosniff`, so browsers download the file instead of rendering it.

| Response header | Example |
| --- | --- |
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `attachment; filename="doc.pdf"; filename*=UTF-8''doc.pdf` |
| `Content-Length` | size in bytes |
| `Accept-Ranges` | `bytes` |

**Range requests** (resume a large download or fetch part of a file). One range per request: `bytes=0-99`, `bytes=100-`, `bytes=-50`.

```bash
curl -H "X-API-Key: $API_KEY" -H "Range: bytes=0-7" http://localhost:3000/api/files/$ID/content
# HTTP/1.1 206 Partial Content
# Content-Range: bytes 0-7/70
```

| Case | Result |
| --- | --- |
| No `Range` header | `200`, full file |
| Valid single range | `206` with `Content-Range` |
| Start beyond the end of the file, or reversed | `416` with `Content-Range: bytes */<size>` |
| Multiple ranges or a unit other than `bytes` | Ignored; full file with `200` |

Files in any status, including `uploaded` and `failed`, can be downloaded.

### 4.5 Rename or edit the description

`PATCH /api/files/:id` · `Content-Type: application/json`

| Body field | Rules |
| --- | --- |
| `name` | Optional, 1 to 255 characters (trimmed) |
| `description` | Optional, 1 to 1,000 characters (trimmed) |

At least one field is required.

```bash
curl -X PATCH -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"name":"invoice-final.pdf","description":"Approved Q4 invoice"}' \
  http://localhost:3000/api/files/$ID
```

Returns `200` with the updated record. Setting a description sets `status` to `ready`, so the worker never overwrites a description the user wrote, even if a queued job is delivered later. Errors: `400` for an empty body or invalid values, `404` if missing. The description cannot be cleared; to regenerate a generated one, there is no endpoint in the PoC.

### 4.6 Delete a file

`DELETE /api/files/:id` → `204`, no body.

Permanent: the GridFS bytes are removed first, then the record. There is no trash or undelete. Idempotent: deleting an id that no longer exists also returns `204`. If a job for the file is still queued, the worker finds no record and discards the job.

### 4.7 Reprocess a failed file

`POST /api/files/:id/reprocess` → `202 Accepted` with the updated record (status `uploaded`, or `queue_pending` if the broker is unreachable).

Only files in status `failed` qualify; anything else returns `409` `INVALID_STATE`. The worker will generate the description again; follow progress through `/api/events`. `404` if the file does not exist.

### 4.8 Live events (Server-Sent Events)

`GET /api/events` · `Accept: text/event-stream`

A long-lived stream fed by a MongoDB change stream on the `documents` collection. The server pushes one message whenever any file is created, changed or deleted, which is how the UI turns "Processing" into the description without polling.

```text
retry: 3000

data: {"type":"upsert","file":{"id":"6b2a9e67…","name":"sse-note.txt","status":"uploaded","description":null, …}}

data: {"type":"upsert","file":{"id":"6b2a9e67…","name":"sse-note.txt","status":"ready","description":"Text file, 7 KB, uploaded 22 Dec 2026 11:05", …}}

data: {"type":"delete","id":"6b2a9e67636322747c40d278"}

: ping
```

| Event `type` | Payload | Meaning |
| --- | --- | --- |
| `upsert` | `file`: a full file record | Created or changed (status, description, name) |
| `delete` | `id` | Removed |

- Comment lines starting with `:` are heartbeats sent every 20 s; ignore them.
- The server sets `retry: 3000`, so browsers reconnect after 3 s on their own.
- Events are not replayed: after a reconnect, refetch the list to catch up (the UI does this and polls every 10 s while disconnected).
- Events go to every client, so use it as a change signal and refetch or merge by `id`.

```js
const es = new EventSource('/api/events');
es.onmessage = (m) => console.log(JSON.parse(m.data));
```

Browsers cannot set headers on `EventSource`, so in a browser use the Nginx origin (port 8080), which adds the key. With `curl`, add the header and `-N`:

```bash
curl -N -H "X-API-Key: $API_KEY" http://localhost:3000/api/events
```

### 4.9 Health

`GET /api/health`, no key needed. Used by Docker health checks.

```json
{ "status": "ok", "mongo": "up", "rabbitmq": "up" }
```

`200` when both are up. `503` with `"status": "degraded"` and the failing component `down` otherwise. During a RabbitMQ outage the API still accepts uploads (files become `queue_pending`) while health reports `503`.

## 5. Background processing contract

What happens behind the API, because it explains the status values.

```text
POST /api/files ──► GridFS (bytes) ──► documents record ──► publish "file.uploaded" ──► 201
                                                                   │
                                       RabbitMQ  exchange "files" ─┘
                                         └─► queue "describe" ──► worker ──► sets description + status "ready"
                                                                       │
                                       on error: "describe.retry" (30 s) → back to "describe"; after 3 attempts
                                       status "failed" and message parked in "describe.dlq"
```

| Message field | Example |
| --- | --- |
| `messageId` | `0b3e6c1e-…` (uuid) |
| `type` | `file.uploaded` or `file.reprocess` |
| `documentId` | `6b2a9e3e636322747c40cde0` |
| `attempt` | `1` (incremented on each retry) |
| `occurredAt` | ISO 8601 |

Messages carry IDs only, never file bytes. The worker only writes a description when the record has none and is still `uploaded` or `failed`, so redelivered messages are harmless and user edits are never overwritten.

## 6. Limits and defaults

| Limit | Value | Where set |
| --- | --- | --- |
| Max file size | 100 MB | `MAX_UPLOAD_MB` (API); Nginx allows 110 MB for multipart overhead |
| Files per upload request | 50 | API multipart limits |
| Description length | 1,000 characters | `packages/shared` |
| Name length | 255 characters | `packages/shared` |
| List page size | default 50, max 200 | `limit` query |
| Worker attempts | 3, 30 s apart | `packages/shared` |
| Sweeper interval | 60 s | `SWEEP_INTERVAL_MS` |

## 7. Not in the PoC

Per-user accounts, OpenAPI/Swagger output (the routes are small enough to document here; adding `@fastify/swagger` is the follow-up), resumable uploads, content extraction, thumbnails, trash/undelete, rate limiting, TLS.
