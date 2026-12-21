import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),
  STORAGE_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  STORAGE_PUBLIC_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  STORAGE_REGION: Joi.string().required(),
  STORAGE_ACCESS_KEY: Joi.string().required(),
  STORAGE_SECRET_KEY: Joi.string().required(),
  STORAGE_BUCKET: Joi.string().required(),
  QUEUE_HOST: Joi.string().required(),
  QUEUE_PORT: Joi.number().port().default(6379),
  // BullMQ key prefix; must not contain ":", which BullMQ uses as its key separator.
  QUEUE_PREFIX: Joi.string()
    .pattern(/^[^:]+$/)
    .default('bull'),
  VIDEO_MAX_FILE_SIZE: Joi.number().integer().positive().default(10737418240),
  // S3 multipart: every part but the last must be 5 MiB to 5 GiB.
  VIDEO_UPLOAD_PART_SIZE: Joi.number()
    .integer()
    .min(5242880)
    .max(5368709120)
    .default(104857600),
  // A SigV4 presigned URL is valid for at most 7 days.
  VIDEO_UPLOAD_URL_EXPIRY_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(604800)
    .default(3600),
  VIDEO_STREAM_URL_EXPIRY_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(604800)
    .default(3600),
  VIDEO_DOWNLOAD_URL_EXPIRY_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(604800)
    .default(900),
});
