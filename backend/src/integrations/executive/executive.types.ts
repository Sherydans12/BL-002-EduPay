import type { Request } from 'express';

/** Identidad ya validada (firma, claims, rol, mapping y tenant activo). */
export type ExecutivePrincipal = {
  readonly sub: string;
  readonly sid: string;
  readonly jti: string;
  readonly membershipId: string;
  readonly canonicalTenantId: string;
  /** Tenant local de BL-002 resuelto por TenantCanonicalMapping. */
  readonly localTenantId: string;
  readonly roles: readonly string[];
};

export type ExecutiveRequest = Request & {
  executivePrincipal?: ExecutivePrincipal;
  executiveRequestId?: string;
};

/** Claims de Identity ya estructuralmente validados. */
export type IdentityExecutiveClaims = {
  readonly sub: string;
  readonly sid: string;
  readonly jti: string;
  readonly membershipId: string;
  readonly canonicalTenantId: string;
  readonly roles: readonly string[];
};
