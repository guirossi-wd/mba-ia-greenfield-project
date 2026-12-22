# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1 — Infra: dependências, serviços de storage e fila no Compose e FFmpeg na imagem
- **Status:** completed
- **Tests:** no tests (Infra); 5 ACs conferidos à mão: storage e queue em execução com queue healthy, health/live 200, maxmemory-policy noeviction, ffprobe e ffmpeg com código 0, npm ls das cinco bibliotecas sem erro
- **Observations:**
  - **ioredis ^5.11.1 em vez de ^6.2.0 (library-refs.md):** o typeorm@0.3.28 declara peer opcional ioredis@^5.0.4 e o npm recusa a v6 por ERESOLVE. O bullmq@6.9.0 aceita ioredis >=5 e o plano só usa opções presentes na v5 (host, port, maxRetriesPerRequest). Evitado --legacy-peer-deps, que afrouxaria a checagem da árvore inteira.
  - **Storage sem healthcheck:** a imagem Chainguard tem sh e mc, mas não curl nem wget; mantido condition: service_started, como o plano prevê, e a espera fica com a criação do bucket com retentativa do SI-03.2.
  - **Credenciais do MinIO:** MINIO_ROOT_USER e MINIO_ROOT_PASSWORD vêm de STORAGE_ACCESS_KEY e STORAGE_SECRET_KEY por interpolação do .env no Compose; valores do .env.example: streamtube / streamtube-secret (o MinIO exige senha com 8 caracteres ou mais), região us-east-1, bucket streamtube-videos, part size 100 MiB, limite 10 GiB, expirações 3600/3600/900 s.
  - **.env local:** recebeu as mesmas variáveis novas do .env.example (arquivo fora do git).
  - **.env.example:** o arquivo estava com CRLF na cópia de trabalho e o trecho novo entrou em LF; normalizado para LF (o índice já é LF, core.autocrlf=true).
  - **npm audit:** o install reportou vulnerabilidades na árvore; não tratadas aqui (fora do escopo do SI).

### SI-03.2 — Criar o StorageModule com cliente interno, cliente público de assinatura e bucket na subida
- **Status:** completed
- **Tests:** 23 passing (storage.service.integration-spec 10, env.validation.integration-spec 12 com os 4 já existentes, storage.module.spec 1); tsc 0; eslint 0 nos arquivos tocados
- **Observations:**
  - **Bucket próprio no teste de integração:** o spec sobrescreve o storageConfig com um bucket test-storage-<uuid>, criado pelo onModuleInit e apagado no afterAll, para provar a criação e a idempotência sem tocar no bucket da aplicação.
  - **StorageModule não está registrado no AppModule:** só o storageConfig entrou no load do ConfigModule; o módulo será importado pelo VideosModule (SI-03.4) e pelo WorkerModule (SI-03.9), seguindo a regra de que o AppModule só tem infraestrutura global e módulos de domínio. A criação do bucket na subida da API passa a valer quando o VideosModule for registrado.
  - **Retentativa da criação do bucket:** 5 tentativas com 2 s de intervalo (constantes em storage.constants.ts); erro com $metadata.httpStatusCode 404 cria o bucket, qualquer outro erro conta como storage indisponível. A retentativa não tem teste automatizado (exigiria parar o storage); verificada por leitura.
  - **Checksum do SDK:** o @aws-sdk 3.1194 não quebrou a URL pré-assinada de UploadPart (o PUT com corpo arbitrário respondeu 200 com ETag), então não foi preciso mexer em requestChecksumCalculation.
  - **Fim de linha:** env.validation.integration-spec.ts está em CRLF na cópia de trabalho e o trecho novo entrou em LF, o que o prettier acusou; normalizado para CRLF. O prettier --check acusa CRLF nos outros arquivos de src/config, situação anterior e fora do escopo (o lint do projeto passa).
  - **Testes rodados direto no container,** sem subagente, porque a saída era curta.

