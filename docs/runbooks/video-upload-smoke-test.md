# Teste manual: upload de um vídeo de 1 a 2 GB

Exercita o fluxo completo com um arquivo grande: rascunho, envio das partes direto ao storage, conclusão, processamento no worker, streaming e download. Os testes automatizados cobrem o mesmo fluxo com arquivos pequenos.

Precisa de cerca de 4 GB livres no disco do Docker (arquivo gerado, cópia no storage e download).

## 1. Ambiente

No host, dentro de `nestjs-project/`, com o `.env` criado a partir do `.env.example`:

```bash
docker compose up -d
docker compose exec nestjs-api npm install                # só na primeira vez
docker compose exec nestjs-api npm run migration:run
docker compose up -d worker                               # sobe o worker caso ele tenha saído antes do npm install
docker compose logs worker                                # espere: Consuming queue "video-processing" without an HTTP server
```

Em um **segundo terminal**, suba a API e deixe rodando:

```bash
docker compose exec nestjs-api npm run start:dev
```

## 2. Sessão no container

Em um terceiro terminal, abra um shell no container e rode os blocos das seções 2 a 7 nessa mesma sessão:

```bash
docker compose exec nestjs-api bash
```

A URL pré-assinada é assinada para `localhost:9000` (`STORAGE_PUBLIC_ENDPOINT`), o endereço visto por um cliente fora do Docker. Dentro do container, o `curl --connect-to localhost:9000:storage:9000` leva a conexão ao serviço `storage` sem mudar o cabeçalho `Host`, que faz parte da assinatura.

```bash
API=http://localhost:3000
TO_STORAGE=localhost:9000:storage:9000
EMAIL="smoke-$(date +%s)@example.com"
PASSWORD='smoke-password-123'

# json <caminho>: lê um JSON da entrada padrão e imprime o campo, por exemplo "messages.0.ID"
json() {
  node -e 'const o = JSON.parse(require("fs").readFileSync(0)); console.log(process.argv[1].split(".").reduce((v, k) => v[k], o))' "$1"
}

curl -s "$API/"; echo    # esperado: Hello World!
```

## 3. Usuário e token

O link de confirmação é lido do Mailpit.

```bash
curl -sS -X POST "$API/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"; echo

sleep 2
MESSAGE_ID=$(curl -sS "http://mailpit:8025/api/v1/search?query=to:$EMAIL" | json messages.0.ID)
CONFIRM_TOKEN=$(curl -sS "http://mailpit:8025/api/v1/message/$MESSAGE_ID" | json Text | grep -o 'token=[A-Za-z0-9._-]*' | head -1 | cut -d= -f2)
curl -sS -o /dev/null -w 'confirmação: %{http_code}\n' "$API/auth/confirm-email?token=$CONFIRM_TOKEN"    # esperado: 204

ACCESS_TOKEN=$(curl -sS -X POST "$API/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" | json access_token)
AUTH="Authorization: Bearer $ACCESS_TOKEN"
```

O token de acesso vale 15 minutos. Se uma chamada responder 401, repita o login.

## 4. Arquivo e rascunho

Vídeo sem compressão, 30 segundos em 720p, cerca de 1,2 GB (Matroska, porque MP4 e MOV não aceitam `rawvideo`):

```bash
ffmpeg -nostdin -v error -y -f lavfi -i testsrc2=size=1280x720:rate=30 -t 30 -c:v rawvideo -pix_fmt yuv420p /tmp/smoke.mkv
SIZE=$(stat -c %s /tmp/smoke.mkv); echo "$SIZE bytes"

curl -sS -X POST "$API/videos" -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"title\":\"Smoke test\",\"fileName\":\"smoke.mkv\",\"fileSize\":$SIZE,\"mimeType\":\"video/x-matroska\"}" > /tmp/video.json
PUBLIC_ID=$(json publicId < /tmp/video.json)
PART_SIZE=$(json partSize < /tmp/video.json)
echo "publicId=$PUBLIC_ID partes=$(json partCount < /tmp/video.json)"    # esperado: 12 partes de 100 MiB
```

## 5. Envio das partes

Cada parte vai direto ao storage. A API não recebe nenhum byte do arquivo.

```bash
node -e 'for (const p of require("/tmp/video.json").parts) console.log(p.partNumber + " " + p.url)' > /tmp/parts.txt
: > /tmp/etags.txt
while read -r NUMBER URL; do
  ETAG=$(dd if=/tmp/smoke.mkv bs="$PART_SIZE" skip=$((NUMBER - 1)) count=1 iflag=fullblock status=none \
    | curl -sS -f -X PUT --data-binary @- --connect-to "$TO_STORAGE" -D - -o /dev/null "$URL" \
    | grep -i '^etag:' | cut -d' ' -f2 | tr -d '\r')
  echo "$NUMBER $ETAG" >> /tmp/etags.txt
  echo "parte $NUMBER enviada, API responde em $(curl -s -o /dev/null -w '%{time_total}' "$API/")s"
done < /tmp/parts.txt
```

