import { Module } from '@nestjs/common';
import { WorkerModule } from '../worker/worker.module.js';
import { EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';

@Module({
  imports: [WorkerModule],
  controllers: [EventsController],
  providers: [EventsService],
})
export class EventsModule {}
