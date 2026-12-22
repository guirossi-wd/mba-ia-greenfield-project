---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T18:32:07-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-19T18:32:02-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T18:29:45-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-18T18:29:28-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o armazenamento de arquivos (vídeos e thumbnails) e o processamento em segundo plano por fila, com upload de vídeos de até 10GB sem impacto na performance, pré-cadastro automático do vídeo como rascunho ao iniciar o upload, processamento automático após o upload (extração de duração e metadados e geração de thumbnail a partir de um frame), URL única por vídeo, reprodução via streaming e download do vídeo pelo usuário.

---

## Step Implementations

### SI-03.1 — Infra: dependências, serviços de storage e fila no Compose e FFmpeg na imagem

**Description:** Instala as bibliotecas da fase e sobe os serviços de storage (MinIO) e fila (Valkey) no Compose, com FFmpeg na imagem compartilhada; é a base de todos os SIs seguintes.

**Technical actions:**

1. Instalar no container `@nestjs/bullmq`, `bullmq`, `ioredis`, `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` nas versões de `library-refs.md` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-04`).
2. Adicionar a `nestjs-project/compose.yaml` o serviço `storage` com `cgr.dev/chainguard/minio@sha256:e4d7e793dd1057d6b5c1157100022f00b3f78ca562aded06e88a6c32f75cb9a6`, `command: server /data`, volume nomeado em `/data`, portas `9000:9000` e credenciais por variável; healthcheck só se a imagem tiver binário para isso (a imagem Chainguard pode não ter shell nem `curl`), senão `condition: service_started` e a criação do bucket com retentativa do SI-03.2 cobre a espera (per `phase-03-videos/TD-02`).
3. Adicionar o serviço `queue` com `valkey/valkey:9.2.2-alpine@sha256:ae04a5023e8dcdcf6aee74542ca38e1e55769bad888e7b2fb99c232b6a63b21a`, `--maxmemory-policy noeviction`, volume nomeado e healthcheck `valkey-cli ping`; incluir `storage` e `queue` no `depends_on` do `nestjs-api` (per `phase-03-videos/TD-01`).
4. Instalar `ffmpeg` (que traz `ffprobe`) no `Dockerfile.dev`, a imagem usada pela API, pelos testes e pelo worker (per `phase-03-videos/TD-15`, `phase-03-videos/TD-09`).
5. Acrescentar ao `.env.example` as variáveis `STORAGE_ENDPOINT=http://storage:9000`, `STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` (exceção consciente à regra do `localhost`, só para assinar URLs devolvidas ao cliente, per `phase-03-videos/TD-04`), `STORAGE_REGION`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET`, `QUEUE_HOST=queue`, `QUEUE_PORT`, `VIDEO_MAX_FILE_SIZE`, `VIDEO_UPLOAD_PART_SIZE`, `VIDEO_UPLOAD_URL_EXPIRY_SECONDS`, `VIDEO_STREAM_URL_EXPIRY_SECONDS`, `VIDEO_DOWNLOAD_URL_EXPIRY_SECONDS`, com comentário explicando o par de endpoints de storage.

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` em `nestjs-project/` deixa `storage` e `queue` em execução em `docker compose ps`, com `queue` `healthy`.
- `curl -s -o /dev/null -w '%{http_code}' http://localhost:9000/minio/health/live` no host retorna `200`.
- `docker compose exec queue valkey-cli CONFIG GET maxmemory-policy` retorna `noeviction`.
- `docker compose exec nestjs-api ffprobe -version` e `docker compose exec nestjs-api ffmpeg -version` terminam com código 0.
- `docker compose exec nestjs-api npm ls @nestjs/bullmq bullmq ioredis @aws-sdk/client-s3 @aws-sdk/s3-request-presigner` lista as cinco bibliotecas sem erro.

---

### SI-03.2 — Criar o StorageModule com cliente interno, cliente público de assinatura e bucket na subida

**Description:** Encapsula o acesso ao storage S3 compatível num módulo próprio, com os dois clientes exigidos pelo par de endpoints e a criação idempotente do bucket, usado pela API e pelo worker.

**Technical actions:**

