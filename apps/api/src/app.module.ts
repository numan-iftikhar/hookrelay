import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

import { TenantsController } from './tenants/tenants.controller.js';
import { EndpointsController } from './endpoints/endpoints.controller.js';

@Module({
  imports: [],
  controllers: [AppController, TenantsController, EndpointsController],
  providers: [AppService],
})
export class AppModule {}
