import { request, type IncomingHttpHeaders } from 'node:http';

export interface PresignedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface PresignedRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer;
}

/**
 * Sends a request to a presigned URL through STORAGE_ENDPOINT while keeping the
 * URL's original Host header, which is part of the signature. Uses node:http
 * because fetch does not allow overriding Host.
 */
export function sendPresignedRequest(
  presignedUrl: string,
  options: PresignedRequestOptions = {},
): Promise<PresignedResponse> {
  const signed = new URL(presignedUrl);
  const target = new URL(process.env.STORAGE_ENDPOINT!);
  const headers: Record<string, string | number> = {
    ...options.headers,
    Host: signed.host,
  };
  if (options.body) {
    headers['Content-Length'] = options.body.length;
  }

  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${signed.pathname}${signed.search}`,
        method: options.method ?? 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}
