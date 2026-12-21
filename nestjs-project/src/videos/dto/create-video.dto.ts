import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateVideoDto {
  @ApiProperty({
    description: 'Video title, trimmed',
    minLength: 1,
    maxLength: 100,
    example: 'My video',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title: string;

  @ApiProperty({
    description: 'Name of the file on the client; stored for reference only',
    minLength: 1,
    maxLength: 255,
    example: 'clip.mp4',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  @ApiProperty({
    type: 'integer',
    description:
      'File size in bytes; the server rejects sizes above its configured maximum',
    minimum: 1,
    example: 10485760,
  })
  @IsInt()
  @Min(1)
  fileSize: number;

  @ApiProperty({
    description: 'MIME type of the file',
    pattern: '^video/[A-Za-z0-9.+-]+$',
    example: 'video/mp4',
  })
  @IsString()
  @Matches(/^video\/[A-Za-z0-9.+-]+$/)
  mimeType: string;
}
