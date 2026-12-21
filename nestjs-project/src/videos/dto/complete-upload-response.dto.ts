import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class CompleteUploadResponseDto {
  @ApiProperty({ example: 'a1B2c3D4e5F', pattern: '^[0-9A-Za-z]{11}$' })
  publicId: string;

  @ApiProperty({
    enum: [VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.FAILED],
    example: VideoStatus.PROCESSING,
  })
  status: VideoStatus;
}
