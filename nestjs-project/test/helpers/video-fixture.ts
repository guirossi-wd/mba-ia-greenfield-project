import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const FIXTURE_VIDEO = {
  durationSeconds: 3,
  width: 640,
  height: 360,
} as const;

export interface ImageInfo {
  codec: string;
  width: number;
  height: number;
}

async function withTempDir<T>(
  action: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'video-fixture-'));
  try {
    return await action(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Generates a short H.264/AAC MP4 with a test pattern and a sine tone. */
export function generateMp4(): Promise<Buffer> {
  const { durationSeconds, width, height } = FIXTURE_VIDEO;
  return withTempDir(async (directory) => {
    const file = join(directory, 'clip.mp4');
    await run('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${durationSeconds}:size=${width}x${height}:rate=25`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${durationSeconds}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      file,
    ]);
    return readFile(file);
  });
}

/** Reads the codec and dimensions of an image held in memory. */
export function probeImage(image: Buffer): Promise<ImageInfo> {
  return withTempDir(async (directory) => {
    const file = join(directory, 'image');
    await writeFile(file, image);
    const { stdout } = await run('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      file,
    ]);
    const { streams } = JSON.parse(stdout) as {
      streams: { codec_name: string; width: number; height: number }[];
    };
    const [stream] = streams;
    return {
      codec: stream.codec_name,
      width: stream.width,
      height: stream.height,
    };
  });
}
