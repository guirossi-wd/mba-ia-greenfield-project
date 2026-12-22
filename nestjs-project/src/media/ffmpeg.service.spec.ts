import { parseFfprobeOutput, thumbnailPositionSeconds } from './ffmpeg.service';
import { MediaUnreadableError, NoVideoStreamError } from './media.errors';
import {
  MAX_MEDIA_ERROR_LENGTH,
  sanitizeMediaError,
} from './sanitize-media-error';

describe('thumbnailPositionSeconds', () => {
  it('should use frame 0 for videos shorter than 1 second', () => {
    expect(thumbnailPositionSeconds(0.8)).toBe(0);
  });

  it('should use 10% of the duration for medium videos', () => {
    expect(thumbnailPositionSeconds(30)).toBeCloseTo(3);
  });

  it('should cap the position at 10 seconds above 100 seconds', () => {
    expect(thumbnailPositionSeconds(3600)).toBe(10);
  });
});

describe('parseFfprobeOutput', () => {
  const videoStream = {
    codec_type: 'video',
    codec_name: 'h264',
    width: 640,
    height: 360,
  };
  const format = {
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    duration: '3.000000',
    bit_rate: '120000',
    size: '45000',
  };

  it('should map the video stream, the audio stream and the format', () => {
    const result = parseFfprobeOutput({
      streams: [videoStream, { codec_type: 'audio', codec_name: 'aac' }],
      format,
    });

    expect(result).toEqual({
      durationSeconds: 3,
      width: 640,
      height: 360,
      videoCodec: 'h264',
      audioCodec: 'aac',
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 120000,
      size: 45000,
    });
  });

  it('should return a null audio codec when there is no audio stream', () => {
    const result = parseFfprobeOutput({ streams: [videoStream], format });

    expect(result.audioCodec).toBeNull();
  });

  it('should return null bitrate and size when the format omits them', () => {
    const result = parseFfprobeOutput({
      streams: [videoStream],
      format: { format_name: 'matroska,webm', duration: '2.5' },
    });

    expect(result.bitrate).toBeNull();
    expect(result.size).toBeNull();
  });

  it('should fall back to the stream duration when the format has none', () => {
    const result = parseFfprobeOutput({
      streams: [{ ...videoStream, duration: '4.2' }],
      format: { format_name: 'matroska,webm' },
    });

    expect(result.durationSeconds).toBeCloseTo(4.2);
  });

  it('should throw NoVideoStreamError when only audio is present', () => {
    expect(() =>
      parseFfprobeOutput({
        streams: [{ codec_type: 'audio', codec_name: 'aac' }],
        format,
      }),
    ).toThrow(NoVideoStreamError);
  });

  it('should throw MediaUnreadableError when the duration is missing', () => {
    expect(() =>
      parseFfprobeOutput({
        streams: [videoStream],
        format: { format_name: 'mpegts' },
      }),
    ).toThrow(MediaUnreadableError);
  });
});

describe('sanitizeMediaError', () => {
  it('should remove a presigned URL with its signature', () => {
    const url =
      'http://storage:9000/streamtube-videos/videos/abc/original?X-Amz-Credential=key&X-Amz-Signature=deadbeef';

    const result = sanitizeMediaError(`${url}: Server returned 403 Forbidden`);

    expect(result).toBe('[url] Server returned 403 Forbidden');
    expect(result).not.toContain('deadbeef');
  });

  it('should truncate long messages to the maximum length', () => {
    const result = sanitizeMediaError('x'.repeat(MAX_MEDIA_ERROR_LENGTH + 50));

    expect(result).toHaveLength(MAX_MEDIA_ERROR_LENGTH);
  });
});
