import { Module } from '@nestjs/common';
import { ObservabilityModule } from './observability/observability.module.js';
import { RelayModule } from './relay/relay.module.js';
import { WorkerModule } from './worker/worker.module.js';

@Module({
  imports: [ObservabilityModule, RelayModule, WorkerModule],
})
export class WorkerAppModule {}
