---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-18T18:29:28-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T18:29:45-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-18T18:29:28-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-18T18:29:28-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-18T18:29:28-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-18T18:29:28-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-18T18:29:28-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._
**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.
**Affected subprojects:** _Not named in the phase block._
**Deferred subprojects:** _None._
**Sequencing notes:** Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Fase 02 — Cadastro, Login e Gerenciamento de Conta (Depende de: Fase 01)
- **Phase 04:** Fase 04 — Gerenciamento de Vídeos e Canal (Depende de: Fase 02, Fase 03)

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Queue Technology | decided | A (BullMQ on Redis/Valkey) | @nestjs/bullmq, bullmq, ioredis |
|     └─ Last revision: 2026-12-19 — Queue server pinned to `valkey/valkey:9.2.2-alpine` (`sha256:ae04a5023e8dcdcf6aee74542ca38e1e557… | | | | | | |
| phase-03-videos/TD-02 | phase | Repo-wide | Local S3-Compatible Storage Image | decided | A (MinIO via Chainguard image, pinned by digest) | @aws-sdk/client-s3 |
|     └─ Last revision: 2026-12-19 — Bucket provisioning: the storage module creates the bucket idempotently on startup (`HeadBucket`… | | | | | | |
| phase-03-videos/TD-03 | phase | Backend | Bucket and Object Key Layout | decided | A (one bucket, `videos/{videoId}/...`) | — |
| phase-03-videos/TD-04 | phase | Backend | Internal and Public Storage Endpoints for Presigned URLs | decided | A (internal client + signing-only public client) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-19 — E2E client step: rewrite the URL origin to the internal endpoint and send the original public `H… | | | | | | |
| phase-03-videos/TD-05 | phase | Cross-layer | Upload Protocol for Files up to 10GB | decided | A (presigned S3 multipart, 100MiB parts, resumable) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-19 — `POST /videos` body: `title` (required, trimmed, 1-100 chars), `fileName` (required, 1-255 chars… | | | | | | |
| phase-03-videos/TD-06 | phase | Backend | Upload Completion and Enqueue Consistency | decided | A (idempotent completion, `jobId = videoId`) | @nestjs/bullmq |
| phase-03-videos/TD-07 | phase | Backend | Abandoned Uploads | decided | C (abort endpoint; DB cleanup deferred; lifecycle rule dropped, see Revisions) | @aws-sdk/client-s3 |
|     └─ Last revision: 2026-12-19 — Lifecycle rule dropped: MinIO rejects `AbortIncompleteMultipartUpload` alone (`InvalidArgument`)… | | | | | | |
| phase-03-videos/TD-08 | phase | Repo-wide | Worker Runtime | decided | A (separate Compose service, same codebase, application context) | @nestjs/bullmq |
| phase-03-videos/TD-09 | phase | Backend | FFmpeg Invocation and Extracted Metadata | decided | A (`spawn` adapter over system binaries) | — |
| phase-03-videos/TD-10 | phase | Backend | Worker Access to the Source File | decided | A (presigned GET URL as FFmpeg input) | @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-11 | phase | Cross-layer | Unique Public Video Identifier | decided | A (11-char base62 random, unique index, retry) | — |
| phase-03-videos/TD-12 | phase | Cross-layer | Streaming and Download Delivery | decided | A (presigned GET URL in JSON, `Range`/206 from storage) | @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-19 — The owner's video read endpoint (`GET /videos/:publicId`) returns `thumbnailUrl`: a presigned GE… | | | | | | |
| phase-03-videos/TD-13 | phase | Backend | Video Status Lifecycle and Failure Handling | decided | A (`draft/processing/ready/failed` + `failure_reason`, 3 attempts) | @nestjs/bullmq |
| phase-03-videos/TD-14 | phase | Backend | Access Policy for Video Data, Streaming and Download in Phase 03 | decided | A (owner only) | — |
|     └─ Last revision: 2026-12-19 — A non-owner and an unknown `publicId` get the same `404` with the same domain code (`VIDEO_NOT_F… | | | | | | |
| phase-03-videos/TD-15 | phase | Repo-wide | Test Infrastructure for Storage, Queue and FFmpeg | decided | A (FFmpeg in shared image, real infra, e2e polls worker) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-15 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-08, phase-03-videos/TD-15 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-04, phase-03-videos/TD-05 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-05, phase-03-videos/TD-07, phase-03-videos/TD-13 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-06, phase-03-videos/TD-09, phase-03-videos/TD-10, phase-03-videos/TD-13, phase-03-videos/TD-15 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-09, phase-03-videos/TD-10, phase-03-videos/TD-13, phase-03-videos/TD-15 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-11 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-04, phase-03-videos/TD-12, phase-03-videos/TD-14 |
| Download do vídeo pelo usuário | phase-03-videos/TD-04, phase-03-videos/TD-12, phase-03-videos/TD-14 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** it is the only option that gives job semantics (attempts, exponential backoff, deterministic `jobId`) out of the box with an official NestJS module, and it adds the dedicated queue service the phase requires. The transactional-enqueue advantage of B and D is covered by the idempotent completion endpoint of TD-06. Server image: `valkey/valkey` or `redis` (BullMQ supports Redis 6.2+ and compatible servers such as Valkey); image and tag pinned in `library-refs.md`.
**Libraries:** @nestjs/bullmq, bullmq, ioredis

**Revisions:**
- 2026-12-19 — Queue server pinned to `valkey/valkey:9.2.2-alpine` (`sha256:ae04a5023e8dcdcf6aee74542ca38e1e55769bad888e7b2fb99c232b6a63b21a`, Valkey 9.2.2), started with `--maxmemory-policy noeviction`. Rationale: OQ-4 resolved by the user (Valkey over Redis); BullMQ documents Valkey as a supported Redis-compatible server and requires `noeviction`.

### phase-03-videos/TD-02

**Recommendation:** it keeps the storage named by the plan with no API surprise, and the risk of an archived upstream is acceptable for a local development stand-in of S3 (production targets AWS S3). The code depends only on the S3 API through `@aws-sdk/client-s3`, so switching to C or D later changes one Compose service, not the application. Bucket creation must not depend on `minio/mc` (no longer pullable): create the bucket from the application on startup or from a one-shot init container (decided at plan level). Confirm that the image pulls and serves presigned multipart in `plan-resolve` before fixing it in `library-refs.md`.
**Libraries:** @aws-sdk/client-s3

**Revisions:**
- 2026-12-19 — Spike confirmed `cgr.dev/chainguard/minio@sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6` (MinIO `RELEASE.2026-12-14T00-10-59Z`): image pulls, starts with `server /data` on a named volume (process runs as uid 65532), and serves presigned multipart (create, presigned `UploadPart`, complete) and `Range` reads with `206`. Rationale: OQ-1, the confirmation this TD required before pinning the image.
- 2026-12-19 — Bucket provisioning: the storage module creates the bucket idempotently on startup (`HeadBucket`, then `CreateBucket` on 404) in both the API and the worker; no init container. No CORS configuration is applied locally: MinIO answers `PutBucketCors` with `NotImplemented`, accepts any origin by default and already exposes `ETag` (verified in the spike). A bucket CORS rule exposing `ETag` is a production (AWS S3) deployment requirement, outside this phase. No lifecycle rule is applied (see TD-07). Rationale: MD-1, recorded through /decide; this TD had left bucket creation to plan level.

### phase-03-videos/TD-03

**Recommendation:** one private bucket keyed by the internal video UUID keeps provisioning and cleanup trivial, and keys are server-generated only. Original filename and MIME are stored as columns, not in the key. Option B only pays off when thumbnails become public, which is a Phase 04/05 concern.
**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** it is the only option that keeps both the Docker networking rule and directly usable client URLs. The public endpoint is documented as a conscious, signing-only exception to the `localhost` rule (`STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` in `.env.example`). Path-style addressing (`forcePathStyle: true`) is required for the local server. E2E tests that upload parts replace the URL origin with the internal endpoint before the PUT; the signature stays valid when the server is configured to accept the original host, which must be verified in the spike of TD-02 (if it is not, the e2e runs the client step against `STORAGE_PUBLIC_ENDPOINT` from a container with `extra_hosts`).
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-19 — The worker presigns its FFmpeg input (TD-10) with the internal client (`STORAGE_ENDPOINT`); the public client signs only URLs returned to API callers (TD-05 part URLs, TD-12 stream, download and thumbnail URLs). Verified: an internally signed GET from inside the Docker network answers `206`. Rationale: AMB-1, the worker cannot reach the public endpoint from its container.
- 2026-12-19 — E2E client step: rewrite the URL origin to the internal endpoint and send the original public `Host` header (`node:http`; `fetch` does not allow setting `Host`). Spike: origin rewrite alone returns `403 SignatureDoesNotMatch`; rewrite plus the original `Host` returns `200` with `ETag`. The `extra_hosts` fallback is not needed. Rationale: OQ-2, verification required by this TD.

### phase-03-videos/TD-05

**Recommendation:** it is the only option that meets both "no impact on the system" and "resume after failure" with the stack's own primitives. Parameters: max size `10 * 1024^3` bytes; fixed part size of 100MiB (10GiB / 100MiB = 103 parts, far below the 10,000 limit, and above the 5MiB minimum); presigned URL expiry 1h, renewable by calling the parts endpoint again; declared MIME restricted to `video/*`, the real format confirmed by `ffprobe` (TD-09). E2E tests use a small file with a single part (the last part may be below 5MiB). Part size and the size limit are configurable through env.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-19 — `POST /videos` body: `title` (required, trimmed, 1-100 chars), `fileName` (required, 1-255 chars, stored as the original filename and never used in the object key), `fileSize` (required integer bytes, 1 to `10 * 1024^3`), `mimeType` (required, `video/*`). `description` is not accepted in this phase (nullable column, edited in Phase 04). Response: `publicId`, `status: draft`, `partSize`, `partCount`, `parts[{ partNumber, url }]`, `expiresAt`; the `uploadId` stays server-side because every route addresses the video by `publicId`. Rationale: AMB-3, fields defined by the agent at the user's request.

### phase-03-videos/TD-06

**Recommendation:** it gives at-least-once enqueueing with no new component, and the deterministic job id makes the retry safe. The worker must also be idempotent: it reprocesses safely (overwrites the thumbnail key, rewrites metadata) and ignores jobs whose video is not in `processing`.
**Libraries:** @nestjs/bullmq

### phase-03-videos/TD-07

**Recommendation:** plus the lifecycle rule of Option A when the local server supports it; automatic database cleanup of drafts belongs naturally with Phase 04's video management (deleting videos), while the lifecycle rule closes the cost leak with one line of bucket configuration. If the lifecycle rule is not supported by the TD-02 image, keep C and register the scheduled cleanup as a follow-up task.
**Libraries:** @aws-sdk/client-s3

**Revisions:**
- 2026-12-19 — `DELETE /videos/:publicId/upload` aborts the multipart upload, clears the stored upload session and keeps the video in `draft` (no TD-13 transition); the row stays until Phase 04's deletion. Restarting an upload on the same draft is out of scope. Rationale: IC-1, decided by the user.
- 2026-12-19 — Lifecycle rule dropped: MinIO rejects `AbortIncompleteMultipartUpload` alone (`InvalidArgument`) and silently discards it when combined with `Expiration`; MinIO's own stale-upload cleanup (`MINIO_API_STALE_UPLOADS_EXPIRY=1m`, interval 30s) did not remove an open upload within 210s, so it is not relied on. The decision stays C; a scheduled cleanup of abandoned uploads (Option B) is a follow-up task, and AWS S3 deployments should apply the lifecycle rule. Rationale: OQ-3, the fallback this TD already prescribed.

### phase-03-videos/TD-08

**Recommendation:** the diagram's separate container is satisfied without duplicating the persistence and storage layers, and the Definition of Done keeps running in a single project. The worker's processor module is imported only by `WorkerModule`; the API imports only the queue producer.
**Libraries:** @nestjs/bullmq

### phase-03-videos/TD-09

**Recommendation:** a typed adapter over `spawn` is a few dozen lines, has no abandoned dependency, and the Docker image already controls the FFmpeg version. Policies: metadata persisted = duration (seconds, decimal), width, height, video codec, audio codec, container format, bitrate and size; thumbnail = JPEG, 1280px wide keeping aspect ratio, frame at 10% of the duration capped at 10s (frame 0 for videos shorter than 1s); an input with no video stream is an unrecoverable failure (TD-13).
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** it is the only option whose cost does not scale with file size, which is what makes 10GB inputs viable in the worker. A fallback to B is not planned; if a format fails over HTTP it fails as a recoverable error and retries.
**Libraries:** @aws-sdk/s3-request-presigner

### phase-03-videos/TD-11

**Recommendation:** it meets "short and never conflicting" with no dependency, keeps internal keys private, and the shape (`[0-9A-Za-z]{11}`) is easy to validate in both API routes and future frontend routes. The public id is generated at pre-registration (`POST /videos`), so the URL exists from the draft on.
**Libraries:** —

### phase-03-videos/TD-12

**Recommendation:** it keeps delivery off the API, works with the existing Bearer + BFF model, and satisfies streaming through native `Range`/`206` from the storage. URL expiry: 1h for streaming, 15min for download (configurable). Both endpoints answer only for `ready` videos (`409` otherwise, per the error envelope of `phase-02-auth/TD-07`). Option B can be added in Phase 05 for anonymous playback if useful.
**Libraries:** @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-19 — The owner's video read endpoint (`GET /videos/:publicId`) returns `thumbnailUrl`: a presigned GET signed with the public endpoint, 1h expiry, present when the thumbnail exists (`ready`) and `null` otherwise. No dedicated thumbnail endpoint. Rationale: AMB-2, the user decided Phase 03 delivers the thumbnail.

### phase-03-videos/TD-13

**Recommendation:** it is the cycle the phase asks for, keeps processing and publication orthogonal for Phase 04, and puts retry policy where the queue already handles it. Allowed transitions enforced in the service: `draft → processing` (completion), `processing → ready | failed` (worker), `failed → processing` only through a re-process action, which is out of scope for this phase.
**Libraries:** @nestjs/bullmq

### phase-03-videos/TD-14

**Recommendation:** Phase 03 videos are unpublished by definition, and opening access before Phase 04's publication flow would expose drafts. Ownership is checked in the service layer on every operation (resolve the caller's channel, filter by `channel_id`).
**Libraries:** —

**Revisions:**
- 2026-12-19 — A non-owner and an unknown `publicId` get the same `404` with the same domain code (`VIDEO_NOT_FOUND`, envelope of `phase-02-auth/TD-07`) on every videos endpoint, including upload, stream and download. Rationale: AMB-4; aligns the recommendation with the text of Option A.

### phase-03-videos/TD-15

**Recommendation:** one image and one test command keep the Definition of Done unchanged, while the worker, storage and queue are exercised for real. A 10GB file is not uploaded in tests: capacity is proven by the part-size arithmetic of TD-05 plus a size-limit rejection test, and a manual smoke test with a 1–2GB file is documented.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase-that-lands-the-missing-screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |
