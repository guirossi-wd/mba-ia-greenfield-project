import type { ValidationError } from 'joi';
import { envValidationSchema } from './env.validation';

const storageEnv = {
  STORAGE_ENDPOINT: 'http://storage:9000',
  STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
  STORAGE_REGION: 'us-east-1',
  STORAGE_ACCESS_KEY: 'access',
  STORAGE_SECRET_KEY: 'secret-key',
  STORAGE_BUCKET: 'bucket',
};

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  ...storageEnv,
  QUEUE_HOST: 'queue',
};

const validate = (
  env: Record<string, string>,
): { error?: ValidationError; value: Record<string, unknown> } =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — STORAGE_*', () => {
  it.each(Object.keys(storageEnv))(
    'should reject the environment when %s is missing',
    (key) => {
      const env: Record<string, string> = { ...requiredEnv };
      delete env[key];
      const { error } = envValidationSchema.validate(env, {
        allowUnknown: true,
        abortEarly: false,
      });
      expect(error).toBeDefined();
      expect(error!.message).toContain(key);
    },
  );

  it.each(['STORAGE_ENDPOINT', 'STORAGE_PUBLIC_ENDPOINT'])(
    'should reject %s when it is not an http(s) URL',
    (key) => {
      const { error } = validate({ [key]: 'storage:9000' });
      expect(error).toBeDefined();
      expect(error!.message).toContain(key);
    },
  );

  it('should accept a complete storage configuration', () => {
    const { error } = validate({});
    expect(error).toBeUndefined();
  });
});

describe('envValidationSchema — QUEUE_*', () => {
  it('should default QUEUE_PORT to 6379 and QUEUE_PREFIX to bull', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.QUEUE_PORT).toBe(6379);
    expect(value.QUEUE_PREFIX).toBe('bull');
  });

  it('should reject a QUEUE_PREFIX containing the key separator', () => {
    const { error } = validate({ QUEUE_PREFIX: 'test:prefix' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('QUEUE_PREFIX');
  });
});
