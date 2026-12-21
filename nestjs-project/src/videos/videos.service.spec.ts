import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import { NoSuchUpload } from '@aws-sdk/client-s3';
import {
  FileTooLargeException,
  UploadNotInProgressException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const GIB = 1024 ** 3;

const mockVideoConfig = {
  maxFileSize: 10 * GIB,
  uploadPartSize: 100 * 1024 * 1024,
  uploadUrlExpirySeconds: 3600,
  streamUrlExpirySeconds: 3600,
  downloadUrlExpirySeconds: 900,
};

const channel = { id: 'channel-id', user_id: 'user-id' } as Channel;

function buildDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
  return {
    title: 'My video',
    fileName: 'clip.mp4',
    fileSize: 1024 * 1024,
    mimeType: 'video/mp4',
    ...overrides,
  };
}

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: 'video-id',
    public_id: 'a1B2c3D4e5F',
    channel_id: channel.id,
    status: VideoStatus.DRAFT,
    file_size: 250 * 1024 * 1024,
    upload_id: 'upload-id',
    ...overrides,
  } as Video;
}

function uniqueViolation(column: string): QueryFailedError {
  return new QueryFailedError('INSERT INTO "videos"', [], {
    code: '23505',
    detail: `Key (${column})=(abc) already exists.`,
  } as unknown as Error);
}

