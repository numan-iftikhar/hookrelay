import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';

if (existsSync('.env')) {
  process.loadEnvFile();
}

async function bootstrap() {
  const [{ WorkerAppModule }, { JsonLogger }] = await Promise.all([
    import('./worker-app.module.js'),
    import('./observability/logger.js'),
  ]);
  const app = await NestFactory.createApplicationContext(WorkerAppModule, {
    bufferLogs: true,
  });
  app.useLogger(new JsonLogger());
  app.enableShutdownHooks();
}
await bootstrap();
