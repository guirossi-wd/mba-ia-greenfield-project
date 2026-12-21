import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';
import { UploadPartsResponseDto } from './upload-parts-response.dto';

export class VideoUploadResponseDto extends UploadPartsResponseDto {
  @ApiProperty({ example: 'a1B2c3D4e5F', pattern: '^[0-9A-Za-z]{11}$' })
  publicId: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;
}
