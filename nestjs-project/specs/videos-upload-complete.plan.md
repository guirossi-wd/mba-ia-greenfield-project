---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:publicId/upload/complete — Test Plan

## Application Overview

`POST /videos/:publicId/upload/complete` fecha o upload multipart de um rascunho: confere as partes e o tamanho no storage (`ListParts`), conclui o multipart, confere o tamanho real do objeto (`HeadObject`), move o vídeo para `processing` com `file_size` real e `upload_id = null` e publica o job `video.process` na fila `video-processing` com `jobId` igual ao `id` interno do vídeo. A chamada é idempotente: em `processing` só reenfileira com o mesmo `jobId`; em `ready` ou `failed` não tem efeito. Partes faltando respondem `409 UPLOAD_INCOMPLETE` mantendo a sessão; sessão abortada responde `409 UPLOAD_NOT_IN_PROGRESS`.

## Test Scenarios

### 1. Concluir o upload e enfileirar o processamento

**Setup:** `Test.createTestingModule({ imports: [AppModule] }).compile()` com o `ValidationPipe` e os filtros globais de `main.ts`; `beforeEach` com `cleanAllTables(dataSource)` e limpeza da fila `video-processing` (`Queue.obliterate`, obtida por `getQueueToken(VIDEO_PROCESSING_QUEUE)`); `QUEUE_PREFIX` próprio do teste para o serviço `worker` em execução não consumir os jobs; dono registrado e confirmado pela API, com `access_token`; storage (MinIO) e fila (Valkey) reais do Compose; `PUT` das partes pelo helper `src/test/presigned-request.ts`, guardando o `ETag` de cada parte. Cenários com duas partes usam `partSize` de 5 MiB (`VIDEO_UPLOAD_PART_SIZE=5242880`, mínimo do S3 para parte não final) e `fileSize` de 5 MiB + 1 KiB.

#### 1.1. concluir-upload-move-para-processing-e-enfileira

**Covers AC:** #1, #6
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos com `fileSize: 1048576` e envio da parte única para a URL devolvida
    - expect: o storage devolve o `ETag` da parte 1
  2. POST /videos/{publicId}/upload/complete com o token do dono e body `{ parts: [{ partNumber: 1, etag }] }`
    - expect: status `200` com `{ publicId, status: "processing" }`
  3. Consultar a linha em `videos` e a fila `video-processing`
    - expect: `status = 'processing'`, `upload_id` nulo e `file_size` igual ao `ContentLength` de `HeadObject` em `videos/{id}/original`
    - expect: existe um job com id igual ao `id` interno do vídeo e payload `{ videoId: id }`

#### 1.2. repetir-conclusao-e-idempotente

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. Concluir o upload como no cenário 1.1
    - expect: status `200` com `status: "processing"`
  2. Repetir POST /videos/{publicId}/upload/complete com o mesmo body
    - expect: status `200` com o status atual (`"processing"`)
  3. Contar os jobs da fila `video-processing` para o vídeo
    - expect: um único job com id igual ao `id` interno do vídeo

#### 1.3. parte-faltando-mantem-sessao-e-permite-concluir-depois

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos com `fileSize` de 5 MiB + 1 KiB (`partCount: 2`) e envio só da parte 1
    - expect: o storage devolve o `ETag` da parte 1
  2. POST /videos/{publicId}/upload/complete com `{ parts: [{ partNumber: 1, etag }] }`
    - expect: status `409` com `error: "UPLOAD_INCOMPLETE"`
    - expect: a linha em `videos` continua `status = 'draft'` com `upload_id` preenchido
  3. Enviar a parte 2 e repetir a conclusão com as duas partes e seus `ETag`
    - expect: status `200` com `status: "processing"`

#### 1.4. conclusao-apos-abort-retorna-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos, envio da parte 1 e DELETE /videos/{publicId}/upload com o token do dono
    - expect: status `204` no abort
  2. POST /videos/{publicId}/upload/complete com a parte enviada
    - expect: status `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`
    - expect: nenhum job criado na fila para o vídeo

### 2. Validação do corpo

**Setup:** o mesmo do grupo 1.

#### 2.1. parts-vazio-retorna-validation-error

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-21T11:31:00Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete com o token do dono e body `{ parts: [] }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
    - expect: a linha em `videos` continua `status = 'draft'` com `upload_id` preenchido
