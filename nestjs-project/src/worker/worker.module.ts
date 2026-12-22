import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  configModuleOptions,
  typeOrmModuleOptions,
} from '../config/root-module-options';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { UsersModule } from '../users/users.module';
import { VideoProcessingQueueModule } from '../video-processing/video-processing-queue.module';
import { VideosModule } from '../videos/videos.module';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

// Root module of the worker process: the only one that registers the queue consumer.
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions()),
    TypeOrmModule.forRootAsync(typeOrmModuleOptions()),
    // autoLoadEntities only sees forFeature entities, and Channel has a relation to User.
    UsersModule,
    VideosModule,
    StorageModule,
    MediaModule,
    VideoProcessingQueueModule,
  ],
  providers: [VideoProcessingService, VideoProcessor],
})
export class WorkerModule {}
