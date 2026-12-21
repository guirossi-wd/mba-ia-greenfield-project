import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VIDEO_PROCESSING_QUEUE } from './video-processing/video-processing.constants';
import { WorkerModule } from './worker/worker.module';

// Application context only: the worker consumes the queue and serves no HTTP.
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  new Logger('Worker').log(
    `Consuming queue "${VIDEO_PROCESSING_QUEUE}" without an HTTP server`,
  );
}
void bootstrap();
