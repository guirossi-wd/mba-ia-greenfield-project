import { Test } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import { MAX_MEDIA_ERROR_LENGTH } from '../media/sanitize-media-error';
import type { VideoProcessJobData } from '../video-processing/video-processing.constants';
import { VideosService } from '../videos/videos.service';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';
import { DEFAULT_FAILURE_REASON } from './worker.constants';

const VIDEO_ID = 'video-id';

function buildJob(
  attemptsMade: number,
  attempts = 3,
): Job<VideoProcessJobData> {
  return {
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts: { attempts },
  } as Job<VideoProcessJobData>;
}

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  const videoProcessingService = { process: jest.fn() };
  const videosService = {
    markFailed: jest.fn<Promise<boolean>, [string, string]>(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    videoProcessingService.process.mockResolvedValue(undefined);
    videosService.markFailed.mockResolvedValue(true);

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideoProcessingService, useValue: videoProcessingService },
        { provide: VideosService, useValue: videosService },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  it('should delegate the job to the processing service with the video id', async () => {
    await processor.process(buildJob(0));

    expect(videoProcessingService.process).toHaveBeenCalledWith(VIDEO_ID);
  });

  it('should mark the video failed on an unrecoverable error at the first attempt', async () => {
    await processor.onFailed(
      buildJob(1),
      new UnrecoverableError('No video stream found in the uploaded file'),
    );

    expect(videosService.markFailed).toHaveBeenCalledWith(
      VIDEO_ID,
      'No video stream found in the uploaded file',
    );
  });

  it('should mark the video failed when the last attempt fails', async () => {
    await processor.onFailed(
      buildJob(3),
      new Error('ffmpeg exited with code 1'),
    );

    expect(videosService.markFailed).toHaveBeenCalledWith(
      VIDEO_ID,
      'ffmpeg exited with code 1',
    );
  });

  it('should leave the video in processing when attempts remain', async () => {
    await processor.onFailed(buildJob(2), new Error('connect ECONNREFUSED'));

    expect(videosService.markFailed).not.toHaveBeenCalled();
  });

  it('should treat a job without attempts option as final after one failure', async () => {
    const job = { ...buildJob(1), opts: {} } as Job<VideoProcessJobData>;

    await processor.onFailed(job, new Error('boom'));

    expect(videosService.markFailed).toHaveBeenCalledWith(VIDEO_ID, 'boom');
  });

  it('should store the reason without URLs and truncated', async () => {
    const message = `ffprobe exited with code 1: http://storage:9000/streamtube/videos/x/original?X-Amz-Signature=secret ${'e'.repeat(2000)}`;

    await processor.onFailed(buildJob(3), new Error(message));

    const [, reason] = videosService.markFailed.mock.calls[0];
    expect(reason).not.toContain('http');
    expect(reason).not.toContain('X-Amz-Signature');
    expect(reason).toContain('[url]');
    expect(reason).toHaveLength(MAX_MEDIA_ERROR_LENGTH);
  });

  it('should store a default reason when the error message is empty', async () => {
    await processor.onFailed(buildJob(3), new Error(''));

    expect(videosService.markFailed).toHaveBeenCalledWith(
      VIDEO_ID,
      DEFAULT_FAILURE_REASON,
    );
  });

  it('should swallow a database error while marking the video failed', async () => {
    videosService.markFailed.mockRejectedValue(new Error('db down'));

    await expect(
      processor.onFailed(buildJob(3), new Error('boom')),
    ).resolves.toBeUndefined();
  });

  it('should ignore a failed event without a job', async () => {
    await processor.onFailed(undefined, new Error('boom'));

    expect(videosService.markFailed).not.toHaveBeenCalled();
  });
});
