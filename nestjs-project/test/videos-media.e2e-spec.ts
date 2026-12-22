import { randomBytes, randomUUID } from 'node:crypto';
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
import { generatePublicId } from '../src/videos/public-id';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string;
}

interface MediaUrlBody {
  url: string;
  expiresAt: string;
}

const PASSWORD = 'password123';
const OWNER_EMAIL = 'owner@example.com';
const ORIGINAL_SIZE = 4096;
const ORIGINAL_FILE_NAME = 'aula de revisão.mp4';
const NOT_READY_STATUSES = [
  VideoStatus.DRAFT,
  VideoStatus.PROCESSING,
  VideoStatus.FAILED,
] as const;
// Clock skew allowed between the test and the API when checking expiresAt.
const EXPIRY_TOLERANCE_MS = 60_000;

describe('videos-media', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let readyVideo: Video;
  let original: Buffer;
  const notReadyPublicIds = new Map<VideoStatus, string>();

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

  function getMedia(
    publicId: string,
    kind: 'stream' | 'download',
    token = ownerToken,
  ) {
    return request(app.getHttpServer())
      .get(`/videos/${publicId}/${kind}`)
      .set('Authorization', `Bearer ${token}`);
  }

  async function insertVideo(
    channelId: string,
    status: VideoStatus,
  ): Promise<Video> {
    return videoRepository.save(
      videoRepository.create({
        id: randomUUID(),
        channel_id: channelId,
        public_id: generatePublicId(),
        title: 'Vídeo gravado',
        original_file_name: ORIGINAL_FILE_NAME,
        mime_type: 'video/mp4',
        file_size: ORIGINAL_SIZE,
        upload_id: null,
        status,
      }),
    );
  }

  function expectExpiry(
    expiresAt: string,
    requestedAt: number,
    seconds: number,
  ) {
    const delta =
      new Date(expiresAt).getTime() - (requestedAt + seconds * 1000);
    expect(Math.abs(delta)).toBeLessThan(EXPIRY_TOLERANCE_MS);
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
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin(OWNER_EMAIL);

    const owner = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email: OWNER_EMAIL });
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: owner.id });

    readyVideo = await insertVideo(channel.id, VideoStatus.READY);
    original = randomBytes(ORIGINAL_SIZE);
    await storageService.putObject(
      originalKey(readyVideo.id),
      original,
      'application/octet-stream',
    );
    notReadyPublicIds.clear();
    for (const status of NOT_READY_STATUSES) {
      const video = await insertVideo(channel.id, status);
      notReadyPublicIds.set(status, video.public_id);
    }
  });

  // 1. Servir o vídeo pronto

  it('stream-de-video-ready-responde-206-com-range', async () => {
    const requestedAt = Date.now();
    const res = await getMedia(readyVideo.public_id, 'stream').expect(200);
    const body = res.body as MediaUrlBody;

    expect(body.url.startsWith(process.env.STORAGE_PUBLIC_ENDPOINT!)).toBe(
      true,
    );
    expectExpiry(body.expiresAt, requestedAt, 3600);

    const media = await sendPresignedRequest(body.url, {
      headers: { Range: 'bytes=0-1023' },
    });

    expect(media.status).toBe(206);
    expect(media.body.length).toBe(1024);
    expect(media.body.equals(original.subarray(0, 1024))).toBe(true);
    expect(media.headers['content-type']).toBe('video/mp4');
  });

  it('download-de-video-ready-traz-nome-original', async () => {
    const requestedAt = Date.now();
    const res = await getMedia(readyVideo.public_id, 'download').expect(200);
    const body = res.body as MediaUrlBody;

    expect(body.url.startsWith(process.env.STORAGE_PUBLIC_ENDPOINT!)).toBe(
      true,
    );
    expectExpiry(body.expiresAt, requestedAt, 900);

    const media = await sendPresignedRequest(body.url);

    expect(media.status).toBe(200);
    const disposition = media.headers['content-disposition']!;
    expect(disposition.startsWith('attachment')).toBe(true);
    expect(disposition).toContain('filename="aula de revisao.mp4"');
    expect(disposition).toContain(
      `filename*=UTF-8''${encodeURIComponent(ORIGINAL_FILE_NAME)}`,
    );
  });

  // 2. Status não pronto e isolamento por dono

  it('video-nao-ready-retorna-409', async () => {
    for (const status of NOT_READY_STATUSES) {
      const publicId = notReadyPublicIds.get(status)!;
      for (const kind of ['stream', 'download'] as const) {
        const res = await getMedia(publicId, kind);

        expect({ status, kind, code: res.status }).toEqual({
          status,
          kind,
          code: 409,
        });
        expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_READY');
      }
    }
  });

  it('outro-usuario-recebe-404', async () => {
    const otherToken = await registerConfirmAndLogin('other@example.com');

    for (const kind of ['stream', 'download'] as const) {
      const res = await getMedia(readyVideo.public_id, kind, otherToken).expect(
        404,
      );

      expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
    }
  });
});
