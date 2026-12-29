import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../auth/api-key.js';
import { DeliveriesService } from './deliveries.service.js';

type TenantRequest = { tenantId: string };

@Controller('deliveries')
@UseGuards(ApiKeyGuard)
export class DeliveriesController {
  constructor(private readonly service: DeliveriesService) {}

  @Get()
  list(
    @Req() req: TenantRequest,
    @Query('status') status?: string,
    @Query('eventId') eventId?: string,
    @Query('endpointId') endpointId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.list(req.tenantId, {
      status,
      eventId,
      endpointId,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get(':id')
  get(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(req.tenantId, id);
  }

  @Post(':id/replay')
  @HttpCode(202)
  replay(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.replay(req.tenantId, id);
  }
}
