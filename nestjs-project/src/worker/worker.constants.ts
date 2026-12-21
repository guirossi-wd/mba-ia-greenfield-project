// Covers ffprobe (60s) plus the thumbnail ffmpeg (120s) reading the same presigned input URL.
export const INPUT_URL_EXPIRY_SECONDS = 15 * 60;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

// Stored when the error message is empty, so failure_reason is never blank.
export const DEFAULT_FAILURE_REASON = 'Video processing failed';
