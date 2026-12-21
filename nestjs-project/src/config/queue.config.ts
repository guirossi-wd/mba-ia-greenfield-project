import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  host: process.env.QUEUE_HOST!,
  port: parseInt(process.env.QUEUE_PORT ?? '6379', 10),
  // Namespaces every key; integration tests use their own so the running worker ignores their jobs.
  prefix: process.env.QUEUE_PREFIX ?? 'bull',
}));
