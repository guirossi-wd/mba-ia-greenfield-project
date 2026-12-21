---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-19
scope_description: "Backend foundation for video upload and processing: queue technology, local S3-compatible storage, bucket/key layout and endpoints, direct multipart upload of up to 10GB, upload completion and enqueue consistency, abandoned uploads, worker runtime, FFmpeg invocation and input access, thumbnail policy, unique public id, streaming/download delivery and access policy, status lifecycle with failure handling, and test infrastructure for media processing."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — receives the `videos` module, the `videos` table migration, the storage and queue integrations, the video worker entrypoint, and the new Compose services (object storage, queue, worker).
- `next-frontend/` — no open decision in this document: Phase 03 delivers no screen (the player and the download button are Phase 05 capabilities). The API contracts decided here (TD-05, TD-11, TD-12) are consumed later through the existing BFF pattern of `phase-02-auth-frontend`.

Inherited constraints (not reopened): `phase-01-configuracao-base/TD-01..TD-04` (`@nestjs/config` + Joi + `registerAs` namespaces shared with the TypeORM CLI), `phase-02-auth/TD-02` (custom JWT guard, `Authorization: Bearer` header), `phase-02-auth/TD-06` (class-validator DTOs), `phase-02-auth/TD-07` (domain exception filter and error envelope), `phase-02-auth/TD-08` (`@nestjs/throttler`), `openapi-docs-nestjs/TD-01..TD-03`. Object storage is S3-compatible by project definition: what is decided here is how it runs locally and how it is used, not which storage API.

---

## TD-01: Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the Message Queue as "TBD". The API publishes one processing job per uploaded video and the worker consumes it. The job needs retries with backoff, a deterministic id (so that a repeated completion call does not enqueue the same video twice, see TD-06), and a dedicated service in Docker Compose.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq` + `bullmq`, Redis/Valkey container)
- Redis-backed job queue with first-class NestJS integration (`BullModule.registerQueue`, `@Processor` + `WorkerHost`). Jobs carry `attempts`, `backoff` (fixed/exponential) and a custom `jobId`, which BullMQ uses to reject duplicates while the job is retained.
- **Pros:** Official NestJS module; retries, backoff, `UnrecoverableError` and job ids built in; Redis is a small, single-container service with a `redis-cli ping` readiness check; the same lib serves a repeatable cleanup job if TD-07 needs one.
- **Cons:** Adds Redis as stateful infra; duplicate detection by `jobId` only works while the job is kept (`removeOnComplete`/`removeOnFail` must be set consciously); Redis needs `maxmemory-policy noeviction`.

### Option B: BullMQ on its PostgreSQL backend
- Recent BullMQ versions ship a PostgreSQL backend (Postgres 13+, `pg` as optional peer, objects in a `bullmq` schema). Same Queue/Worker API, using the existing `db` service.
- **Pros:** No new infra; job state lives next to the `videos` row.
- **Cons:** Adds no queue service to Compose, which conflicts with the exercise's acceptance criterion of a real queue running in Compose; the backend is new and its support in `@nestjs/bullmq` is not verified; queue load competes with the application database.

### Option C: RabbitMQ (`amqplib` or `@golevelup/nestjs-rabbitmq`)
- AMQP broker with acknowledgements, dead-letter exchanges and per-message TTL. Retries with delay are built from DLX + TTL queues or the delayed-message plugin.
- **Pros:** Mature broker, strong delivery guarantees, management UI; fits future fan-out (notifications, analytics).
- **Cons:** No native job semantics: retry with backoff, job id deduplication and job state must be built by hand; heavier container; NestJS microservices transport is message-oriented, not job-oriented.

### Option D: pg-boss
- Job queue on PostgreSQL using `SKIP LOCKED`. Retries, backoff and singleton keys built in.
- **Pros:** No new infra; transactional enqueue in the same database transaction as the status change.
- **Cons:** Same Compose conflict as Option B; no official NestJS module; shares the application database.

**Recommendation:** **Option A (BullMQ on Redis)** — it is the only option that gives job semantics (attempts, exponential backoff, deterministic `jobId`) out of the box with an official NestJS module, and it adds the dedicated queue service the phase requires. The transactional-enqueue advantage of B and D is covered by the idempotent completion endpoint of TD-06. Server image: `valkey/valkey` or `redis` (BullMQ supports Redis 6.2+ and compatible servers such as Valkey); image and tag pinned in `library-refs.md`.

**Decision:** A (BullMQ on Redis/Valkey)
**Libraries:** @nestjs/bullmq, bullmq, ioredis

**Revisions:**

- 2026-12-19 — Queue server pinned to `valkey/valkey:9.2.2-alpine` (`sha256:ae04a5023e8dcdcf6aee74542ca38e1e55769bad888e7b2fb99c232b6a63b21a`, Valkey 9.2.2), started with `--maxmemory-policy noeviction`. Rationale: OQ-4 resolved by the user (Valkey over Redis); BullMQ documents Valkey as a supported Redis-compatible server and requires `noeviction`.

