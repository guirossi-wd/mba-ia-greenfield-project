---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-19T18:31:32-03:00"
  bullmq:
    version: "^6.9.0"
    context7_id: "/websites/bullmq_io"
    fetched_at: "2026-12-19T18:31:32-03:00"
  ioredis:
    version: "^5.11.1"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-19T18:31:32-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-19T18:31:32-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-19T18:31:32-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T18:29:45-03:00"
---

# phase-03-videos — Library References

Distilled docs for libraries decided in this slice. Pulled via Context7. Versions are the ones installed in `nestjs-project/package.json`. Two differ from the latest published at fetch time, changed during implementation (see `progress.md`): `@nestjs/bullmq` stays on 11 because 12 is ESM-only and Jest (CommonJS) does not load it (SI-03.6); `ioredis` stays on 5 because `typeorm@0.3.28` declares the peer `ioredis@^5.0.4` (SI-03.1). The APIs described below exist in the installed versions. Re-fetch when the underlying TD changes.

## Infrastructure images (not npm libraries)

Pinned during `/plan-resolve 03` (TD-01 and TD-02 revisions). Images are referenced by tag plus digest in Compose.

| Service | Image | Digest | Version | Notes |
|---------|-------|--------|---------|-------|
| Queue (TD-01) | `valkey/valkey:9.2.2-alpine` | `sha256:ae04a5023e8dcdcf6aee74542ca38e1e55769bad888e7b2fb99c232b6a63b21a` | Valkey 9.2.2 | Start with `--maxmemory-policy noeviction` (BullMQ requirement). |
| Storage (TD-02) | `cgr.dev/chainguard/minio` | `sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6` | MinIO `RELEASE.2026-12-14T00-10-59Z` | Entrypoint is `/usr/bin/minio`; command `server /data`; runs as uid 65532; a named volume on `/data` works without extra permissions. |

**Spike findings (2026-12-19), relevant to implementation:**

- Presigned multipart works end to end: `CreateMultipartUpload` (server), presigned `UploadPart` PUT (client), `CompleteMultipartUpload` with the returned `ETag` (server).
- Signature and host: a URL signed for `http://localhost:9000` fails with `403 SignatureDoesNotMatch` when only its origin is rewritten to `http://storage:9000`; it succeeds when the request keeps `Host: localhost:9000`. Use `node:http` for that request (`fetch` does not allow overriding `Host`).
- CORS: `PutBucketCors` returns `NotImplemented`; MinIO answers any `Origin` by default (preflight `204`, `Access-Control-Allow-Origin` echoed) and `Access-Control-Expose-Headers` includes `Etag`.
- Lifecycle: `AbortIncompleteMultipartUpload` is rejected (`InvalidArgument`) and silently dropped when combined with `Expiration`; do not configure it locally.
- Range: presigned GET with `Range: bytes=0-1023` answers `206` with `Content-Range`.
- Git Bash on Windows rewrites `/data` in `docker run` arguments to a Windows path (`MSYS_NO_PATHCONV=1` avoids it); not an issue inside Compose files.

## @nestjs/bullmq

**Source:** `/nestjs/docs.nestjs.com` (Context7), `content/application/queues.md`. Maps to TD-01, TD-06, TD-08, TD-13.

### Root connection with config injection

Use `forRootAsync` with the project's namespaced config (`registerAs`, phase 01 convention). BullMQ options take `connection` (not `redis`, which is the legacy `@nestjs/bull` shape).

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  useFactory: async (configService: ConfigService) => ({
    connection: {
      host: configService.get('QUEUE_HOST'),
      port: configService.get('QUEUE_PORT'),
    },
  }),
  inject: [ConfigService],
});
```

In this project, inject the queue config factory (`@Inject(queueConfig.KEY)` / `inject: [queueConfig.KEY]`) instead of `ConfigService.get`, following the phase 01 convention.

### Producer (API side)

Register the queue with `BullModule.registerQueue({ name })` and inject it by name:

```typescript
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';

@Injectable()
export class AudioService {
  constructor(@InjectQueue('audio') private audioQueue: Queue) {}
}
```

### Consumer (worker side, TD-08)

The processor extends `WorkerHost` and implements `process()`. Per TD-08 it is imported only by `WorkerModule`, so the API process does not start a worker.

```typescript
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';

