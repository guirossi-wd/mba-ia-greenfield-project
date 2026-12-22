import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type DeepPartial } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  FileTooLargeException,
  UploadIncompleteException,
  UploadNotInProgressException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import { isPgUniqueViolationOnColumn } from '../database/postgres-errors';
import { originalKey, thumbnailKey } from '../storage/object-keys';
import {
  StorageService,
  isInvalidPartListError,
  isNoSuchUploadError,
  isObjectNotFoundError,
  type PresignGetOptions,
  type StoredObject,
  type UploadedPart,
} from '../storage/storage.service';
import { VideoProcessingProducer } from '../video-processing/video-processing.producer';
import { attachmentDisposition } from './attachment-disposition';
import type { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import type {
  CompleteUploadDto,
  CompletedPartDto,
} from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import type { MediaUrlResponseDto } from './dto/media-url-response.dto';
import type { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import type { VideoResponseDto } from './dto/video-response.dto';
import type { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id';
import { PUBLIC_ID, THUMBNAIL_URL_EXPIRY_SECONDS } from './videos.constants';

// Metadata extracted by the worker; written together with the ready status.
export interface ProcessedVideoMetadata {
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  containerFormat: string;
  bitrate: number | null;
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly videoProcessingProducer: VideoProcessingProducer,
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

  async getOwned(userId: string, publicId: string): Promise<VideoResponseDto> {
    const video = await this.findOwned(userId, publicId);
    const ready = video.status === VideoStatus.READY;
    const thumbnailUrl = ready
      ? await this.storageService.presignGet(thumbnailKey(video.id), {
          audience: 'public',
          expiresIn: THUMBNAIL_URL_EXPIRY_SECONDS,
        })
      : null;
    return this.toResponse(video, thumbnailUrl);
  }

  async getStreamUrl(
    userId: string,
    publicId: string,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findReady(userId, publicId);
    return this.presignOriginal(video, this.config.streamUrlExpirySeconds, {
      responseContentType: video.mime_type,
    });
  }

  async getDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findReady(userId, publicId);
    return this.presignOriginal(video, this.config.downloadUrlExpirySeconds, {
      responseContentDisposition: attachmentDisposition(
        video.original_file_name,
      ),
    });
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

  async completeUpload(
    userId: string,
    publicId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwned(userId, publicId);

    if (video.status === VideoStatus.PROCESSING) {
      // Replay: repairs an enqueue lost after the status update; a no-op when the job exists.
      await this.videoProcessingProducer.enqueue(video.id);
      return { publicId, status: video.status };
    }
    if (video.status !== VideoStatus.DRAFT) {
      return { publicId, status: video.status };
    }

    const uploadId = this.activeUploadId(video);
    try {
      await this.completeObject(video, uploadId, dto.parts);
    } catch (error) {
      // An earlier or concurrent call may have completed the object without reaching the update below.
      if (!isNoSuchUploadError(error)) {
        throw error;
      }
    }

    const stored = await this.headOriginal(video.id);
    if (stored.size !== video.file_size) {
      throw new UploadIncompleteException();
    }

    const result = await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      {
        status: VideoStatus.PROCESSING,
        file_size: stored.size,
        upload_id: null,
      },
    );
    if (!result.affected) {
      // A concurrent call moved the video out of draft first; answer as a replay.
      return this.completeUpload(userId, publicId, dto);
    }

    await this.videoProcessingProducer.enqueue(video.id);
    return { publicId, status: VideoStatus.PROCESSING };
  }

  findForProcessing(id: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({
      id,
      status: VideoStatus.PROCESSING,
    });
  }

  // Each worker transition is conditioned on processing, so a redelivered job never rewrites a final state.
  async markReady(
    id: string,
    metadata: ProcessedVideoMetadata,
  ): Promise<boolean> {
    const result = await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        container_format: metadata.containerFormat,
        bitrate: metadata.bitrate,
      },
    );
    return Boolean(result.affected);
  }

  async markFailed(id: string, reason: string): Promise<boolean> {
    const result = await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING },
      { status: VideoStatus.FAILED, failure_reason: reason },
    );
    return Boolean(result.affected);
  }

  private async completeObject(
    video: Video,
    uploadId: string,
    parts: CompletedPartDto[],
  ): Promise<void> {
    const key = originalKey(video.id);
    const expectedParts = Math.ceil(
      video.file_size / this.config.uploadPartSize,
    );
    const uploaded = await this.storageService.listParts(key, uploadId);
    if (
      !this.coversAllParts(uploaded, expectedParts, video.file_size) ||
      !this.listsAllParts(parts, expectedParts)
    ) {
      throw new UploadIncompleteException();
    }

    try {
      await this.storageService.completeMultipartUpload(key, uploadId, parts);
    } catch (error) {
      if (isInvalidPartListError(error)) {
        throw new UploadIncompleteException();
      }
      throw error;
    }
  }

  private async headOriginal(videoId: string): Promise<StoredObject> {
    try {
      return await this.storageService.headObject(originalKey(videoId));
    } catch (error) {
      if (isObjectNotFoundError(error)) {
        // Neither a session nor an object: the upload was aborted in the storage.
        throw new UploadNotInProgressException();
      }
      throw error;
    }
  }

  private async findReady(userId: string, publicId: string): Promise<Video> {
    const video = await this.findOwned(userId, publicId);
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  private async presignOriginal(
    video: Video,
    expiresIn: number,
    response: Pick<
      PresignGetOptions,
      'responseContentType' | 'responseContentDisposition'
    >,
  ): Promise<MediaUrlResponseDto> {
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const url = await this.storageService.presignGet(originalKey(video.id), {
      audience: 'public',
      expiresIn,
      ...response,
    });
    return { url, expiresAt };
  }

  private toResponse(
    video: Video,
    thumbnailUrl: string | null,
  ): VideoResponseDto {
    const ready = video.status === VideoStatus.READY;
    return {
      publicId: video.public_id,
      title: video.title,
      description: video.description,
      status: video.status,
      fileName: video.original_file_name,
      mimeType: video.mime_type,
      fileSize: video.file_size,
      // The worker sets these columns together with the ready status, so they are non-null there.
      metadata: ready
        ? {
            durationSeconds: video.duration_seconds!,
            width: video.width!,
            height: video.height!,
            videoCodec: video.video_codec!,
            audioCodec: video.audio_codec,
            containerFormat: video.container_format!,
            bitrate: video.bitrate,
          }
        : null,
      failureReason:
        video.status === VideoStatus.FAILED ? video.failure_reason : null,
      thumbnailUrl,
      createdAt: video.created_at.toISOString(),
      updatedAt: video.updated_at.toISOString(),
    };
  }

  private coversAllParts(
    uploaded: UploadedPart[],
    expectedParts: number,
    fileSize: number,
  ): boolean {
    const totalSize = uploaded.reduce((sum, part) => sum + part.size, 0);
    return (
      totalSize === fileSize &&
      this.isPartSequence(
        uploaded.map((part) => part.partNumber),
        expectedParts,
      )
    );
  }

  private listsAllParts(
    parts: CompletedPartDto[],
    expectedParts: number,
  ): boolean {
    return this.isPartSequence(
      parts.map((part) => part.partNumber),
      expectedParts,
    );
  }

  // True when the numbers are exactly 1..expectedParts, in any order.
  private isPartSequence(numbers: number[], expectedParts: number): boolean {
    const distinct = new Set(numbers);
    return (
      numbers.length === expectedParts &&
      distinct.size === expectedParts &&
      numbers.every((n) => n >= 1 && n <= expectedParts)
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
