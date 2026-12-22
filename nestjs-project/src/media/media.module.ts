import { Module } from '@nestjs/common';
import { FfmpegService } from './ffmpeg.service';
import { DEFAULT_FFMPEG_TIMEOUTS, FFMPEG_TIMEOUTS } from './media.constants';

@Module({
  providers: [
    FfmpegService,
    { provide: FFMPEG_TIMEOUTS, useValue: DEFAULT_FFMPEG_TIMEOUTS },
  ],
  exports: [FfmpegService],
})
export class MediaModule {}