---

## TD-02: Local S3-Compatible Storage Image

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The project plan points to "S3 or MinIO", and the exercise suggests MinIO locally. Research shows the MinIO community edition stopped publishing images in October 2025, its repository was archived in 2026, and `minio/minio` and `minio/mc` stopped being pullable from Docker Hub around September 2026. A plain `minio/minio` line in `compose.yaml` would break `docker compose up` on a clean machine. The image must support presigned URLs (PUT for parts, GET with `Range`) and the multipart API (Create/UploadPart/ListParts/Complete/Abort).

**Options:**

### Option A: MinIO server from a maintained redistribution (`cgr.dev/chainguard/minio`)
- Chainguard rebuilds MinIO from source and publishes images. Same server, same API, same console.
- **Pros:** Keeps the "MinIO" named in the plan and the exercise; MinIO's S3 multipart and presign behavior is the most widely exercised among self-hosted servers.
- **Cons:** Upstream is archived: no new MinIO fixes, only rebuilds; free tier of the registry may only serve `latest`, which makes pinning by tag harder (pin by digest instead).

### Option B: MinIO community fork (`pgsty/silo`, formerly `pgsty/minio`)
- Community fork that continues the MinIO codebase and publishes images.
- **Pros:** Same API and admin model as MinIO; tagged releases.
- **Cons:** Single community maintainer group; long-term continuity unproven.

### Option C: RustFS
- New S3-compatible server in Rust, single binary/container, S3 API on port 9000, console on 9001, positioned as a MinIO replacement.
- **Pros:** Actively developed; simple single-node setup similar to MinIO.
- **Cons:** Young project (1.0 in 2026); reviewers still advise pilots; multipart edge cases less exercised.

### Option D: SeaweedFS (S3 gateway)
- Distributed file store with master, volume and filer components; S3 API through the filer/S3 gateway (`weed server -s3` runs all in one container).
- **Pros:** Mature, actively maintained, Apache 2.0.
- **Cons:** More moving parts and configuration (S3 identities via JSON config); behavior of presigned multipart must be validated in a spike.

**Recommendation:** **Option A (MinIO via `cgr.dev/chainguard/minio`), pinned by digest** — it keeps the storage named by the plan with no API surprise, and the risk of an archived upstream is acceptable for a local development stand-in of S3 (production targets AWS S3). The code depends only on the S3 API through `@aws-sdk/client-s3`, so switching to C or D later changes one Compose service, not the application. Bucket creation must not depend on `minio/mc` (no longer pullable): create the bucket from the application on startup or from a one-shot init container (decided at plan level). Confirm that the image pulls and serves presigned multipart in `plan-resolve` before fixing it in `library-refs.md`.

**Decision:** A (MinIO via Chainguard image, pinned by digest)
**Libraries:** @aws-sdk/client-s3

**Revisions:**

- 2026-12-19 — Spike confirmed `cgr.dev/chainguard/minio@sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6` (MinIO `RELEASE.2026-12-14T00-10-59Z`): image pulls, starts with `server /data` on a named volume (process runs as uid 65532), and serves presigned multipart (create, presigned `UploadPart`, complete) and `Range` reads with `206`. Rationale: OQ-1, the confirmation this TD required before pinning the image.
- 2026-12-19 — Bucket provisioning: the storage module creates the bucket idempotently on startup (`HeadBucket`, then `CreateBucket` on 404) in both the API and the worker; no init container. No CORS configuration is applied locally: MinIO answers `PutBucketCors` with `NotImplemented`, accepts any origin by default and already exposes `ETag` (verified in the spike). A bucket CORS rule exposing `ETag` is a production (AWS S3) deployment requirement, outside this phase. No lifecycle rule is applied (see TD-07). Rationale: MD-1, recorded through /decide; this TD had left bucket creation to plan level.

---

## TD-03: Bucket and Object Key Layout

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API (upload, delivery) and the worker (thumbnail) both build object keys, and the env schema, Compose and the storage service must agree on bucket names. The layout also determines how the abandoned-upload cleanup (TD-07) and a future deletion (Phase 04) find a video's objects.

**Options:**

### Option A: One bucket, prefix per video (`videos/{videoId}/original`, `videos/{videoId}/thumbnail.jpg`)
- A single private bucket (`STORAGE_BUCKET`); every object of a video lives under its id.
- **Pros:** One env var, one bucket to create; deleting a video is "delete prefix"; keys never derive from user input (no path traversal, no collision).
- **Cons:** Original and thumbnail share bucket-level policies (lifecycle rules apply by prefix, which S3 supports).

### Option B: Two buckets (`videos` and `thumbnails`)
- Originals and thumbnails in separate buckets, same `{videoId}` key.
- **Pros:** Different policies per bucket (e.g., public-read thumbnails later).
- **Cons:** Two env vars and two buckets to provision; a video's objects split across buckets.

