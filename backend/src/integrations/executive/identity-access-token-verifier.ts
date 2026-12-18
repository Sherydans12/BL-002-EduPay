import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import {
  ExecutiveConfigService,
  type ExecutiveVerifierOptions,
} from './executive-config.service';
import { EXECUTIVE_MAX_TOKEN_LIFETIME_SECONDS } from './executive.constants';
import type { IdentityExecutiveClaims } from './executive.types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_OPAQUE_LENGTH = 255;

function invalidToken(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'EXECUTIVE_INVALID_TOKEN',
    message: 'The access token is invalid.',
  });
}

function opaque(value: unknown): string | null {
  return typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_OPAQUE_LENGTH
    ? value
    : null;
}

/**
 * Valida un access token de EduPay Identity contra su JWKS público (ADR-0031).
 * No decide autorización: solo entrega claims confiables y bien formados.
 */
@Injectable()
export class IdentityAccessTokenVerifier {
  private keySet?: {
    uri: string;
    cacheMaxAgeMs: number;
    cooldownMs: number;
    timeoutMs: number;
    resolver: ReturnType<typeof createRemoteJWKSet>;
  };

  constructor(private readonly config: ExecutiveConfigService) {}

  async verify(token: string): Promise<IdentityExecutiveClaims> {
    const options = this.config.verifierOptions();
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.resolver(options), {
        algorithms: options.algorithms,
        audience: options.audience,
        clockTolerance: options.clockToleranceSeconds,
        issuer: options.issuer,
        maxTokenAge: `${EXECUTIVE_MAX_TOKEN_LIFETIME_SECONDS} seconds`,
        requiredClaims: [
          'aud',
          'exp',
          'iat',
          'iss',
          'jti',
          'nbf',
          'sid',
          'sub',
        ],
      }));
    } catch {
      throw invalidToken();
    }
    return this.parseClaims(payload);
  }

  private parseClaims(payload: JWTPayload): IdentityExecutiveClaims {
    const { iat, exp, nbf } = payload;
    if (
      !Number.isInteger(iat) ||
      !Number.isInteger(exp) ||
      !Number.isInteger(nbf) ||
      (exp as number) <= (iat as number) ||
      (exp as number) - (iat as number) > EXECUTIVE_MAX_TOKEN_LIFETIME_SECONDS
    ) {
      throw invalidToken();
    }

    const sub = opaque(payload.sub);
    const sid = opaque(payload.sid);
    const jti = opaque(payload.jti);
    const membershipId = payload.membership_id;
    const tenantId = payload.tenant_id;
    const roles = payload.roles;

    if (
      !sub ||
      !sid ||
      !jti ||
      typeof membershipId !== 'string' ||
      !UUID.test(membershipId) ||
      typeof tenantId !== 'string' ||
      !UUID.test(tenantId) ||
      !Array.isArray(roles) ||
      roles.length === 0 ||
      roles.some((role) => !opaque(role)) ||
      new Set(roles).size !== roles.length
    ) {
      throw invalidToken();
    }

    return {
      sub,
      sid,
      jti,
      membershipId: membershipId.toLowerCase(),
      canonicalTenantId: tenantId.toLowerCase(),
      roles: roles as string[],
    };
  }

  private resolver(
    options: ExecutiveVerifierOptions,
  ): ReturnType<typeof createRemoteJWKSet> {
    const current = this.keySet;
    if (
      current &&
      current.uri === options.jwksUri &&
      current.cacheMaxAgeMs === options.jwksCacheMaxAgeMs &&
      current.cooldownMs === options.jwksCooldownMs &&
      current.timeoutMs === options.jwksTimeoutMs
    ) {
      return current.resolver;
    }
    const resolver = createRemoteJWKSet(new URL(options.jwksUri), {
      cacheMaxAge: options.jwksCacheMaxAgeMs,
      cooldownDuration: options.jwksCooldownMs,
      timeoutDuration: options.jwksTimeoutMs,
    });
    this.keySet = {
      uri: options.jwksUri,
      cacheMaxAgeMs: options.jwksCacheMaxAgeMs,
      cooldownMs: options.jwksCooldownMs,
      timeoutMs: options.jwksTimeoutMs,
      resolver,
    };
    return resolver;
  }
}
