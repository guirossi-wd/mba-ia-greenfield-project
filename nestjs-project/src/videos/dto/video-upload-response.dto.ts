import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class UploadPartUrlDto {
  @ApiProperty({ example: 1, minimum: 1 })
  partNumber: number;

  @ApiProperty({
    description: 'Presigned PUT URL for this part',
    example:
      'http://localhost:9000/streamtube-videos/videos/.../original?partNumber=1&uploadId=...',
  })
  url: string;
}

export class VideoUploadResponseDto {
  @ApiProperty({ example: 'a1B2c3D4e5F', pattern: '^[0-9A-Za-z]{11}$' })
  publicId: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ description: 'Part size in bytes', example: 104857600 })
  partSize: number;

  @ApiProperty({ example: 1 })
  partCount: number;

  @ApiProperty({ type: [UploadPartUrlDto] })
  parts: UploadPartUrlDto[];

  @ApiProperty({
    description: 'Expiry of every URL in parts',
    format: 'date-time',
    example: '2026-12-21T15:00:00.000Z',
  })
  expiresAt: string;
}