1. Criar `src/config/storage.config.ts` (`registerAs('storage', ...)`: `endpoint`, `publicEndpoint`, `region`, `accessKey`, `secretKey`, `bucket`) e acrescentar as variáveis `STORAGE_*` ao schema Joi de `src/config/env.validation.ts` (convenção herdada da fase 01; per `phase-01-configuracao-base/TD-03`).
2. Criar `src/storage/storage.service.ts` com dois `S3Client`, ambos com `forcePathStyle: true`: o interno (`STORAGE_ENDPOINT`) faz todas as chamadas ao storage; o público (`STORAGE_PUBLIC_ENDPOINT`) só assina URLs devolvidas ao chamador da API. Operações: `createMultipartUpload`, `presignUploadPart`, `listParts`, `completeMultipartUpload`, `abortMultipartUpload`, `headObject`, `putObject`, `presignGet(key, { audience: 'public' | 'internal', expiresIn, responseContentType?, responseContentDisposition? })` (per `phase-03-videos/TD-04`).
3. Em `onModuleInit`, garantir o bucket: `HeadBucket` e, no 404, `CreateBucket`, com até 5 tentativas espaçadas enquanto o storage não responde; sem CORS e sem regra de lifecycle (per `phase-03-videos/TD-02`, `phase-03-videos/TD-07`).
4. Criar `src/storage/storage.module.ts` exportando `StorageService` e as chaves de objeto como funções puras em `src/storage/object-keys.ts` (`originalKey(id)` → `videos/{id}/original`, `thumbnailKey(id)` → `videos/{id}/thumbnail.jpg`) (per `phase-03-videos/TD-03`).
5. Criar `src/test/presigned-request.ts`, helper de teste que envia uma requisição para uma URL pré-assinada trocando a origem pelo `STORAGE_ENDPOINT` e mantendo o `Host` original, via `node:http` (per `phase-03-videos/TD-04`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: storage real (MinIO do Compose) — criação idempotente do bucket, multipart pré-assinado de ponta a ponta com o helper, `headObject`, `presignGet` público com `Range` retornando `206`, `presignGet` interno lido de dentro da rede | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |
| Schema Joi | Integration: `STORAGE_*` obrigatórias e válidas | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** SI-03.1 — o serviço `storage` e o SDK precisam existir.

**Acceptance criteria:**

- Subir a aplicação com o bucket inexistente cria o bucket `STORAGE_BUCKET`; subir de novo com o bucket existente não gera erro.
- Uma URL de `presignUploadPart` assinada com o endpoint público aceita o `PUT` da parte quando enviada ao endpoint interno com o `Host` público, e devolve o cabeçalho `ETag`.
- Uma URL de `presignGet` pública devolve `206` com `Content-Range` para um pedido com `Range: bytes=0-1023`.
- Toda URL pré-assinada de audiência `public` começa por `STORAGE_PUBLIC_ENDPOINT`; toda URL de audiência `internal` começa por `STORAGE_ENDPOINT`.
- A aplicação não sobe quando falta qualquer variável `STORAGE_*`, com a mensagem do Joi citando a variável.

---

### SI-03.3 — Criar a entidade Video e a migration

**Description:** Cria a tabela `videos` com o ciclo de status e as colunas de metadados, base de todos os endpoints e do worker.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` com as colunas, tipos e restrições de `### Data Model → Video`, o enum `VideoStatus` (`draft`, `processing`, `ready`, `failed`) e transformers que mapeiam `file_size`, `bitrate` (bigint) e `duration_seconds` (numeric) para `number` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-13`, `phase-03-videos/TD-09`).
2. Declarar a relação `ManyToOne` com `Channel` via `channel_id`, sem propriedade inversa em `Channel` (per `phase-03-videos/TD-14`).
3. Gerar a migration em `src/database/migrations/` criando `videos_status_enum`, a tabela, a FK para `channels` e os índices `(public_id)` único e `(channel_id)`, com `down` que desfaz tudo.
4. Atualizar `src/database/migrations.integration-spec.ts` para derrubar também `videos_status_enum` e `src/test/create-test-data-source.ts` para que `cleanAllTables` apague `videos` antes de `channels`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: `public_id` único, `status` default `draft`, valores fora do enum rejeitados, FK para `channels`, `title` acima de 100 chars rejeitado, bigint e numeric lidos como `number` | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: sobe e desce todas as migrations num banco já migrado | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` e o tipo `videos_status_enum`; `npm run migration:revert` remove os dois.
- Inserir dois vídeos com o mesmo `public_id` falha por violação de unicidade.
- Inserir um vídeo sem `status` grava `draft`.
- Inserir um vídeo com `channel_id` inexistente falha por violação de FK.
- Um vídeo salvo com `file_size = 10737418240` é lido de volta como o número `10737418240`.

---

### SI-03.4 — Endpoint POST /videos: pré-cadastro do rascunho e início do upload multipart

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated (cria no próprio canal)

**Description:** Pré-cadastra o vídeo como rascunho com URL única e devolve as URLs pré-assinadas das partes, para o cliente enviar o arquivo direto ao storage sem passar pela API.

**Technical actions:**

1. Criar `src/config/video.config.ts` (`maxFileSize` default `10737418240`, `uploadPartSize` default `104857600`, `uploadUrlExpirySeconds` 3600, `streamUrlExpirySeconds` 3600, `downloadUrlExpirySeconds` 900) com as variáveis `VIDEO_*` no schema Joi (per `phase-03-videos/TD-05`, `phase-03-videos/TD-12`).
2. Criar `src/videos/public-id.ts` (11 caracteres base62 com `crypto.randomInt`) e as exceções `VideoNotFoundException`, `FileTooLargeException`, `UploadNotInProgressException`, `UploadIncompleteException` e `VideoNotReadyException` em `src/common/exceptions/domain.exception.ts`, com os códigos e mensagens de `### Error Catalog` (per `phase-03-videos/TD-11`, `phase-02-auth/TD-07`).
3. Acrescentar `ChannelsService.findByUserId(userId)` para resolver o canal do chamador (per `phase-03-videos/TD-14`).
4. Criar `VideosService.createDraft(userId, dto)` em `src/videos/videos.service.ts`: confere `fileSize` contra `maxFileSize` (`FILE_TOO_LARGE`), gera o `id` (`crypto.randomUUID`) e inicia o multipart em `videos/{id}/original`, insere o rascunho com `upload_id` repetindo a geração do `public_id` em violação de unicidade (até 5 tentativas), aborta o multipart se o insert falhar e assina as `partCount` URLs com o cliente público (per `phase-03-videos/TD-05`, `phase-03-videos/TD-11`, `phase-03-videos/TD-04`).
5. Criar `CreateVideoDto`, `VideoUploadResponseDto` e `VideosController` com `@SkipThrottle()`, `POST /videos` retornando `201` no formato de `### API Contracts → POST /videos` e decoradores OpenAPI explícitos; registrar `VideosModule` (importa `ChannelsModule`, `StorageModule`, `TypeOrmModule.forFeature([Video])`) no `AppModule` (per `openapi-docs-nestjs/TD-01`, `phase-02-auth/TD-08`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: tamanho 11 e alfabeto `[0-9A-Za-z]` | `src/videos/public-id.spec.ts` |
| `VideosService.createDraft` | Unit: `FILE_TOO_LARGE`, nova tentativa na colisão de `public_id`, abort do multipart quando o insert falha, cálculo de `partCount` (103 para 10GiB) | `src/videos/videos.service.spec.ts` |
| `VideosService.createDraft` | Integration: banco e storage reais — rascunho gravado com `upload_id`, multipart aberto no storage, URLs públicas | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: canal do usuário e `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.2 — usa o `StorageService`; SI-03.3 — grava na tabela `videos`.

**Acceptance criteria:**

- `POST /videos` com `title`, `fileName`, `fileSize` e `mimeType: "video/mp4"` válidos retorna `201` com `publicId` de 11 caracteres, `status: "draft"`, `partSize`, `partCount`, `parts` e `expiresAt`, sem `uploadId` no corpo.
- `POST /videos` com `fileSize: 10737418240` retorna `201` com `partCount: 103`.
- `POST /videos` com `fileSize: 10737418241` retorna `400` com `error: "FILE_TOO_LARGE"` e não cria linha em `videos`.
- `POST /videos` com `mimeType: "image/png"`, sem `title` ou com `description` retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` sem token retorna `401`.
- Depois de um `POST /videos` válido, a linha em `videos` tem `status = 'draft'`, `channel_id` do canal do chamador e `upload_id` preenchido.
- Cada URL de `parts` começa por `STORAGE_PUBLIC_ENDPOINT` e aceita o `PUT` da parte correspondente.

---

### SI-03.5 — Endpoints de sessão de upload: renovar URLs das partes e abortar

**Route:** GET /videos/:publicId/upload/parts, DELETE /videos/:publicId/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-session.plan.md`
**Authorization:** Owner (não dono e `publicId` desconhecido recebem o mesmo `404`)

**Description:** Permite retomar um upload com URLs novas depois de expirar ou falhar, e abandonar um upload liberando as partes no storage, sem mudar o status do rascunho.

**Technical actions:**

1. Criar `PublicIdPipe` em `src/videos/public-id.pipe.ts`: valor fora de `^[0-9A-Za-z]{11}$` lança `VideoNotFoundException` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-14`).
2. Criar `VideosService.findOwned(userId, publicId)`, a única forma de carregar um vídeo pelos endpoints: filtra por `public_id` e pelo `channel_id` do chamador e lança `VideoNotFoundException` quando não acha (per `phase-03-videos/TD-14`).
3. Criar `VideosService.renewUploadParts(userId, publicId)`: exige `status = 'draft'` e `upload_id` preenchido (`UPLOAD_NOT_IN_PROGRESS`) e reassina as `partCount` URLs com o cliente público (per `phase-03-videos/TD-05`).
4. Criar `VideosService.abortUpload(userId, publicId)`: exige sessão ativa, chama `AbortMultipartUpload` e grava `upload_id = null` mantendo `status = 'draft'`; `NoSuchUpload` do storage também limpa `upload_id` (per `phase-03-videos/TD-07`).
5. Expor `GET /videos/:publicId/upload/parts` (`200`) e `DELETE /videos/:publicId/upload` (`204`) no `VideosController`, com o `PublicIdPipe` e decoradores OpenAPI explícitos (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `PublicIdPipe` | Unit: aceita 11 caracteres base62, rejeita tamanho e alfabeto inválidos com `VIDEO_NOT_FOUND` | `src/videos/public-id.pipe.spec.ts` |
| `VideosService.renewUploadParts` / `abortUpload` | Unit: `UPLOAD_NOT_IN_PROGRESS` por status e por sessão abortada, `NoSuchUpload` tratado | `src/videos/videos.service.spec.ts` |
| `VideosService.findOwned` / `abortUpload` | Integration: filtro por canal no banco real, multipart abortado no storage real | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4 — o rascunho e a sessão de upload nascem no `POST /videos`.

**Acceptance criteria:**

- `GET /videos/{publicId}/upload/parts` do dono com sessão ativa retorna `200` com `partSize`, `partCount`, `parts` com URLs novas e `expiresAt`.
- `DELETE /videos/{publicId}/upload` do dono retorna `204`; em seguida, o vídeo continua `draft` com `upload_id` nulo e um `PUT` numa URL de parte anterior é recusado pelo storage.
- Depois do abort, `GET /videos/{publicId}/upload/parts` e um segundo `DELETE /videos/{publicId}/upload` retornam `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`.
- Os dois endpoints chamados por outro usuário autenticado sobre um vídeo existente retornam `404` com `error: "VIDEO_NOT_FOUND"`, com corpo idêntico ao de um `publicId` desconhecido.
- Os dois endpoints com `publicId` `abc` retornam `404` com `error: "VIDEO_NOT_FOUND"`.

---

### SI-03.6 — Endpoint POST /videos/:publicId/upload/complete: conclusão idempotente e enfileiramento

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner (não dono e `publicId` desconhecido recebem o mesmo `404`)

**Description:** Fecha o upload, confere o tamanho real do arquivo, move o vídeo para `processing` e publica o job, de forma que repetir a chamada nunca perde nem duplica o processamento.

**Technical actions:**

1. Criar `src/config/queue.config.ts` (`host`, `port`, `prefix`) com `QUEUE_HOST`, `QUEUE_PORT` e `QUEUE_PREFIX` (default `bull`) no schema Joi — os testes de integração usam um prefixo próprio para que o serviço `worker` em execução não consuma seus jobs —, e `src/video-processing/video-processing.constants.ts` com `VIDEO_PROCESSING_QUEUE = 'video-processing'` e `VIDEO_PROCESS_JOB = 'video.process'` (per `phase-03-videos/TD-01`).
2. Criar `src/video-processing/video-processing-queue.module.ts`: `BullModule.forRootAsync` injetando `queueConfig.KEY` (conexão com `maxRetriesPerRequest: null`) e `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`; exporta só o produtor, sem processor (per `phase-03-videos/TD-08`).
3. Criar `VideoProcessingProducer.enqueue(videoId)` com as opções de `### Events/Messages → video.process` (`jobId: videoId`, `attempts: 3`, backoff exponencial de 5000ms, retenção por contagem) (per `phase-03-videos/TD-06`, `phase-03-videos/TD-13`).
4. Criar `VideosService.completeUpload(userId, publicId, dto)` seguindo o "Behavior by current status" de `### API Contracts → POST /videos/:publicId/upload/complete`: `ListParts` e conferência de partes e tamanho (`UPLOAD_INCOMPLETE`), `CompleteMultipartUpload` (`InvalidPart` e `InvalidPartOrder` viram `UPLOAD_INCOMPLETE`), `HeadObject`, update condicionado a `status = 'draft'` para `processing` com `file_size` real e `upload_id = null`, e enfileiramento; `processing` só reenfileira; `ready` e `failed` não têm efeito (per `phase-03-videos/TD-06`, `phase-03-videos/TD-13`).
5. Criar `CompleteUploadDto` (`parts[{ partNumber, etag }]`, 1 a 10000 itens) e expor `POST /videos/:publicId/upload/complete` (`200`, `{ publicId, status }`) no `VideosController`, com decoradores OpenAPI explícitos; `VideosModule` importa `VideoProcessingQueueModule` (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProducer` | Integration: Valkey real — job criado com `jobId = videoId` e as opções de tentativa; segundo `enqueue` com o mesmo id não cria outro job | `src/video-processing/video-processing.producer.integration-spec.ts` |
| `VideosService.completeUpload` | Unit: ramos por status, `UPLOAD_INCOMPLETE` por parte faltando, por tamanho e por `InvalidPart`, reenfileiramento em `processing`, sem efeito em `ready` e `failed` | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration: banco, storage e fila reais — objeto completo no storage, vídeo em `processing` com `file_size` real e `upload_id` nulo, job na fila | `src/videos/videos.service.integration-spec.ts` |
| `VideoProcessingQueueModule` | Unit: compilation test | `src/video-processing/video-processing-queue.module.spec.ts` |

**Dependencies:** SI-03.5 — usa `findOwned`, o `PublicIdPipe` e a regra de sessão ativa.

**Acceptance criteria:**

- `POST /videos/{publicId}/upload/complete` do dono, com todas as partes enviadas e seus `ETag`, retorna `200` com `status: "processing"`, e a fila `video-processing` passa a ter um job com id igual ao `id` interno do vídeo.
- Repetir a mesma chamada retorna `200` com o status atual e a fila continua com um único job para o vídeo.
- A chamada com uma parte faltando retorna `409` com `error: "UPLOAD_INCOMPLETE"`; o vídeo continua `draft` com a sessão ativa e, depois de enviar a parte, a nova chamada retorna `200`.
- A chamada depois de um abort retorna `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`.
- A chamada com `parts` vazio retorna `400` com `error: "VALIDATION_ERROR"`.
- Depois da conclusão, `videos.file_size` é igual ao tamanho do objeto `videos/{id}/original` no storage.

---

### SI-03.7 — Endpoint GET /videos/:publicId: leitura do vídeo pelo dono

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Owner (não dono e `publicId` desconhecido recebem o mesmo `404`)

**Description:** Dá ao dono o estado do vídeo (status, metadados, motivo de falha e thumbnail), que é como o cliente acompanha o processamento.

**Technical actions:**

1. Criar `VideoResponseDto` com os campos de `### API Contracts → GET /videos/:publicId` (`metadata` aninhado, `null` fora de `ready`; `failureReason` só em `failed`) e o mapeamento a partir da entidade (per `phase-03-videos/TD-13`).
2. Criar `VideosService.getOwned(userId, publicId)`: usa `findOwned` e, quando `status = 'ready'`, assina `thumbnailUrl` sobre `videos/{id}/thumbnail.jpg` com o cliente público e 1h de validade; fora de `ready`, `thumbnailUrl: null` (per `phase-03-videos/TD-12`, `phase-03-videos/TD-04`).
3. Expor `GET /videos/:publicId` (`200`) no `VideosController` com o `PublicIdPipe` e decoradores OpenAPI explícitos (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getOwned` | Unit: mapeamento por status (`metadata`, `failureReason` e `thumbnailUrl` nulos ou preenchidos) | `src/videos/videos.service.spec.ts` |

**Dependencies:** SI-03.5 — usa `findOwned` e o `PublicIdPipe`.

**Acceptance criteria:**

- `GET /videos/{publicId}` do dono de um vídeo `draft` retorna `200` com `status: "draft"`, `metadata: null`, `failureReason: null` e `thumbnailUrl: null`.
- `GET /videos/{publicId}` do dono de um vídeo `ready` retorna `200` com `metadata` preenchido e `thumbnailUrl` iniciando por `STORAGE_PUBLIC_ENDPOINT`, que devolve a imagem JPEG.
- `GET /videos/{publicId}` do dono de um vídeo `failed` retorna `200` com `failureReason` preenchido e `metadata: null`.
- `GET /videos/{publicId}` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`.
- A resposta nunca contém `id`, `channel_id`, `upload_id` nem chaves de objeto.

---

### SI-03.8 — Criar o adaptador de FFmpeg sobre spawn

**Description:** Isola as chamadas a `ffprobe` e `ffmpeg` num adaptador tipado, que lê a entrada por URL sem baixar o arquivo e devolve metadados e o frame da thumbnail.

**Technical actions:**

1. Criar `src/media/ffmpeg.service.ts` com `probe(input)`: `spawn('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input])` sem shell, parse do JSON para `{ durationSeconds, width, height, videoCodec, audioCodec, containerFormat, bitrate, size }` a partir do primeiro stream de vídeo, do primeiro de áudio e de `format` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-10`).
2. Lançar `NoVideoStreamError` quando não há stream de vídeo e `MediaUnreadableError` quando o `ffprobe` sai com erro de leitura do conteúdo; demais falhas (timeout, código diferente de zero por rede) lançam `MediaProcessingError` recuperável (per `phase-03-videos/TD-13`).
3. Criar `extractThumbnail(input, durationSeconds)`: `ffmpeg -ss <t> -i <input> -frames:v 1 -vf scale=1280:-2 -f image2 -c:v mjpeg pipe:1`, com `t` = 10% da duração limitado a 10s e `0` abaixo de 1s, devolvendo o `Buffer` JPEG (per `phase-03-videos/TD-09`).
4. Aplicar timeout com `kill` do processo (`probe` 60s, thumbnail 120s) e criar `src/media/sanitize-media-error.ts`, que remove URLs e trunca em 1000 caracteres toda mensagem que vai para log ou para `failure_reason` (per `phase-03-videos/TD-13`).
5. Criar `src/media/media.module.ts` exportando o `FfmpegService`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegService` (regras puras) | Unit: tempo da thumbnail (curto, médio, acima de 100s), parse do JSON do `ffprobe` com e sem áudio, `sanitizeMediaError` removendo URL com assinatura | `src/media/ffmpeg.service.spec.ts` |
| `FfmpegService` | Integration: binários reais sobre vídeo gerado no teste com `ffmpeg -f lavfi` (com áudio, sem áudio, só áudio) e sobre arquivo que não é vídeo | `src/media/ffmpeg.service.integration-spec.ts` |
| `MediaModule` | Unit: compilation test | `src/media/media.module.spec.ts` |

**Dependencies:** SI-03.1 — `ffmpeg` e `ffprobe` na imagem.

**Acceptance criteria:**

- `probe` sobre um MP4 de 3s 640x360 com áudio devolve duração próxima de 3, `width: 640`, `height: 360`, codecs de vídeo e de áudio e `containerFormat` preenchidos.
- `probe` sobre um vídeo sem áudio devolve `audioCodec: null`.
- `probe` sobre um arquivo só de áudio lança `NoVideoStreamError`; sobre um arquivo de texto lança `MediaUnreadableError`.
- `extractThumbnail` devolve um JPEG de 1280px de largura com a proporção do vídeo.
- Um processo que passa do timeout é encerrado e gera `MediaProcessingError`.
- Nenhuma mensagem de erro gerada pelo adaptador contém a URL de entrada.

---

### SI-03.9 — Criar o worker: processamento do vídeo, thumbnail e transições de status

**Description:** Entrega o container separado que consome a fila, extrai metadados, gera a thumbnail e conclui o ciclo `processing → ready | failed`, com o mesmo código da API.

**Technical actions:**

1. Acrescentar ao `VideosService` as transições do worker, todas condicionadas a `status = 'processing'` no `UPDATE`: `findForProcessing(id)`, `markReady(id, metadata)` e `markFailed(id, reason)` (per `phase-03-videos/TD-13`, `phase-03-videos/TD-06`).
2. Criar `src/worker/video-processing.service.ts` com `process(videoId)` seguindo o "Consumer contract" de `### Events/Messages → video.process`: ignora vídeo ausente ou fora de `processing`, assina a entrada com o cliente interno (`presignGet` de audiência `internal`), chama `probe` e `extractThumbnail`, grava `videos/{id}/thumbnail.jpg` com `putObject` e chama `markReady`; `NoVideoStreamError` e `MediaUnreadableError` viram `UnrecoverableError` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-04`, `phase-03-videos/TD-09`).
3. Criar `src/worker/video.processor.ts` (`@Processor(VIDEO_PROCESSING_QUEUE, { concurrency: 1 })`, `WorkerHost`) delegando ao serviço, e tratar `@OnWorkerEvent('failed')`: quando o erro é `UnrecoverableError` ou `attemptsMade >= attempts`, chama `markFailed` com a mensagem sanitizada (per `phase-03-videos/TD-13`, `phase-03-videos/TD-08`).
4. Criar `src/worker/worker.module.ts` (mesma configuração de `ConfigModule.forRoot` e `TypeOrmModule.forRootAsync` do `AppModule`, extraída para funções compartilhadas em `src/config/` para não duplicar; importa `VideosModule`, `StorageModule`, `MediaModule` e `VideoProcessingQueueModule`) e `src/worker.ts` com `NestFactory.createApplicationContext(WorkerModule)` e `enableShutdownHooks()`; scripts `start:worker` (`node dist/worker`) e `start:worker:dev` (`nest start --watch --entryFile worker`) no `package.json` (per `phase-03-videos/TD-08`).
5. Adicionar ao `compose.yaml` o serviço `worker`: mesmo `build` e volume do `nestjs-api`, `command: npm run start:worker:dev`, `depends_on` de `db`, `storage` e `queue` (per `phase-03-videos/TD-08`, `phase-03-videos/TD-15`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` (transições do worker) | Integration: `markReady` e `markFailed` só alteram vídeos em `processing`; vídeo em `draft` ou `ready` fica intacto | `src/videos/videos.service.integration-spec.ts` |
| `VideoProcessingService` | Unit: vídeo fora de `processing` ignorado, `NoVideoStreamError` e `MediaUnreadableError` convertidos em `UnrecoverableError`, erro recuperável propagado | `src/worker/video-processing.service.spec.ts` |
| `VideoProcessingService` | Integration: banco, storage e FFmpeg reais — vídeo gerado com `ffmpeg -f lavfi` enviado ao storage termina `ready` com metadados e thumbnail gravada; arquivo de texto termina `failed` | `src/worker/video-processing.service.integration-spec.ts` |
| `VideoProcessor` | Unit: decisão de falha final (irrecuperável, última tentativa, tentativa intermediária) e sanitização do motivo | `src/worker/video.processor.spec.ts` |
| `WorkerModule` | Unit: compilation test sem `VideosController` exposto por HTTP | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.6 — consome a fila `video-processing`; SI-03.8 — usa o `FfmpegService`.

**Acceptance criteria:**

- `docker compose up -d` sobe o serviço `worker` em execução, e `docker compose logs worker` mostra o consumidor da fila `video-processing` iniciado, sem servidor HTTP.
- Um vídeo válido concluído pelo `POST /videos/{publicId}/upload/complete` chega a `status = 'ready'` com `duration_seconds`, `width`, `height`, `video_codec`, `container_format` e `bitrate` preenchidos, e o objeto `videos/{id}/thumbnail.jpg` existe no storage.
- Um arquivo sem stream de vídeo chega a `status = 'failed'` na primeira tentativa, com `failure_reason` `No video stream found in the uploaded file`.
- Com o storage parado durante o processamento, o job é tentado 3 vezes e o vídeo termina `failed` com `failure_reason` sem nenhuma URL.
- Um job reentregue para um vídeo já `ready` termina sem alterar a linha nem a thumbnail.

---

### SI-03.10 — Endpoints de streaming e download

**Route:** GET /videos/:publicId/stream, GET /videos/:publicId/download
**Test Specs:** see `nestjs-project/specs/videos-media.plan.md`
**Authorization:** Owner, só com `status = 'ready'` (não dono e `publicId` desconhecido recebem o mesmo `404`)

**Description:** Entrega a reprodução por streaming e o download sem passar bytes pela API, com URLs pré-assinadas que o storage atende com `Range` e `206`.

**Technical actions:**

1. Criar `VideosService.getStreamUrl(userId, publicId)`: usa `findOwned`, exige `ready` (`VIDEO_NOT_READY`) e assina `videos/{id}/original` com o cliente público, `ResponseContentType` igual a `mime_type` e validade `streamUrlExpirySeconds` (per `phase-03-videos/TD-12`, `phase-03-videos/TD-14`).
2. Criar `VideosService.getDownloadUrl(userId, publicId)`: mesmas regras, com `ResponseContentDisposition` `attachment` montado a partir de `original_file_name` (fallback ASCII em `filename` e nome original em `filename*` codificado por RFC 5987) e validade `downloadUrlExpirySeconds` (per `phase-03-videos/TD-12`).
3. Criar `MediaUrlResponseDto` (`url`, `expiresAt`) e expor `GET /videos/:publicId/stream` e `GET /videos/:publicId/download` (`200`) no `VideosController`, com o `PublicIdPipe` e decoradores OpenAPI explícitos (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStreamUrl` / `getDownloadUrl` | Unit: `VIDEO_NOT_READY` para `draft`, `processing` e `failed`; `Content-Disposition` com nome acentuado, aspas e espaços; validade por tipo de URL | `src/videos/videos.service.spec.ts` |
| `VideosService.getStreamUrl` | Integration: URL gerada sobre objeto real responde `206` a um pedido com `Range` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — usa `findOwned` e o `PublicIdPipe`; SI-03.9 — só o worker produz vídeos `ready` para os cenários de sucesso.

**Acceptance criteria:**

- `GET /videos/{publicId}/stream` do dono de um vídeo `ready` retorna `200` com `url` iniciando por `STORAGE_PUBLIC_ENDPOINT` e `expiresAt` cerca de 1h à frente; um `GET` nessa URL com `Range: bytes=0-1023` retorna `206` com 1024 bytes e `Content-Type` igual ao `mimeType` do vídeo.
- `GET /videos/{publicId}/download` do dono de um vídeo `ready` retorna `200` com `url` e `expiresAt` cerca de 15min à frente; um `GET` nessa URL retorna `Content-Disposition: attachment` com o nome original do arquivo.
- Os dois endpoints para um vídeo `draft`, `processing` ou `failed` retornam `409` com `error: "VIDEO_NOT_READY"`.
- Os dois endpoints chamados por outro usuário retornam `404` com `error: "VIDEO_NOT_FOUND"`.

---

### SI-03.11 — Teste e2e do fluxo completo: upload, processamento, streaming e download

**Description:** Prova o caminho inteiro com storage, fila, worker e FFmpeg reais, que é o critério de "upload funcional, processamento automático e streaming funcionando" da fase.

**Technical actions:**

1. Criar `test/helpers/video-fixture.ts`, que gera no próprio teste um MP4 curto com `ffmpeg -f lavfi` (testsrc e sine, 3s, 640x360) num diretório temporário, sem binário versionado (per `phase-03-videos/TD-15`).
2. Criar `test/videos-pipeline.e2e-spec.ts`: registra e confirma um usuário, faz `POST /videos`, envia a parte única pelo helper `src/test/presigned-request.ts` (origem trocada pelo endpoint interno e `Host` público), conclui o upload e consulta `GET /videos/:publicId` em laço a cada 500ms até `ready` ou `failed`, com timeout de 60s no Jest; o processamento é feito pelo serviço `worker` do Compose (per `phase-03-videos/TD-15`, `phase-03-videos/TD-04`).
3. No mesmo arquivo, depois de `ready`: ler a `thumbnailUrl`, o `GET /videos/:publicId/stream` com `Range` e o `GET /videos/:publicId/download`, e um segundo cenário com um arquivo de texto declarado como `video/mp4` que termina `failed`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Fluxo upload → worker → streaming e download | E2E: HTTP real com storage, fila, worker e FFmpeg reais, consulta do status em laço | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.10 — último endpoint do fluxo; SI-03.9 — o serviço `worker` precisa estar em execução.

**Acceptance criteria:**

- Com `docker compose up -d`, `npm run test:e2e` passa com o vídeo gerado chegando a `ready` em menos de 60s.
- O vídeo `ready` tem `metadata.durationSeconds` próximo de 3, `metadata.width` 640 e `metadata.height` 360, e a `thumbnailUrl` devolve uma imagem JPEG de 1280px de largura.
- A URL de streaming responde `206` a um pedido com `Range`, e a URL de download responde com `Content-Disposition: attachment` e o tamanho do arquivo enviado.
- O arquivo de texto declarado como vídeo chega a `failed` com `failureReason` preenchido, e `GET /videos/{publicId}/stream` dele retorna `409` com `error: "VIDEO_NOT_READY"`.

---

### SI-03.12 — Documentar a infraestrutura, o worker e o contrato OpenAPI da fase

**Description:** Deixa a documentação versionada igual ao que existe no código: serviços novos, worker, fila escolhida, diagrama e contrato OpenAPI com os endpoints de vídeo.

**Technical actions:**

1. Atualizar o `CLAUDE.md` da raiz: fila definida como Valkey com BullMQ (deixa de ser "TBD"), worker como serviço do Compose com o mesmo código da API, e a exceção do `STORAGE_PUBLIC_ENDPOINT` à regra de rede do Docker, usada só para assinar URLs devolvidas ao cliente (per `phase-03-videos/TD-01`, `phase-03-videos/TD-04`, `phase-03-videos/TD-08`).
2. Atualizar `nestjs-project/CLAUDE.md`: serviços `storage`, `queue` e `worker`, verificação de prontidão de cada um (`curl http://localhost:9000/minio/health/live`, `docker compose exec queue valkey-cli ping`, `docker compose logs worker`), comandos `start:worker` e `start:worker:dev`, e a dependência do `worker` em execução para o `npm run test:e2e` (per `phase-03-videos/TD-15`).
3. Atualizar `docs/diagrams/software-arch.mermaid` com a fila Valkey/BullMQ e o storage MinIO no lugar dos rótulos genéricos (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`).
4. Criar `docs/runbooks/video-upload-smoke-test.md` com o teste manual de upload de um arquivo de 1 a 2GB (comandos, o que observar no storage, na fila e no status), a conta de capacidade de 10GiB em 103 partes de 100MiB e a pendência da limpeza agendada de uploads abandonados (per `phase-03-videos/TD-15`, `phase-03-videos/TD-05`, `phase-03-videos/TD-07`).
5. Rodar `npm run openapi:export` e versionar o `nestjs-project/openapi.json` com os sete endpoints de vídeo e seus envelopes de erro (per `openapi-docs-nestjs/TD-02`).

**Tests:** _(empty — documentação; o `openapi.json` é coberto pelo `src/openapi-export.integration-spec.ts` existente)_

**Dependencies:** SI-03.11 — documenta o estado final já verificado de ponta a ponta.

**Acceptance criteria:**

- O `CLAUDE.md` da raiz não descreve mais a fila como "TBD" e cita apenas arquivos e serviços que existem no repositório.
- Cada comando de prontidão listado no `nestjs-project/CLAUDE.md` roda como escrito com o ambiente de pé e retorna o resultado indicado.
- `nestjs-project/openapi.json` contém `POST /videos`, `GET /videos/{publicId}`, `GET /videos/{publicId}/upload/parts`, `POST /videos/{publicId}/upload/complete`, `DELETE /videos/{publicId}/upload`, `GET /videos/{publicId}/stream` e `GET /videos/{publicId}/download`, cada um com as respostas de erro de `### Error Catalog`.
- `docs/diagrams/software-arch.mermaid` nomeia a tecnologia da fila e do storage.

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Internal id; the only id used in object keys (phase-03-videos/TD-03) and as the job id (phase-03-videos/TD-06). Never exposed by the API |
| public_id | varchar(11) | unique, not null | `[0-9A-Za-z]{11}`, random base62, generated at `POST /videos`; retry on unique violation (phase-03-videos/TD-11) |
| channel_id | uuid | FK → channels.id, not null | Owner; every query filters by the caller's channel (phase-03-videos/TD-14) |
| title | varchar(100) | not null | Trimmed, 1-100 chars (phase-03-videos/TD-05) |
| description | text | nullable | Not accepted in this phase; edited in Phase 04 (phase-03-videos/TD-05) |
| status | enum `videos_status_enum` | not null, default `'draft'`, values: `'draft'`, `'processing'`, `'ready'`, `'failed'` | Transitions in phase-03-videos/TD-13; see "Status transitions" below |
| original_file_name | varchar(255) | not null | Client `fileName`; never used in the object key (phase-03-videos/TD-03, TD-05). Used as the download filename |
| mime_type | varchar(255) | not null | Declared `mimeType`, `video/*` (phase-03-videos/TD-05) |
| file_size | bigint | not null | Declared `fileSize` in bytes at creation; overwritten with the real object size read by `HeadObject` at completion. Mapped to `number` through a column transformer (bigint arrives as string from `pg`; 10GiB fits in `Number.MAX_SAFE_INTEGER`) |
| upload_id | varchar(1024) | nullable | Multipart upload id of the active session; server-side only, never returned (phase-03-videos/TD-05). Cleared on completion and on abort (phase-03-videos/TD-07) |
| duration_seconds | numeric(12,3) | nullable | Set by the worker (phase-03-videos/TD-09). Mapped to `number` through a column transformer |
| width | integer | nullable | Video stream width in px (phase-03-videos/TD-09) |
| height | integer | nullable | Video stream height in px (phase-03-videos/TD-09) |
| video_codec | varchar(50) | nullable | `codec_name` of the first video stream (phase-03-videos/TD-09) |
| audio_codec | varchar(50) | nullable | `codec_name` of the first audio stream; stays null when the file has no audio (phase-03-videos/TD-09) |
| container_format | varchar(100) | nullable | `format_name` from `ffprobe` (phase-03-videos/TD-09) |
| bitrate | bigint | nullable | Overall bit rate in bits/s from `ffprobe` (phase-03-videos/TD-09). Same transformer as `file_size` |
| failure_reason | text | nullable | Set when processing ends in `failed` (phase-03-videos/TD-13); sanitized (no presigned URL, no signature query string) and truncated to 1000 chars |
| created_at | timestamp | not null, auto-generated | `@CreateDateColumn` |
| updated_at | timestamp | not null, auto-generated | `@UpdateDateColumn` |

**Relations:** Video → Channel (many-to-one, owning side via `channel_id`). No inverse property is added to `Channel` in this phase.
**Indexes:** `(public_id)` — unique; `(channel_id)` — FK lookup.

**Object keys** (phase-03-videos/TD-03, one private bucket, server-generated keys only):

| Object | Key |
|--------|-----|
| Original upload | `videos/{id}/original` |
| Thumbnail | `videos/{id}/thumbnail.jpg` |

**Status transitions** (phase-03-videos/TD-13, enforced in the service; any other transition is rejected):

| From | To | Trigger |
|------|----|---------|
| (none) | `draft` | `POST /videos` creates the row and starts the multipart upload |
| `draft` | `draft` | `DELETE /videos/{publicId}/upload` aborts the upload and clears `upload_id` (phase-03-videos/TD-07); no status change |
| `draft` | `processing` | `POST /videos/{publicId}/upload/complete` (phase-03-videos/TD-06) |
| `processing` | `ready` | Worker finished metadata extraction and thumbnail upload |
| `processing` | `failed` | Worker exhausted the attempts or hit an unrecoverable error; `failure_reason` set |
| `failed` | `processing` | Re-process action: out of scope for this phase |

**Migration:** one migration creates `videos_status_enum` and the `videos` table with the FK and the indexes above. `src/database/migrations.integration-spec.ts` must also drop `videos_status_enum` in its teardown (same failure mode as `verification_tokens_type_enum` fixed in the baseline).

### API Contracts

Common to every endpoint below:

- Bearer access token required (`Authorization: Bearer <access_token>`, global `JwtAuthGuard` from phase 02); missing or invalid token answers `401` from the guard.
- The caller's channel is resolved from the token's user; every lookup filters by `channel_id` (phase-03-videos/TD-14).
- `:publicId` must match `^[0-9A-Za-z]{11}$` (phase-03-videos/TD-11). A malformed value, an unknown value and a video of another channel all answer the same `404 VIDEO_NOT_FOUND` (phase-03-videos/TD-14).
- JSON field names in this API are camelCase, as fixed by phase-03-videos/TD-05 and TD-12 (`publicId`, `partSize`, `thumbnailUrl`).
- Presigned URLs returned to the caller are signed with the public storage client (`STORAGE_PUBLIC_ENDPOINT`); the internal client (`STORAGE_ENDPOINT`) never signs a URL returned by the API (phase-03-videos/TD-04).
- Every endpoint carries explicit OpenAPI decorators (`@ApiOperation`, `@ApiResponse` per status including the error envelope, `@ApiParam`, `@ApiBody`) per openapi-docs-nestjs/TD-01.

#### POST /videos (SI-03.4)

Creates the draft, starts the multipart upload and returns the part URLs (phase-03-videos/TD-05, TD-11, TD-13).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer access token

**Request body:**
- title: string, required — trimmed, 1-100 characters
- fileName: string, required — 1-255 characters; stored as `original_file_name`, never used in the object key
- fileSize: integer, required — bytes, `1` to `VIDEO_MAX_FILE_SIZE` (default `10 * 1024^3` = 10737418240)
- mimeType: string, required — must match `^video/[A-Za-z0-9.+-]+$`
- `description` and any other field are rejected (`forbidNonWhitelisted` of the global `ValidationPipe`)

**Response 201:**
- publicId: string — 11 chars, `[0-9A-Za-z]`
- status: `"draft"`
- partSize: integer — bytes, `VIDEO_UPLOAD_PART_SIZE` (default 100MiB = 104857600)
- partCount: integer — `ceil(fileSize / partSize)`; 103 for 10GiB
- parts: array of `{ partNumber: integer (1..partCount), url: string }` — presigned `UploadPart` PUT URLs
- expiresAt: string (ISO-8601) — expiry of every URL in `parts` (1h by default, `VIDEO_UPLOAD_URL_EXPIRY_SECONDS`)

The `uploadId` is never returned. The client PUTs each part to its URL and keeps the `ETag` response header of each part for the completion call.

**Error responses:**
- 400 VALIDATION_ERROR: body fails schema validation (missing field, `title` empty after trim, `mimeType` not `video/*`, `fileSize` not a positive integer, unknown field)
- 400 FILE_TOO_LARGE: `fileSize` greater than `VIDEO_MAX_FILE_SIZE`

---

#### GET /videos/:publicId/upload/parts (SI-03.5)

Renews the presigned part URLs of the active upload session, for resuming after expiry or failure (phase-03-videos/TD-05). Read-only on the database.

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- partSize: integer
- partCount: integer
- parts: array of `{ partNumber: integer, url: string }` — fresh presigned URLs for all parts
- expiresAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, malformed or not owned `publicId`
- 409 UPLOAD_NOT_IN_PROGRESS: the video has no active upload session (status not `draft`, or `upload_id` cleared by an abort)

---

#### POST /videos/:publicId/upload/complete (SI-03.6)

Completes the multipart upload, verifies the stored size, moves the video to `processing` and enqueues the processing job. Idempotent (phase-03-videos/TD-06).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer access token

**Request body:**
- parts: array, required, 1 to 10000 items — `{ partNumber: integer >= 1, etag: string non-empty }`, one item per uploaded part

**Behavior by current status:**
- `draft` with an active session → `ListParts` (sum of part sizes and part numbers must match `fileSize` and `partCount`), `CompleteMultipartUpload` with the client `parts`, `HeadObject` on `videos/{id}/original` (size must equal the declared `fileSize`), then one update `status = 'processing'`, `file_size = <HeadObject size>`, `upload_id = null`, then enqueue `video.process` with `jobId = id`.
- `draft` whose session no longer exists in the storage (`NoSuchUpload`: an earlier or concurrent call completed the object but the update did not happen) → go straight to `HeadObject` and continue as above; when the object does not exist either, answer `409 UPLOAD_NOT_IN_PROGRESS`.
- `processing` → no storage call and no database write; enqueue again with the same `jobId` (a no-op when the job already exists; repairs a lost enqueue) and answer 200.
- `ready` or `failed` → no side effect; answer 200 with the current status.

**Response 200:**
- publicId: string
- status: `"processing"` | `"ready"` | `"failed"`

**Error responses:**
- 400 VALIDATION_ERROR: `parts` missing, empty or malformed
- 404 VIDEO_NOT_FOUND: unknown, malformed or not owned `publicId`
- 409 UPLOAD_NOT_IN_PROGRESS: status `draft` with no active session (aborted), in the database or in the storage
- 409 UPLOAD_INCOMPLETE: parts missing, total size different from `fileSize`, or the storage rejected the part list (`InvalidPart`, `InvalidPartOrder`); the session is kept so the client can upload the missing parts and retry

---

#### DELETE /videos/:publicId/upload (SI-03.5)

Aborts the multipart upload (phase-03-videos/TD-07). The video stays in `draft` with `upload_id = null`; the row is removed only by Phase 04's deletion. Restarting an upload on the same draft is out of scope.

**Request headers:**
- Authorization: Bearer access token

**Response 204:** No content.

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, malformed or not owned `publicId`
- 409 UPLOAD_NOT_IN_PROGRESS: status not `draft`, or the session was already aborted

---

#### GET /videos/:publicId (SI-03.7)

Owner's read of the video, including processing status, metadata and thumbnail (phase-03-videos/TD-12, TD-13, TD-14).

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- publicId: string
- title: string
- description: string | null
- status: `"draft"` | `"processing"` | `"ready"` | `"failed"`
- fileName: string — `original_file_name`
- mimeType: string
- fileSize: integer — bytes
- metadata: object | null — `null` until `ready`; when `ready`: `{ durationSeconds: number, width: integer, height: integer, videoCodec: string, audioCodec: string | null, containerFormat: string, bitrate: integer | null }`
- failureReason: string | null — set only when `failed`
- thumbnailUrl: string | null — presigned GET of `videos/{id}/thumbnail.jpg`, 1h expiry, signed with the public client; `null` unless `ready`
- createdAt: string (ISO-8601)
- updatedAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, malformed or not owned `publicId`

---

#### GET /videos/:publicId/stream (SI-03.10)

Returns a presigned GET URL of the original file for playback; the player reads it with `Range` and the storage answers `206` (phase-03-videos/TD-12).

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- url: string — presigned GET of `videos/{id}/original`, signed with the public client, `ResponseContentType` set to the stored `mime_type`
- expiresAt: string (ISO-8601) — 1h by default (`VIDEO_STREAM_URL_EXPIRY_SECONDS`)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, malformed or not owned `publicId`
- 409 VIDEO_NOT_READY: status is not `ready`

---

#### GET /videos/:publicId/download (SI-03.10)

Returns a presigned GET URL that makes the browser save the file (phase-03-videos/TD-12).

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- url: string — presigned GET of `videos/{id}/original`, signed with the public client, with `ResponseContentDisposition: attachment; filename="<ascii fallback>"; filename*=UTF-8''<RFC 5987 encoded original_file_name>`
- expiresAt: string (ISO-8601) — 15min by default (`VIDEO_DOWNLOAD_URL_EXPIRY_SECONDS`)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, malformed or not owned `publicId`
- 409 VIDEO_NOT_READY: status is not `ready`

---

#### Validation Rules — Videos

| Field | Rule | Error |
|-------|------|-------|
| title | string, trimmed, 1-100 chars | 400 VALIDATION_ERROR |
| fileName | string, 1-255 chars | 400 VALIDATION_ERROR |
| fileSize | integer >= 1 | 400 VALIDATION_ERROR |
| fileSize | <= `VIDEO_MAX_FILE_SIZE` (checked in the service, configurable) | 400 FILE_TOO_LARGE |
| mimeType | matches `^video/[A-Za-z0-9.+-]+$` | 400 VALIDATION_ERROR |
| parts | array, 1-10000 items | 400 VALIDATION_ERROR |
| parts[].partNumber | integer >= 1 | 400 VALIDATION_ERROR |
| parts[].etag | non-empty string | 400 VALIDATION_ERROR |
| :publicId | `^[0-9A-Za-z]{11}$` | 404 VIDEO_NOT_FOUND |

### Authorization Matrix

Owner-only access in this phase (phase-03-videos/TD-14). "Authenticated (not owner)" answers exactly like an unknown `publicId`.

| Endpoint | Anonymous | Authenticated (not owner) | Owner | Notes |
|----------|-----------|---------------------------|-------|-------|
| POST /videos | ✗ 401 | ✓ | — | Creates the video in the caller's own channel |
| GET /videos/:publicId/upload/parts | ✗ 401 | ✗ 404 VIDEO_NOT_FOUND | ✓ | |
| POST /videos/:publicId/upload/complete | ✗ 401 | ✗ 404 VIDEO_NOT_FOUND | ✓ | |
| DELETE /videos/:publicId/upload | ✗ 401 | ✗ 404 VIDEO_NOT_FOUND | ✓ | |
| GET /videos/:publicId | ✗ 401 | ✗ 404 VIDEO_NOT_FOUND | ✓ | |
| GET /videos/:publicId/stream | ✗ 401 | ✗ 404 VIDEO_NOT_FOUND | ✓ (`ready` only) | |
| GET /videos/:publicId/download | ✗ 401 | ✗ 404 VIDEO_NOT_FOUND | ✓ (`ready` only) | |

- Ownership is enforced in `VideosService` on every operation by querying with both `public_id` and the caller's `channel_id`; the controller never loads a video without the channel filter.
- A presigned URL is a bearer credential for one object until it expires; it is issued only after the ownership check, and its expiry is the only revocation (1h stream, 15min download, 1h thumbnail, 1h upload parts).
- Rate limiting stays scoped to the auth endpoints (phase-02-auth/TD-08): the global `ThrottlerGuard` (10 req/min) would also throttle the videos controller, so `VideosController` carries `@SkipThrottle()` at class level, as `AppController` does.

### Error Catalog

Error response format inherited from phase-02-auth/TD-07: `{ statusCode, error, message }`, with the domain code in `error`. New exceptions extend `DomainException` in `src/common/exceptions/domain.exception.ts`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Any `/videos/:publicId...` endpoint with a malformed `publicId`, an unknown `publicId`, or a video of another channel (phase-03-videos/TD-14) |
| FILE_TOO_LARGE | 400 | File exceeds the maximum upload size | `POST /videos` with `fileSize` above `VIDEO_MAX_FILE_SIZE` (phase-03-videos/TD-05) |
| UPLOAD_NOT_IN_PROGRESS | 409 | No upload in progress for this video | Parts renewal, completion or abort when the video has no active multipart session (phase-03-videos/TD-05, TD-07) |
| UPLOAD_INCOMPLETE | 409 | Upload is incomplete | Completion with missing parts, a total size different from the declared `fileSize`, or a part list rejected by the storage (phase-03-videos/TD-06) |
| VIDEO_NOT_READY | 409 | Video is not ready | Stream or download of a video whose status is not `ready` (phase-03-videos/TD-12) |
| VALIDATION_ERROR | 400 | Array of field errors | Body or parameter validation (existing `ValidationExceptionFilter`) |

**Processing failure reasons** (not HTTP errors; persisted in `videos.failure_reason` by the worker, phase-03-videos/TD-09, TD-13):

| Situation | Retry | Stored reason |
|-----------|-------|---------------|
| Input has no video stream | No (`UnrecoverableError`) | `No video stream found in the uploaded file` |
| `ffprobe` cannot read the input as media, or its format is not in the accepted list (playlists such as HLS and DASH) | No (`UnrecoverableError`) | `Uploaded file is not a readable video` plus the first `ffprobe` error line, sanitized |
| Storage unreachable, presigned GET fails, `ffmpeg` timeout or non-zero exit | Yes, up to 3 attempts | Last error message, sanitized, after the final attempt |

Sanitizing removes every URL (the presigned input URL carries its signature in the query string) and truncates to 1000 characters; logs follow the same rule.

### Events/Messages

#### video.process

Queue `video-processing` on the Valkey server (phase-03-videos/TD-01), job name `video.process`.

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId: videoId` (phase-03-videos/TD-06); `attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }` (phase-03-videos/TD-13); `removeOnComplete: { count: 1000 }`, `removeOnFail: { count: 5000 }` — deduplication by `jobId` holds only while the job is retained, which covers the completion replay window.
**Producer:** `VideoProcessingQueue` producer in the API process, called by `VideosService` on completion (per `phase-03-videos/TD-06`).
**Consumer:** `VideoProcessor` (`WorkerHost`) in the worker process, registered only by `WorkerModule` (per `phase-03-videos/TD-08`); concurrency 1.
**Trigger:** `POST /videos/:publicId/upload/complete` after the `draft → processing` update, and on every replay while the video is `processing`.
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-06`).

**Consumer contract** (phase-03-videos/TD-06, TD-09, TD-10, TD-13):

1. Load the video by `id`; when it is missing or not `processing`, return without side effects (idempotent ack).
2. Presign a GET of `videos/{id}/original` with the internal client (`STORAGE_ENDPOINT`, phase-03-videos/TD-04) and pass it to `ffprobe` as input; extract duration, width, height, video codec, audio codec, container format, bitrate and size.
3. No video stream → throw `UnrecoverableError`.
4. Run `ffmpeg -ss <t>` on the same URL for one JPEG frame scaled to 1280px wide keeping aspect ratio; `t` = 10% of the duration capped at 10s, `0` when the duration is under 1s. Upload it to `videos/{id}/thumbnail.jpg` (overwrite on reprocess).
5. One update: metadata columns and `status = 'ready'`, conditioned on `status = 'processing'`.
6. On the final failure (unrecoverable, or `attemptsMade` reached `attempts`): update `status = 'failed'` and `failure_reason`, conditioned on `status = 'processing'`.

`ffprobe` and `ffmpeg` run with `-format_whitelist`, limited to self-contained formats (`ALLOWED_INPUT_FORMATS`): a playlist uploaded as a video would make FFmpeg request the addresses it lists from inside the Compose network.

Every `spawn` call has a timeout (`ffprobe` 60s, thumbnail `ffmpeg` 120s); a timeout kills the process and counts as a recoverable error.

---

## Dependency Map

```
SI-03.1 (root)
├── SI-03.2 — depends on SI-03.1 (serviço storage e SDK S3)
│   └── SI-03.4 — depends on SI-03.2 + SI-03.3 (StorageService e tabela videos)
│       └── SI-03.5 — depends on SI-03.4 (rascunho e sessão de upload)
│           ├── SI-03.6 — depends on SI-03.5 (findOwned, PublicIdPipe, sessão ativa)
│           │   └── SI-03.9 — depends on SI-03.6 + SI-03.8 (fila video-processing e FfmpegService)
│           │       └── SI-03.10 — depends on SI-03.5 + SI-03.9 (vídeos ready)
│           │           └── SI-03.11 — depends on SI-03.10 + SI-03.9 (fluxo completo com worker)
│           │               └── SI-03.12 — depends on SI-03.11 (documenta o estado verificado)
│           └── SI-03.7 — depends on SI-03.5 (findOwned e PublicIdPipe)
└── SI-03.8 — depends on SI-03.1 (ffmpeg e ffprobe na imagem)
SI-03.3 (root, independent)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, serviços de storage e fila no Compose e FFmpeg na imagem
- [ ] SI-03.2 — Criar o StorageModule com cliente interno, cliente público de assinatura e bucket na subida
- [ ] SI-03.3 — Criar a entidade Video e a migration
- [ ] SI-03.4 — Endpoint POST /videos: pré-cadastro do rascunho e início do upload multipart
- [ ] SI-03.5 — Endpoints de sessão de upload: renovar URLs das partes e abortar
- [ ] SI-03.6 — Endpoint POST /videos/:publicId/upload/complete: conclusão idempotente e enfileiramento
- [ ] SI-03.7 — Endpoint GET /videos/:publicId: leitura do vídeo pelo dono
- [ ] SI-03.8 — Criar o adaptador de FFmpeg sobre spawn
- [ ] SI-03.9 — Criar o worker: processamento do vídeo, thumbnail e transições de status
- [ ] SI-03.10 — Endpoints de streaming e download
- [ ] SI-03.11 — Teste e2e do fluxo completo: upload, processamento, streaming e download
- [ ] SI-03.12 — Documentar a infraestrutura, o worker e o contrato OpenAPI da fase

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass, com `storage`, `queue` e `worker` em execução (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
