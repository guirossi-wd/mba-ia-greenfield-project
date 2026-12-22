import { randomUUID } from 'node:crypto';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import queueConfig from '../config/queue.config';
import { VideosService } from '../videos/videos.service';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile and resolve the processor and its services without an HTTP adapter', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      // Own key prefix: compiling must never touch the queue the running worker consumes.
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: `test-${randomUUID()}` })
      .compile();

    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    expect(module.get(VideoProcessingService)).toBeInstanceOf(
      VideoProcessingService,
    );
    expect(module.get(VideosService)).toBeInstanceOf(VideosService);
    expect(module.get(HttpAdapterHost).httpAdapter).toBeUndefined();
    await module.close();
  });
});
