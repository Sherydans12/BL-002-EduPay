import { promises as fs } from 'node:fs';
import * as path from 'node:path';

export type VerifiedLocalBoletaFileResult =
  | { status: 'ok'; filePath: string; size: number }
  | { status: 'invalid_path' }
  | { status: 'not_found' };

export const BOLETA_FILE_URL_REGEX =
  /^(https?:\/\/.+\.pdf(?:\?.*)?|\/uploads\/(?!\.\.)[^/\\]+\.pdf)$/i;

export function resolveUploadDir(uploadDir?: string | null): string {
  const configured = uploadDir?.trim() || 'uploads';
  return path.resolve(process.cwd(), configured);
}

export function isExternalBoletaUrl(value?: string | null): boolean {
  return Boolean(value && /^https?:\/\//i.test(value.trim()));
}

/**
 * Resuelve una ruta local `/uploads/<archivo>` garantizando que permanezca
 * estrictamente contenida dentro de `UPLOAD_DIR` sin traversal ni barras invertidas.
 */
export function resolveLocalBoletaPath(
  boletaFileUrl: string,
  uploadDirSetting?: string | null,
): string | null {
  const normalizedUrl = boletaFileUrl.trim();
  if (
    !normalizedUrl ||
    normalizedUrl.includes('\0') ||
    normalizedUrl.includes('\\') ||
    isExternalBoletaUrl(normalizedUrl)
  ) {
    return null;
  }

  const match = /^\/?uploads\/(.+)$/.exec(normalizedUrl);
  if (!match) {
    return null;
  }

  const relativePath = match[1];
  const segments = relativePath.split('/');
  if (
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..',
    )
  ) {
    return null;
  }

  if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    return null;
  }

  const baseDir = resolveUploadDir(uploadDirSetting);
  const resolved = path.resolve(baseDir, relativePath);
  const rel = path.relative(baseDir, resolved);

  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }

  return resolved;
}

/**
 * Normaliza, verifica existencia en disco y comprueba `realpath` para evitar
 * escapes de directorio incluso mediante enlaces simbólicos.
 */
export async function resolveVerifiedLocalBoletaFile(
  boletaFileUrl: string,
  uploadDirSetting?: string | null,
): Promise<VerifiedLocalBoletaFileResult> {
  const resolved = resolveLocalBoletaPath(boletaFileUrl, uploadDirSetting);
  if (!resolved) {
    return { status: 'invalid_path' };
  }

  const baseDir = resolveUploadDir(uploadDirSetting);

  let realBaseDir: string;
  let realFilePath: string;
  try {
    realBaseDir = await fs.realpath(baseDir);
    realFilePath = await fs.realpath(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'not_found' };
    }
    throw error;
  }

  const realRel = path.relative(realBaseDir, realFilePath);
  if (
    !realRel ||
    realRel === '.' ||
    realRel.startsWith('..') ||
    path.isAbsolute(realRel)
  ) {
    return { status: 'invalid_path' };
  }

  const stat = await fs.stat(realFilePath);
  if (!stat.isFile()) {
    return { status: 'not_found' };
  }

  return {
    status: 'ok',
    filePath: realFilePath,
    size: stat.size,
  };
}

/**
 * Construye un nombre de archivo ASCII seguro para `Content-Disposition: inline`.
 */
export function buildSafeBoletaFilename(
  boletaNumber?: string | null,
  fallbackId?: number,
): string {
  const cleaned = (boletaNumber ?? '')
    .trim()
    .replace(/\.pdf$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);

  if (cleaned) {
    return `boleta-${cleaned}.pdf`;
  }

  return fallbackId != null ? `boleta-${fallbackId}.pdf` : 'boleta.pdf';
}
