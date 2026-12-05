import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { SeedService } from './seed';

export function configureApp(app: { useGlobalPipes: (p: ValidationPipe) => unknown }) {
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
}

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule.forRoot(config));
  configureApp(app);
  app.enableShutdownHooks();
  if (config.seedDemo) await app.get(SeedService).run();
  await app.listen(config.port);
}

if (require.main === module) void bootstrap();
