import {
  ConfigModule,
  type ConfigModuleOptions,
  type ConfigType,
} from '@nestjs/config';
import type { TypeOrmModuleAsyncOptions } from '@nestjs/typeorm';
import appConfig from './app.config';
import authConfig from './auth.config';
import databaseConfig from './database.config';
import mailConfig from './mail.config';
import queueConfig from './queue.config';
import storageConfig from './storage.config';
import swaggerConfig from './swagger.config';
import videoConfig from './video.config';
import { envValidationSchema } from './env.validation';

// Shared by the API (AppModule) and the worker (WorkerModule): both processes read the same environment.
export function configModuleOptions(): ConfigModuleOptions {
  return {
    isGlobal: true,
    load: [
      appConfig,
      authConfig,
      databaseConfig,
      mailConfig,
      queueConfig,
      storageConfig,
      swaggerConfig,
      videoConfig,
    ],
    validationSchema: envValidationSchema,
    validationOptions: { allowUnknown: true, abortEarly: false },
  };
}

export function typeOrmModuleOptions(): TypeOrmModuleAsyncOptions {
  return {
    imports: [ConfigModule],
    inject: [databaseConfig.KEY],
    useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
      type: 'postgres',
      host: dbConfig.host,
      port: dbConfig.port,
      username: dbConfig.username,
      password: dbConfig.password,
      database: dbConfig.name,
      autoLoadEntities: true,
      synchronize: false,
    }),
  };
}
