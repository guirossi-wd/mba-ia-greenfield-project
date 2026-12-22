import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import { NoSuchUpload, S3ServiceException } from '@aws-sdk/client-s3';
import {
  FileTooLargeException,
  UploadIncompleteException,
  UploadNotInProgressException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { VideoProcessingProducer } from '../video-processing/video-processing.producer';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const MIB = 1024 * 1024;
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

// Parts as stored for buildVideo(): 250 MiB in 100 MiB parts.
function storedParts() {
  return [
    { partNumber: 1, etag: '"e1"', size: 100 * MIB },
    { partNumber: 2, etag: '"e2"', size: 100 * MIB },
    { partNumber: 3, etag: '"e3"', size: 50 * MIB },
  ];
}

function clientParts() {
  return storedParts().map(({ partNumber, etag }) => ({ partNumber, etag }));
}

function s3Error(name: string): S3ServiceException {
  return new S3ServiceException({
    name,
    $fault: 'client',
    $metadata: {},
    message: name,
  });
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
    listParts: jest.fn(),
    completeMultipartUpload: jest.fn(),
    headObject: jest.fn(),
    presignGet: jest.fn(),
  };
  const videoProcessingProducer = { enqueue: jest.fn() };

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
    storageService.listParts.mockResolvedValue(storedParts());
    storageService.completeMultipartUpload.mockResolvedValue(undefined);
    storageService.headObject.mockResolvedValue({ size: 250 * MIB });
    videoProcessingProducer.enqueue.mockResolvedValue(undefined);

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        {
          provide: VideoProcessingProducer,
          useValue: videoProcessingProducer,
        },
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

  describe('getOwned', () => {
    const createdAt = new Date('2026-12-21T10:00:00.000Z');
    const updatedAt = new Date('2026-12-21T11:00:00.000Z');
    const metadataColumns = {
      duration_seconds: 12.5,
      width: 1280,
      height: 720,
      video_codec: 'h264',
      audio_codec: null,
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 2_000_000,
    };

    function storedVideo(overrides: Partial<Video>): Video {
      return buildVideo({
        title: 'My video',
        description: null,
        original_file_name: 'clip.mp4',
        mime_type: 'video/mp4',
        upload_id: null,
        failure_reason: null,
        created_at: createdAt,
        updated_at: updatedAt,
        ...overrides,
      });
    }

    beforeEach(() => {
      storageService.presignGet.mockResolvedValue(
        'http://storage.test/thumbnail',
      );
    });

    it('should map a draft without metadata, failure reason or thumbnail', async () => {
      videoRepository.findOne.mockResolvedValue(
        storedVideo({ status: VideoStatus.DRAFT, upload_id: 'upload-id' }),
      );

      const result = await service.getOwned('user-id', 'a1B2c3D4e5F');

      expect(result).toEqual({
        publicId: 'a1B2c3D4e5F',
        title: 'My video',
        description: null,
        status: VideoStatus.DRAFT,
        fileName: 'clip.mp4',
        mimeType: 'video/mp4',
        fileSize: 250 * MIB,
        metadata: null,
        failureReason: null,
        thumbnailUrl: null,
        createdAt: '2026-12-21T10:00:00.000Z',
        updatedAt: '2026-12-21T11:00:00.000Z',
      });
      expect(storageService.presignGet).not.toHaveBeenCalled();
    });

    it('should map a ready video with metadata and a public thumbnail URL valid for 1 hour', async () => {
      videoRepository.findOne.mockResolvedValue(
        storedVideo({ status: VideoStatus.READY, ...metadataColumns }),
      );

      const result = await service.getOwned('user-id', 'a1B2c3D4e5F');

      expect(result.metadata).toEqual({
        durationSeconds: 12.5,
        width: 1280,
        height: 720,
        videoCodec: 'h264',
        audioCodec: null,
        containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
        bitrate: 2_000_000,
      });
      expect(result.thumbnailUrl).toBe('http://storage.test/thumbnail');
      expect(result.failureReason).toBeNull();
      expect(storageService.presignGet).toHaveBeenCalledWith(
        'videos/video-id/thumbnail.jpg',
        { audience: 'public', expiresIn: 3600 },
      );
    });

    it('should map a failed video with its reason and without metadata or thumbnail', async () => {
      videoRepository.findOne.mockResolvedValue(
        storedVideo({
          status: VideoStatus.FAILED,
          failure_reason: 'No video stream found in the uploaded file',
        }),
      );

      const result = await service.getOwned('user-id', 'a1B2c3D4e5F');

      expect(result.failureReason).toBe(
        'No video stream found in the uploaded file',
      );
      expect(result.metadata).toBeNull();
      expect(result.thumbnailUrl).toBeNull();
      expect(storageService.presignGet).not.toHaveBeenCalled();
    });

    it('should hide metadata columns while the video is still processing', async () => {
      videoRepository.findOne.mockResolvedValue(
        storedVideo({ status: VideoStatus.PROCESSING, ...metadataColumns }),
      );

      const result = await service.getOwned('user-id', 'a1B2c3D4e5F');

      expect(result.metadata).toBeNull();
      expect(result.thumbnailUrl).toBeNull();
    });

    it('should never expose internal ids or the upload id', async () => {
      videoRepository.findOne.mockResolvedValue(
        storedVideo({ status: VideoStatus.DRAFT, upload_id: 'upload-id' }),
      );

      const result = await service.getOwned('user-id', 'a1B2c3D4e5F');

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('video-id');
      expect(serialized).not.toContain(channel.id);
      expect(serialized).not.toContain('upload-id');
    });

    it('should throw VideoNotFoundException when the caller does not own the video', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      await expect(
        service.getOwned('other-user', 'a1B2c3D4e5F'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('media URLs', () => {
    const now = new Date('2026-12-21T12:00:00.000Z');

    function readyVideo(overrides: Partial<Video> = {}): Video {
      return buildVideo({
        status: VideoStatus.READY,
        upload_id: null,
        mime_type: 'video/mp4',
        original_file_name: 'clip.mp4',
        ...overrides,
      });
    }

    beforeEach(() => {
      jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
      storageService.presignGet.mockResolvedValue(
        'http://storage.test/original',
      );
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    describe.each([
      [
        'getStreamUrl',
        (s: VideosService) => s.getStreamUrl('user-id', 'a1B2c3D4e5F'),
      ],
      [
        'getDownloadUrl',
        (s: VideosService) => s.getDownloadUrl('user-id', 'a1B2c3D4e5F'),
      ],
    ])('%s', (_name, call) => {
      it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
        'should reject a %s video with VIDEO_NOT_READY without signing',
        async (status) => {
          videoRepository.findOne.mockResolvedValue(readyVideo({ status }));

          await expect(call(service)).rejects.toBeInstanceOf(
            VideoNotReadyException,
          );
          expect(storageService.presignGet).not.toHaveBeenCalled();
        },
      );

      it('should reject a video the caller does not own with VIDEO_NOT_FOUND', async () => {
        videoRepository.findOne.mockResolvedValue(null);

        await expect(call(service)).rejects.toBeInstanceOf(
          VideoNotFoundException,
        );
      });
    });

    it('should sign the original with the stored content type for the stream URL, valid for the stream expiry', async () => {
      videoRepository.findOne.mockResolvedValue(
        readyVideo({ mime_type: 'video/webm' }),
      );

      const result = await service.getStreamUrl('user-id', 'a1B2c3D4e5F');

      expect(storageService.presignGet).toHaveBeenCalledWith(
        'videos/video-id/original',
        {
          audience: 'public',
          expiresIn: mockVideoConfig.streamUrlExpirySeconds,
          responseContentType: 'video/webm',
        },
      );
      expect(result).toEqual({
        url: 'http://storage.test/original',
        expiresAt: '2026-12-21T13:00:00.000Z',
      });
    });

    it('should sign the original as an attachment for the download URL, valid for the download expiry', async () => {
      videoRepository.findOne.mockResolvedValue(readyVideo());

      const result = await service.getDownloadUrl('user-id', 'a1B2c3D4e5F');

      expect(storageService.presignGet).toHaveBeenCalledWith(
        'videos/video-id/original',
        {
          audience: 'public',
          expiresIn: mockVideoConfig.downloadUrlExpirySeconds,
          responseContentDisposition:
            'attachment; filename="clip.mp4"; filename*=UTF-8\'\'clip.mp4',
        },
      );
      expect(result.expiresAt).toBe('2026-12-21T12:15:00.000Z');
    });

    it.each([
      [
        'accents and spaces',
        'aula de revisão.mp4',
        'attachment; filename="aula de revisao.mp4"; filename*=UTF-8\'\'aula%20de%20revis%C3%A3o.mp4',
      ],
      [
        'quotes and a backslash',
        'meu "melhor" \\ vídeo.mp4',
        'attachment; filename="meu _melhor_ _ video.mp4"; filename*=UTF-8\'\'meu%20%22melhor%22%20%5C%20v%C3%ADdeo.mp4',
      ],
      [
        'characters without an ASCII form and RFC 5987 reserved ones',
        "日本 (it's)*.mp4",
        "attachment; filename=\"__ (it's)*.mp4\"; filename*=UTF-8''%E6%97%A5%E6%9C%AC%20%28it%27s%29%2A.mp4",
      ],
    ])(
      'should build the attachment header for a name with %s',
      async (_case, fileName, expected) => {
        videoRepository.findOne.mockResolvedValue(
          readyVideo({ original_file_name: fileName }),
        );

        await service.getDownloadUrl('user-id', 'a1B2c3D4e5F');

        expect(storageService.presignGet).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ responseContentDisposition: expected }),
        );
      },
    );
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

  describe('completeUpload', () => {
    const complete = (parts = clientParts()) =>
      service.completeUpload('user-id', 'a1B2c3D4e5F', { parts });

    it('should complete the upload, store the real size, move to processing and enqueue', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());

      await expect(complete()).resolves.toEqual({
        publicId: 'a1B2c3D4e5F',
        status: VideoStatus.PROCESSING,
      });

      expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/video-id/original',
        'upload-id',
        clientParts(),
      );
      expect(storageService.headObject).toHaveBeenCalledWith(
        'videos/video-id/original',
      );
      expect(videoRepository.update).toHaveBeenCalledWith(
        { id: 'video-id', status: VideoStatus.DRAFT },
        {
          status: VideoStatus.PROCESSING,
          file_size: 250 * MIB,
          upload_id: null,
        },
      );
      expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith('video-id');
    });

    it('should only enqueue again when the video is already processing', async () => {
      videoRepository.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(complete()).resolves.toEqual({
        publicId: 'a1B2c3D4e5F',
        status: VideoStatus.PROCESSING,
      });

      expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith('video-id');
      expect(storageService.listParts).not.toHaveBeenCalled();
      expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
      expect(videoRepository.update).not.toHaveBeenCalled();
    });

    it.each([VideoStatus.READY, VideoStatus.FAILED])(
      'should return the current status without side effects when the video is %s',
      async (status) => {
        videoRepository.findOne.mockResolvedValue(
          buildVideo({ status, upload_id: null }),
        );

        await expect(complete()).resolves.toEqual({
          publicId: 'a1B2c3D4e5F',
          status,
        });

        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
        expect(storageService.listParts).not.toHaveBeenCalled();
        expect(videoRepository.update).not.toHaveBeenCalled();
      },
    );

    it('should throw UploadNotInProgressException for a draft without upload session', async () => {
      videoRepository.findOne.mockResolvedValue(
        buildVideo({ upload_id: null }),
      );

      await expect(complete()).rejects.toBeInstanceOf(
        UploadNotInProgressException,
      );
      expect(storageService.listParts).not.toHaveBeenCalled();
    });

    it.each([
      ['a part is missing in the storage', () => storedParts().slice(0, 2)],
      [
        'the stored size differs from the declared size',
        () => [
          ...storedParts().slice(0, 2),
          { partNumber: 3, etag: '"e3"', size: MIB },
        ],
      ],
    ])(
      'should throw UploadIncompleteException when %s, keeping the session',
      async (_case, uploaded) => {
        videoRepository.findOne.mockResolvedValue(buildVideo());
        storageService.listParts.mockResolvedValue(uploaded());

        await expect(complete()).rejects.toBeInstanceOf(
          UploadIncompleteException,
        );
        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['omits a part', () => clientParts().slice(0, 2)],
      [
        'repeats a part number',
        () => [...clientParts().slice(0, 2), { partNumber: 2, etag: '"e2"' }],
      ],
    ])(
      'should throw UploadIncompleteException when the client list %s',
      async (_case, parts) => {
        videoRepository.findOne.mockResolvedValue(buildVideo());

        await expect(complete(parts())).rejects.toBeInstanceOf(
          UploadIncompleteException,
        );
        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
      },
    );

    it.each(['InvalidPart', 'InvalidPartOrder'])(
      'should throw UploadIncompleteException when the storage answers %s',
      async (name) => {
        videoRepository.findOne.mockResolvedValue(buildVideo());
        storageService.completeMultipartUpload.mockRejectedValue(s3Error(name));

        await expect(complete()).rejects.toBeInstanceOf(
          UploadIncompleteException,
        );
        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should rethrow other storage errors on completion', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());
      storageService.completeMultipartUpload.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(complete()).rejects.toThrow('storage down');
      expect(videoRepository.update).not.toHaveBeenCalled();
    });

    it.each(['listParts', 'completeMultipartUpload'] as const)(
      'should move to processing when %s finds the session gone but the object is complete',
      async (method) => {
        videoRepository.findOne.mockResolvedValue(buildVideo());
        storageService[method].mockRejectedValue(s3Error('NoSuchUpload'));

        await expect(complete()).resolves.toEqual({
          publicId: 'a1B2c3D4e5F',
          status: VideoStatus.PROCESSING,
        });

        expect(videoRepository.update).toHaveBeenCalledTimes(1);
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith(
          'video-id',
        );
      },
    );

    it('should throw UploadNotInProgressException when neither the session nor the object exists', async () => {
      videoRepository.findOne.mockResolvedValue(buildVideo());
      storageService.listParts.mockRejectedValue(s3Error('NoSuchUpload'));
      storageService.headObject.mockRejectedValue(s3Error('NotFound'));

      await expect(complete()).rejects.toBeInstanceOf(
        UploadNotInProgressException,
      );
      expect(videoRepository.update).not.toHaveBeenCalled();
      expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
    });

    it('should answer as a replay when a concurrent call left draft first', async () => {
      videoRepository.findOne
        .mockResolvedValueOnce(buildVideo())
        .mockResolvedValueOnce(
          buildVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
        );
      videoRepository.update.mockResolvedValue({ affected: 0 });

      await expect(complete()).resolves.toEqual({
        publicId: 'a1B2c3D4e5F',
        status: VideoStatus.PROCESSING,
      });
      expect(videoProcessingProducer.enqueue).toHaveBeenCalledTimes(1);
    });
  });
});
