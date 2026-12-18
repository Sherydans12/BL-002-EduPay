/** Roles de membership de Identity autorizados a leer el namespace ejecutivo. */
export const EXECUTIVE_ALLOWED_ROLES: ReadonlySet<string> = new Set([
  'DIRECTIVO',
  'TENANT_ADMIN',
]);

/** Algoritmos asimétricos aceptados (ADR-0031 §1.4). Nunca HS* ni `none`. */
export const EXECUTIVE_ALLOWED_ALGORITHMS: ReadonlySet<string> = new Set([
  'RS256',
  'ES256',
  'EdDSA',
]);

export const EXECUTIVE_DEFAULT_AUDIENCE = 'edupay-bl-executive-api';
export const EXECUTIVE_MAX_TOKEN_LIFETIME_SECONDS = 600;
export const EXECUTIVE_MAX_CLOCK_SKEW_SECONDS = 30;

/** Husos y límites de paginación compartidos por los endpoints. */
export const EXECUTIVE_TIME_ZONE = 'America/Santiago';
export const EXECUTIVE_DEFAULT_LIMIT = 50;
export const EXECUTIVE_MAX_LIMIT = 100;
export const EXECUTIVE_MAX_SEARCH_TOKENS = 6;
export const EXECUTIVE_LOOKUP_MAX_RESULTS = 5;
export const EXECUTIVE_LOOKUP_REQUESTS_PER_MINUTE = 30;
