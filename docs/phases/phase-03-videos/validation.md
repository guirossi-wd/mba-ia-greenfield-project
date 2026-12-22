---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T18:32:07-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T18:29:45-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-07 abort endpoint has no matching transition in the TD-13 status lifecycle"
    resolved_by: phase-03-videos/TD-07
  - id: AMB-1
    status: resolved
    summary: "TD-10 worker presigned GET: which signer (internal vs public endpoint, TD-04)"
    resolved_by: phase-03-videos/TD-04
  - id: AMB-2
    status: resolved
    summary: "Thumbnail exposure in Phase 03 API is undefined (stored privately, never served)"
    resolved_by: phase-03-videos/TD-12
  - id: AMB-3
    status: resolved
    summary: "Draft pre-registration payload and required video fields (title) unspecified"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-4
    status: resolved
    summary: "Response for a non-owner accessing a video (403 vs 404) not defined by TD-14"
    resolved_by: phase-03-videos/TD-14
  - id: MD-1
    status: resolved
    summary: "No TD for bucket provisioning: creation, lifecycle rule, CORS and ETag exposure"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-1
    status: resolved
    summary: "TD-02 spike pending: Chainguard MinIO image pull, digest and presigned multipart"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-2
    status: resolved
    summary: "TD-04 pending check: presigned URL valid after origin rewrite to internal host"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-3
    status: resolved
    summary: "TD-07 pending check: lifecycle rule for incomplete multipart supported locally"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-4
    status: resolved
    summary: "TD-01 queue server image open: valkey/valkey vs redis, tag to pin"
    resolved_by: phase-03-videos/TD-01
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **IC-1** _(resolved_by phase-03-videos/TD-07)_ — TD-07 abort endpoint has no matching transition in the TD-13 status lifecycle. Abort keeps the video in `draft` and clears the upload session (revision, user decision).
- **AMB-1** _(resolved_by phase-03-videos/TD-04)_ — TD-10 worker presigned GET: which signer (internal vs public endpoint, TD-04). Worker presigns its FFmpeg input with the internal client; public client only for caller-facing URLs (revision, verified `206`).
- **AMB-2** _(resolved_by phase-03-videos/TD-12)_ — Thumbnail exposure in Phase 03 API is undefined (stored privately, never served). `GET /videos/:publicId` returns `thumbnailUrl` (presigned, 1h, `null` until `ready`) (revision, user decision).
- **AMB-3** _(resolved_by phase-03-videos/TD-05)_ — Draft pre-registration payload and required video fields (title) unspecified. `POST /videos` fields and response defined: `title`, `fileName`, `fileSize`, `mimeType`; `uploadId` server-side (revision, defined by the agent at the user's request).
- **AMB-4** _(resolved_by phase-03-videos/TD-14)_ — Response for a non-owner accessing a video (403 vs 404) not defined by TD-14. Non-owner and unknown id answer the same `404` `VIDEO_NOT_FOUND` (revision, user decision).
- **MD-1** _(resolved_by phase-03-videos/TD-02)_ — No TD for bucket provisioning: creation, lifecycle rule, CORS and ETag exposure. Resolved as a revision through /decide, not a new TD: TD-02 had deferred bucket creation. Storage module creates the bucket idempotently on startup; no local CORS config (MinIO `NotImplemented`, ETag already exposed); no lifecycle rule.
- **OQ-1** _(resolved_by phase-03-videos/TD-02)_ — TD-02 spike pending: Chainguard MinIO image pull, digest and presigned multipart. Spike confirmed the Chainguard MinIO image by digest, presigned multipart and `Range` `206` (revision).
- **OQ-2** _(resolved_by phase-03-videos/TD-04)_ — TD-04 pending check: presigned URL valid after origin rewrite to internal host. Origin rewrite alone gives `403`; rewrite plus original `Host` gives `200`; e2e uses `node:http` with `Host` (revision).
- **OQ-3** _(resolved_by phase-03-videos/TD-07)_ — TD-07 pending check: lifecycle rule for incomplete multipart supported locally. Lifecycle `AbortIncompleteMultipartUpload` unsupported; MinIO stale-upload cleanup not observed; C kept, scheduled cleanup is a follow-up (revision).
- **OQ-4** _(resolved_by phase-03-videos/TD-01)_ — TD-01 queue server image open: valkey/valkey vs redis, tag to pin. `valkey/valkey:9.2.2-alpine` pinned by digest with `noeviction` (revision, user decision).
