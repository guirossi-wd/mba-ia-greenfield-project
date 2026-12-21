// Errors raised by the FFmpeg adapter. Messages are already sanitized: they never carry the input URL.

export class NoVideoStreamError extends Error {
  constructor() {
    super('No video stream found in the uploaded file');
    this.name = 'NoVideoStreamError';
  }
}

export class MediaUnreadableError extends Error {
  constructor(detail: string) {
    super(`Uploaded file is not a readable video: ${detail}`);
    this.name = 'MediaUnreadableError';
  }
}

// Recoverable: timeouts, network failures and any other non-zero exit are worth a retry.
export class MediaProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaProcessingError';
  }
}
