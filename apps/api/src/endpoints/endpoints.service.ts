import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { endpoints } from '../db/schema.js';
import { CreateEndpointDto, UpdateEndpointDto } from './endpoint.dto.js';
import { encryptSecret, generateSecret } from './secret.js';
import { assertSafeUrl } from './url-safety.js';

const fields = { id: endpoints.id, url: endpoints.url, enabled: endpoints.enabled };
const updateKeys = new Set(['url', 'enabled']);

@Injectable()
export class EndpointsService {
  private owned(tenantId: string, id: string) {
    return and(eq(endpoints.id, id), eq(endpoints.tenantId, tenantId));
  }

  async create(tenantId: string, dto: CreateEndpointDto) {
    const url = await assertSafeUrl(dto?.url);
    const secret = generateSecret();
    const [row] = await db.insert(endpoints)
      .values({ tenantId, url, secret: encryptSecret(secret) })
      .returning(fields);
    return { ...row, secret };
  }

  list(tenantId: string) {
    return db.select(fields).from(endpoints).where(eq(endpoints.tenantId, tenantId));
  }

  async get(tenantId: string, id: string) {
    const [row] = await db.select(fields).from(endpoints).where(this.owned(tenantId, id));
    if (!row) throw new NotFoundException();
    return row;
  }

  async update(tenantId: string, id: string, dto: UpdateEndpointDto) {
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)) {
      throw new BadRequestException('request body must be an object');
    }
    if (Object.keys(dto).some((key) => !updateKeys.has(key))) {
      throw new BadRequestException('only url and enabled can be updated');
    }
    const hasUrl = Object.hasOwn(dto, 'url');
    const hasEnabled = Object.hasOwn(dto, 'enabled');
    if (!hasUrl && !hasEnabled) throw new BadRequestException('url or enabled is required');
    if (hasEnabled && typeof dto.enabled !== 'boolean') {
      throw new BadRequestException('enabled must be a boolean');
    }

    const values: { url?: string; enabled?: boolean } = {};
    if (hasUrl) values.url = await assertSafeUrl(dto.url);
    if (hasEnabled) values.enabled = dto.enabled;
    const [row] = await db.update(endpoints).set(values)
      .where(this.owned(tenantId, id)).returning(fields);
    if (!row) throw new NotFoundException();
    return row;
  }

  async disable(tenantId: string, id: string) {
    const [row] = await db.update(endpoints).set({ enabled: false })
      .where(this.owned(tenantId, id)).returning({ id: endpoints.id });
    if (!row) throw new NotFoundException();
  }
}
