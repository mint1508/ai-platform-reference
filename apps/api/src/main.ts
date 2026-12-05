import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { SeedService } from './seed';

export function configureApp(app: NestExpressApplication) {
  // A document may have 200k characters (CreateDocumentDto), up to ~600 KB as UTF-8 JSON.
  // Express's default limit is 100 KB.
  app.useBodyParser('json', { limit: '1mb' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
}

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config));
  configureApp(app);
  app.enableShutdownHooks();
  if (config.seedDemo) await app.get(SeedService).run();
  await app.listen(config.port);
}

if (require.main === module) void bootstrap();
