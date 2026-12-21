import { randomBytes, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import queueConfig from '../src/config/queue.config';
import videoConfig from '../src/config/video.config';
import { MailService } from '../src/mail/mail.service';
import { originalKey } from '../src/storage/object-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { sendPresignedRequest } from '../src/test/presigned-request';
import { VIDEO_PROCESSING_QUEUE } from '../src/video-processing/video-processing.constants';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface UploadBody {
  publicId: string;
  partSize: number;
  partCount: number;
  parts: { partNumber: number; url: string }[];
}

interface CompletedPart {
  partNumber: number;
  etag: string;
}

const KIB = 1024;
const MIB = 1024 * KIB;
// Smallest part size S3 accepts for a part that is not the last one.
const PART_SIZE = 5 * MIB;
const PASSWORD = 'password123';

describe('videos-upload-complete', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let ownerToken: string;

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

  async function createDraft(fileSize: number): Promise<UploadBody> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Meu vídeo',
        fileName: 'clip.mp4',
        fileSize,
        mimeType: 'video/mp4',
      })
      .expect(201);
    return res.body as UploadBody;
  }

  async function uploadPart(
    draft: UploadBody,
    partNumber: number,
    size: number,
  ): Promise<CompletedPart> {
    const put = await sendPresignedRequest(draft.parts[partNumber - 1].url, {
      method: 'PUT',
      body: randomBytes(size),
    });
    expect(put.status).toBe(200);
    expect(put.headers.etag).toBeDefined();
    return { partNumber, etag: put.headers.etag as string };
  }

  function complete(publicId: string, parts: CompletedPart[]) {
    return request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ parts });
  }

  async function findVideo(publicId: string): Promise<Video> {
    return videoRepository.findOneByOrFail({ public_id: publicId });
  }

  async function totalJobs(): Promise<number> {
    const counts = await queue.getJobCounts();
    return Object.values(counts).reduce((sum, n) => sum + n, 0);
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

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Own key prefix so the running worker never consumes these jobs.
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: `test-${randomUUID()}` })
      .overrideProvider(videoConfig.KEY)
      .useValue({ ...videoConfig(), uploadPartSize: PART_SIZE })
      .compile();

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
    queue = moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await abortUploads();
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await abortUploads();
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin('owner@example.com');
  });

  // 1. Concluir o upload e enfileirar o processamento

  it('concluir-upload-move-para-processing-e-enfileira', async () => {
    const draft = await createDraft(MIB);
    const part = await uploadPart(draft, 1, MIB);

    const res = await complete(draft.publicId, [part]).expect(200);

    expect(res.body).toEqual({
      publicId: draft.publicId,
      status: VideoStatus.PROCESSING,
    });
    const video = await findVideo(draft.publicId);
    const object = await storageService.headObject(originalKey(video.id));
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.upload_id).toBeNull();
    expect(video.file_size).toBe(object.size);
    const job = await queue.getJob(video.id);
    expect(job?.id).toBe(video.id);
    expect(job?.data).toEqual({ videoId: video.id });
  });

  it('repetir-conclusao-e-idempotente', async () => {
    const draft = await createDraft(MIB);
    const part = await uploadPart(draft, 1, MIB);
    await complete(draft.publicId, [part]).expect(200);

    const res = await complete(draft.publicId, [part]).expect(200);

    expect(res.body).toEqual({
      publicId: draft.publicId,
      status: VideoStatus.PROCESSING,
    });
    const video = await findVideo(draft.publicId);
    expect(await totalJobs()).toBe(1);
    expect((await queue.getJob(video.id))?.id).toBe(video.id);
  });

  it('parte-faltando-mantem-sessao-e-permite-concluir-depois', async () => {
    const draft = await createDraft(PART_SIZE + KIB);
    expect(draft.partCount).toBe(2);
    const first = await uploadPart(draft, 1, PART_SIZE);

    const incomplete = await complete(draft.publicId, [first]).expect(409);

    expect((incomplete.body as ErrorBody).error).toBe('UPLOAD_INCOMPLETE');
    const pending = await findVideo(draft.publicId);
    expect(pending.status).toBe(VideoStatus.DRAFT);
    expect(pending.upload_id).toEqual(expect.any(String));

    const second = await uploadPart(draft, 2, KIB);
    const res = await complete(draft.publicId, [first, second]).expect(200);

    expect((res.body as { status: string }).status).toBe(
      VideoStatus.PROCESSING,
    );
  });

  it('conclusao-apos-abort-retorna-409', async () => {
    const draft = await createDraft(MIB);
    const part = await uploadPart(draft, 1, MIB);
    await request(app.getHttpServer())
      .delete(`/videos/${draft.publicId}/upload`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(204);

    const res = await complete(draft.publicId, [part]).expect(409);

    expect((res.body as ErrorBody).error).toBe('UPLOAD_NOT_IN_PROGRESS');
    expect(await totalJobs()).toBe(0);
  });

  // 2. Validação do corpo

  it('parts-vazio-retorna-validation-error', async () => {
    const draft = await createDraft(MIB);

    const res = await complete(draft.publicId, []).expect(400);

    expect((res.body as ErrorBody).error).toBe('VALIDATION_ERROR');
    const video = await findVideo(draft.publicId);
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.upload_id).toEqual(expect.any(String));
  });
});