### Option C: Key by channel (`channels/{channelId}/videos/{videoId}/...`)
- Prefix by owner channel.
- **Pros:** Per-channel usage accounting by prefix listing.
- **Cons:** Key changes if ownership ever moves; channel id is already in the database row.

**Recommendation:** **Option A** — one private bucket keyed by the internal video UUID keeps provisioning and cleanup trivial, and keys are server-generated only. Original filename and MIME are stored as columns, not in the key. Option B only pays off when thumbnails become public, which is a Phase 04/05 concern.

**Decision:** A (one bucket, `videos/{videoId}/...`)
**Libraries:** —

---

## TD-04: Internal and Public Storage Endpoints for Presigned URLs

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** A SigV4 presigned URL signs the host. Containers reach the storage at the Compose service name (`storage:9000`), but a client outside Docker cannot resolve that name; a URL signed for `localhost:9000` is unreachable from inside containers (tests). The project rule says never use `localhost` for service-to-service traffic. This is a cross-component contract: env schema, `.env.example`, Compose and the S3 client factory must agree.

**Options:**

### Option A: Two endpoints — `STORAGE_ENDPOINT` (internal) and `STORAGE_PUBLIC_ENDPOINT` (signing only)
- Server-side operations (Create/Complete/Head/Abort, worker reads) use a client pointed at `http://storage:9000`. A second S3 client configured with the public endpoint is used **only to sign** URLs handed to clients; it never makes requests from inside the container.
- **Pros:** Service-to-service traffic follows the "service name, never localhost" rule; client URLs work from the host; in production both point to the S3 regional endpoint (or the public one to a CDN/custom domain).
- **Cons:** Two clients to configure; e2e tests that act as the client must rewrite the public host to the internal one (or the test runs where the public host resolves).

### Option B: Single endpoint with a hosts alias
- Use one hostname (e.g., `storage`) everywhere and add it to the host machine's hosts file, or run clients with `extra_hosts`.
- **Pros:** One client, one URL.
- **Cons:** Requires manual change on every developer machine; leaks local setup into the docs.

### Option C: Proxy storage through the API
- The API exposes the storage under its own host and forwards requests.
- **Pros:** Single public host.
- **Cons:** Puts every byte of upload and playback back through the API, which defeats TD-05 and TD-12.

**Recommendation:** **Option A** — it is the only option that keeps both the Docker networking rule and directly usable client URLs. The public endpoint is documented as a conscious, signing-only exception to the `localhost` rule (`STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` in `.env.example`). Path-style addressing (`forcePathStyle: true`) is required for the local server. E2E tests that upload parts replace the URL origin with the internal endpoint before the PUT; the signature stays valid when the server is configured to accept the original host, which must be verified in the spike of TD-02 (if it is not, the e2e runs the client step against `STORAGE_PUBLIC_ENDPOINT` from a container with `extra_hosts`).

**Decision:** A (internal client + signing-only public client)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-19 — The worker presigns its FFmpeg input (TD-10) with the internal client (`STORAGE_ENDPOINT`); the public client signs only URLs returned to API callers (TD-05 part URLs, TD-12 stream, download and thumbnail URLs). Verified: an internally signed GET from inside the Docker network answers `206`. Rationale: AMB-1, the worker cannot reach the public endpoint from its container.
- 2026-12-19 — E2E client step: rewrite the URL origin to the internal endpoint and send the original public `Host` header (`node:http`; `fetch` does not allow setting `Host`). Spike: origin rewrite alone returns `403 SignatureDoesNotMatch`; rewrite plus the original `Host` returns `200` with `ETag`. The `extra_hosts` fallback is not needed. Rationale: OQ-2, verification required by this TD.

---

## TD-05: Upload Protocol for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** A 10GB file must not pass through the NestJS process. The project plan also asks that upload can resume after a connection failure. S3 accepts at most 5GB in a single PUT, so 10GB requires the multipart API (parts of 5MiB to 5GiB, at most 10,000 parts). The handshake shape is a contract between the API and any client (the BFF in later phases, `curl`/tests now).

**Options:**

### Option A: Presigned S3 multipart, client uploads parts directly to storage
- `POST /videos` validates title, declared size (≤ 10GiB) and MIME, creates the `draft` row, starts the multipart upload and returns `videoId`, `uploadId`, `partSize`, `partCount` and presigned PUT URLs per part. The client PUTs each part to storage and keeps the returned `ETag`s. `POST /videos/:id/upload/complete` sends the part list; the API completes the upload, checks the real size with `HeadObject` and moves on (TD-06). `GET /videos/:id/upload/parts` (ListParts) lets the client resume, and `DELETE /videos/:id/upload` aborts.
- **Pros:** Zero video bytes through the API; parallel and resumable parts; native to S3 and to the storage chosen in TD-02; the 10GB limit is enforced twice (declared at init, real at completion).
- **Cons:** More endpoints and client logic (ETag collection, URL refresh when they expire); CORS on the storage is required for browser clients (Phase 05).

