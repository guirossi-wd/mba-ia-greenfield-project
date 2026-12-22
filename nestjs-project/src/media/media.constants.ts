export const FFMPEG_TIMEOUTS = Symbol('FFMPEG_TIMEOUTS');

export interface FfmpegTimeouts {
  probeMs: number;
  thumbnailMs: number;
}

export const DEFAULT_FFMPEG_TIMEOUTS: FfmpegTimeouts = {
  probeMs: 60_000,
  thumbnailMs: 120_000,
};

export const THUMBNAIL_WIDTH = 1280;

// Thumbnail frame at 10% of the duration, capped at 10s; frame 0 for videos under 1s.
export const THUMBNAIL_POSITION = {
  RATIO: 0.1,
  MAX_SECONDS: 10,
  MIN_DURATION_SECONDS: 1,
} as const;

// Self-contained formats accepted as input. Playlists (HLS, DASH, concat) are left out because
// FFmpeg would request the addresses they list, from inside the Compose network.
export const ALLOWED_INPUT_FORMATS = [
  'mov',
  'mp4',
  'matroska',
  'webm',
  'avi',
  'mpegts',
  'mpeg',
  'flv',
  'asf',
  'ogg',
  'mxf',
].join(',');

// ffprobe errors that mean the content itself is not accepted media, so a retry cannot succeed.
export const UNREADABLE_MEDIA_PATTERNS = [
  /Format not on whitelist/i,
  /Invalid data found when processing input/i,
  /moov atom not found/i,
];

// Caps the stderr kept in memory; only the start of it ever reaches a message.
export const MAX_STDERR_BYTES = 64 * 1024;
