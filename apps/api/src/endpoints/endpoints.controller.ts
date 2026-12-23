import { Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { ApiKeyGuard } from '../auth/api-key.js';
import { db } from '../db/index.js';
import { endpoints } from '../db/schema.js';
import { assertPublicUrl, encrypt } from './security.js';

const publicFields = { id: endpoints.id, url: endpoints.url, enabled: endpoints.enabled };
type Req_ = { tenantId: string };

@Controller('endpoints')
@UseGuards(ApiKeyGuard)
export class EndpointsController {
  @Post()
  async create(@Req() req: Req_, @Body() body: { url?: string }) {
    const url = await assertPublicUrl(body?.url);
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    const [row] = await db.insert(endpoints)
      .values({ tenantId: req.tenantId, url, secret: encrypt(secret) })
      .returning(publicFields);
    return { ...row, secret };
  }

  @Get()
  list(@Req() req: Req_) {
    return db.select(publicFields).from(endpoints).where(eq(endpoints.tenantId, req.tenantId));
  }

  @Delete(':id')
  async disable(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    const [row] = await db.update(endpoints).set({ enabled: false })
      .where(and(eq(endpoints.id, id), eq(endpoints.tenantId, req.tenantId)))
      .returning(publicFields);
    if (!row) throw new NotFoundException();
    return row;
  }
}
