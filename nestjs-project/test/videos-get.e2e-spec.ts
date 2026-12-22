import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { originalKey, thumbnailKey } from '../src/storage/object-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { sendPresignedRequest } from '../src/test/presigned-request';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string;
}

interface VideoBody {
  publicId: string;
  title: string;
  description: string | null;
  status: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  metadata: {
    durationSeconds: number;
    width: number;
    height: number;
    videoCodec: string;
    audioCodec: string | null;
    containerFormat: string;
    bitrate: number | null;
  } | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

const MIB = 1024 * 1024;
const PASSWORD = 'password123';
const READY_PUBLIC_ID = 'ReadyVideo1';
const FAILED_PUBLIC_ID = 'FailedVide1';
// Smallest JPEG framing (SOI, APP0 JFIF, EOI); the storage only needs the bytes and the content type.
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const INTERNAL_FIELDS = [
  'id',
  'channel_id',
  'channelId',
  'upload_id',
  'uploadId',
] as const;

describe('videos-get', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let draftPublicId: string;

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

  function getVideo(publicId: string, token = ownerToken) {
    return request(app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${token}`);
  }

  async function abortUploads(): Promise<void> {
    const videos = await videoRepository.find();
    for (const video of videos) {
      if (video.upload_id) {
        await storageService.abortMultipartUpload(
          originalKey(video.id),
          video.upload_id,
        );
      }
    }
  }

  function expectNoInternalFields(body: VideoBody): void {
    for (const field of INTERNAL_FIELDS) {
      expect(body).not.toHaveProperty(field);
    }
    expect(JSON.stringify(body)).not.toMatch(/"videos\//);
  }

  async function insertVideo(overrides: Partial<Video>): Promise<Video> {
    const draft = await videoRepository.findOneByOrFail({
      public_id: draftPublicId,
    });
    return videoRepository.save(
      videoRepository.create({
        id: randomUUID(),
        channel_id: draft.channel_id,
        title: 'Vídeo gravado',
        original_file_name: 'clip.mp4',
        mime_type: 'video/mp4',
        file_size: 5 * MIB,
        upload_id: null,
        ...overrides,
      }),
    );
  }

  beforeAll(async () => {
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
    videoRepository = dataSource.getRepository(Video);
    storageService = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await abortUploads();
    await app.close();
  });

  beforeEach(async () => {
    await abortUploads();
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin('owner@example.com');
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Meu vídeo',
        fileName: 'clip.mp4',
        fileSize: MIB,
        mimeType: 'video/mp4',
      })
      .expect(201);
    draftPublicId = (res.body as { publicId: string }).publicId;
  });

  // 1. Ler o vídeo por status

  it('draft-sem-metadata-e-sem-thumbnail', async () => {
    const res = await getVideo(draftPublicId).expect(200);
    const body = res.body as VideoBody;

    expect(body).toMatchObject({
      publicId: draftPublicId,
      title: 'Meu vídeo',
      status: 'draft',
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      fileSize: MIB,
      metadata: null,
      failureReason: null,
      thumbnailUrl: null,
    });
    expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
    expect(new Date(body.updatedAt).toISOString()).toBe(body.updatedAt);
    expectNoInternalFields(body);
  });

  it('ready-com-metadata-e-thumbnail-jpeg', async () => {
    const ready = await insertVideo({
      public_id: READY_PUBLIC_ID,
      status: VideoStatus.READY,
      duration_seconds: 12.5,
      width: 1280,
      height: 720,
      video_codec: 'h264',
      audio_codec: 'aac',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 2_000_000,
    });
    await storageService.putObject(thumbnailKey(ready.id), JPEG, 'image/jpeg');

    const res = await getVideo(READY_PUBLIC_ID).expect(200);
    const body = res.body as VideoBody;

    expect(body.status).toBe('ready');
    expect(body.metadata).toEqual({
      durationSeconds: 12.5,
      width: 1280,
      height: 720,
      videoCodec: 'h264',
      audioCodec: 'aac',
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 2_000_000,
    });
    expect(body.failureReason).toBeNull();
    expect(body.thumbnailUrl).toMatch(
      new RegExp(`^${process.env.STORAGE_PUBLIC_ENDPOINT}`),
    );
    for (const field of INTERNAL_FIELDS) {
      expect(body).not.toHaveProperty(field);
    }
    const { thumbnailUrl, ...rest } = body;
    expect(JSON.stringify(rest)).not.toContain(ready.id);

    const thumbnail = await sendPresignedRequest(thumbnailUrl!);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers['content-type']).toBe('image/jpeg');
  });

  it('failed-com-motivo-e-sem-metadata', async () => {
    await insertVideo({
      public_id: FAILED_PUBLIC_ID,
      status: VideoStatus.FAILED,
      failure_reason: 'No video stream found in the uploaded file',
    });

    const res = await getVideo(FAILED_PUBLIC_ID).expect(200);

    expect(res.body).toMatchObject({
      status: 'failed',
      failureReason: 'No video stream found in the uploaded file',
      metadata: null,
      thumbnailUrl: null,
    });
  });

  // 2. Isolamento por dono

  it('outro-usuario-recebe-404', async () => {
    const otherToken = await registerConfirmAndLogin('other@example.com');

    const res = await getVideo(draftPublicId, otherToken).expect(404);

    expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
  });
});
