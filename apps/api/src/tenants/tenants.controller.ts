import { BadRequestException, Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiKeyGuard, hashKey, newKey } from '../auth/api-key.js';
import { db } from '../db/index.js';
import { tenants } from '../db/schema.js';

@Controller('tenants')
export class TenantsController {
  @Post()
  async create(@Body() body: { name?: string }) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) throw new BadRequestException('name is required');

    const apiKey = newKey();
    const [tenant] = await db.insert(tenants)
      .values({ name, apiKeyHash: hashKey(apiKey) })
      .returning({ id: tenants.id, name: tenants.name });
    return { ...tenant, apiKey };
  }

  @Get('me')
  @UseGuards(ApiKeyGuard)
  me(@Req() req: { tenantId: string }) {
    return { tenantId: req.tenantId };
  }
}