### Option B: tus resumable protocol through a tus server in the API (`@tus/server` + S3 store)
- The client speaks tus to the API; the tus server streams chunks into S3 multipart.
- **Pros:** Standard resumable protocol with mature clients (Uppy, tus-js-client).
- **Cons:** Every byte passes through the API process (CPU, memory and connection time), which is what the capability forbids; adds a new protocol and lib.

### Option C: Single presigned PUT
- The API returns one presigned PUT for the whole object.
- **Pros:** Simplest client.
- **Cons:** S3 rejects single PUTs above 5GB, so 10GB is impossible; no resume.

### Option D: Streaming multipart through the API (`busboy` + `@aws-sdk/lib-storage`)
- `multipart/form-data` to the API, piped to S3 without buffering in memory.
- **Pros:** Single request; no presign logic.
- **Cons:** Holds an API connection for the whole upload; no resume; throughput limited by the API instance.

**Recommendation:** **Option A** — it is the only option that meets both "no impact on the system" and "resume after failure" with the stack's own primitives. Parameters: max size `10 * 1024^3` bytes; fixed part size of 100MiB (10GiB / 100MiB = 103 parts, far below the 10,000 limit, and above the 5MiB minimum); presigned URL expiry 1h, renewable by calling the parts endpoint again; declared MIME restricted to `video/*`, the real format confirmed by `ffprobe` (TD-09). E2E tests use a small file with a single part (the last part may be below 5MiB). Part size and the size limit are configurable through env.

**Decision:** A (presigned S3 multipart, 100MiB parts, resumable)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-19 — `POST /videos` body: `title` (required, trimmed, 1-100 chars), `fileName` (required, 1-255 chars, stored as the original filename and never used in the object key), `fileSize` (required integer bytes, 1 to `10 * 1024^3`), `mimeType` (required, `video/*`). `description` is not accepted in this phase (nullable column, edited in Phase 04). Response: `publicId`, `status: draft`, `partSize`, `partCount`, `parts[{ partNumber, url }]`, `expiresAt`; the `uploadId` stays server-side because every route addresses the video by `publicId`. Rationale: AMB-3, fields defined by the agent at the user's request.

---

## TD-06: Upload Completion and Enqueue Consistency

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** After the last part, two systems change: the `videos` row (draft → processing) and the queue (new job). A crash between them leaves either a processing video with no job or a job for a video still in draft. Depends on TD-01 and TD-05.

**Options:**

### Option A: Synchronous, idempotent completion endpoint (`jobId = videoId`)
- `POST /videos/:id/upload/complete` completes the multipart upload, checks the object with `HeadObject` (size ≤ limit, exists), updates the row to `processing` and adds the job with `jobId = videoId`. Calling it again for a video already in `processing` re-adds the job; BullMQ discards the duplicate while the job is retained.
- **Pros:** No extra infrastructure; the client's retry repairs a crash between the two writes; behavior is easy to test end to end.
- **Cons:** Repair depends on the client retrying; jobs must be retained long enough (`removeOnComplete` with age/count, not `true`) for the id to deduplicate.

### Option B: Storage event notifications
- The storage publishes an "object created" event to the queue when the multipart upload completes; the worker reacts to it.
- **Pros:** No completion call needed for enqueueing.
- **Cons:** Ties the design to the storage's notification features (differ between MinIO, RustFS, SeaweedFS and S3); the event format must be mapped to the job; the row update still needs an API call.

### Option C: Transactional outbox
- The status change and an `outbox` row are written in one transaction; a relay polls the outbox and enqueues.
- **Pros:** Guaranteed eventual enqueue without client cooperation.
- **Cons:** New table, a polling relay and its tests for a single event type; over-engineering for this phase.

**Recommendation:** **Option A** — it gives at-least-once enqueueing with no new component, and the deterministic job id makes the retry safe. The worker must also be idempotent: it reprocesses safely (overwrites the thumbnail key, rewrites metadata) and ignores jobs whose video is not in `processing`.

**Decision:** A (idempotent completion, `jobId = videoId`)
**Libraries:** @nestjs/bullmq

---

## TD-07: Abandoned Uploads

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** Every `POST /videos` creates a draft and an open multipart upload. Uploaded parts of an upload that is never completed consume storage indefinitely (S3 bills them), and the draft row stays forever. The project plan calls out planning storage costs from the start.

**Options:**

### Option A: Explicit abort endpoint + bucket lifecycle rule for incomplete multipart uploads
- `DELETE /videos/:id/upload` aborts and deletes the draft. A bucket lifecycle rule (`AbortIncompleteMultipartUpload` after N days) frees parts of uploads the client never aborts.
- **Pros:** Storage-native, no scheduler code; same rule works on AWS S3.
- **Cons:** Draft rows of expired uploads remain in the database; support for lifecycle rules must be confirmed on the local server (TD-02).

