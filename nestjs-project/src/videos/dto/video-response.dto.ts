import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class VideoMetadataDto {
  @ApiProperty({ example: 12.345 })
  durationSeconds: number;

  @ApiProperty({ description: 'Width in pixels', example: 1920 })
  width: number;

  @ApiProperty({ description: 'Height in pixels', example: 1080 })
  height: number;

  @ApiProperty({ example: 'h264' })
  videoCodec: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'null when the file has no audio stream',
    example: 'aac',
  })
  audioCodec: string | null;

  @ApiProperty({ example: 'mov,mp4,m4a,3gp,3g2,mj2' })
  containerFormat: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Overall bit rate in bits per second',
    example: 5000000,
  })
  bitrate: number | null;
}

export class VideoResponseDto {
  @ApiProperty({ example: 'a1B2c3D4e5F', pattern: '^[0-9A-Za-z]{11}$' })
  publicId: string;

  @ApiProperty({ example: 'My video' })
  title: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  description: string | null;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({ description: 'Original file name', example: 'clip.mp4' })
  fileName: string;

  @ApiProperty({ example: 'video/mp4' })
  mimeType: string;

  @ApiProperty({ description: 'File size in bytes', example: 10485760 })
  fileSize: number;

  @ApiProperty({
    type: VideoMetadataDto,
    nullable: true,
    description: 'null until the video is ready',
  })
  metadata: VideoMetadataDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Processing failure reason; set only when failed',
    example: null,
  })
  failureReason: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Presigned GET URL of the thumbnail (JPEG), valid for 1 hour; null unless ready',
    example:
      'http://localhost:9000/streamtube-videos/videos/.../thumbnail.jpg?X-Amz-Signature=...',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-12-21T15:00:00.000Z' })
  createdAt: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-21T15:00:00.000Z' })
  updatedAt: string;
}
