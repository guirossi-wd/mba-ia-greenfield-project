import { Test } from '@nestjs/testing';
import { UnrecoverableError } from 'bullmq';
import { FfmpegService, type MediaProbe } from '../media/ffmpeg.service';
import {
  MediaProcessingError,
  MediaUnreadableError,
  NoVideoStreamError,
} from '../media/media.errors';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';
import { VideoProcessingService } from './video-processing.service';
import { INPUT_URL_EXPIRY_SECONDS } from './worker.constants';

const VIDEO_ID = 'video-id';
const INPUT_URL =
  'http://storage:9000/streamtube/videos/video-id/original?X-Amz-Signature=abc';

const probe: MediaProbe = {
  durationSeconds: 20,
  width: 1280,
  height: 720,
  videoCodec: 'h264',
  audioCodec: null,
  containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
  bitrate: 800_000,
  size: 2_000_000,
};

describe('VideoProcessingService', () => {
  let service: VideoProcessingService;
  const videosService = {
    findForProcessing: jest.fn(),
    markReady: jest.fn(),
  };
  const storageService = { presignGet: jest.fn(), putObject: jest.fn() };
  const ffmpegService = { probe: jest.fn(), extractThumbnail: jest.fn() };
  const thumbnail = Buffer.from('jpeg');

  beforeEach(async () => {
    jest.resetAllMocks();
    videosService.findForProcessing.mockResolvedValue({
      id: VIDEO_ID,
      status: VideoStatus.PROCESSING,
    } as Video);
    videosService.markReady.mockResolvedValue(true);
    storageService.presignGet.mockResolvedValue(INPUT_URL);
    storageService.putObject.mockResolvedValue(undefined);
    ffmpegService.probe.mockResolvedValue(probe);
    ffmpegService.extractThumbnail.mockResolvedValue(thumbnail);

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingService,
        { provide: VideosService, useValue: videosService },
        { provide: StorageService, useValue: storageService },
        { provide: FfmpegService, useValue: ffmpegService },
      ],
    }).compile();
    service = module.get(VideoProcessingService);
  });

  it('should probe the internally signed original, store the thumbnail and mark the video ready', async () => {
    await service.process(VIDEO_ID);

    expect(storageService.presignGet).toHaveBeenCalledWith(
      'videos/video-id/original',
      { audience: 'internal', expiresIn: INPUT_URL_EXPIRY_SECONDS },
    );
    expect(ffmpegService.probe).toHaveBeenCalledWith(INPUT_URL);
    expect(ffmpegService.extractThumbnail).toHaveBeenCalledWith(INPUT_URL, 20);
    expect(storageService.putObject).toHaveBeenCalledWith(
      'videos/video-id/thumbnail.jpg',
      thumbnail,
      'image/jpeg',
    );
    expect(videosService.markReady).toHaveBeenCalledWith(VIDEO_ID, probe);
  });

  it('should do nothing when the video is missing or no longer in processing', async () => {
    videosService.findForProcessing.mockResolvedValue(null);

    await expect(service.process(VIDEO_ID)).resolves.toBeUndefined();

    expect(storageService.presignGet).not.toHaveBeenCalled();
    expect(ffmpegService.probe).not.toHaveBeenCalled();
    expect(storageService.putObject).not.toHaveBeenCalled();
    expect(videosService.markReady).not.toHaveBeenCalled();
  });

  it.each([
    ['NoVideoStreamError', new NoVideoStreamError()],
    ['MediaUnreadableError', new MediaUnreadableError('Invalid data found')],
  ])('should convert %s into an UnrecoverableError', async (_name, error) => {
    ffmpegService.probe.mockRejectedValue(error);

    const result = service.process(VIDEO_ID);

    await expect(result).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(result).rejects.toThrow(error.message);
    expect(videosService.markReady).not.toHaveBeenCalled();
  });

  it('should propagate a recoverable error so the job is retried', async () => {
    const error = new MediaProcessingError('ffmpeg timed out after 120000 ms');
    ffmpegService.extractThumbnail.mockRejectedValue(error);

    await expect(service.process(VIDEO_ID)).rejects.toBe(error);
    expect(storageService.putObject).not.toHaveBeenCalled();
    expect(videosService.markReady).not.toHaveBeenCalled();
  });

  it('should propagate a storage failure while saving the thumbnail', async () => {
    const error = new Error('connect ECONNREFUSED');
    storageService.putObject.mockRejectedValue(error);

    await expect(service.process(VIDEO_ID)).rejects.toBe(error);
    expect(videosService.markReady).not.toHaveBeenCalled();
  });
});