### Option B: Abort endpoint + scheduled cleanup job (BullMQ repeatable job)
- A daily job finds drafts older than N hours with an open upload, aborts the multipart upload and deletes (or marks) the row.
- **Pros:** Cleans storage and database together; independent of storage lifecycle support; reuses TD-01.
- **Cons:** More code and tests (scheduler, repository query, storage call).

### Option C: Abort endpoint only; automatic cleanup out of scope
- Only the client-driven abort exists; automatic cleanup is registered as a follow-up.
- **Pros:** Smallest scope.
- **Cons:** Orphan parts accumulate whenever a client disappears.

**Recommendation:** **Option C** — plus the lifecycle rule of Option A when the local server supports it; automatic database cleanup of drafts belongs naturally with Phase 04's video management (deleting videos), while the lifecycle rule closes the cost leak with one line of bucket configuration. If the lifecycle rule is not supported by the TD-02 image, keep C and register the scheduled cleanup as a follow-up task.

**Decision:** C (abort endpoint; DB cleanup deferred; lifecycle rule dropped, see Revisions)
**Libraries:** @aws-sdk/client-s3

**Revisions:**

- 2026-12-19 — `DELETE /videos/:publicId/upload` aborts the multipart upload, clears the stored upload session and keeps the video in `draft` (no TD-13 transition); the row stays until Phase 04's deletion. Restarting an upload on the same draft is out of scope. Rationale: IC-1, decided by the user.
- 2026-12-19 — Lifecycle rule dropped: MinIO rejects `AbortIncompleteMultipartUpload` alone (`InvalidArgument`) and silently discards it when combined with `Expiration`; MinIO's own stale-upload cleanup (`MINIO_API_STALE_UPLOADS_EXPIRY=1m`, interval 30s) did not remove an open upload within 210s, so it is not relied on. The decision stays C; a scheduled cleanup of abandoned uploads (Option B) is a follow-up task, and AWS S3 deployments should apply the lifecycle rule. Rationale: OQ-3, the fallback this TD already prescribed.

---

## TD-08: Worker Runtime

**Scope:** Repo-wide

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The diagram defines the Video Worker as a separate container. Processing a 10GB file must not compete with request handling. The worker needs the database (TypeORM entities), the storage client and the queue, which already live in `nestjs-project/`.

**Options:**

### Option A: Separate Compose service, same codebase, standalone Nest application context
- A second entrypoint (`src/worker.ts`) boots `NestFactory.createApplicationContext(WorkerModule)` with the processor and the shared modules (config, database, storage). Compose runs the same image with a different command; no HTTP listener.
- **Pros:** Reuses entities, config and storage code with no duplication; scales independently (`docker compose up --scale worker=N`); keeps one `package.json`, one lint/tsc/test pipeline.
- **Cons:** The worker image carries the API's dependencies; module boundaries must keep the processor out of `AppModule`.

### Option B: Processor inside the API process
- `@Processor` registered in `AppModule`; the API process consumes jobs.
- **Pros:** Zero new service or entrypoint.
- **Cons:** FFmpeg work competes with HTTP requests in the same container; contradicts the diagram's separate worker container.

### Option C: Separate subproject (`video-worker/`) with its own package
- Independent Node project (or another language) consuming the queue.
- **Pros:** Strict isolation; minimal image.
- **Cons:** Duplicates entities, config validation and storage code, or forces a shared package/workspace tooling the monorepo does not have.

**Recommendation:** **Option A** — the diagram's separate container is satisfied without duplicating the persistence and storage layers, and the Definition of Done keeps running in a single project. The worker's processor module is imported only by `WorkerModule`; the API imports only the queue producer.

**Decision:** A (separate Compose service, same codebase, application context)
**Libraries:** @nestjs/bullmq

---

## TD-09: FFmpeg Invocation and Extracted Metadata

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker extracts duration and metadata (`ffprobe`) and captures a frame as thumbnail (`ffmpeg`). The usual Node wrapper, `fluent-ffmpeg`, is deprecated on npm and its repository is archived.

**Options:**

### Option A: `child_process.spawn` of the system `ffprobe`/`ffmpeg` binaries
- `ffprobe -v error -print_format json -show_format -show_streams <input>` returns JSON parsed into a typed result; `ffmpeg -ss <t> -i <input> -frames:v 1 -vf scale=1280:-2 -f image2 pipe:1` writes the JPEG to stdout, uploaded to storage. Binaries come from the image's package manager.
- **Pros:** No third-party wrapper to maintain; arguments as an array (no shell, no injection); typed thin adapter that is easy to unit test by mocking `spawn` and to integration test with a fixture file.
- **Cons:** Own code for timeouts, exit codes and stderr capture.

### Option B: `fluent-ffmpeg`
- Fluent builder over the same binaries.
- **Pros:** Familiar API, many examples.
- **Cons:** Deprecated and archived: no fixes, and its `@types` lag; adding a dead dependency in a greenfield phase.

### Option C: Bundled binaries (`ffmpeg-static` / `ffprobe-static`) + spawn
- Binaries shipped as npm packages instead of the image's packages.
- **Pros:** Same binary version on any machine.
- **Cons:** Large downloads in `node_modules` for every developer and the API image; the project runs everything in Docker, where the system package already pins the version.

