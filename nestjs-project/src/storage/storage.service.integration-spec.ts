import { randomBytes, randomUUID } from 'node:crypto';
import {
  DeleteBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { sendPresignedRequest } from '../test/presigned-request';
import { originalKey, thumbnailKey } from './object-keys';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const config = storageConfig();
const bucket = `test-storage-${randomUUID()}`;

const adminClient = new S3Client({
  endpoint: config.endpoint,
  region: config.region,
  credentials: {
    accessKeyId: config.accessKey,
    secretAccessKey: config.secretKey,
  },
  forcePathStyle: true,
});

async function createModule(): Promise<TestingModule> {
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue({ ...config, bucket })
    .compile();
  await module.init();
  return module;
}

async function bucketExists(): Promise<boolean> {
  try {
    await adminClient.send(new HeadBucketCommand({ Bucket: bucket }));
    return true;
  } catch {
    return false;
  }
}

async function uploadSinglePart(
  storage: StorageService,
  key: string,
  content: Buffer,
): Promise<void> {
  const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
  const url = await storage.presignUploadPart(key, uploadId, 1, 3600);
  const put = await sendPresignedRequest(url, { method: 'PUT', body: content });
  await storage.completeMultipartUpload(key, uploadId, [
    { partNumber: 1, etag: put.headers.etag! },
  ]);
}

describe('StorageService (integration)', () => {
  let module: TestingModule;
  let storage: StorageService;

  beforeAll(async () => {
    module = await createModule();
    storage = module.get(StorageService);
  }, 30_000);

  afterAll(async () => {
    await module.close();
    const listed = await adminClient.send(
      new ListObjectsV2Command({ Bucket: bucket }),
    );
    for (const object of listed.Contents ?? []) {
      await adminClient.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }),
      );
    }
    await adminClient.send(new DeleteBucketCommand({ Bucket: bucket }));
    adminClient.destroy();
  });

  describe('bucket provisioning', () => {
    it('should create the configured bucket on init when it does not exist', async () => {
      expect(await bucketExists()).toBe(true);
    });

    it('should start again without error when the bucket already exists', async () => {
      const second = await createModule();

      expect(await bucketExists()).toBe(true);
      await second.close();
    }, 30_000);
  });

  describe('presigned multipart upload', () => {
    it('should accept a part PUT signed with the public endpoint and sent to the internal one', async () => {
      const key = originalKey(randomUUID());
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      const url = await storage.presignUploadPart(key, uploadId, 1, 3600);
      const put = await sendPresignedRequest(url, {
        method: 'PUT',
        body: randomBytes(2048),
      });

      expect(url.startsWith(config.publicEndpoint)).toBe(true);
      expect(put.status).toBe(200);
      expect(put.headers.etag).toBeDefined();
      await storage.abortMultipartUpload(key, uploadId);
    });

    it('should list uploaded parts and complete the object with its real size', async () => {
      const key = originalKey(randomUUID());
      const content = randomBytes(4096);
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const url = await storage.presignUploadPart(key, uploadId, 1, 3600);
      const put = await sendPresignedRequest(url, {
        method: 'PUT',
        body: content,
      });

      const parts = await storage.listParts(key, uploadId);
      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: put.headers.etag! },
      ]);
      const object = await storage.headObject(key);

      expect(parts).toEqual([
        { partNumber: 1, etag: put.headers.etag, size: content.length },
      ]);
      expect(object).toEqual({
        size: content.length,
        contentType: 'video/mp4',
      });
    });

    it('should reject a part PUT after the upload is aborted', async () => {
      const key = originalKey(randomUUID());
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const url = await storage.presignUploadPart(key, uploadId, 1, 3600);

      await storage.abortMultipartUpload(key, uploadId);
      const put = await sendPresignedRequest(url, {
        method: 'PUT',
        body: randomBytes(1024),
      });

      expect(put.status).toBe(404);
    });
  });

  describe('presignGet', () => {
    const key = originalKey(randomUUID());
    const content = randomBytes(4096);

    beforeAll(async () => {
      await uploadSinglePart(storage, key, content);
    });

    it('should answer 206 with Content-Range to a ranged read of a public URL', async () => {
      const url = await storage.presignGet(key, {
        audience: 'public',
        expiresIn: 3600,
      });

      const response = await sendPresignedRequest(url, {
        headers: { Range: 'bytes=0-1023' },
      });

      expect(url.startsWith(config.publicEndpoint)).toBe(true);
      expect(response.status).toBe(206);
      expect(response.headers['content-range']).toBe(
        `bytes 0-1023/${content.length}`,
      );
      expect(response.body.equals(content.subarray(0, 1024))).toBe(true);
    });

    it('should sign internal URLs with the internal endpoint, readable from inside the network', async () => {
      const url = await storage.presignGet(key, {
        audience: 'internal',
        expiresIn: 60,
      });

      const response = await fetch(url);

      expect(url.startsWith(config.endpoint)).toBe(true);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer()).equals(content)).toBe(
        true,
      );
    });

    it('should apply the response content disposition and type overrides', async () => {
      const url = await storage.presignGet(key, {
        audience: 'public',
        expiresIn: 900,
        responseContentType: 'video/mp4',
        responseContentDisposition: 'attachment; filename="clip.mp4"',
      });

      const response = await sendPresignedRequest(url);

      expect(response.status).toBe(200);
      expect(response.headers['content-disposition']).toBe(
        'attachment; filename="clip.mp4"',
      );
      expect(response.headers['content-type']).toBe('video/mp4');
    });
  });

  describe('putObject', () => {
    it('should store an object readable through headObject', async () => {
      const key = thumbnailKey(randomUUID());
      const body = randomBytes(512);

      await storage.putObject(key, body, 'image/jpeg');
      const object = await storage.headObject(key);

      expect(object).toEqual({ size: body.length, contentType: 'image/jpeg' });
    });
  });
});