### SI-03.3 — Criar a entidade Video e a migration
- **Status:** completed
- **Tests:** 9 passing (video.entity.integration-spec 7, migrations.integration-spec 2); tsc 0; eslint 0 nos arquivos tocados; migration:run, migration:revert e migration:run conferidos no banco de desenvolvimento
- **Observations:**
  - **Relação sem lado inverso:** a regra nestjs-entities.md pede os dois lados da relação, mas o plano (TD-14) manda não criar propriedade inversa em Channel nesta fase; seguido o plano.
  - **Unicidade do public_id por índice único:** @Index({ unique: true }) gera o índice único (public_id) que o Data Model pede, em vez de uma constraint UQ.
  - **Um transformer para bigint e numeric:** o mesmo ValueTransformer converte file_size, bitrate e duration_seconds com Number() e preserva null; o teste confere que colunas nulas não viram 0.
  - **Migration gerada pela CLI** (1797862086301-CreateVideos) e formatada com o prettier; o diff só contém a tabela videos.
  - **Migration aplicada no banco de desenvolvimento:** cleanAllTables agora apaga videos, então as suítes que o usam exigem a migration aplicada (ou o synchronize do próprio teste).

### SI-03.4 — Endpoint POST /videos: pré-cadastro do rascunho e início do upload multipart
- **Status:** completed
- **Tests:** 34 passing (public-id.spec 2, videos.service.spec 6, videos.service.integration-spec 3, channels.service.integration-spec 5 com os 3 já existentes, videos.module.spec 1, videos-create.e2e-spec 5 a partir do spec `videos-create.plan.md`, video.entity.integration-spec 7 e channels.service.spec rodados de novo); suíte completa 184/184, e2e 57/57, tsc 0, eslint 0
- **Observations:**
  - **Detecção de unicidade compartilhada:** `isPgUniqueViolationOnColumn` saiu do `ChannelsService` para `src/database/postgres-errors.ts`, porque o `VideosService` é o segundo uso (colisão do `public_id`); comportamento do canal inalterado e coberto pelos testes existentes.
  - **Canal ausente:** usuário autenticado sem canal é invariante quebrada (o cadastro cria os dois juntos); o serviço lança `Error` simples (500), já que o Error Catalog não prevê código para isso.
  - **Validação das variáveis `VIDEO_*`:** o Joi limita a parte a 5 MiB a 5 GiB (limites do multipart S3) e as expirações a 7 dias (máximo da assinatura SigV4); sem teste novo no `env.validation.integration-spec`, que o plano não lista.
  - **Correção fora do SI, commit próprio:** o `beforeAll` do `migrations.integration-spec.ts` derrubava as tabelas com `Promise.all`; com a FK de `videos` (SI-03.3) os `DROP ... CASCADE` concorrentes deram deadlock, o banco de dev ficou só com `channels` e a suíte inteira caiu. Agora um único `DROP TABLE` e um único `DROP TYPE`.
  - **Correção posterior, na revisão da entrega:** `npm test` sem `--runInBand` rodava os arquivos em paralelo sobre o mesmo banco e falhava; `maxWorkers: 1` foi para a configuração do Jest no `package.json`, como já era no e2e.
  - **Timeout do Jest, commit próprio:** com o `VideosModule` no `AppModule`, a subida a frio do app (AWS SDK lido do `node_modules` montado do Windows) passa dos 5 s padrão no primeiro `beforeAll` do `auth.e2e-spec`; `testTimeout: 30000` nas duas configs do Jest, no lugar de mais um `30_000` por hook (o projeto já tinha 14).
  - **Fim de linha:** o prettier gravou em LF os arquivos tocados que estavam em CRLF na cópia de trabalho; o índice já é LF (`core.autocrlf=true`), então o diff só tem as linhas alteradas.

### SI-03.5 — Endpoints de sessão de upload: renovar URLs das partes e abortar
- **Status:** completed
- **Tests:** 33 passing (public-id.pipe.spec 6, videos.service.spec 18 com os 6 já existentes, videos.service.integration-spec 6 com os 3 já existentes, videos-upload-session.e2e-spec 5 a partir do spec `videos-upload-session.plan.md`); suíte completa 203/203, e2e 62/62, tsc 0, eslint 0
- **Observations:**
  - **Filtro de dono numa consulta só:** `findOwned` filtra por `public_id` e `channel.user_id` com junção em `channels`, em vez de buscar o canal antes; o efeito é o mesmo filtro por `channel_id` do chamador que o plano pede.
  - **`NoSuchUpload` detectado no StorageService:** `isNoSuchUploadError` fica em `storage.service.ts` para o SDK da AWS não vazar para o `VideosService`. O MinIO responde sucesso a um abort repetido (conferido no container), então o caso só ocorre num S3 real e é coberto pelo teste unitário.
  - **Abort condicionado ao rascunho:** o `update` que limpa `upload_id` filtra por `status = 'draft'`, para não mexer num vídeo que a conclusão (SI-03.6) tenha passado para `processing` no meio do caminho.
  - **DTO das partes extraído:** `UploadPartsResponseDto` (resposta do GET) virou a base do `VideoUploadResponseDto` (resposta do POST), que só acrescenta `publicId` e `status`; o `swagger.e2e-spec` e o `videos-create.e2e-spec` seguem verdes.
  - **URL nova no e2e:** a assinatura SigV4 usa carimbo de tempo com resolução de segundo, então o cenário 1.1 espera 1,1 s antes de renovar para comparar `X-Amz-Signature`.

