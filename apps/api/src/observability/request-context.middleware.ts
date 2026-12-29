import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from './metrics.service.js';
import {
  createTraceContext,
  formatTraceparent,
  getRequestContext,
  runWithContext,
} from './request-context.js';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  constructor(private readonly metrics: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const start = performance.now();
    const ctx = createTraceContext(
      req.header('traceparent'),
      req.header('x-request-id'),
    );

    res.setHeader('x-request-id', ctx.requestId);
    res.setHeader('traceparent', formatTraceparent(ctx));

    runWithContext(ctx, () => {
      res.on('finish', () => {
        const durationMs = Math.round((performance.now() - start) * 100) / 100;
        const path = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
        this.metrics.inc('hookrelay_http_requests_total', {
          method: req.method,
          status: String(res.statusCode),
        });
        this.metrics.observeHttpLatency(durationMs);

        if (path !== '/health/live' && path !== '/metrics') {
          this.logger.log({
            msg: 'http_request',
            method: req.method,
            path,
            statusCode: res.statusCode,
            durationMs,
            tenantId: getRequestContext()?.tenantId,
          });
        }
      });
      next();
    });
  }
}
