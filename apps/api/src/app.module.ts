import { Controller, DynamicModule, Get, Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { APP_CONFIG, AppConfig } from './config';
import { ENTITIES } from './entities';
import { Init1764900000000 } from './migrations/1764900000000-init';
import { SeedService } from './seed';
import { WorkspacesModule } from './workspaces/workspaces.module';

@Global()
@Module({})
class ConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}

@Controller('healthz')
class HealthController {
  @Get()
  check() {
    return { status: 'ok' };
  }
}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: config.databaseUrl,
          entities: ENTITIES,
          migrations: [Init1764900000000],
          migrationsRun: true,
          synchronize: false,
        }),
        AuthModule,
        WorkspacesModule,
      ],
      controllers: [HealthController],
      providers: [SeedService],
    };
  }
}