**Recommendation:** **Option A** — a typed adapter over `spawn` is a few dozen lines, has no abandoned dependency, and the Docker image already controls the FFmpeg version. Policies: metadata persisted = duration (seconds, decimal), width, height, video codec, audio codec, container format, bitrate and size; thumbnail = JPEG, 1280px wide keeping aspect ratio, frame at 10% of the duration capped at 10s (frame 0 for videos shorter than 1s); an input with no video stream is an unrecoverable failure (TD-13).

**Decision:** A (`spawn` adapter over system binaries)
**Libraries:** —

---

## TD-10: Worker Access to the Source File

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The original can be 10GB. FFmpeg needs a readable input; it does not need the whole file to probe metadata or seek to one frame. Depends on TD-04 (internal endpoint) and TD-09.

**Options:**

### Option A: Presigned GET URL (internal endpoint) as FFmpeg input
- The worker signs a short-lived GET URL with the internal client and passes it to `ffprobe`/`ffmpeg`. FFmpeg's HTTP input issues `Range` requests to read the header and seek, so only the needed bytes travel.
- **Pros:** No local disk proportional to the file; processing time does not grow with the download of 10GB; no credentials passed to FFmpeg.
- **Cons:** MP4 files with the `moov` atom at the end cost extra range requests; network errors during probing must be retried (covered by job retries).

### Option B: Download to a temporary volume, then process
- Stream the object to a file in a scratch volume, run FFmpeg on the file, delete it.
- **Pros:** Local, seekable input; simplest FFmpeg behavior.
- **Cons:** Needs free disk of at least 10GB per concurrent job and the full download time before any work starts.

### Option C: Pipe the object stream into FFmpeg stdin
- `GetObject` body piped to `pipe:0`.
- **Pros:** No disk, no presign.
- **Cons:** Non-seekable input: MP4 with `moov` at the end cannot be probed without reading the whole file; seeking for the thumbnail requires reading up to the frame.

**Recommendation:** **Option A** — it is the only option whose cost does not scale with file size, which is what makes 10GB inputs viable in the worker. A fallback to B is not planned; if a format fails over HTTP it fails as a recoverable error and retries.

**Decision:** A (presigned GET URL as FFmpeg input)
**Libraries:** @aws-sdk/s3-request-presigner

---

## TD-11: Unique Public Video Identifier

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a short, unique URL that never collides (project plan, points of attention). The identifier appears in API routes now and in frontend routes in Phase 05, so its shape is a contract on both sides. The internal primary key stays a UUID (project convention).

**Options:**

