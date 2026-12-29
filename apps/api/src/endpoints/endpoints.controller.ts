import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../auth/api-key.js';
import { CreateEndpointDto, UpdateEndpointDto } from './endpoint.dto.js';
import { EndpointsService } from './endpoints.service.js';

type TenantRequest = { tenantId: string };

@Controller('endpoints')
@UseGuards(ApiKeyGuard)
export class EndpointsController {
  constructor(private readonly service: EndpointsService) {}

  @Post()
  create(@Req() req: TenantRequest, @Body() dto: CreateEndpointDto) {
    return this.service.create(req.tenantId, dto);
  }

  @Get()
  list(@Req() req: TenantRequest) {
    return this.service.list(req.tenantId);
  }

  @Get(':id')
  get(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(req.tenantId, id);
  }

  @Patch(':id')
  update(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEndpointDto,
  ) {
    return this.service.update(req.tenantId, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  disable(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.disable(req.tenantId, id);
  }
}
