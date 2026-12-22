export const PUBLIC_ID = {
  LENGTH: 11,
  ALPHABET: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  PATTERN: /^[0-9A-Za-z]{11}$/,
  COLUMN: 'public_id',
  MAX_ATTEMPTS: 5,
} as const;

// Fixed by the API contract: the thumbnail URL returned by GET /videos/:publicId lasts 1 hour.
export const THUMBNAIL_URL_EXPIRY_SECONDS = 3600;