@Processor('invoices')
export class InvoiceProcessor extends WorkerHost {
  async process(job: Job<{ orderId: string }>) {
    // ...
  }
}
```

## bullmq

**Source:** `/websites/bullmq_io` (Context7). Maps to TD-01, TD-06, TD-13.

### Server requirements

Redis 6.2+ or compatible servers (Valkey, Dragonfly). `maxmemory-policy` must be `noeviction`: "This is the only setting that guarantees the correct behavior of the queues."

### Deterministic job id (TD-06)

```typescript
await myQueue.add('wall', { color: 'pink' }, { jobId: customJobId });
```

The id must be unique within the queue; adding a job with an existing id is ignored. Custom ids must not contain `:` and must not be digit-only strings (a UUID `videoId` satisfies both). Deduplication only holds while the job is retained, so `removeOnComplete` / `removeOnFail` must be set consciously.

### Retries with backoff (TD-13)

```typescript
await queue.add('test-retry', { foo: 'bar' }, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
});
```

Delay is `2 ^ (attempts - 1) * delay` ms. Without `attempts` a failed job is not retried.

### Unrecoverable failures (TD-09, TD-13)

Throwing `UnrecoverableError` moves the job to the failed set without retries, overriding `attempts` (e.g. input with no video stream).

### Job retention

```typescript
new Worker('myQueueName', async (job) => { /* ... */ }, {
  connection,
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
});
```

## ioredis

**Source:** `/redis/ioredis` (Context7). Transport used by BullMQ (TD-01).

- Connection by options object: `new Redis({ host, port, username, password, db })`, or a `redis://` URL.
- `maxRetriesPerRequest` (default `20`): set to `null` so queued commands wait for reconnection instead of failing with `MaxRetriesPerRequestError`; BullMQ workers expect this setting on their connection.
- `enableOfflineQueue` (default `true`): commands issued before the connection is ready are queued.

## @aws-sdk/client-s3

**Source:** `/aws/aws-sdk-js-v3` (Context7). Maps to TD-02, TD-03, TD-04, TD-05, TD-07.

### Client against the local server (TD-04)

`forcePathStyle` comes only from the client constructor (no env or shared-config selector) and defaults to `false`; it is required for MinIO.

```typescript
const client = new S3({
  endpoint: 'http://localhost:8080/path',
  forcePathStyle: true,
  region: 'us-west-2',
  credentials: { accessKeyId: 'CLIENT_TEST', secretAccessKey: 'CLIENT_TEST' },
});
```

Two clients per TD-04: internal (`STORAGE_ENDPOINT`, makes requests) and public (`STORAGE_PUBLIC_ENDPOINT`, signs client-facing URLs only).

### Multipart completion (TD-05, TD-06)

- Each `UploadPart` response carries an `ETag`; the client keeps `{ PartNumber, ETag }` pairs. The SDK's own uploader fails with "Missing Bucket CORS configuration for ETag header?" when a browser cannot read `ETag`, which is why production S3 needs `ExposeHeaders: ['ETag']`.
- `CompleteMultipartUpload` takes `MultipartUpload: { Parts: [...] }` sorted by ascending `PartNumber` (1 to 10,000).
- Commands used by the decided flow: `HeadBucket` / `CreateBucket` (startup provisioning, TD-02 revision), `CreateMultipartUpload`, `ListParts` (resume), `CompleteMultipartUpload`, `HeadObject` (real size check), `AbortMultipartUpload` (TD-07).

## @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` (Context7), `packages/s3-request-presigner`. Maps to TD-04, TD-05, TD-10, TD-12.

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
const client = new S3Client(clientParams);
const url = await getSignedUrl(client, new GetObjectCommand(getObjectParams), { expiresIn: 3600 });
```

- `expiresIn` defaults to `900` seconds; the SigV4 maximum is 7 days (`604800`). Decided values: 1h for part URLs, streaming and thumbnail; 15min for download (TD-05, TD-12).
- Works for any command, including `UploadPartCommand` (part URLs, TD-05).
- Download (TD-12): set `ResponseContentDisposition: 'attachment; filename="..."'` on `GetObjectCommand`; response-header overrides (`response-content-disposition`, `response-content-type`, …) require a signed request, which a presigned URL is.
