import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import { PublicIdPipe } from './public-id.pipe';

describe('PublicIdPipe', () => {
  const pipe = new PublicIdPipe();

  it('should return an 11-character base62 id unchanged', () => {
    expect(pipe.transform('a1B2c3D4e5F')).toBe('a1B2c3D4e5F');
  });

  it.each([
    ['too short', 'abc'],
    ['too long', 'a1B2c3D4e5Fx'],
    ['empty', ''],
    ['outside the alphabet', 'a1B2c3D4e5-'],
    ['with a path separator', 'a1B2c3/4e5F'],
  ])('should throw VideoNotFoundException for an id %s', (_case, value) => {
    expect(() => pipe.transform(value)).toThrow(VideoNotFoundException);
  });
});
