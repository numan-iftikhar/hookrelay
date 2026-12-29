import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';

if (existsSync('.env')) {
  process.loadEnvFile();
}

async function bootstrap() {
  const [{ AppModule }, { JsonLogger }] = await Promise.all([
    import('./app.module.js'),
    import('./observability/logger.js'),
  ]);
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(new JsonLogger());
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