### Option A: Random base62 id of 11 characters, unique index, retry on collision
- Generated with `node:crypto` (`randomBytes` mapped to base62 without modulo bias), stored in `public_id` with a unique index; an insert that hits the unique violation regenerates and retries (outside the aborted transaction, per the project's TypeORM rule).
- **Pros:** Short, non-enumerable, no dependency; 62^11 ≈ 5.2 × 10^19 combinations makes collisions negligible, and the index guarantees uniqueness anyway.
- **Cons:** Retry path must be written and tested; ids carry no meaning.

### Option B: Use the UUID as the public id
- Routes use the primary key.
- **Pros:** Nothing new.
- **Cons:** 36 characters — not "short"; exposes the internal key in public URLs.

### Option C: Encode a sequential integer (Sqids)
- A `bigint` sequence encoded into a short string.
- **Pros:** Never collides; very short.
- **Cons:** New dependency and an extra sequence column; the alphabet/encoding becomes a permanent contract; reversible encoding exposes upload volume to anyone who decodes it.

### Option D: Slug from title + random suffix
- `meu-video-a8f3k2`.
- **Pros:** Readable URLs.
- **Cons:** Titles change in Phase 04 (URL must not change); needs transliteration; still needs the random suffix for uniqueness.

**Recommendation:** **Option A** — it meets "short and never conflicting" with no dependency, keeps internal keys private, and the shape (`[0-9A-Za-z]{11}`) is easy to validate in both API routes and future frontend routes. The public id is generated at pre-registration (`POST /videos`), so the URL exists from the draft on.

**Decision:** A (11-char base62 random, unique index, retry)
**Libraries:** —

---

## TD-12: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file, which means the client must be able to issue `Range` requests and receive `206 Partial Content`. The diagram has the frontend streaming directly from Object Storage. Authentication is a Bearer header (`phase-02-auth/TD-02`), which an HTML `<video src>` cannot send, and the frontend talks to the API through a BFF. Depends on TD-04 and TD-14.

**Options:**

### Option A: API returns a short-lived presigned GET URL in JSON
- `GET /videos/:publicId/stream` returns `{ url, expires_at }` signed with the public endpoint; `GET /videos/:publicId/download` returns the same with `ResponseContentDisposition: attachment; filename="..."`. The client puts the URL in the player or a link; the storage answers `Range` with `206`.
- **Pros:** Zero video bytes through the API; works with a Bearer-authenticated API call followed by a plain `<video src>` (and through the BFF); `Range`/`206` handled natively by the storage; matches the diagram.
- **Cons:** URL valid for anyone who has it until it expires; the client must request a new URL after expiry for long sessions.

### Option B: API answers `302` to the presigned URL
- Same signing, delivered as a redirect.
- **Pros:** Works directly in `<video src>` and `curl -L` when no auth header is needed.
- **Cons:** With Bearer auth the browser cannot follow the redirect from a media element; through the BFF, redirects of authenticated calls are awkward to forward.

### Option C: API proxies the object with `Range` support
- The API reads the requested range from storage and streams it with `206`.
- **Pros:** Full control (auth per request, no shareable URLs).
- **Cons:** Every playback byte passes through the API, contradicting the diagram and the "no impact" concern; more code (range parsing, headers).

### Option D: HLS/DASH transcoding
- Worker produces segmented renditions; player fetches a manifest.
- **Pros:** Adaptive bitrate, the industry approach at scale.
- **Cons:** Heavy transcoding work and storage multiplication; not required by any Phase 03 capability (progressive streaming with `Range` meets "without full download").

**Recommendation:** **Option A** — it keeps delivery off the API, works with the existing Bearer + BFF model, and satisfies streaming through native `Range`/`206` from the storage. URL expiry: 1h for streaming, 15min for download (configurable). Both endpoints answer only for `ready` videos (`409` otherwise, per the error envelope of `phase-02-auth/TD-07`). Option B can be added in Phase 05 for anonymous playback if useful.

**Decision:** A (presigned GET URL in JSON, `Range`/206 from storage)
**Libraries:** @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-19 — The owner's video read endpoint (`GET /videos/:publicId`) returns `thumbnailUrl`: a presigned GET signed with the public endpoint, 1h expiry, present when the thumbnail exists (`ready`) and `null` otherwise. No dedicated thumbnail endpoint. Rationale: AMB-2, the user decided Phase 03 delivers the thumbnail.

---

## TD-13: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The status must be reflected in the database (`draft → processing → ready | failed`, per the exercise). Phase 04 adds a separate draft → publication flow and public/unlisted visibility, so the processing state must not block that design. Processing can fail transiently (storage/network) or permanently (not a video). Depends on TD-01 and TD-06.

**Options:**

### Option A: One processing status enum (`draft`, `processing`, `ready`, `failed`) + `failure_reason`; publication left to Phase 04 as a separate column
- `draft` = pre-registered, upload not completed; `processing` = upload completed, job enqueued or running; `ready` = metadata and thumbnail saved; `failed` = retries exhausted or unrecoverable input. Jobs have 3 attempts with exponential backoff (e.g., 30s base); errors classified as permanent (`UnrecoverableError`: no video stream, ffprobe cannot parse) skip retries. On final failure the worker sets `failed` and a short, user-safe `failure_reason`; details go to the log.
- **Pros:** Matches the required cycle literally; Phase 04 adds `published_at`/visibility without changing this enum; failure reason visible to the owner.
- **Cons:** The word "draft" will coexist with Phase 04's publication draft; the plan must define it precisely.

### Option B: Single enum covering processing and publication (`uploading`, `processing`, `ready`, `failed`, later `published`)
- One column for the whole video lifecycle.
- **Pros:** One field to filter by.
- **Cons:** Mixes two independent dimensions (a published video re-processing, an unlisted ready video); Phase 04 would have to reshape the enum.

### Option C: Status derived from fields (no enum)
- `ready` when `duration` and `thumbnail_key` are set, etc.
- **Pros:** No state column to keep in sync.
- **Cons:** `failed` and `processing` cannot be derived; queries become ambiguous.

**Recommendation:** **Option A** — it is the cycle the phase asks for, keeps processing and publication orthogonal for Phase 04, and puts retry policy where the queue already handles it. Allowed transitions enforced in the service: `draft → processing` (completion), `processing → ready | failed` (worker), `failed → processing` only through a re-process action, which is out of scope for this phase.

**Decision:** A (`draft/processing/ready/failed` + `failure_reason`, 3 attempts)
**Libraries:** @nestjs/bullmq

---

## TD-14: Access Policy for Video Data, Streaming and Download in Phase 03

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Phase 03 has no publication yet (Phase 04) and anonymous viewing is Phase 05. Every Phase 03 video is a processing draft from the platform's point of view. The guard is global and deny-by-default (`@Public()` opts out). Authorization is checked by ownership: the video belongs to the caller's channel.

**Options:**

### Option A: Owner only in Phase 03
- All `videos` endpoints require auth; reading status, stream and download URLs requires that the video belongs to the caller's channel (`404` otherwise, not revealing existence).
- **Pros:** No unpublished content reachable by others; Phase 04/05 widen access when publication and visibility exist.
- **Cons:** Streaming can only be demonstrated by the owner in this phase.

### Option B: Anyone (anonymous) for `ready` videos via public id
- `@Public()` stream/download for `ready` videos.
- **Pros:** Demonstrates the unique URL publicly now.
- **Cons:** Exposes content that was never published; anticipates Phase 05's anonymous access and Phase 04's visibility rules, which would then have to be rolled back or reshaped.

### Option C: Any authenticated user for `ready` videos
- Auth required, ownership not.
- **Pros:** Partial sharing for demos.
- **Cons:** Same publication problem as B; a policy no later phase asks for.

**Recommendation:** **Option A** — Phase 03 videos are unpublished by definition, and opening access before Phase 04's publication flow would expose drafts. Ownership is checked in the service layer on every operation (resolve the caller's channel, filter by `channel_id`).

