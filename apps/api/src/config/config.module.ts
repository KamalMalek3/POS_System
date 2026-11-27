import { Global, Injectable, Module } from '@nestjs/common';
import { AppConfig, loadAppConfig } from './env.schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

@Injectable()
export class AppConfigService {
  readonly config: AppConfig;

  constructor() {
    this.config = loadAppConfig();
  }
}

@Global()
@Module({
  providers: [
    AppConfigService,
    {
      provide: APP_CONFIG,
      useFactory: (cfgService: AppConfigService) => cfgService.config,
      inject: [AppConfigService],
    },
  ],
  exports: [AppConfigService, APP_CONFIG],
})
export class AppConfigModule {}
