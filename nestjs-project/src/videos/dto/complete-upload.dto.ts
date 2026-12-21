import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class CompletedPartDto {
  @ApiProperty({
    type: 'integer',
    description: 'Part number, starting at 1',
    minimum: 1,
    example: 1,
  })
  @IsInt()
  @Min(1)
  partNumber: number;

  @ApiProperty({
    description: 'ETag returned by the storage for the part upload',
    example: '"9b2cf535f27731c974343645a3985328"',
  })
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  @ApiProperty({
    type: () => [CompletedPartDto],
    description: 'One item per uploaded part',
    minItems: 1,
    maxItems: 10000,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
