import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ExecutiveConfigService } from './executive-config.service';

function configWith(values: Record<string, string | undefined>) {
  return new ExecutiveConfigService({
    get: (name: string) => values[name],
  } as unknown as ConfigService);
}

const VALID = {
  IDENTITY_JWKS_URI: 'https://identity.example.invalid/.well-known/jwks.json',
  IDENTITY_ISSUER: 'https://identity.example.invalid',
};

describe('ExecutiveConfigService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('aplica los valores por defecto del ADR-0031', () => {
    expect(configWith(VALID).verifierOptions()).toEqual({
      jwksUri: VALID.IDENTITY_JWKS_URI,
      issuer: VALID.IDENTITY_ISSUER,
      audience: 'edupay-bl-executive-api',
      algorithms: ['RS256', 'ES256', 'EdDSA'],
      clockToleranceSeconds: 5,
      jwksCacheMaxAgeMs: 600_000,
      jwksCooldownMs: 30_000,
      jwksTimeoutMs: 5_000,
    });
  });

  it('es fail-closed: sin variables obligatorias responde 503', () => {
    expect(() => configWith({}).verifierOptions()).toThrow(
      ServiceUnavailableException,
    );
    expect(() =>
      configWith({
        IDENTITY_JWKS_URI: VALID.IDENTITY_JWKS_URI,
      }).verifierOptions(),
    ).toThrow(ServiceUnavailableException);
  });

  it.each([
    ['algoritmo simétrico', { IDENTITY_JWT_ALGORITHMS: 'RS256,HS256' }],
    ['algoritmo none', { IDENTITY_JWT_ALGORITHMS: 'none' }],
    ['tolerancia de reloj excesiva', { IDENTITY_CLOCK_SKEW_SECONDS: '31' }],
    ['tolerancia de reloj negativa', { IDENTITY_CLOCK_SKEW_SECONDS: '-1' }],
    ['tiempo de espera no numérico', { IDENTITY_JWKS_TIMEOUT_MS: 'rápido' }],
    ['URI inválida', { IDENTITY_JWKS_URI: 'no es una url' }],
    ['protocolo no HTTP', { IDENTITY_JWKS_URI: 'file:///jwks.json' }],
  ])('rechaza %s', (_label, override) => {
    expect(() =>
      configWith({ ...VALID, ...override }).verifierOptions(),
    ).toThrow(ServiceUnavailableException);
  });

  it('exige HTTPS en producción y permite HTTP solo fuera de ella', () => {
    const insecure = {
      ...VALID,
      IDENTITY_JWKS_URI: 'http://127.0.0.1:3106/jwks',
    };
    expect(() =>
      configWith({ ...insecure, NODE_ENV: 'production' }).verifierOptions(),
    ).toThrow(ServiceUnavailableException);
    expect(
      configWith({ ...insecure, NODE_ENV: 'test' }).verifierOptions(),
    ).toMatchObject({
      jwksUri: 'http://127.0.0.1:3106/jwks',
    });
  });

  it('acepta una lista explícita de algoritmos asimétricos', () => {
    expect(
      configWith({
        ...VALID,
        IDENTITY_JWT_ALGORITHMS: ' ES256 , EdDSA ',
      }).verifierOptions().algorithms,
    ).toEqual(['ES256', 'EdDSA']);
  });
});