Observe: a API continua respondendo durante o envio, o status do vídeo é `draft` e nenhum objeto aparece no bucket antes da conclusão.

Se o envio passar de 1 hora, as URLs expiram: peça URLs novas em `GET /videos/:publicId/upload/parts`. Para desistir do envio, chame `DELETE /videos/:publicId/upload`.

## 6. Conclusão e processamento

```bash
node -e 'const lines = require("fs").readFileSync("/tmp/etags.txt", "utf8").trim().split("\n"); console.log(JSON.stringify({ parts: lines.map((l) => { const [n, etag] = l.split(" "); return { partNumber: Number(n), etag }; }) }))' > /tmp/complete.json

curl -sS -X POST "$API/videos/$PUBLIC_ID/upload/complete" -H "$AUTH" -H 'Content-Type: application/json' -d @/tmp/complete.json; echo
# esperado: status "processing"

while true; do
  curl -sS "$API/videos/$PUBLIC_ID" -H "$AUTH" > /tmp/status.json
  [ "$(json status < /tmp/status.json)" != processing ] && break
  sleep 2
done
cat /tmp/status.json; echo
# esperado: status "ready", metadata com 30 s, 1280x720, rawvideo, e thumbnailUrl preenchida
```

## 7. Streaming e download

```bash
STREAM_URL=$(curl -sS "$API/videos/$PUBLIC_ID/stream" -H "$AUTH" | json url)
curl -sS -o /dev/null -D - -r 0-1023 --connect-to "$TO_STORAGE" "$STREAM_URL" | grep -i '^HTTP\|^content-range\|^content-type'
# esperado: 206 Partial Content, Content-Range bytes 0-1023/<tamanho>, video/x-matroska

DOWNLOAD_URL=$(curl -sS "$API/videos/$PUBLIC_ID/download" -H "$AUTH" | json url)
curl -sS -D /tmp/download.headers -o /tmp/download.mkv --connect-to "$TO_STORAGE" "$DOWNLOAD_URL"
grep -i '^content-disposition' /tmp/download.headers    # esperado: attachment; filename="smoke.mkv"
cmp /tmp/smoke.mkv /tmp/download.mkv && echo "download idêntico ao original"

echo "publicId=$PUBLIC_ID"
```

## 8. O que conferir no banco, na fila e no storage

No host, dentro de `nestjs-project/`, trocando `<publicId>` pelo valor impresso acima:

```bash
# Banco: status ready, metadados e o id interno do vídeo
docker compose exec db psql -U streamtube -d streamtube -c "select id, status, duration_seconds, width, height, failure_reason from videos where public_id = '<publicId>'"

# Fila: o id do job é o id interno do vídeo
docker compose exec queue valkey-cli zrange bull:video-processing:completed 0 -1
docker compose exec queue valkey-cli zrange bull:video-processing:failed 0 -1

# Worker
docker compose logs --tail 20 worker

# Storage: original e thumbnail.jpg em videos/<id>/
docker compose exec storage sh -c 'mc alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc ls -r local/streamtube-videos/videos/<id>/'
```

## 9. Limpeza

No shell do container:

```bash
rm -f /tmp/smoke.mkv /tmp/download.mkv /tmp/download.headers /tmp/video.json /tmp/status.json /tmp/parts.txt /tmp/etags.txt /tmp/complete.json
```

No host, trocando `<id>` pelo id interno e `<publicId>` pelo id público:

```bash
docker compose exec storage sh -c 'mc alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc rm --recursive --force local/streamtube-videos/videos/<id>/'
docker compose exec db psql -U streamtube -d streamtube -c "delete from videos where public_id = '<publicId>'"
```

Encerre a API no segundo terminal com `Ctrl+C`.

## Capacidade para 10 GiB

| Item | Valor |
|---|---|
| Tamanho máximo (`VIDEO_MAX_FILE_SIZE`) | 10 GiB, 10.737.418.240 bytes |
| Tamanho da parte (`VIDEO_UPLOAD_PART_SIZE`) | 100 MiB, 104.857.600 bytes |
| Partes de um arquivo de 10 GiB | 103 (102 de 100 MiB e uma de 40 MiB) |
| Limite de partes do multipart S3 | 10.000 |
| Validade das URLs de envio (`VIDEO_UPLOAD_URL_EXPIRY_SECONDS`) | 1 hora: cerca de 3 MB/s (24 Mbit/s) para 10 GiB sem renovar |

## Pendência: uploads abandonados

Um upload que nunca é concluído nem abortado deixa as partes no storage e o vídeo em `draft`. Não há limpeza automática: o MinIO não aceita a regra de ciclo de vida `AbortIncompleteMultipartUpload`. Fica como tarefa futura uma limpeza agendada que aborte o multipart dos rascunhos antigos. Em um deploy na AWS S3, configure a regra de ciclo de vida no bucket.
