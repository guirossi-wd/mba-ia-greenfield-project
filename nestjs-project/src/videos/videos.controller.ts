import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { MediaUrlResponseDto } from './dto/media-url-response.dto';
import { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { PublicIdPipe } from './public-id.pipe';
import { VideosService } from './videos.service';

const PUBLIC_ID_PARAM = {
  name: 'publicId',
  description: 'Public id of the video (11 characters, [0-9A-Za-z])',
  example: 'a1B2c3D4e5F',
} as const;

@SkipThrottle()
@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Create a video draft and start its upload',
    description:
      "Creates the video as a draft in the caller's channel, starts a multipart upload and returns one presigned PUT URL per part. The client uploads each part straight to the storage and keeps each part's ETag for the completion call.",
  })
  @ApiBody({ type: CreateVideoDto })
  @ApiResponse({
    status: 201,
    description: 'Draft created and upload started',
    type: VideoUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed (VALIDATION_ERROR) or file above the maximum size (FILE_TOO_LARGE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Get(':publicId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a video of the caller',
    description:
      'Returns the video with its processing status. metadata and thumbnailUrl are filled only when ready; failureReason only when failed.',
  })
  @ApiParam(PUBLIC_ID_PARAM)
  @ApiResponse({
    status: 200,
    description: 'The video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown, malformed or not owned publicId (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', PublicIdPipe) publicId: string,
  ): Promise<VideoResponseDto> {
    return this.videosService.getOwned(user.sub, publicId);
  }

  @Get(':publicId/stream')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a playback URL of a ready video',
    description:
      'Returns a presigned GET URL of the original file, valid for 1 hour. The player reads it straight from the storage, which answers Range requests with 206.',
  })
  @ApiParam(PUBLIC_ID_PARAM)
  @ApiResponse({
    status: 200,
    description: 'Playback URL',
    type: MediaUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown, malformed or not owned publicId (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', PublicIdPipe) publicId: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.getStreamUrl(user.sub, publicId);
  }

  @Get(':publicId/download')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a download URL of a ready video',
    description:
      'Returns a presigned GET URL of the original file, valid for 15 minutes, that makes the browser save the file with its original name (Content-Disposition: attachment).',
  })
  @ApiParam(PUBLIC_ID_PARAM)
  @ApiResponse({
    status: 200,
    description: 'Download URL',
    type: MediaUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown, malformed or not owned publicId (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', PublicIdPipe) publicId: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }

  @Get(':publicId/upload/parts')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Renew the part URLs of the active upload',
    description:
      'Signs a fresh presigned PUT URL for every part of the active multipart upload, to resume an upload after the URLs expired or failed. Does not change the video.',
  })
  @ApiParam(PUBLIC_ID_PARAM)
  @ApiResponse({
    status: 200,
    description: 'Fresh part URLs',
    type: UploadPartsResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown, malformed or not owned publicId (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'The video has no active upload session (UPLOAD_NOT_IN_PROGRESS)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async renewUploadParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', PublicIdPipe) publicId: string,
  ): Promise<UploadPartsResponseDto> {
    return this.videosService.renewUploadParts(user.sub, publicId);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the upload and start processing',
    description:
      'Completes the multipart upload, checks the stored size, moves the video to processing and enqueues its processing job. Idempotent: while processing it only enqueues again (no duplicate job); when ready or failed it has no effect and returns the current status.',
  })
  @ApiParam(PUBLIC_ID_PARAM)
  @ApiBody({ type: CompleteUploadDto })
  @ApiResponse({
    status: 200,
    description: 'Upload completed, or current status on a repeated call',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'parts missing, empty or malformed (VALIDATION_ERROR)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown, malformed or not owned publicId (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'No active upload session (UPLOAD_NOT_IN_PROGRESS), or parts missing, size mismatch or part list rejected by the storage (UPLOAD_INCOMPLETE); the session is kept on UPLOAD_INCOMPLETE',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', PublicIdPipe) publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(user.sub, publicId, dto);
  }

  @Delete(':publicId/upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Abort the active upload',
    description:
      'Aborts the multipart upload and discards the uploaded parts. The video stays a draft without an upload session.',
  })
  @ApiParam(PUBLIC_ID_PARAM)
  @ApiResponse({ status: 204, description: 'Upload aborted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown, malformed or not owned publicId (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'The video has no active upload session (UPLOAD_NOT_IN_PROGRESS)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', PublicIdPipe) publicId: string,
  ): Promise<void> {
    await this.videosService.abortUpload(user.sub, publicId);
  }
}
