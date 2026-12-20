import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type KeyLike,
} from 'jose';

/**
 * Identity simulado para pruebas: genera claves efímeras en el propio test y
 * publica su JWKS en un servidor HTTP local. Jamás usa claves reales.
 */
export const TEST_ISSUER = 'https://identity.test.invalid';
export const TEST_AUDIENCE = 'edupay-bl-executive-api';

export type TestKey = {
  kid: string;
  alg: 'RS256' | 'ES256' | 'EdDSA';
  privateKey: KeyLike;
  publicJwk: JWK;
};

async function createKey(alg: TestKey['alg'], kid: string): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair(alg, {
    extractable: true,
  });
  const publicJwk = await exportJWK(publicKey);
  return {
    kid,
    alg,
    privateKey,
    publicJwk: { ...publicJwk, kid, alg, use: 'sig' },
  };
}

export type TokenClaims = {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  sid?: string;
  jti?: string;
  tenant_id?: string;
  membership_id?: string;
  roles?: string[];
  iat?: number;
  nbf?: number;
  exp?: number;
};

export type IdentityFixture = {
  keys: { rs: TestKey; es: TestKey; ed: TestKey; stranger: TestKey };
  jwksUri: string;
  close: () => Promise<void>;
  /** Firma un token válido por defecto; `undefined` en un claim lo omite. */
  mint: (
    claims: TokenClaims & { tenant_id: string },
    options?: { key?: TestKey; kid?: string },
  ) => Promise<string>;
  /** Token sin firma (`alg: none`). */
  unsigned: (claims: TokenClaims) => string;
  /** Token HS256 con un secreto arbitrario. */
  hmac: (claims: TokenClaims) => Promise<string>;
};

const b64 = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

export async function startIdentityFixture(): Promise<IdentityFixture> {
  const keys = {
    rs: await createKey('RS256', 'test-rs'),
    es: await createKey('ES256', 'test-es'),
    ed: await createKey('EdDSA', 'test-ed'),
    // Misma kid que `rs` pero NO publicada: simula una firma ajena.
    stranger: await createKey('RS256', 'test-rs'),
  };
  const body = JSON.stringify({
    keys: [keys.rs.publicJwk, keys.es.publicJwk, keys.ed.publicJwk],
  });
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(body);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  const { port } = server.address() as AddressInfo;

  const payloadOf = (claims: TokenClaims): Record<string, unknown> => {
    const now = Math.floor(Date.now() / 1000);
    const merged: Record<string, unknown> = {
      iss: TEST_ISSUER,
      aud: TEST_AUDIENCE,
      sub: `user-${randomUUID()}`,
      sid: `session-${randomUUID()}`,
      jti: randomUUID(),
      membership_id: randomUUID(),
      roles: ['DIRECTIVO'],
      iat: now,
      nbf: now,
      exp: now + 300,
      ...claims,
    };
    for (const key of Object.keys(merged)) {
      if (merged[key] === undefined) delete merged[key];
    }
    return merged;
  };

  return {
    keys,
    jwksUri: `http://127.0.0.1:${port}/.well-known/jwks.json`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    mint: (claims, options) => {
      const key = options?.key ?? keys.rs;
      return new SignJWT(payloadOf(claims))
        .setProtectedHeader({ alg: key.alg, kid: options?.kid ?? key.kid })
        .sign(key.privateKey);
    },
    unsigned: (claims) =>
      `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payloadOf(claims))}.`,
    hmac: (claims) =>
      new SignJWT(payloadOf(claims))
        .setProtectedHeader({ alg: 'HS256' })
        .sign(
          new TextEncoder().encode('synthetic-hmac-secret-0123456789abcdef'),
        ),
  };
}
