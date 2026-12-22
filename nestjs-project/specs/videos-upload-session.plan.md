---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-upload-session.e2e-spec.ts
---

# Sessão de upload (GET /videos/:publicId/upload/parts e DELETE /videos/:publicId/upload) — Test Plan

## Application Overview

Os dois endpoints controlam a sessão de upload multipart de um rascunho. `GET /videos/:publicId/upload/parts` reassina as URLs de todas as partes para o dono retomar um upload depois de expirar ou falhar, sem escrever no banco. `DELETE /videos/:publicId/upload` aborta o multipart no storage e grava `upload_id = null`, mantendo o vídeo em `draft`. Sem sessão ativa, os dois respondem `409 UPLOAD_NOT_IN_PROGRESS`. Vídeo de outro canal, `publicId` desconhecido e `publicId` malformado respondem o mesmo `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. Renovar e abortar a sessão de upload

**Setup:** `Test.createTestingModule({ imports: [AppModule] }).compile()` com o `ValidationPipe` e os filtros globais de `main.ts`; `beforeEach` com `cleanAllTables(dataSource)`; dono registrado e confirmado pela API, com `access_token`; rascunho criado por `POST /videos` (`fileSize: 1048576`, `mimeType: "video/mp4"`); storage (MinIO) real do Compose; `PUT` em URL pré-assinada pelo helper `src/test/presigned-request.ts`.

#### 1.1. renovar-urls-com-sessao-ativa

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts com o token do dono
    - expect: status `200`
    - expect: `partSize`, `partCount: 1`, `parts` com 1 item `{ partNumber: 1, url }` e `expiresAt` em ISO-8601
    - expect: a URL é nova (assinatura diferente da devolvida pelo `POST /videos`) e começa por `STORAGE_PUBLIC_ENDPOINT`

#### 1.2. abortar-mantem-draft-e-invalida-urls

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. DELETE /videos/{publicId}/upload com o token do dono
    - expect: status `204` sem corpo
  2. Consultar a linha em `videos` pelo `public_id`
    - expect: `status = 'draft'` e `upload_id` nulo
  3. Enviar `PUT` de 1 MiB para a URL de parte devolvida antes do abort
    - expect: o storage recusa o envio (status `404` `NoSuchUpload`)

#### 1.3. sessao-abortada-retorna-409

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. DELETE /videos/{publicId}/upload com o token do dono
    - expect: status `204`
  2. GET /videos/{publicId}/upload/parts com o token do dono
    - expect: status `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`
  3. DELETE /videos/{publicId}/upload de novo com o token do dono
    - expect: status `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`

### 2. Isolamento por dono e publicId inválido

**Setup:** o mesmo do grupo 1, mais um segundo usuário registrado e confirmado, com canal próprio e `access_token`.

#### 2.1. outro-usuario-recebe-404-igual-ao-desconhecido

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. DELETE /videos/{publicId}/upload com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/{publicIdDesconhecido}/upload/parts com o token do dono, usando um `publicId` válido de 11 caracteres que não existe
    - expect: corpo idêntico ao do passo 1
  4. Consultar a linha em `videos` do rascunho do dono
    - expect: `upload_id` continua preenchido (o `DELETE` do segundo usuário não abortou nada)

#### 2.2. public-id-malformado-retorna-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. GET /videos/abc/upload/parts com o token do dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. DELETE /videos/abc/upload com o token do dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
