import { Module } from '@nestjs/common';
import { DeliverySweeperService } from './delivery-sweeper.service.js';
import { DeliveryWorkerService } from './delivery-worker.service.js';
import { TenantRateLimiter } from './tenant-rate-limiter.js';

@Module({
  providers: [TenantRateLimiter, DeliveryWorkerService, DeliverySweeperService],
  exports: [TenantRateLimiter, DeliveryWorkerService, DeliverySweeperService],
})
export class WorkerModule {}