### SI-03.6 — Endpoint POST /videos/:publicId/upload/complete: conclusão idempotente e enfileiramento
- **Status:** completed
- **Tests:** 44 passing (video-processing.producer.integration-spec 2, video-processing-queue.module.spec 1, videos.service.spec 30 com os 18 já existentes, videos.service.integration-spec 7 com os 6 já existentes, videos.module.spec 1, videos-upload-complete.e2e-spec 5 a partir do spec `videos-upload-complete.plan.md`); suíte completa 222/222, e2e 67/67, tsc 0, eslint 0
- **Observations:**
  - **`@nestjs/bullmq` ^11.0.5 em vez de ^12.0.2:** a 12 é só ESM (`"type": "module"`) e o Jest com ts-jest (CommonJS) não a carrega (`SyntaxError: Unexpected token 'export'`). A 11.0.5 é CommonJS, aceita Nest 10/11 e bullmq ^6, com a mesma API (`forRootAsync`, `registerQueue`, `InjectQueue`, `getQueueToken`). Evitado configurar `transformIgnorePatterns` para transformar ESM de `node_modules`.
  - **Lista do cliente também conferida:** além do `ListParts` (números 1..N e soma igual ao `fileSize`), o serviço exige que `parts` do corpo traga exatamente os números 1..N antes do `CompleteMultipartUpload`; sem isso, o storage concluiria com menos partes, a sessão acabaria e o `HeadObject` só acusaria depois, sem volta.
  - **Conclusão concorrente:** se o update condicionado a `draft` não afeta linha, outra chamada saiu do rascunho antes; o serviço responde como repetição (relê o vídeo e, em `processing`, reenfileira com o mesmo `jobId`).
  - **`HeadObject` divergente depois do complete:** responde `UPLOAD_INCOMPLETE` como o contrato pede, mas nesse ponto a sessão multipart já acabou; só ocorre se o storage divergir do `ListParts`.
  - **Correção posterior, na conferência final da fase:** se a chamada falhasse entre o `CompleteMultipartUpload` e o update do banco, toda repetição respondia 500 (`NoSuchUpload`) e o vídeo ficava preso em `draft`, contra a TD-06. Agora a sessão inexistente leva ao `HeadObject`: objeto com o tamanho declarado segue para `processing`; sem objeto, `UPLOAD_NOT_IN_PROGRESS`. Cinco testes novos (3 unitários, 2 de integração); suíte completa 291/291, e2e 77/77, tsc 0, eslint 0.
  - **`QUEUE_PREFIX` nos testes:** integração e e2e sobrescrevem o `queueConfig` com `test-<uuid>` e fazem `obliterate` da fila antes de cada teste e no fim; o Joi rejeita prefixo com `:`. `QUEUE_HOST` passou a obrigatório, então o `env.validation.integration-spec` ganhou a variável no env base e dois testes do `QUEUE_*`.
  - **Objetos concluídos ficam no bucket:** os testes que concluem upload deixam `videos/<id>/original` de 1 a 5 MiB no bucket de dev; o `StorageService` não tem remoção de objeto e criar uma só para o teste está fora do SI.

