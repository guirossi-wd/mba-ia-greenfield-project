import { Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { FfmpegService } from '../media/ffmpeg.service';
import {
  MediaUnreadableError,
  NoVideoStreamError,
} from '../media/media.errors';
import { originalKey, thumbnailKey } from '../storage/object-keys';
import { StorageService } from '../storage/storage.service';
import { VideosService } from '../videos/videos.service';
import {
  INPUT_URL_EXPIRY_SECONDS,
  THUMBNAIL_CONTENT_TYPE,
} from './worker.constants';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly ffmpegService: FfmpegService,
  ) {}

  async process(videoId: string): Promise<void> {
    const video = await this.videosService.findForProcessing(videoId);
    if (!video) {
      // Missing, or already ready/failed: a redelivered job is acknowledged without side effects.
      this.logger.log(`Skipping video ${videoId}: not in processing`);
      return;
    }

    const input = await this.storageService.presignGet(originalKey(video.id), {
      audience: 'internal',
      expiresIn: INPUT_URL_EXPIRY_SECONDS,
    });

    try {
      const metadata = await this.ffmpegService.probe(input);
      const thumbnail = await this.ffmpegService.extractThumbnail(
        input,
        metadata.durationSeconds,
      );
      await this.storageService.putObject(
        thumbnailKey(video.id),
        thumbnail,
        THUMBNAIL_CONTENT_TYPE,
      );
      const updated = await this.videosService.markReady(video.id, metadata);
      if (!updated) {
        this.logger.warn(`Video ${video.id} left processing before ready`);
      }
    } catch (error) {
      // The content itself is not a video: another attempt cannot succeed.
      if (
        error instanceof NoVideoStreamError ||
        error instanceof MediaUnreadableError
      ) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }
}
