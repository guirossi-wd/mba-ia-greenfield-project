import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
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
import { originalKey } from '../src/storage/object-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { sendPresignedRequest } from '../src/test/presigned-request';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string;
}

interface PartsBody {
  partSize: number;
  partCount: number;
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
}

interface UploadBody extends PartsBody {
  publicId: string;
}

const MIB = 1024 * 1024;
const PASSWORD = 'password123';
const UNKNOWN_PUBLIC_ID = 'zzzzzzzzzzz';

describe('videos-upload-session', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let draft: UploadBody;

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

  function getParts(publicId: string, token = ownerToken) {
    return request(app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${token}`);
  }

  function deleteUpload(publicId: string, token = ownerToken) {
    return request(app.getHttpServer())
      .delete(`/videos/${publicId}/upload`)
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
    draft = res.body as UploadBody;
  });

  // 1. Renovar e abortar a sessão de upload

  it('renovar-urls-com-sessao-ativa', async () => {
    // The signature carries a second-resolution timestamp; wait for a new second.
    await sleep(1100);

    const res = await getParts(draft.publicId).expect(200);
    const body = res.body as PartsBody;

    expect(body.partSize).toBe(draft.partSize);
    expect(body.partCount).toBe(1);
    expect(body.parts).toHaveLength(1);
    expect(body.parts[0].partNumber).toBe(1);
    expect(new Date(body.expiresAt).toISOString()).toBe(body.expiresAt);
    const renewedUrl = new URL(body.parts[0].url);
    const originalUrl = new URL(draft.parts[0].url);
    expect(renewedUrl.searchParams.get('X-Amz-Signature')).not.toBe(
      originalUrl.searchParams.get('X-Amz-Signature'),
    );
    expect(
      body.parts[0].url.startsWith(process.env.STORAGE_PUBLIC_ENDPOINT!),
    ).toBe(true);
  });

  it('abortar-mantem-draft-e-invalida-urls', async () => {
    const res = await deleteUpload(draft.publicId).expect(204);
    expect(res.text).toBe('');

    const video = await videoRepository.findOneByOrFail({
      public_id: draft.publicId,
    });
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.upload_id).toBeNull();

    const put = await sendPresignedRequest(draft.parts[0].url, {
      method: 'PUT',
      body: randomBytes(MIB),
    });
    expect(put.status).toBe(404);
    expect(put.body.toString()).toContain('NoSuchUpload');
  });

  it('sessao-abortada-retorna-409', async () => {
    await deleteUpload(draft.publicId).expect(204);

    const renew = await getParts(draft.publicId).expect(409);
    expect((renew.body as ErrorBody).error).toBe('UPLOAD_NOT_IN_PROGRESS');

    const secondAbort = await deleteUpload(draft.publicId).expect(409);
    expect((secondAbort.body as ErrorBody).error).toBe(
      'UPLOAD_NOT_IN_PROGRESS',
    );
  });

  // 2. Isolamento por dono e publicId inválido

  it('outro-usuario-recebe-404-igual-ao-desconhecido', async () => {
    const otherToken = await registerConfirmAndLogin('other@example.com');

    const renew = await getParts(draft.publicId, otherToken).expect(404);
    expect((renew.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const abort = await deleteUpload(draft.publicId, otherToken).expect(404);
    expect((abort.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const unknown = await getParts(UNKNOWN_PUBLIC_ID).expect(404);
    expect(unknown.body).toEqual(renew.body);

    const video = await videoRepository.findOneByOrFail({
      public_id: draft.publicId,
    });
    expect(video.upload_id).toEqual(expect.any(String));
  });

  it('public-id-malformado-retorna-404', async () => {
    const renew = await getParts('abc').expect(404);
    expect((renew.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const abort = await deleteUpload('abc').expect(404);
    expect((abort.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
  });
});
