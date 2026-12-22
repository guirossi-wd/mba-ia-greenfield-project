import { Injectable, PipeTransform } from '@nestjs/common';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import { PUBLIC_ID } from './videos.constants';

// A malformed id answers like an unknown one, so the id format reveals nothing.
@Injectable()
export class PublicIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!PUBLIC_ID.PATTERN.test(value)) {
      throw new VideoNotFoundException();
    }
    return value;
  }
}
