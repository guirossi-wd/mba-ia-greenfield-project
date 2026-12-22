import { ApiProperty } from '@nestjs/swagger';

export class MediaUrlResponseDto {
  @ApiProperty({
    description: 'Presigned GET URL of the original file',
    example:
      'http://localhost:9000/streamtube-videos/videos/.../original?X-Amz-Signature=...',
  })
  url: string;

  @ApiProperty({
    description: 'Expiry of url',
    format: 'date-time',
    example: '2026-12-21T15:00:00.000Z',
  })
  expiresAt: string;
}
