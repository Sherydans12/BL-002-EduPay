import {
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EXECUTIVE_ALLOWED_ALGORITHMS,
  EXECUTIVE_DEFAULT_AUDIENCE,
  EXECUTIVE_MAX_CLOCK_SKEW_SECONDS,
} from './executive.constants';

export type ExecutiveVerifierOptions = {
  readonly jwksUri: string;
  readonly issuer: string;
  readonly audience: string;
  readonly algorithms: string[];
  readonly clockToleranceSeconds: number;
  readonly jwksCacheMaxAgeMs: number;
  readonly jwksCooldownMs: number;
  readonly jwksTimeoutMs: number;
};

const NOT_CONFIGURED = {
  statusCode: HttpStatus.SERVICE_UNAVAILABLE,
  code: 'EXECUTIVE_NOT_CONFIGURED',
  message: 'El namespace ejecutivo no está configurado',
};

/**
 * Lee y valida las variables IDENTITY_* del namespace ejecutivo. Es lazy y
 * fail-closed: sin configuración válida responde 503 y el resto de BL-002
 * sigue arrancando y operando sin cambios.
 */
@Injectable()
export class ExecutiveConfigService {
  private readonly logger = new Logger(ExecutiveConfigService.name);
  private cached?: { signature: string; options: ExecutiveVerifierOptions };

  constructor(private readonly config: ConfigService) {}

  verifierOptions(): ExecutiveVerifierOptions {
    const raw = {
      jwksUri: this.text('IDENTITY_JWKS_URI'),
      issuer: this.text('IDENTITY_ISSUER'),
      audience:
        this.text('IDENTITY_EXECUTIVE_AUDIENCE') ?? EXECUTIVE_DEFAULT_AUDIENCE,
      algorithms: this.text('IDENTITY_JWT_ALGORITHMS'),
      skew: this.text('IDENTITY_CLOCK_SKEW_SECONDS'),
      cacheMaxAge: this.text('IDENTITY_JWKS_CACHE_MAX_AGE_MS'),
      cooldown: this.text('IDENTITY_JWKS_COOLDOWN_MS'),
      timeout: this.text('IDENTITY_JWKS_TIMEOUT_MS'),
      production: this.text('NODE_ENV') === 'production',
    };
    const signature = JSON.stringify(raw);
    if (this.cached?.signature === signature) return this.cached.options;

    const options = this.parse(raw);
    this.cached = { signature, options };
    return options;
  }

  private parse(raw: {
    jwksUri: string | undefined;
    issuer: string | undefined;
    audience: string;
    algorithms: string | undefined;
    skew: string | undefined;
    cacheMaxAge: string | undefined;
    cooldown: string | undefined;
    timeout: string | undefined;
    production: boolean;
  }): ExecutiveVerifierOptions {
    if (!raw.jwksUri || !raw.issuer) this.fail('missing-required-variable');

    let uri: URL;
    try {
      uri = new URL(raw.jwksUri);
    } catch {
      return this.fail('invalid-jwks-uri');
    }
    const secure = uri.protocol === 'https:';
    if (!secure && (raw.production || uri.protocol !== 'http:')) {
      this.fail('jwks-uri-must-be-https');
    }

    const algorithms = (raw.algorithms ?? 'RS256,ES256,EdDSA')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      algorithms.length === 0 ||
      algorithms.some((value) => !EXECUTIVE_ALLOWED_ALGORITHMS.has(value))
    ) {
      this.fail('invalid-algorithms');
    }

    return {
      jwksUri: uri.toString(),
      issuer: raw.issuer,
      audience: raw.audience,
      algorithms,
      clockToleranceSeconds: this.integer(
        raw.skew,
        5,
        0,
        EXECUTIVE_MAX_CLOCK_SKEW_SECONDS,
      ),
      jwksCacheMaxAgeMs: this.integer(
        raw.cacheMaxAge,
        600_000,
        1_000,
        86_400_000,
      ),
      jwksCooldownMs: this.integer(raw.cooldown, 30_000, 0, 600_000),
      jwksTimeoutMs: this.integer(raw.timeout, 5_000, 100, 30_000),
    };
  }

  private integer(
    value: string | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      this.fail('invalid-numeric-variable');
    }
    return parsed;
  }

  private text(name: string): string | undefined {
    const value = this.config.get<string>(name)?.trim();
    return value ? value : undefined;
  }

  /** Registra solo la categoría: nunca valores de configuración. */
  private fail(category: string): never {
    this.logger.error({ event: 'EXECUTIVE_CONFIGURATION_INVALID', category });
    throw new ServiceUnavailableException(NOT_CONFIGURED);
  }
}
