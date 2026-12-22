import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Test } from '@nestjs/testing';
import { FfmpegService } from './ffmpeg.service';
import { FFMPEG_TIMEOUTS } from './media.constants';
import {
  MediaProcessingError,
  MediaUnreadableError,
  NoVideoStreamError,
} from './media.errors';

const execFileAsync = promisify(execFile);

// Playlists that make FFmpeg fetch another address while reading the input.
const HLS_PLAYLIST = (target: string) => `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:5
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:5.0,
${target}
#EXT-X-ENDLIST
`;
const DASH_MANIFEST = (target: string) => `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT5S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1" codecs="avc1"><SegmentList><SegmentURL media="${target}"/></SegmentList></Representation></AdaptationSet></Period></MPD>
`;

async function generate(args: string[]): Promise<void> {
  await execFileAsync('ffmpeg', ['-v', 'error', '-y', ...args]);
}

describe('FfmpegService (integration)', () => {
  let service: FfmpegService;
  let workDir: string;
  let videoWithAudio: string;
  let videoWithoutAudio: string;
  let audioOnly: string;
  let textFile: string;
  let server: Server;
  let serverOrigin: string;
  let internalRequests: string[];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        FfmpegService,
        {
          provide: FFMPEG_TIMEOUTS,
          useValue: { probeMs: 1000, thumbnailMs: 5000 },
        },
      ],
    }).compile();
    service = module.get(FfmpegService);

    workDir = await mkdtemp(join(tmpdir(), 'ffmpeg-spec-'));
    videoWithAudio = join(workDir, 'with-audio.mp4');
    videoWithoutAudio = join(workDir, 'without-audio.mp4');
    audioOnly = join(workDir, 'audio-only.m4a');
    textFile = join(workDir, 'not-a-video.mp4');

    const video = [
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=640x360:rate=25',
    ];
    const tone = ['-f', 'lavfi', '-i', 'sine=duration=3'];
    const h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
    await generate([
      ...video,
      ...tone,
      ...h264,
      '-c:a',
      'aac',
      '-shortest',
      videoWithAudio,
    ]);
    await generate([...video, ...h264, videoWithoutAudio]);
    await generate([...tone, '-c:a', 'aac', audioOnly]);
    await writeFile(textFile, 'this is plain text, not media\n');

    // Answers 403 on /forbidden, a playlist on /hls and /dash, 404 on /internal, and never answers
    // anything else, to simulate a stalled read.
    server = createServer((req, res) => {
      const url = req.url ?? '';
      const target = `${serverOrigin}/internal.ts`;
      if (url.startsWith('/forbidden')) {
        res.writeHead(403).end();
      } else if (url.startsWith('/hls')) {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(HLS_PLAYLIST(target));
      } else if (url.startsWith('/dash')) {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(DASH_MANIFEST(target));
      } else if (url.startsWith('/internal')) {
        internalRequests.push(url);
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    serverOrigin = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    internalRequests = [];
  });

  describe('probe', () => {
    it('should extract the metadata of a video with audio', async () => {
      const result = await service.probe(videoWithAudio);

      expect(result.durationSeconds).toBeCloseTo(3, 0);
      expect(result.width).toBe(640);
      expect(result.height).toBe(360);
      expect(result.videoCodec).toBe('h264');
      expect(result.audioCodec).toBe('aac');
      expect(result.containerFormat).toContain('mp4');
      expect(result.bitrate).toBeGreaterThan(0);
      expect(result.size).toBeGreaterThan(0);
    });

    it('should return a null audio codec for a video without audio', async () => {
      const result = await service.probe(videoWithoutAudio);

      expect(result.audioCodec).toBeNull();
    });

    it('should throw NoVideoStreamError for an audio-only file', async () => {
      await expect(service.probe(audioOnly)).rejects.toThrow(
        NoVideoStreamError,
      );
    });

    it('should throw MediaUnreadableError for a text file', async () => {
      await expect(service.probe(textFile)).rejects.toThrow(
        MediaUnreadableError,
      );
    });

    it.each(['hls', 'dash'])(
      'should reject a %s playlist without requesting the addresses it lists',
      async (kind) => {
        await expect(service.probe(`${serverOrigin}/${kind}`)).rejects.toThrow(
          MediaUnreadableError,
        );
        expect(internalRequests).toEqual([]);
      },
    );

    it('should throw a recoverable error without the URL when the read is refused', async () => {
      const url = `${serverOrigin}/forbidden?X-Amz-Signature=secret-signature`;

      const error = await service.probe(url).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(MediaProcessingError);
      expect((error as Error).message).toContain('403');
      expect((error as Error).message).not.toContain(serverOrigin);
      expect((error as Error).message).not.toContain('secret-signature');
    });

    it('should kill the process and throw MediaProcessingError on timeout', async () => {
      const url = `${serverOrigin}/stalled?X-Amz-Signature=secret-signature`;

      const error = await service.probe(url).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(MediaProcessingError);
      expect((error as Error).message).toBe('ffprobe timed out after 1000 ms');
    });
  });

  describe('extractThumbnail', () => {
    it('should return a 1280px wide JPEG keeping the aspect ratio', async () => {
      const thumbnail = await service.extractThumbnail(videoWithAudio, 3);

      expect(thumbnail.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      const thumbnailPath = join(workDir, 'thumbnail.jpg');
      await writeFile(thumbnailPath, thumbnail);
      const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=p=0',
        thumbnailPath,
      ]);
      expect(stdout.trim()).toBe('1280,720');
    });

    it.each(['hls', 'dash'])(
      'should reject a %s playlist without requesting the addresses it lists',
      async (kind) => {
        await expect(
          service.extractThumbnail(`${serverOrigin}/${kind}`, 3),
        ).rejects.toThrow(MediaProcessingError);
        expect(internalRequests).toEqual([]);
      },
    );
  });
});
