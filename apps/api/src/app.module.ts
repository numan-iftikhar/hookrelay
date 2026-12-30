import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { EndpointsModule } from './endpoints/endpoints.module.js';
import { EventsModule } from './events/events.module.js';
import { RelayModule } from './relay/relay.module.js';

import { TenantsController } from './tenants/tenants.controller.js';

@Module({
  imports: [EndpointsModule, EventsModule, RelayModule],
  controllers: [AppController, TenantsController],
  providers: [AppService],
})
export class AppModule {}
