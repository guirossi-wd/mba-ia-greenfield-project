import { spawn } from 'node:child_process';
import { Inject, Injectable } from '@nestjs/common';
import {
  ALLOWED_INPUT_FORMATS,
  FFMPEG_TIMEOUTS,
  MAX_STDERR_BYTES,
  THUMBNAIL_POSITION,
  THUMBNAIL_WIDTH,
  UNREADABLE_MEDIA_PATTERNS,
  type FfmpegTimeouts,
} from './media.constants';
import {
  MediaProcessingError,
  MediaUnreadableError,
  NoVideoStreamError,
} from './media.errors';
import { sanitizeMediaError } from './sanitize-media-error';

export interface MediaProbe {
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  containerFormat: string;
  bitrate: number | null;
  size: number | null;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    bit_rate?: string;
    size?: string;
  };
}

interface ProcessResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

export function thumbnailPositionSeconds(durationSeconds: number): number {
  if (durationSeconds < THUMBNAIL_POSITION.MIN_DURATION_SECONDS) {
    return 0;
  }
  return Math.min(
    durationSeconds * THUMBNAIL_POSITION.RATIO,
    THUMBNAIL_POSITION.MAX_SECONDS,
  );
}

function toNumberOrNull(value: string | number | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseFfprobeOutput(output: FfprobeOutput): MediaProbe {
  const streams = output.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  if (!video) {
    throw new NoVideoStreamError();
  }
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const format = output.format ?? {};

  const durationSeconds =
    toNumberOrNull(format.duration) ?? toNumberOrNull(video.duration);
  if (
    durationSeconds === null ||
    !video.width ||
    !video.height ||
    !video.codec_name ||
    !format.format_name
  ) {
    throw new MediaUnreadableError('missing duration, dimensions or codec');
  }

  return {
    durationSeconds,
    width: video.width,
    height: video.height,
    videoCodec: video.codec_name,
    audioCodec: audio?.codec_name ?? null,
    containerFormat: format.format_name,
    bitrate: toNumberOrNull(format.bit_rate),
    size: toNumberOrNull(format.size),
  };
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  );
}

@Injectable()
export class FfmpegService {
  constructor(
    @Inject(FFMPEG_TIMEOUTS) private readonly timeouts: FfmpegTimeouts,
  ) {}

  async probe(input: string): Promise<MediaProbe> {
    const result = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '-format_whitelist',
        ALLOWED_INPUT_FORMATS,
        input,
      ],
      this.timeouts.probeMs,
    );

    if (result.code !== 0) {
      if (UNREADABLE_MEDIA_PATTERNS.some((p) => p.test(result.stderr))) {
        throw new MediaUnreadableError(
          sanitizeMediaError(firstLine(result.stderr)),
        );
      }
      throw this.exitError('ffprobe', result);
    }

    let output: FfprobeOutput;
    try {
      output = JSON.parse(result.stdout.toString('utf8')) as FfprobeOutput;
    } catch {
      throw new MediaProcessingError('ffprobe returned invalid JSON');
    }
    return parseFfprobeOutput(output);
  }

  async extractThumbnail(
    input: string,
    durationSeconds: number,
  ): Promise<Buffer> {
    const position = thumbnailPositionSeconds(durationSeconds);
    const result = await this.run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        position.toFixed(3),
        '-format_whitelist',
        ALLOWED_INPUT_FORMATS,
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale=${THUMBNAIL_WIDTH}:-2`,
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      this.timeouts.thumbnailMs,
    );

    if (result.code !== 0) {
      throw this.exitError('ffmpeg', result);
    }
    if (result.stdout.length === 0) {
      throw new MediaProcessingError('ffmpeg produced no thumbnail frame');
    }
    return result.stdout;
  }

  private exitError(command: string, result: ProcessResult): Error {
    return new MediaProcessingError(
      sanitizeMediaError(
        `${command} exited with code ${result.code}: ${result.stderr}`,
      ),
    );
  }

  private run(
    command: string,
    args: string[],
    timeoutMs: number,
  ): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      let stderr = '';
      let timedOut = false;
      let settled = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      const settle = (action: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        action();
      };

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_BYTES) {
          stderr += chunk.toString('utf8');
        }
      });

      child.on('error', (error) =>
        settle(() =>
          reject(
            new MediaProcessingError(
              sanitizeMediaError(
                `${command} failed to start: ${error.message}`,
              ),
            ),
          ),
        ),
      );

      child.on('close', (code) =>
        settle(() => {
          if (timedOut) {
            reject(
              new MediaProcessingError(
                `${command} timed out after ${timeoutMs} ms`,
              ),
            );
            return;
          }
          resolve({ code, stdout: Buffer.concat(stdout), stderr });
        }),
      );
    });
  }
}
