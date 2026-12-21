import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { sanitizeMediaError } from '../media/sanitize-media-error';
import {
  VIDEO_PROCESSING_QUEUE,
  type VideoProcessJobData,
} from '../video-processing/video-processing.constants';
import { VideosService } from '../videos/videos.service';
import { VideoProcessingService } from './video-processing.service';
import { DEFAULT_FAILURE_REASON } from './worker.constants';

// BullMQ increments attemptsMade before emitting 'failed', so equality means no retry is left.
export function isFinalFailure(job: Job, error: Error): boolean {
  return (
    error instanceof UnrecoverableError ||
    error.name === UnrecoverableError.name ||
    job.attemptsMade >= (job.opts.attempts ?? 1)
  );
}

export function failureReason(error: Error): string {
  return sanitizeMediaError(error.message) || DEFAULT_FAILURE_REASON;
}

@Processor(VIDEO_PROCESSING_QUEUE, { concurrency: 1 })
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly videoProcessingService: VideoProcessingService,
    private readonly videosService: VideosService,
  ) {
    super();
  }

  async process(job: Job<VideoProcessJobData>): Promise<void> {
    await this.videoProcessingService.process(job.data.videoId);
  }

  // Listener promises are not awaited by the worker, so every error is handled here.
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<VideoProcessJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) {
      return;
    }
    const reason = failureReason(error);
    const { videoId } = job.data;
    if (!isFinalFailure(job, error)) {
      this.logger.warn(
        `Video ${videoId} attempt ${job.attemptsMade} failed, will retry: ${reason}`,
      );
      return;
    }
    try {
      await this.videosService.markFailed(videoId, reason);
      this.logger.error(`Video ${videoId} failed: ${reason}`);
    } catch (markError) {
      this.logger.error(
        `Could not mark video ${videoId} as failed: ${(markError as Error).message}`,
      );
    }
  }
}
