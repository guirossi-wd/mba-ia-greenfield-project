---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.4
target_file: test/videos-create.e2e-spec.ts
---

# POST /videos — Test Plan

## Application Overview

`POST /videos` pré-cadastra um vídeo como rascunho no canal do usuário autenticado e inicia um upload multipart no storage. A API valida o corpo (`title`, `fileName`, `fileSize`, `mimeType` `video/*`), confere `fileSize` contra `VIDEO_MAX_FILE_SIZE`, grava a linha em `videos` com `status = 'draft'` e `upload_id`, e devolve as URLs pré-assinadas das partes (assinadas com `STORAGE_PUBLIC_ENDPOINT`) para o cliente enviar o arquivo direto ao storage. O `uploadId` nunca sai no corpo da resposta.

## Test Scenarios

### 1. Criar o rascunho e iniciar o upload multipart

**Setup:** `Test.createTestingModule({ imports: [AppModule] }).compile()` com o `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) e os filtros globais de `main.ts`; `beforeEach` com `cleanAllTables(dataSource)`; usuário registrado e confirmado pela API (captura do token de confirmação como em `test/auth.e2e-spec.ts`) e `access_token` obtido no login; storage (MinIO) real do Compose; `PUT` em URL pré-assinada pelo helper `src/test/presigned-request.ts`.

#### 1.1. criar-rascunho-retorna-partes-e-grava-linha

**Covers AC:** #1, #6, #7
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos com `Authorization: Bearer <access_token>` e body `{ title: "Meu vídeo", fileName: "clip.mp4", fileSize: 1048576, mimeType: "video/mp4" }`
    - expect: status `201`
    - expect: `publicId` com 11 caracteres de `[0-9A-Za-z]`, `status: "draft"`, `partSize`, `partCount: 1`, `parts` com 1 item `{ partNumber: 1, url }` e `expiresAt` em ISO-8601
    - expect: o corpo não tem `uploadId`, `upload_id`, `id` nem `channel_id`
  2. Consultar a linha em `videos` pelo `public_id` devolvido
    - expect: `status = 'draft'`, `channel_id` igual ao canal do usuário chamador e `upload_id` preenchido
  3. Enviar `PUT` com 1 MiB de bytes para `parts[0].url` pelo helper de URL pré-assinada
    - expect: `parts[0].url` começa por `STORAGE_PUBLIC_ENDPOINT`
    - expect: o storage responde `200` com header `ETag`

#### 1.2. tamanho-maximo-gera-103-partes

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos autenticado com body válido e `fileSize: 10737418240`
    - expect: status `201`
    - expect: `partCount: 103` e `parts` com 103 itens numerados de 1 a 103

#### 1.3. arquivo-acima-do-limite-nao-cria-linha

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos autenticado com body válido e `fileSize: 10737418241`
    - expect: status `400` com `error: "FILE_TOO_LARGE"`
  2. Contar as linhas da tabela `videos`
    - expect: nenhuma linha criada

### 2. Validação e autenticação

**Setup:** o mesmo do grupo 1.

#### 2.1. corpo-invalido-retorna-validation-error

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos autenticado com body válido exceto `mimeType: "image/png"`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos autenticado sem o campo `title`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  3. POST /videos autenticado com body válido mais `description: "texto"`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  4. Contar as linhas da tabela `videos`
    - expect: nenhuma linha criada

#### 2.2. sem-token-retorna-401

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos sem header `Authorization` e com body válido
    - expect: status `401`
