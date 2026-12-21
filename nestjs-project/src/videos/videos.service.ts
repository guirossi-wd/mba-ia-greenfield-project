import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type DeepPartial } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  FileTooLargeException,
  UploadNotInProgressException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import { isPgUniqueViolationOnColumn } from '../database/postgres-errors';
import { originalKey } from '../storage/object-keys';
import {
  StorageService,
  isNoSuchUploadError,
} from '../storage/storage.service';
import { CreateVideoDto } from './dto/create-video.dto';
import type { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import type { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id';
import { PUBLIC_ID } from './videos.constants';

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    if (dto.fileSize > this.config.maxFileSize) {
      throw new FileTooLargeException();
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Registration creates the channel with the user, so this is a broken invariant.
      throw new Error(`Channel not found for user ${userId}`);
    }

    const id = randomUUID();
    const key = originalKey(id);
    const uploadId = await this.storageService.createMultipartUpload(
      key,
      dto.mimeType,
    );

    let publicId: string;
    try {
      publicId = await this.insertDraft({
        id,
        channel_id: channel.id,
        title: dto.title,
        original_file_name: dto.fileName,
        mime_type: dto.mimeType,
        file_size: dto.fileSize,
        upload_id: uploadId,
        status: VideoStatus.DRAFT,
      });
    } catch (error) {
      await this.abortOrphanUpload(key, uploadId);
      throw error;
    }

    return {
      publicId,
      status: VideoStatus.DRAFT,
      ...(await this.presignUploadParts(key, uploadId, dto.fileSize)),
    };
  }

  async findOwned(userId: string, publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async renewUploadParts(
    userId: string,
    publicId: string,
  ): Promise<UploadPartsResponseDto> {
    const video = await this.findOwned(userId, publicId);
    const uploadId = this.activeUploadId(video);
    return this.presignUploadParts(
      originalKey(video.id),
      uploadId,
      video.file_size,
    );
  }

  async abortUpload(userId: string, publicId: string): Promise<void> {
    const video = await this.findOwned(userId, publicId);
    const uploadId = this.activeUploadId(video);
    try {
      await this.storageService.abortMultipartUpload(
        originalKey(video.id),
        uploadId,
      );
    } catch (error) {
      if (!isNoSuchUploadError(error)) {
        throw error;
      }
    }
    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      { upload_id: null },
    );
  }

  private activeUploadId(video: Video): string {
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new UploadNotInProgressException();
    }
    return video.upload_id;
  }

  private async presignUploadParts(
    key: string,
    uploadId: string,
    fileSize: number,
  ): Promise<UploadPartsResponseDto> {
    const partSize = this.config.uploadPartSize;
    const partCount = Math.ceil(fileSize / partSize);
    const expiresIn = this.config.uploadUrlExpirySeconds;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const parts = await Promise.all(
      Array.from({ length: partCount }, async (_, index) => ({
        partNumber: index + 1,
        url: await this.storageService.presignUploadPart(
          key,
          uploadId,
          index + 1,
          expiresIn,
        ),
      })),
    );
    return { partSize, partCount, parts, expiresAt };
  }

  private async insertDraft(
    draft: Omit<DeepPartial<Video>, 'public_id'>,
  ): Promise<string> {
    for (let attempt = 1; attempt <= PUBLIC_ID.MAX_ATTEMPTS; attempt++) {
      const publicId = generatePublicId();
      try {
        await this.videoRepository.insert({ ...draft, public_id: publicId });
        return publicId;
      } catch (error) {
        if (!isPgUniqueViolationOnColumn(error, PUBLIC_ID.COLUMN)) {
          throw error;
        }
      }
    }
    throw new Error(
      `Could not generate a unique public id after ${PUBLIC_ID.MAX_ATTEMPTS} attempts`,
    );
  }

  private async abortOrphanUpload(
    key: string,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (abortError) {
      // The insert error is the one the caller must see; this one is only logged.
      this.logger.error(
        `Failed to abort multipart upload for ${key}: ${(abortError as Error).message}`,
      );
    }
  }
}