### SI-03.7 — Endpoint GET /videos/:publicId: leitura do vídeo pelo dono
- **Status:** completed
- **Tests:** 39 passing (videos.service.spec 35 com os 29 já existentes, videos-get.e2e-spec 4 a partir do spec `videos-get.plan.md`); suíte completa 228/228, e2e 71/71, tsc 0, eslint 0
- **Observations:**
  - **Validade da thumbnail como constante:** `THUMBNAIL_URL_EXPIRY_SECONDS = 3600` em `videos.constants.ts`, porque o contrato fixa 1h e o `videoConfig` não tem variável para a thumbnail.
  - **Metadados só em `ready`:** o mapeamento devolve `metadata: null` em qualquer outro status, mesmo que as colunas estejam preenchidas (caso coberto no unitário); em `ready` as colunas obrigatórias do contrato são lidas com non-null assertion, já que o worker (SI-03.9) as grava junto com a transição.
  - **`failureReason` só em `failed`:** o campo sai `null` fora de `failed`, mesmo que a coluna tenha valor (o reprocessamento, fora desta fase, levaria `failed` a `processing`).
  - **Thumbnails deixadas no bucket:** o e2e grava uma JPEG mínima em `videos/<id>/thumbnail.jpg` por execução e não a remove, pela mesma razão do SI-03.6 (o `StorageService` não tem remoção de objeto).

### SI-03.8 — Criar o adaptador de FFmpeg sobre spawn
- **Status:** completed
- **Tests:** 19 passing (ffmpeg.service.spec 11, ffmpeg.service.integration-spec 7, media.module.spec 1); suíte completa 247/247, e2e 71/71, tsc 0, eslint 0
- **Observations:**
  - **Classificação do erro do `ffprobe`:** código diferente de zero com `Invalid data found when processing input` ou `moov atom not found` no stderr vira `MediaUnreadableError` (sem retentativa); qualquer outro (403, DNS, I/O, timeout, falha ao iniciar o processo) vira `MediaProcessingError`, recuperável. Na dúvida, o erro é tratado como recuperável.
  - **Duração ausente:** stream de vídeo sem duração no `format` nem no stream, ou sem largura, altura ou codec, lança `MediaUnreadableError`, porque o contrato do GET exige esses campos em `ready`.
  - **Timeouts por injeção:** 60 s e 120 s ficam no token `FFMPEG_TIMEOUTS` provido pelo `MediaModule`; o teste de integração sobrescreve com 1 s para provar o `SIGKILL` contra um servidor HTTP local que não responde.
  - **Correção posterior, na revisão da entrega:** uma playlist HLS ou DASH enviada como `video/mp4` fazia o `ffprobe` requisitar os endereços listados nela, de dentro da rede do Compose. `ffprobe` e `ffmpeg` passaram a usar `-format_whitelist` com formatos autocontidos; formato fora da lista vira `MediaUnreadableError`, sem retentativa. Quatro testes de integração novos.
  - **Mensagens dos erros:** `NoVideoStreamError` e `MediaUnreadableError` já trazem o texto do `failure_reason` do Error Catalog; todas as mensagens geradas a partir do stderr passam pelo `sanitizeMediaError`.

### SI-03.9 — Criar o worker: processamento do vídeo, thumbnail e transições de status
- **Status:** completed
- **Tests:** 32 passing (videos.service.integration-spec 12 com os 7 já existentes, video-processing.service.spec 6, video-processing.service.integration-spec 4, video.processor.spec 9, worker.module.spec 1); suíte completa 272/272, e2e 71/71, tsc 0, eslint 0
- **Observations:**
  - **`UsersModule` no `WorkerModule`:** com `autoLoadEntities`, o TypeORM só registra as entidades de `forFeature`; `Channel` tem relação com `User`, e sem o `UsersModule` o worker não sobe (`Entity metadata for Channel#user was not found`). O teste de compilação do módulo pegou o defeito.
  - **Configuração raiz compartilhada:** `configModuleOptions()` e `typeOrmModuleOptions()` em `src/config/root-module-options.ts`, usadas pelo `AppModule` e pelo `WorkerModule`.
  - **Falha final no evento `failed`:** o BullMQ incrementa `attemptsMade` antes de emitir o evento, então `attemptsMade >= attempts` marca a última tentativa; o listener trata o próprio erro, porque o worker não aguarda a promise dele. Motivo vazio vira `Video processing failed`.
  - **Validade da URL de entrada:** 15 min (`INPUT_URL_EXPIRY_SECONDS`), para cobrir o `ffprobe` (60 s) e o `ffmpeg` da thumbnail (120 s) sobre a mesma URL.
  - **Critérios de aceite conferidos ao vivo:** só o primeiro (`docker compose up -d worker` sobe o consumidor e o log mostra `Consuming queue "video-processing" without an HTTP server`). O fluxo pelo endpoint de conclusão, as 3 tentativas com o storage parado e a reentrega ficam provados nos testes de integração e unitários deste SI e no e2e do SI-03.11.
  - **Correção posterior, na revisão da entrega:** num clone limpo, o worker subia antes do `npm install`, saía com código 127 e não voltava. O serviço ganhou `restart: on-failure`; `unless-stopped` foi descartado porque religaria só o worker, sem o banco, ao reiniciar o Docker.
  - **Primeira compilação lenta:** o `nest start --watch` do worker levou cerca de 6 min no volume do Windows (concorrendo com a suíte); depois o worker sobe em segundos. `nestjs-api` e `worker` dividem o `dist/` pelo volume; não é problema hoje porque o `nestjs-api` não roda o `start:dev` por padrão.
  - **Objetos deixados no bucket:** o teste de integração do worker grava original e thumbnail por execução e não os remove (o `StorageService` não tem remoção de objeto), como nos SIs 03.6 e 03.7.

