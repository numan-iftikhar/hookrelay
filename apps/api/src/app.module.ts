import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DeliveriesModule } from './deliveries/deliveries.module.js';
import { EndpointsModule } from './endpoints/endpoints.module.js';
import { EventsModule } from './events/events.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { RequestContextMiddleware } from './observability/request-context.middleware.js';
import { RelayModule } from './relay/relay.module.js';
import { TenantsController } from './tenants/tenants.controller.js';
import { WorkerModule } from './worker/worker.module.js';

@Module({
  imports: [
    ObservabilityModule,
    EndpointsModule,
    EventsModule,
    DeliveriesModule,
    RelayModule,
    WorkerModule,
  ],
  controllers: [AppController, TenantsController],
  providers: [AppService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
