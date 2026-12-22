import { registerAs } from '@nestjs/config';

export default registerAs('video', () => ({
  maxFileSize: parseInt(process.env.VIDEO_MAX_FILE_SIZE ?? '10737418240', 10),
  uploadPartSize: parseInt(
    process.env.VIDEO_UPLOAD_PART_SIZE ?? '104857600',
    10,
  ),
  uploadUrlExpirySeconds: parseInt(
    process.env.VIDEO_UPLOAD_URL_EXPIRY_SECONDS ?? '3600',
    10,
  ),
  streamUrlExpirySeconds: parseInt(
    process.env.VIDEO_STREAM_URL_EXPIRY_SECONDS ?? '3600',
    10,
  ),
  downloadUrlExpirySeconds: parseInt(
    process.env.VIDEO_DOWNLOAD_URL_EXPIRY_SECONDS ?? '900',
    10,
  ),
}));