### SI-03.10 — Endpoints de streaming e download
- **Status:** completed
- **Tests:** 65 passing (videos.service.spec e videos.service.integration-spec 61, com 13 unitários e 1 de integração novos; videos-media.e2e-spec 4 a partir do spec `videos-media.plan.md`); suíte completa 286/286, e2e 75/75, tsc 0, eslint 0
- **Observations:**
  - **Cabeçalho de download em arquivo próprio:** `attachmentDisposition` em `src/videos/attachment-disposition.ts`. O fallback ASCII remove acentos (NFD) e troca por `_` aspas, barra invertida e qualquer caractere fora do ASCII imprimível; o `filename*` usa `encodeURIComponent` e codifica também `'()*`, como pede a RFC 5987.
  - **`Content-Type` vem da assinatura:** os testes de integração e e2e gravam o original como `application/octet-stream` e conferem `video/mp4` na resposta, provando que o `ResponseContentType` da URL é o que vale.
  - **Originais deixados no bucket:** o e2e e a integração gravam 4 KiB em `videos/<id>/original` por execução e não removem, pela mesma razão dos SIs 03.6, 03.7 e 03.9.

### SI-03.11 — Teste e2e do fluxo completo: upload, processamento, streaming e download
- **Status:** completed
- **Tests:** 2 passing (videos-pipeline.e2e-spec); suíte completa 286/286, e2e 77/77, tsc 0, eslint 0
- **Observations:**
  - **Fila com o prefixo real:** ao contrário dos outros e2e, este não sobrescreve o `queueConfig`, para o serviço `worker` do Compose consumir o job; sem o worker no ar, o teste falha com uma mensagem que aponta para o serviço.
  - **Leitura do JPEG pelo `ffprobe`:** `test/helpers/video-fixture.ts` gera o MP4 (testsrc e sine) e confere a largura da thumbnail num diretório temporário, apagado ao fim.
  - **Objetos deixados no bucket:** cada execução grava o original e a thumbnail e não os remove, como nos SIs anteriores.

### SI-03.12 — Documentar a infraestrutura, o worker e o contrato OpenAPI da fase
- **Status:** completed
- **Tests:** no tests (documentação); verificação final da fase: build, tsc e lint com código 0, suíte 286/286, e2e 77/77
- **Observations:**
  - **Corpos de requisição no contrato:** `npm run openapi:export` roda por `ts-node`, sem o plugin do Swagger, e `CreateVideoDto` e `CompleteUploadDto` saíam vazios; os dois ganharam `@ApiProperty`. Os DTOs de requisição de `auth` (Fase 02) continuam vazios no `openapi.json`: tarefa à parte.
  - **Correção fora do SI, commit próprio:** `nestjs-api` e `worker` compartilhavam o `dist/`; subir a API com o worker no ar quebrava os dois com `Cannot find module`. O worker em modo watch passou a compilar em `dist-worker/` (`tsconfig.worker.json`).
  - **Teste manual executado:** os comandos do runbook rodaram com um Matroska de 1,2 GB em 12 partes (`ready`, stream 206, download idêntico, API respondendo em menos de 2 ms entre as partes); o arquivo de 10 GiB não foi executado.
  - **Arquivo ilegível fora dos dois padrões:** um `rawvideo` gravado em MOV (`Invalid pixel format`) foi tratado como erro recuperável, com 3 tentativas, e o `failureReason` traz a saída do `ffprobe`; comportamento previsto para erro não reconhecido.
  - **CLAUDE.md da raiz:** também foram corrigidas a linha que dava o `next-frontend/` como não inicializado e a que listava o módulo de comentários como existente.
