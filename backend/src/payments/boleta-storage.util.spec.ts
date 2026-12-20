import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildSafeBoletaFilename,
  isExternalBoletaUrl,
  resolveLocalBoletaPath,
  resolveVerifiedLocalBoletaFile,
} from './boleta-storage.util';

describe('boleta-storage.util', () => {
  let tempRoot: string;
  let uploadDir: string;
  let outsideFile: string;
  let insidePdf: string;

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'edupay-boleta-util-'));
    uploadDir = path.join(tempRoot, 'uploads');
    await fs.mkdir(uploadDir, { recursive: true });

    outsideFile = path.join(tempRoot, 'secret.pdf');
    insidePdf = path.join(
      uploadDir,
      '550e8400-e29b-41d4-a716-446655440000.pdf',
    );
    await fs.writeFile(outsideFile, '%PDF-1.4\noutside\n%%EOF\n');
    await fs.writeFile(insidePdf, '%PDF-1.4\nvalid-boleta\n%%EOF\n');
  });

  afterAll(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  describe('isExternalBoletaUrl', () => {
    it('detecta URLs http y https', () => {
      expect(isExternalBoletaUrl('https://archivos.ejemplo.cl/b.pdf')).toBe(
        true,
      );
      expect(isExternalBoletaUrl('http://archivos.ejemplo.cl/b.pdf')).toBe(
        true,
      );
      expect(isExternalBoletaUrl('/uploads/boleta.pdf')).toBe(false);
      expect(isExternalBoletaUrl(null)).toBe(false);
    });
  });

  describe('resolveLocalBoletaPath', () => {
    it('resuelve una ruta /uploads/<uuid>.pdf válida dentro de UPLOAD_DIR', () => {
      const resolved = resolveLocalBoletaPath(
        '/uploads/550e8400-e29b-41d4-a716-446655440000.pdf',
        uploadDir,
      );
      expect(resolved).toBe(insidePdf);
    });

    it.each([
      '/uploads/../secret.pdf',
      '/uploads/../../etc/passwd',
      '/uploads/sub/../../secret.pdf',
      '/uploads/..\\secret.pdf',
      '/uploads/foo\\bar.pdf',
      '/uploads/boleta\0.pdf',
      '/uploads/',
      '/uploads/.',
      '/uploads/..',
      '/uploads-evil/secret.pdf',
      '/etc/passwd',
      'secret.pdf',
      'https://archivos.ejemplo.cl/boleta.pdf',
      '',
    ])('rechaza intento de path traversal o ruta inválida: %s', (candidate) => {
      expect(resolveLocalBoletaPath(candidate, uploadDir)).toBeNull();
    });
  });

  describe('resolveVerifiedLocalBoletaFile', () => {
    it('retorna ok con tamaño y ruta real para un PDF existente dentro de UPLOAD_DIR', async () => {
      const result = await resolveVerifiedLocalBoletaFile(
        '/uploads/550e8400-e29b-41d4-a716-446655440000.pdf',
        uploadDir,
      );
      expect(result.status).toBe('ok');
      if (result.status === 'ok') {
        expect(path.basename(result.filePath)).toBe(
          '550e8400-e29b-41d4-a716-446655440000.pdf',
        );
        expect(result.size).toBeGreaterThan(0);
      }
    });

    it('retorna not_found cuando el archivo no existe en disco', async () => {
      const result = await resolveVerifiedLocalBoletaFile(
        '/uploads/00000000-0000-4000-8000-000000000000.pdf',
        uploadDir,
      );
      expect(result).toEqual({ status: 'not_found' });
    });

    it('retorna invalid_path ante traversal aunque el archivo externo exista', async () => {
      const result = await resolveVerifiedLocalBoletaFile(
        '/uploads/../secret.pdf',
        uploadDir,
      );
      expect(result).toEqual({ status: 'invalid_path' });
    });

    it('rechaza un archivo cuya ruta real escapa de UPLOAD_DIR (symlink)', async () => {
      const realBase = await fs.realpath(uploadDir);
      const realOutside = await fs.realpath(outsideFile);
      const realpathSpy = jest
        .spyOn(fs, 'realpath')
        .mockResolvedValueOnce(realBase)
        .mockResolvedValueOnce(realOutside);

      try {
        const result = await resolveVerifiedLocalBoletaFile(
          '/uploads/550e8400-e29b-41d4-a716-446655440000.pdf',
          uploadDir,
        );
        expect(result).toEqual({ status: 'invalid_path' });
      } finally {
        realpathSpy.mockRestore();
      }
    });
  });

  describe('buildSafeBoletaFilename', () => {
    it('construye nombre seguro desde el número de boleta y sanitiza caracteres peligrosos', () => {
      expect(buildSafeBoletaFilename('BOL-00587', 10)).toBe(
        'boleta-BOL-00587.pdf',
      );
      expect(buildSafeBoletaFilename('123"\r\nX-Injected: 1', 10)).toBe(
        'boleta-123-X-Injected-1.pdf',
      );
      expect(buildSafeBoletaFilename('../../../etc/passwd', 10)).toBe(
        'boleta-etc-passwd.pdf',
      );
      expect(buildSafeBoletaFilename(null, 42)).toBe('boleta-42.pdf');
      expect(buildSafeBoletaFilename('   ', undefined)).toBe('boleta.pdf');
    });
  });
});
