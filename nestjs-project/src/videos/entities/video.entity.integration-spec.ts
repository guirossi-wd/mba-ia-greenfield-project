import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const TEN_GIB = 10737418240;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await userRepository.save(
      userRepository.create({
        email: 'video_owner@example.com',
        password: 'hashed',
      }),
    );
    channel = await channelRepository.save(
      channelRepository.create({
        name: 'Video Owner',
        nickname: 'videoowner',
        user_id: user.id,
      }),
    );
  });

  let publicIdCounter = 0;
  function buildVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      public_id: `pid${String(++publicIdCounter).padStart(8, '0')}`,
      channel_id: channel.id,
      title: 'My first video',
      original_file_name: 'holiday.mp4',
      mime_type: 'video/mp4',
      file_size: 5242880,
      ...overrides,
    });
  }

  it('should reject two videos with the same public_id', async () => {
    await videoRepository.save(buildVideo({ public_id: 'aaaaaaaaaaa' }));

    await expect(
      videoRepository.save(buildVideo({ public_id: 'aaaaaaaaaaa' })),
    ).rejects.toThrow(/unique/i);
  });

  it('should default status to draft when none is given', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.status).toBe(VideoStatus.DRAFT);
  });

  it('should reject a status outside the enum', async () => {
    await expect(
      videoRepository.save(
        buildVideo({ status: 'archived' as unknown as VideoStatus }),
      ),
    ).rejects.toThrow(/invalid input value for enum/i);
  });

  it('should reject a channel_id that does not exist', async () => {
    await expect(
      videoRepository.save(buildVideo({ channel_id: randomUUID() })),
    ).rejects.toThrow(/foreign key/i);
  });

  it('should reject a title longer than 100 characters', async () => {
    await expect(
      videoRepository.save(buildVideo({ title: 'a'.repeat(101) })),
    ).rejects.toThrow(/too long/i);
  });

  it('should read bigint and numeric columns back as numbers', async () => {
    const saved = await videoRepository.save(
      buildVideo({
        file_size: TEN_GIB,
        bitrate: 8000000000,
        duration_seconds: 3725.125,
      }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.file_size).toBe(TEN_GIB);
    expect(found.bitrate).toBe(8000000000);
    expect(found.duration_seconds).toBe(3725.125);
  });

  it('should keep nullable metadata columns as null until the worker fills them', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.bitrate).toBeNull();
    expect(found.duration_seconds).toBeNull();
  });
});