describe('VideosService', () => {
  let service: VideosService;
  const videoRepository = {
    insert: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    presignUploadPart: jest.fn(),
    abortMultipartUpload: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    channelsService.findByUserId.mockResolvedValue(channel);
    storageService.createMultipartUpload.mockResolvedValue('upload-id');
    storageService.presignUploadPart.mockImplementation(
      (_key: string, _uploadId: string, partNumber: number) =>
        Promise.resolve(`http://storage.test/part-${partNumber}`),
    );
    storageService.abortMultipartUpload.mockResolvedValue(undefined);
    videoRepository.insert.mockResolvedValue({});
    videoRepository.update.mockResolvedValue({ affected: 1 });

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        { provide: videoConfig.KEY, useValue: mockVideoConfig },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('createDraft', () => {
    it('should throw FileTooLargeException above the maximum size without touching the storage or the database', async () => {
      await expect(
        service.createDraft('user-id', buildDto({ fileSize: 10 * GIB + 1 })),
      ).rejects.toBeInstanceOf(FileTooLargeException);

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
      expect(videoRepository.insert).not.toHaveBeenCalled();
    });

    it('should return 103 parts for a 10 GiB file', async () => {
      const result = await service.createDraft(
        'user-id',
        buildDto({ fileSize: 10 * GIB }),
      );

      expect(result.partCount).toBe(103);
      expect(result.parts).toHaveLength(103);
      expect(result.parts[0].partNumber).toBe(1);
      expect(result.parts[102]).toEqual({
        partNumber: 103,
        url: 'http://storage.test/part-103',
      });
    });

    it('should insert the draft in the caller channel with the upload id', async () => {
      const result = await service.createDraft('user-id', buildDto());

      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(channelsService.findByUserId).toHaveBeenCalledWith('user-id');
      expect(videoRepository.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          channel_id: 'channel-id',
          upload_id: 'upload-id',
          status: VideoStatus.DRAFT,
          public_id: result.publicId,
        }),
      );
    });

    it('should retry with a new public id when the public id collides', async () => {
      videoRepository.insert
        .mockRejectedValueOnce(uniqueViolation('public_id'))
        .mockResolvedValueOnce({});

      const result = await service.createDraft('user-id', buildDto());

      expect(videoRepository.insert).toHaveBeenCalledTimes(2);
      const [[first], [second]] = videoRepository.insert.mock.calls as [
        [Partial<Video>],
        [Partial<Video>],
      ];
      expect(first.public_id).not.toBe(second.public_id);
      expect(result.publicId).toBe(second.public_id);
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should abort the multipart upload and rethrow when the insert fails', async () => {
      const failure = new Error('database down');
      videoRepository.insert.mockRejectedValue(failure);

      await expect(service.createDraft('user-id', buildDto())).rejects.toBe(
        failure,
      );

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/[0-9a-f-]{36}\/original$/),
        'upload-id',
      );
      expect(storageService.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should abort the multipart upload after exhausting public id attempts', async () => {
      videoRepository.insert.mockRejectedValue(uniqueViolation('public_id'));

      await expect(service.createDraft('user-id', buildDto())).rejects.toThrow(
        'Could not generate a unique public id',
      );

      expect(videoRepository.insert).toHaveBeenCalledTimes(5);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });
  });

  describe('findOwned', () => {
    it('should query by public id and the caller channel owner', async () => {
      const video = buildVideo();
      videoRepository.findOne.mockResolvedValue(video);

      await expect(service.findOwned('user-id', video.public_id)).resolves.toBe(
        video,
      );
      expect(videoRepository.findOne).toHaveBeenCalledWith({
        where: { public_id: video.public_id, channel: { user_id: 'user-id' } },
      });
    });

    it('should throw VideoNotFoundException when no owned video matches', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      await expect(
        service.findOwned('user-id', 'a1B2c3D4e5F'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('renewUploadParts', () => {
    it('should presign one URL per part from the stored file size', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());

      const result = await service.renewUploadParts('user-id', 'a1B2c3D4e5F');

      expect(result.partCount).toBe(3);
      expect(result.parts.map((part) => part.partNumber)).toEqual([1, 2, 3]);
      expect(storageService.presignUploadPart).toHaveBeenCalledWith(
        'videos/video-id/original',
        'upload-id',
        3,
        mockVideoConfig.uploadUrlExpirySeconds,
      );
      expect(videoRepository.update).not.toHaveBeenCalled();
    });

    it.each([
      ['status is not draft', { status: VideoStatus.PROCESSING }],
      ['the session was aborted', { upload_id: null }],
    ])(
      'should throw UploadNotInProgressException when %s',
      async (_case, overrides) => {
        videoRepository.findOne.mockResolvedValue(buildVideo(overrides));

        await expect(
          service.renewUploadParts('user-id', 'a1B2c3D4e5F'),
        ).rejects.toBeInstanceOf(UploadNotInProgressException);
        expect(storageService.presignUploadPart).not.toHaveBeenCalled();
      },
    );
  });

  describe('abortUpload', () => {
    it('should abort the multipart upload and clear the upload id keeping the draft', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());

      await service.abortUpload('user-id', 'a1B2c3D4e5F');

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/video-id/original',
        'upload-id',
      );
      expect(videoRepository.update).toHaveBeenCalledWith(
        { id: 'video-id', status: VideoStatus.DRAFT },
        { upload_id: null },
      );
    });

    it.each([
      ['status is not draft', { status: VideoStatus.READY }],
      ['the session was already aborted', { upload_id: null }],
    ])(
      'should throw UploadNotInProgressException when %s',
      async (_case, overrides) => {
        videoRepository.findOne.mockResolvedValue(buildVideo(overrides));

        await expect(
          service.abortUpload('user-id', 'a1B2c3D4e5F'),
        ).rejects.toBeInstanceOf(UploadNotInProgressException);
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
        expect(videoRepository.update).not.toHaveBeenCalled();
      },
    );

    it('should clear the upload id when the storage no longer knows the upload', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());
      storageService.abortMultipartUpload.mockRejectedValue(
        new NoSuchUpload({ message: 'gone', $metadata: {} }),
      );

      await service.abortUpload('user-id', 'a1B2c3D4e5F');

      expect(videoRepository.update).toHaveBeenCalledWith(
        { id: 'video-id', status: VideoStatus.DRAFT },
        { upload_id: null },
      );
    });

    it('should keep the upload id when the storage fails for another reason', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());
      storageService.abortMultipartUpload.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(
        service.abortUpload('user-id', 'a1B2c3D4e5F'),
      ).rejects.toThrow('storage down');
      expect(videoRepository.update).not.toHaveBeenCalled();
    });
  });
});
