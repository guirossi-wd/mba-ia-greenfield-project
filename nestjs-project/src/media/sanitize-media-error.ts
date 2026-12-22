export const MAX_MEDIA_ERROR_LENGTH = 1000;

// The presigned input URL carries its signature in the query string, so every URL is removed.
const URL_PATTERN = /[a-z][a-z0-9+.-]*:\/\/\S+/gi;

export function sanitizeMediaError(message: string): string {
  return message
    .replace(URL_PATTERN, '[url]')
    .trim()
    .slice(0, MAX_MEDIA_ERROR_LENGTH);
}
