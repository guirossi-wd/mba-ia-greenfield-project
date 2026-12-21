import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { sendPresignedRequest } from '../src/test/presigned-request';
import { VideoStatus } from '../src/videos/entities/video.entity';
import type { VideoResponseDto } from '../src/videos/dto/video-response.dto';
import {
  FIXTURE_VIDEO,
  generateMp4,
  probeImage,
} from './helpers/video-fixture';

const PASSWORD = 'password123';
const POLL_INTERVAL_MS = 500;
// The fixture has to be processed within this time by the Compose worker.
const PIPELINE_TIMEOUT_MS = 60_000;

describe('videos-pipeline', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let token: string;

  async function registerConfirmAndLogin(email: string): Promise<string> {
    const mailService = app.get(MailService);
    let confirmationToken = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        confirmationToken = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: confirmationToken })
      .expect(204);
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (res.body as { access_token: string }).access_token;
  }

  function get(path: string) {
    return request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token}`);
  }

  async function uploadAndComplete(file: Buffer): Promise<string> {
    const draft = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Vídeo do fluxo completo',
        fileName: 'clip.mp4',
        fileSize: file.length,
        mimeType: 'video/mp4',
      })
      .expect(201);
    const { publicId, parts } = draft.body as {
      publicId: string;
      parts: { partNumber: number; url: string }[];
    };
    expect(parts).toHaveLength(1);

    const put = await sendPresignedRequest(parts[0].url, {
      method: 'PUT',
      body: file,
    });
    expect(put.status).toBe(200);

    await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ partNumber: 1, etag: put.headers.etag }] })
      .expect(200);
    return publicId;
  }

  async function waitUntilProcessed(
    publicId: string,
  ): Promise<VideoResponseDto> {
    const deadline = Date.now() + PIPELINE_TIMEOUT_MS;
    for (;;) {
      const res = await get(`/videos/${publicId}`).expect(200);
      const video = res.body as VideoResponseDto;
      if (
        video.status === VideoStatus.READY ||
        video.status === VideoStatus.FAILED
      ) {
        return video;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Video still "${video.status}"; is the "worker" service running?`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  async function mediaUrl(
    publicId: string,
    kind: 'stream' | 'download',
  ): Promise<string> {
    const res = await get(`/videos/${publicId}/${kind}`).expect(200);
    return (res.body as { url: string }).url;
  }

  beforeAll(async () => {
    // The queue keeps its real prefix: the Compose worker processes the jobs.
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    token = await registerConfirmAndLogin('owner@example.com');
  });

  it(
    'upload-processado-fica-pronto-para-streaming-e-download',
    async () => {
      const file = await generateMp4();
      const publicId = await uploadAndComplete(file);

      const video = await waitUntilProcessed(publicId);

      expect(video.status).toBe(VideoStatus.READY);
      expect(video.failureReason).toBeNull();
      expect(video.metadata!.durationSeconds).toBeCloseTo(
        FIXTURE_VIDEO.durationSeconds,
        0,
      );
      expect(video.metadata).toMatchObject({
        width: FIXTURE_VIDEO.width,
        height: FIXTURE_VIDEO.height,
        videoCodec: 'h264',
        audioCodec: 'aac',
      });

      const thumbnail = await sendPresignedRequest(video.thumbnailUrl!);
      expect(thumbnail.status).toBe(200);
      expect(thumbnail.headers['content-type']).toBe('image/jpeg');
      expect(await probeImage(thumbnail.body)).toMatchObject({
        codec: 'mjpeg',
        width: 1280,
      });

      const stream = await sendPresignedRequest(
        await mediaUrl(publicId, 'stream'),
        { headers: { Range: 'bytes=0-1023' } },
      );
      expect(stream.status).toBe(206);
      expect(stream.headers['content-range']).toBe(
        `bytes 0-1023/${file.length}`,
      );
      expect(stream.body.equals(file.subarray(0, 1024))).toBe(true);

      const download = await sendPresignedRequest(
        await mediaUrl(publicId, 'download'),
      );
      expect(download.status).toBe(200);
      expect(download.headers['content-disposition']).toMatch(/^attachment/);
      expect(download.body.length).toBe(file.length);
      expect(download.body.equals(file)).toBe(true);
    },
    PIPELINE_TIMEOUT_MS,
  );

  it(
    'arquivo-que-nao-e-video-termina-failed',
    async () => {
      const file = Buffer.from('isto é um arquivo de texto, não um vídeo\n');
      const publicId = await uploadAndComplete(file);

      const video = await waitUntilProcessed(publicId);

      expect(video.status).toBe(VideoStatus.FAILED);
      expect(video.failureReason).toEqual(expect.any(String));
      expect(video.failureReason).not.toBe('');
      expect(video.metadata).toBeNull();
      expect(video.thumbnailUrl).toBeNull();
      const res = await get(`/videos/${publicId}/stream`).expect(409);
      expect((res.body as { error: string }).error).toBe('VIDEO_NOT_READY');
    },
    PIPELINE_TIMEOUT_MS,
  );
});
