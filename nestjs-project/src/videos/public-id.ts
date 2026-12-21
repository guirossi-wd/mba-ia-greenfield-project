import { randomInt } from 'node:crypto';
import { PUBLIC_ID } from './videos.constants';

export function generatePublicId(): string {
  let id = '';
  for (let i = 0; i < PUBLIC_ID.LENGTH; i++) {
    id += PUBLIC_ID.ALPHABET[randomInt(PUBLIC_ID.ALPHABET.length)];
  }
  return id;
}
