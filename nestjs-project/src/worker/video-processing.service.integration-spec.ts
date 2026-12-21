import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { UnrecoverableError, type Job } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { MediaModule } from '../media/media.module';
import { originalKey, thumbnailKey } from '../storage/object-keys';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import type { VideoProcessJobData } from '../video-processing/video-processing.constants';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id';
import { VideosModule } from '../videos/videos.module';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

// Small real media generated once with ffmpeg's lavfi test sources.
function generateMedia(dir: string): { video: Buffer; audioOnly: Buffer } {
  const videoPath = join(dir, 'clip.mp4');
  const audioPath = join(dir, 'audio.m4a');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=320x240:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=duration=2',
    '-shortest',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    videoPath,
  ]);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=duration=1',
    '-c:a',
    'aac',
    audioPath,
  ]);
  return { video: readFileSync(videoPath), audioOnly: readFileSync(audioPath) };
}

describe('VideoProcessingService (integration)', () => {
  let module: TestingModule;
  let service: VideoProcessingService;
  let processor: VideoProcessor;
  let storageService: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;
  let media: { video: Buffer; audioOnly: Buffer };
  let mediaDir: string;

  beforeAll(async () => {
    mediaDir = mkdtempSync(join(tmpdir(), 'worker-media-'));
    media = generateMedia(mediaDir);

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videoConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
        StorageModule,
        MediaModule,
      ],
      providers: [VideoProcessingService, VideoProcessor],
    })
      // Own key prefix so the processor registered here never consumes real jobs.
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: `test-${randomUUID()}` })
      .compile();
    await module.init();

    service = module.get(VideoProcessingService);
    processor = module.get(VideoProcessor);
    storageService = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = module.get(getRepositoryToken(Video));
  }, 60_000);

  afterAll(async () => {
    await module.close();
    rmSync(mediaDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: 'worker_svc@example.com',
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'worker_svc',
      nickname: 'worker_svc',
      user_id: user.id,
    });
  });

  async function uploadedVideo(content: Buffer): Promise<Video> {
    const video = await videoRepository.save({
      channel_id: channel.id,
      public_id: generatePublicId(),
      title: 'Worker video',
      original_file_name: 'clip.mp4',
      mime_type: 'video/mp4',
      file_size: content.length,
      status: VideoStatus.PROCESSING,
    });
    await storageService.putObject(originalKey(video.id), content, 'video/mp4');
    return video;
  }

  // Runs the job the way the worker does: process, then the failed event on error.
  async function runFirstAttempt(videoId: string): Promise<void> {
    const job = {
      data: { videoId },
      attemptsMade: 1,
      opts: { attempts: 3 },
    } as Job<VideoProcessJobData>;
    try {
      await processor.process(job);
    } catch (error) {
      await processor.onFailed(job, error as Error);
    }
  }

  it('should move a valid video to ready with its metadata and store the thumbnail', async () => {
    const video = await uploadedVideo(media.video);

    await service.process(video.id);

    const stored = await videoRepository.findOneByOrFail({ id: video.id });
    expect(stored.status).toBe(VideoStatus.READY);
    expect(stored.duration_seconds).toBeCloseTo(2, 0);
    expect(stored.width).toBe(320);
    expect(stored.height).toBe(240);
    expect(stored.video_codec).toBe('h264');
    expect(stored.audio_codec).toBe('aac');
    expect(stored.container_format).toContain('mp4');
    expect(stored.bitrate).toBeGreaterThan(0);
    expect(stored.failure_reason).toBeNull();
    const thumbnail = await storageService.headObject(thumbnailKey(video.id));
    expect(thumbnail.size).toBeGreaterThan(0);
    expect(thumbnail.contentType).toBe('image/jpeg');
  });

  it('should leave a ready video and its thumbnail untouched when the job is redelivered', async () => {
    const video = await uploadedVideo(media.video);
    await service.process(video.id);
    const ready = await videoRepository.findOneByOrFail({ id: video.id });
    const putObject = jest.spyOn(storageService, 'putObject');

    await service.process(video.id);

    expect(putObject).not.toHaveBeenCalled();
    putObject.mockRestore();
    const stored = await videoRepository.findOneByOrFail({ id: video.id });
    expect(stored.updated_at).toEqual(ready.updated_at);
    expect(stored.status).toBe(VideoStatus.READY);
  });

  it('should fail a file without video stream at the first attempt', async () => {
    const video = await uploadedVideo(media.audioOnly);

    await expect(service.process(video.id)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    await runFirstAttempt(video.id);

    const stored = await videoRepository.findOneByOrFail({ id: video.id });
    expect(stored.status).toBe(VideoStatus.FAILED);
    expect(stored.failure_reason).toBe(
      'No video stream found in the uploaded file',
    );
  });

  it('should fail a text file as an unreadable video without leaking the input URL', async () => {
    const video = await uploadedVideo(Buffer.from('not a video\n'.repeat(100)));

    await runFirstAttempt(video.id);

    const stored = await videoRepository.findOneByOrFail({ id: video.id });
    expect(stored.status).toBe(VideoStatus.FAILED);
    expect(stored.failure_reason).toMatch(
      /^Uploaded file is not a readable video/,
    );
    expect(stored.failure_reason).not.toMatch(/https?:\/\//);
    expect(stored.failure_reason).not.toContain('X-Amz-Signature');
  });
});
