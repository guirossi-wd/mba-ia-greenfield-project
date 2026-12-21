---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-get.e2e-spec.ts
---

# GET /videos/:publicId — Test Plan

## Application Overview

`GET /videos/:publicId` devolve ao dono o estado do vídeo: status, metadados do arquivo, motivo de falha e thumbnail. É como o cliente acompanha o processamento. `metadata` e `thumbnailUrl` só vêm preenchidos em `ready` (a thumbnail é uma URL pré-assinada de `videos/{id}/thumbnail.jpg` com o cliente público e 1h de validade); `failureReason` só em `failed`. A resposta nunca expõe identificadores internos nem chaves de objeto. Outro usuário recebe `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. Ler o vídeo por status

**Setup:** `Test.createTestingModule({ imports: [AppModule] }).compile()` com o `ValidationPipe` e os filtros globais de `main.ts`; `beforeEach` com `cleanAllTables(dataSource)`; dono registrado e confirmado pela API, com `access_token`; vídeo `draft` criado por `POST /videos`; vídeos `ready` e `failed` gravados direto no repositório de `Video` no canal do dono (o worker não participa deste spec), e para o `ready` uma JPEG gravada pelo `StorageService` em `videos/{id}/thumbnail.jpg`; storage (MinIO) real do Compose; `GET` em URL pré-assinada pelo helper `src/test/presigned-request.ts`.

#### 1.1. draft-sem-metadata-e-sem-thumbnail

**Covers AC:** #1, #5
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId} do vídeo `draft` com o token do dono
    - expect: status `200` com `status: "draft"`, `metadata: null`, `failureReason: null` e `thumbnailUrl: null`
    - expect: `publicId`, `title`, `fileName`, `mimeType`, `fileSize`, `createdAt` e `updatedAt` preenchidos
    - expect: o corpo não tem `id`, `channel_id`, `channelId`, `upload_id`, `uploadId` nem chave de objeto (`videos/...`)

#### 1.2. ready-com-metadata-e-thumbnail-jpeg

**Covers AC:** #2, #5
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId} do vídeo `ready` com o token do dono
    - expect: status `200` com `status: "ready"` e `metadata` com `durationSeconds`, `width`, `height`, `videoCodec` e `containerFormat` preenchidos
    - expect: `thumbnailUrl` começa por `STORAGE_PUBLIC_ENDPOINT`
    - expect: o corpo não tem `id`, `channel_id`, `upload_id` nem chave de objeto
  2. GET na `thumbnailUrl` pelo helper de URL pré-assinada
    - expect: status `200` com `Content-Type: image/jpeg`

#### 1.3. failed-com-motivo-e-sem-metadata

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId} do vídeo `failed` com o token do dono
    - expect: status `200` com `status: "failed"`, `failureReason` preenchido, `metadata: null` e `thumbnailUrl: null`

### 2. Isolamento por dono

**Setup:** o mesmo do grupo 1, mais um segundo usuário registrado e confirmado, com canal próprio e `access_token`.

#### 2.1. outro-usuario-recebe-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId} do vídeo `draft` do dono com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
