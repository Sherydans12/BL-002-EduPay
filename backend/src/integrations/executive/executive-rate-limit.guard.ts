import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { EXECUTIVE_LOOKUP_REQUESTS_PER_MINUTE } from './executive.constants';
import type { ExecutiveRequest } from './executive.types';

type Window = { startedAt: number; count: number };
const WINDOW_MS = 60_000;
const SWEEP_THRESHOLD = 1_000;

/**
 * Límite dedicado del lookup por RUT: ventana fija por tenant y actor. Corre
 * después de IdentityJwksReadGuard, por lo que la identidad ya es confiable.
 */
@Injectable()
export class ExecutiveLookupRateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, Window>();

  canActivate(context: ExecutionContext): boolean {
    const principal = context
      .switchToHttp()
      .getRequest<ExecutiveRequest>().executivePrincipal;
    if (!principal) return false;

    const now = Date.now();
    this.sweep(now);
    const key = `${principal.localTenantId}:${principal.sub}`;
    const current = this.windows.get(key);
    const window: Window =
      !current || now - current.startedAt >= WINDOW_MS
        ? { startedAt: now, count: 0 }
        : current;
    window.count += 1;
    this.windows.set(key, window);

    if (window.count > EXECUTIVE_LOOKUP_REQUESTS_PER_MINUTE) {
      throw new HttpException(
        {
          code: 'EXECUTIVE_RATE_LIMITED',
          message: 'Demasiadas búsquedas; intenta nuevamente en un minuto',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }

  private sweep(now: number): void {
    if (this.windows.size < SWEEP_THRESHOLD) return;
    for (const [key, window] of this.windows) {
      if (now - window.startedAt >= WINDOW_MS) this.windows.delete(key);
    }
  }
}
