export const PUBLIC_ID = {
  LENGTH: 11,
  ALPHABET: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  PATTERN: /^[0-9A-Za-z]{11}$/,
  COLUMN: 'public_id',
  MAX_ATTEMPTS: 5,
} as const;
