import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiKeyGuard } from '../auth/api-key.js';
import { TenantRateLimiter } from '../worker/tenant-rate-limiter.js';
import { CreateEventDto } from './event.dto.js';
import { EventsService } from './events.service.js';

type TenantRequest = { tenantId: string };

@Controller('events')
@UseGuards(ApiKeyGuard)
export class EventsController {
  constructor(
    private readonly service: EventsService,
    private readonly rateLimiter: TenantRateLimiter,
  ) {}

  @Post()
  @HttpCode(202)
  async create(
    @Req() req: TenantRequest,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: CreateEventDto,
  ) {
    if (!key || key.trim().length === 0 || key.length > 255) {
      throw new BadRequestException('Idempotency-Key header is required (max 255 chars)');
    }
    const rl = await this.rateLimiter.consume(req.tenantId, 'ingest');
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))));
      throw new HttpException('Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.service.ingest(req.tenantId, key, dto);
  }

  @Get()
  list(
    @Req() req: TenantRequest,
    @Query('type') type?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.list(req.tenantId, {
      type,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get(':id')
  get(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(req.tenantId, id);
  }
}
