import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { tenantContext } from '../../core/tenant/tenant.context';
import { PrismaService } from '../../prisma/prisma.service';
import { EXECUTIVE_ALLOWED_ROLES } from './executive.constants';
import type { ExecutiveRequest } from './executive.types';
import { IdentityAccessTokenVerifier } from './identity-access-token-verifier';

function deny(code: string): ForbiddenException {
  return new ForbiddenException({
    code,
    message: 'No tienes acceso al namespace ejecutivo',
  });
}

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Guard exclusivo del namespace /api/integrations/executive/v1/*. Valida el
 * JWT de EduPay Identity, resuelve el tenant local por TenantCanonicalMapping
 * (fail-closed) y fija el contexto de tenant antes de cualquier consulta de
 * negocio. Nunca debe usarse en controladores administrativos.
 */
@Injectable()
export class IdentityJwksReadGuard implements CanActivate {
  constructor(
    private readonly verifier: IdentityAccessTokenVerifier,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ExecutiveRequest>();
    const token = this.bearerToken(request);
    const claims = await this.verifier.verify(token);

    if (!claims.roles.some((role) => EXECUTIVE_ALLOWED_ROLES.has(role))) {
      throw deny('EXECUTIVE_ROLE_NOT_ALLOWED');
    }

    // TenantCanonicalMapping es un modelo de sistema: no recibe filtro de tenant.
    const mapping = await this.prisma.tenantCanonicalMapping.findUnique({
      where: { canonicalTenantId: claims.canonicalTenantId },
      select: {
        tenantId: true,
        tenant: { select: { id: true, isActive: true } },
      },
    });
    if (!mapping?.tenant || mapping.tenant.isActive !== true) {
      throw deny('EXECUTIVE_TENANT_NOT_AVAILABLE');
    }

    // El selector de tenant jamás otorga acceso: solo puede coincidir.
    const selector = request.headers['x-tenant-id'];
    if (selector !== undefined) {
      const value = Array.isArray(selector) ? selector.join(',') : selector;
      if (value.trim() !== mapping.tenantId) {
        throw deny('EXECUTIVE_TENANT_MISMATCH');
      }
    }

    const store = tenantContext.getStore();
    if (!store) throw deny('EXECUTIVE_TENANT_CONTEXT_UNAVAILABLE');
    store.tenantId = mapping.tenantId;
    store.isSuperAdmin = false;

    request.executivePrincipal = {
      sub: claims.sub,
      sid: claims.sid,
      jti: claims.jti,
      membershipId: claims.membershipId,
      canonicalTenantId: claims.canonicalTenantId,
      localTenantId: mapping.tenantId,
      roles: claims.roles,
    };
    request.executiveRequestId = this.requestId(request);
    return true;
  }

  private bearerToken(request: ExecutiveRequest): string {
    const header = request.headers.authorization;
    const match =
      typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!match) {
      throw new UnauthorizedException({
        code: 'EXECUTIVE_MISSING_TOKEN',
        message: 'Se requiere un access token válido',
      });
    }
    return match[1];
  }

  private requestId(request: ExecutiveRequest): string {
    const supplied = request.headers['x-correlation-id'];
    return typeof supplied === 'string' && SAFE_REQUEST_ID.test(supplied)
      ? supplied
      : randomUUID();
  }
}
