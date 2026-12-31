import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants } from '../db/schema.js';
import { setContextTenantId } from '../observability/request-context.js';

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
export const newKey = () => `hk_${randomBytes(32).toString('base64url')}`;

@Injectable()
export class ApiKeyGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const [scheme, key] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !key) throw new UnauthorizedException();

    const [tenant] = await db.select({ id: tenants.id }).from(tenants)
      .where(eq(tenants.apiKeyHash, hashKey(key)));
    if (!tenant) throw new UnauthorizedException();

    req.tenantId = tenant.id;
    setContextTenantId(tenant.id);
    return true;
  }
}
