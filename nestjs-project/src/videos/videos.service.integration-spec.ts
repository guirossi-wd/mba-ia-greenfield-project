import { randomBytes, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  UploadNotInProgressException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { originalKey } from '../storage/object-keys';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { sendPresignedRequest } from '../test/presigned-request';
import { User } from '../users/entities/user.entity';
import { VIDEO_PROCESSING_QUEUE } from '../video-processing/video-processing.constants';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const MIB = 1024 * 1024;

function buildDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
  return {
    title: 'Integration video',
    fileName: 'clip.mp4',
    fileSize: MIB,
    mimeType: 'video/mp4',
    ...overrides,
  };
}

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let videosService: VideosService;
  let storageService: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue;
  let user: User;
  let channel: Channel;
  const openUploads: { key: string; uploadId: string }[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videoConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    })
      // Own key prefix so the running worker never consumes these jobs.
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: `test-${randomUUID()}` })
      .compile();
    await module.init();

    videosService = module.get(VideosService);
    storageService = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = module.get(getRepositoryToken(Video));
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  }, 30_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    user = await dataSource.getRepository(User).save({
      email: 'videos_svc@example.com',
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_svc',
      nickname: 'videos_svc',
      user_id: user.id,
    });
  });

  afterEach(async () => {
    while (openUploads.length > 0) {
      const { key, uploadId } = openUploads.pop()!;
      await storageService.abortMultipartUpload(key, uploadId);
    }
  });

  it('should persist the draft in the caller channel with an open multipart upload', async () => {
    const result = await videosService.createDraft(user.id, buildDto());

    const video = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    openUploads.push({
      key: originalKey(video.id),
      uploadId: video.upload_id!,
    });

    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.channel_id).toBe(channel.id);
    expect(video.upload_id).toEqual(expect.any(String));
    expect(video.original_file_name).toBe('clip.mp4');
    expect(video.file_size).toBe(MIB);
    await expect(
      storageService.listParts(originalKey(video.id), video.upload_id!),
    ).resolves.toEqual([]);
  });

  it('should return public part URLs that accept the part upload', async () => {
    const result = await videosService.createDraft(user.id, buildDto());
    const video = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    openUploads.push({
      key: originalKey(video.id),
      uploadId: video.upload_id!,
    });

    expect(result.parts).toHaveLength(1);
    expect(
      result.parts[0].url.startsWith(process.env.STORAGE_PUBLIC_ENDPOINT!),
    ).toBe(true);

    const put = await sendPresignedRequest(result.parts[0].url, {
      method: 'PUT',
      body: randomBytes(MIB),
    });

    expect(put.status).toBe(200);
    expect(put.headers.etag).toBeDefined();
    const parts = await storageService.listParts(
      originalKey(video.id),
      video.upload_id!,
    );
    expect(parts).toEqual([
      expect.objectContaining({ partNumber: 1, size: MIB }),
    ]);
  });

  it('should abort the multipart upload when the insert fails', async () => {
    const createSpy = jest.spyOn(storageService, 'createMultipartUpload');
    jest
      .spyOn(videoRepository, 'insert')
      .mockRejectedValueOnce(new Error('insert failed'));

    await expect(
      videosService.createDraft(user.id, buildDto()),
    ).rejects.toThrow('insert failed');

    const [key] = createSpy.mock.calls[0];
    const uploadId = await (createSpy.mock.results[0].value as Promise<string>);
    await expect(storageService.listParts(key, uploadId)).rejects.toThrow();
    expect(await videoRepository.count()).toBe(0);
  });

  async function createOpenDraft(): Promise<Video> {
    const result = await videosService.createDraft(user.id, buildDto());
    const video = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    openUploads.push({
      key: originalKey(video.id),
      uploadId: video.upload_id!,
    });
    return video;
  }

  describe('findOwned', () => {
    it('should load the video of the caller channel', async () => {
      const video = await createOpenDraft();

      const found = await videosService.findOwned(user.id, video.public_id);

      expect(found.id).toBe(video.id);
    });

    it('should not load a video of another channel', async () => {
      const video = await createOpenDraft();
      const otherUser = await dataSource.getRepository(User).save({
        email: 'videos_svc_other@example.com',
        password: 'hashed',
      });
      await dataSource.getRepository(Channel).save({
        name: 'videos_svc_other',
        nickname: 'videos_svc_other',
        user_id: otherUser.id,
      });

      await expect(
        videosService.findOwned(otherUser.id, video.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('abortUpload', () => {
    it('should abort the multipart upload in the storage and keep the draft without upload id', async () => {
      const video = await createOpenDraft();
      const renewed = await videosService.renewUploadParts(
        user.id,
        video.public_id,
      );

      await videosService.abortUpload(user.id, video.public_id);

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored.status).toBe(VideoStatus.DRAFT);
      expect(stored.upload_id).toBeNull();
      await expect(
        storageService.listParts(originalKey(video.id), video.upload_id!),
      ).rejects.toThrow();
      const put = await sendPresignedRequest(renewed.parts[0].url, {
        method: 'PUT',
        body: randomBytes(MIB),
      });
      expect(put.status).toBe(404);
    });
  });

  describe('completeUpload', () => {
    it('should complete the object in the storage, move the video to processing with the real size and enqueue it', async () => {
      const result = await videosService.createDraft(user.id, buildDto());
      const video = await videoRepository.findOneByOrFail({
        public_id: result.publicId,
      });
      const put = await sendPresignedRequest(result.parts[0].url, {
        method: 'PUT',
        body: randomBytes(MIB),
      });

      await expect(
        videosService.completeUpload(user.id, video.public_id, {
          parts: [{ partNumber: 1, etag: put.headers.etag as string }],
        }),
      ).resolves.toEqual({
        publicId: video.public_id,
        status: VideoStatus.PROCESSING,
      });

      const object = await storageService.headObject(originalKey(video.id));
      expect(object.size).toBe(MIB);
      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored.status).toBe(VideoStatus.PROCESSING);
      expect(stored.file_size).toBe(object.size);
      expect(stored.upload_id).toBeNull();
      const job = await queue.getJob(video.id);
      expect(job?.data).toEqual({ videoId: video.id });
    });

    it('should finish on retry when the first call failed after the storage completed the object', async () => {
      const result = await videosService.createDraft(user.id, buildDto());
      const video = await videoRepository.findOneByOrFail({
        public_id: result.publicId,
      });
      const put = await sendPresignedRequest(result.parts[0].url, {
        method: 'PUT',
        body: randomBytes(MIB),
      });
      const dto = {
        parts: [{ partNumber: 1, etag: put.headers.etag as string }],
      };
      jest
        .spyOn(storageService, 'headObject')
        .mockRejectedValueOnce(new Error('storage down'));
      await expect(
        videosService.completeUpload(user.id, video.public_id, dto),
      ).rejects.toThrow('storage down');

      await expect(
        videosService.completeUpload(user.id, video.public_id, dto),
      ).resolves.toEqual({
        publicId: video.public_id,
        status: VideoStatus.PROCESSING,
      });

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored.status).toBe(VideoStatus.PROCESSING);
      expect(stored.upload_id).toBeNull();
      const job = await queue.getJob(video.id);
      expect(job?.data).toEqual({ videoId: video.id });
    });
  });

  it('should reject the completion when the session was aborted straight in the storage', async () => {
    const video = await createOpenDraft();
    await storageService.abortMultipartUpload(
      originalKey(video.id),
      video.upload_id!,
    );

    await expect(
      videosService.completeUpload(user.id, video.public_id, {
        parts: [{ partNumber: 1, etag: '"etag"' }],
      }),
    ).rejects.toBeInstanceOf(UploadNotInProgressException);
  });

  describe('getStreamUrl', () => {
    it('should return a public URL that the storage answers with 206 for a Range request', async () => {
      const video = await videoRepository.save({
        channel_id: channel.id,
        public_id: generatePublicId(),
        title: 'Ready video',
        original_file_name: 'clip.mp4',
        mime_type: 'video/mp4',
        file_size: 4096,
        status: VideoStatus.READY,
      });
      const content = randomBytes(4096);
      await storageService.putObject(
        originalKey(video.id),
        content,
        'application/octet-stream',
      );

      const { url } = await videosService.getStreamUrl(
        user.id,
        video.public_id,
      );
      const response = await sendPresignedRequest(url, {
        headers: { Range: 'bytes=0-1023' },
      });

      expect(url.startsWith(process.env.STORAGE_PUBLIC_ENDPOINT!)).toBe(true);
      expect(response.status).toBe(206);
      expect(response.headers['content-type']).toBe('video/mp4');
      expect(response.headers['content-range']).toBe('bytes 0-1023/4096');
      expect(response.body.equals(content.subarray(0, 1024))).toBe(true);
    });
  });

  describe('worker transitions', () => {
    const metadata = {
      durationSeconds: 12.5,
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 5_000_000,
    };

    async function insertVideo(status: VideoStatus): Promise<Video> {
      return videoRepository.save({
        channel_id: channel.id,
        public_id: generatePublicId(),
        title: 'Worker video',
        original_file_name: 'clip.mp4',
        mime_type: 'video/mp4',
        file_size: MIB,
        status,
      });
    }

    it('should load only a video in processing', async () => {
      const processing = await insertVideo(VideoStatus.PROCESSING);
      const draft = await insertVideo(VideoStatus.DRAFT);

      await expect(
        videosService.findForProcessing(processing.id),
      ).resolves.toMatchObject({ id: processing.id });
      await expect(
        videosService.findForProcessing(draft.id),
      ).resolves.toBeNull();
    });

    it('should move a processing video to ready with every metadata column', async () => {
      const video = await insertVideo(VideoStatus.PROCESSING);

      await expect(videosService.markReady(video.id, metadata)).resolves.toBe(
        true,
      );

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored).toMatchObject({
        status: VideoStatus.READY,
        duration_seconds: 12.5,
        width: 1920,
        height: 1080,
        video_codec: 'h264',
        audio_codec: 'aac',
        container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
        bitrate: 5_000_000,
      });
    });

    it('should move a processing video to failed with the reason', async () => {
      const video = await insertVideo(VideoStatus.PROCESSING);

      await expect(
        videosService.markFailed(video.id, 'No video stream found'),
      ).resolves.toBe(true);

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored.status).toBe(VideoStatus.FAILED);
      expect(stored.failure_reason).toBe('No video stream found');
    });

    it.each([VideoStatus.DRAFT, VideoStatus.READY])(
      'should leave a %s video untouched',
      async (status) => {
        const video = await insertVideo(status);

        await expect(videosService.markReady(video.id, metadata)).resolves.toBe(
          false,
        );
        await expect(videosService.markFailed(video.id, 'boom')).resolves.toBe(
          false,
        );

        const stored = await videoRepository.findOneByOrFail({ id: video.id });
        expect(stored.status).toBe(status);
        expect(stored.width).toBeNull();
        expect(stored.failure_reason).toBeNull();
        expect(stored.updated_at).toEqual(video.updated_at);
      },
    );
  });
});
