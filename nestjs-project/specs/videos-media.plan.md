---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-media.e2e-spec.ts
---

# Streaming e download (GET /videos/:publicId/stream e GET /videos/:publicId/download) — Test Plan

## Application Overview

Os dois endpoints entregam ao dono uma URL pré-assinada do arquivo original, sem passar bytes pela API. `stream` assina com `ResponseContentType` igual ao `mime_type` e validade de 1h; o storage atende o player com `Range` e `206`. `download` assina com `ResponseContentDisposition: attachment` e o nome original do arquivo, com validade de 15min. Só vídeos `ready` são servidos (`409 VIDEO_NOT_READY` nos demais status) e outro usuário recebe `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. Servir o vídeo pronto

**Setup:** `Test.createTestingModule({ imports: [AppModule] }).compile()` com o `ValidationPipe` e os filtros globais de `main.ts`; `beforeEach` com `cleanAllTables(dataSource)`; dono registrado e confirmado pela API, com `access_token`; vídeos gravados direto no repositório de `Video` no canal do dono em cada status (`draft`, `processing`, `ready`, `failed`), o `ready` com `mime_type: "video/mp4"`, `original_file_name` acentuado (ex.: `aula de revisão.mp4`) e um objeto de pelo menos 2 KiB gravado pelo `StorageService` em `videos/{id}/original` (o worker não participa deste spec); storage (MinIO) real do Compose; `GET` em URL pré-assinada pelo helper `src/test/presigned-request.ts`.

#### 1.1. stream-de-video-ready-responde-206-com-range

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId}/stream do vídeo `ready` com o token do dono
    - expect: status `200` com `url` iniciando por `STORAGE_PUBLIC_ENDPOINT`
    - expect: `expiresAt` cerca de 1h à frente do horário da chamada
  2. GET na `url` com `Range: bytes=0-1023` pelo helper de URL pré-assinada
    - expect: status `206` com 1024 bytes no corpo
    - expect: `Content-Type` igual ao `mimeType` do vídeo (`video/mp4`)

#### 1.2. download-de-video-ready-traz-nome-original

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId}/download do vídeo `ready` com o token do dono
    - expect: status `200` com `url` e `expiresAt` cerca de 15min à frente do horário da chamada
  2. GET na `url` pelo helper de URL pré-assinada
    - expect: status `200` com `Content-Disposition` iniciando por `attachment`
    - expect: `Content-Disposition` traz o nome original em `filename*=UTF-8''` codificado por RFC 5987 e um fallback ASCII em `filename`

### 2. Status não pronto e isolamento por dono

**Setup:** o mesmo do grupo 1, mais um segundo usuário registrado e confirmado, com canal próprio e `access_token`.

#### 2.1. video-nao-ready-retorna-409

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. Para cada vídeo `draft`, `processing` e `failed` do dono, GET /videos/{publicId}/stream com o token do dono
    - expect: status `409` com `error: "VIDEO_NOT_READY"`
  2. Para os mesmos vídeos, GET /videos/{publicId}/download com o token do dono
    - expect: status `409` com `error: "VIDEO_NOT_READY"`

#### 2.2. outro-usuario-recebe-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId}/stream do vídeo `ready` do dono com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/{publicId}/download do mesmo vídeo com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
