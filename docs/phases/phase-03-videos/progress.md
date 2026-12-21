# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 1/12 completed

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
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.3 — Criar a entidade Video e a migration
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.4 — Endpoint POST /videos: pré-cadastro do rascunho e início do upload multipart
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.5 — Endpoints de sessão de upload: renovar URLs das partes e abortar
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.6 — Endpoint POST /videos/:publicId/upload/complete: conclusão idempotente e enfileiramento
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.7 — Endpoint GET /videos/:publicId: leitura do vídeo pelo dono
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.8 — Criar o adaptador de FFmpeg sobre spawn
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.9 — Criar o worker: processamento do vídeo, thumbnail e transições de status
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.10 — Endpoints de streaming e download
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.11 — Teste e2e do fluxo completo: upload, processamento, streaming e download
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.12 — Documentar a infraestrutura, o worker e o contrato OpenAPI da fase
- **Status:** pending
- **Tests:** pending
- **Observations:** none
