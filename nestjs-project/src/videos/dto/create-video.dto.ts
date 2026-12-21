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
  /** Video title, trimmed. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title: string;

  /** Name of the file on the client; stored for reference only. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  /** File size in bytes; the server rejects sizes above its configured maximum. */
  @IsInt()
  @Min(1)
  fileSize: number;

  /** MIME type of the file, e.g. video/mp4. */
  @IsString()
  @Matches(/^video\/[A-Za-z0-9.+-]+$/)
  mimeType: string;
}