**Decision:** A (owner only)
**Libraries:** —

**Revisions:**

- 2026-12-19 — A non-owner and an unknown `publicId` get the same `404` with the same domain code (`VIDEO_NOT_FOUND`, envelope of `phase-02-auth/TD-07`) on every videos endpoint, including upload, stream and download. Rationale: AMB-4; aligns the recommendation with the text of Option A.

---

## TD-15: Test Infrastructure for Storage, Queue and FFmpeg

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Tests run inside `nestjs-api` (`docker compose exec nestjs-api ...`), whose image has no FFmpeg. The exercise requires that storage, queue and worker be exercised by tests against the real Compose infra, not mocked. The upload-to-ready flow is asynchronous.

**Options:**

### Option A: FFmpeg in the shared dev image; integration tests against real storage/Redis; e2e drives the real worker container
- `Dockerfile.dev` installs `ffmpeg` (used by both `nestjs-api` and `worker`, TD-08). Integration specs hit the real storage and Redis services (using a dedicated test bucket and queue prefix); the FFmpeg adapter is integration-tested with a small committed fixture (a few seconds of generated video). The e2e uploads the fixture through presigned multipart, completes, and polls the status until `ready` with a bounded timeout (worker running in Compose).
- **Pros:** One image, one test command, real infra everywhere; matches the existing "integration and e2e with `--runInBand`" setup.
- **Cons:** Bigger dev image; e2e depends on the worker container being up; polling adds seconds to the suite.

### Option B: Worker tests run inside the worker container
- FFmpeg only in the worker image; worker specs run with `docker compose exec worker npm test ...`.
- **Pros:** Lean API image.
- **Cons:** Two test entrypoints, which splits the Definition of Done command; Jest config must partition suites by container.

### Option C: Mock FFmpeg and the queue in tests
- Unit tests only; no real processing in the suite.
- **Pros:** Fast, simple.
- **Cons:** Violates the exercise's "do not mock what the Compose infra can run"; the riskiest code (FFmpeg arguments, presigned multipart) goes untested.

**Recommendation:** **Option A** — one image and one test command keep the Definition of Done unchanged, while the worker, storage and queue are exercised for real. A 10GB file is not uploaded in tests: capacity is proven by the part-size arithmetic of TD-05 plus a size-limit rejection test, and a manual smoke test with a 1–2GB file is documented.

**Decision:** A (FFmpeg in shared image, real infra, e2e polls worker)
**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Queue technology | A (BullMQ on Redis/Valkey) | A |
| TD-02 | Repo-wide | Local S3-compatible storage image | A (MinIO via Chainguard image, pinned by digest) | A |
| TD-03 | Backend | Bucket and object key layout | A (one bucket, `videos/{videoId}/...`) | A |
| TD-04 | Backend | Internal and public storage endpoints | A (internal client + signing-only public client) | A |
| TD-05 | Cross-layer | Upload protocol for up to 10GB | A (presigned S3 multipart, 100MiB parts, resumable) | A |
| TD-06 | Backend | Completion and enqueue consistency | A (idempotent completion, `jobId = videoId`) | A |
| TD-07 | Backend | Abandoned uploads | C + lifecycle rule (abort endpoint; DB cleanup deferred) | C |
| TD-08 | Repo-wide | Worker runtime | A (separate Compose service, same codebase, application context) | A |
| TD-09 | Backend | FFmpeg invocation and metadata | A (`spawn` adapter over system binaries) | A |
| TD-10 | Backend | Worker access to the source file | A (presigned GET URL as FFmpeg input) | A |
| TD-11 | Cross-layer | Unique public video identifier | A (11-char base62 random, unique index, retry) | A |
| TD-12 | Cross-layer | Streaming and download delivery | A (presigned GET URL in JSON, `Range`/206 from storage) | A |
| TD-13 | Backend | Status lifecycle and failure handling | A (`draft/processing/ready/failed` + `failure_reason`, 3 attempts) | A |
| TD-14 | Backend | Access policy in Phase 03 | A (owner only) | A |
| TD-15 | Repo-wide | Test infrastructure for storage, queue and FFmpeg | A (FFmpeg in shared image, real infra, e2e polls worker) | A |
