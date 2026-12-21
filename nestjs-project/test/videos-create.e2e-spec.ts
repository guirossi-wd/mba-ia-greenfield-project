import { randomBytes } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { Channel } from '../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { originalKey } from '../src/storage/object-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { sendPresignedRequest } from '../src/test/presigned-request';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface ErrorBody {
  statusCode: number;
  error: string;
}

interface UploadBody {
  publicId: string;
  status: string;
  partSize: number;
  partCount: number;
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
}

const MIB = 1024 * 1024;
const TEN_GIB = 10737418240;
const PASSWORD = 'password123';

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Meu vídeo',
    fileName: 'clip.mp4',
    fileSize: MIB,
    mimeType: 'video/mp4',
    ...overrides,
  };
}

describe('videos-create', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let callerChannel: Channel;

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

  function postVideo(body: Record<string, unknown>, token = accessToken) {
    const req = request(app.getHttpServer()).post('/videos');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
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
  }, 30_000);

  afterAll(async () => {
    await abortUploads();
    await app.close();
  });

  beforeEach(async () => {
    await abortUploads();
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    accessToken = await registerConfirmAndLogin('uploader@example.com');
    const user = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email: 'uploader@example.com' });
    callerChannel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.id });
  });

  // 1. Criar o rascunho e iniciar o upload multipart

  it('criar-rascunho-retorna-partes-e-grava-linha', async () => {
    const res = await postVideo(validBody()).expect(201);
    const body = res.body as UploadBody;

    expect(body.publicId).toMatch(/^[0-9A-Za-z]{11}$/);
    expect(body.status).toBe('draft');
    expect(body.partSize).toEqual(expect.any(Number));
    expect(body.partCount).toBe(1);
    expect(body.parts).toHaveLength(1);
    expect(body.parts[0].partNumber).toBe(1);
    expect(typeof body.parts[0].url).toBe('string');
    expect(new Date(body.expiresAt).toISOString()).toBe(body.expiresAt);
    expect(body).not.toHaveProperty('uploadId');
    expect(body).not.toHaveProperty('upload_id');
    expect(body).not.toHaveProperty('id');
    expect(body).not.toHaveProperty('channel_id');

    const video = await videoRepository.findOneByOrFail({
      public_id: body.publicId,
    });
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.channel_id).toBe(callerChannel.id);
    expect(video.upload_id).toEqual(expect.any(String));

    expect(
      body.parts[0].url.startsWith(process.env.STORAGE_PUBLIC_ENDPOINT!),
    ).toBe(true);
    const put = await sendPresignedRequest(body.parts[0].url, {
      method: 'PUT',
      body: randomBytes(MIB),
    });
    expect(put.status).toBe(200);
    expect(put.headers.etag).toBeDefined();
  });

  it('tamanho-maximo-gera-103-partes', async () => {
    const res = await postVideo(validBody({ fileSize: TEN_GIB })).expect(201);
    const body = res.body as UploadBody;

    expect(body.partCount).toBe(103);
    expect(body.parts.map((part) => part.partNumber)).toEqual(
      Array.from({ length: 103 }, (_, index) => index + 1),
    );
  });

  it('arquivo-acima-do-limite-nao-cria-linha', async () => {
    const res = await postVideo(validBody({ fileSize: TEN_GIB + 1 })).expect(
      400,
    );

    expect((res.body as ErrorBody).error).toBe('FILE_TOO_LARGE');
    expect(await videoRepository.count()).toBe(0);
  });

  // 2. Validação e autenticação

  it('corpo-invalido-retorna-validation-error', async () => {
    const withoutTitle: Record<string, unknown> = validBody();
    delete withoutTitle.title;
    const invalidBodies = [
      validBody({ mimeType: 'image/png' }),
      withoutTitle,
      validBody({ description: 'texto' }),
    ];

    for (const body of invalidBodies) {
      const res = await postVideo(body).expect(400);
      expect((res.body as ErrorBody).error).toBe('VALIDATION_ERROR');
    }
    expect(await videoRepository.count()).toBe(0);
  });

  it('sem-token-retorna-401', async () => {
    await postVideo(validBody(), '').expect(401);
  });
});
