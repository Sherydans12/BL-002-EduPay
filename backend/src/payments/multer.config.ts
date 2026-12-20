import { BadRequestException } from '@nestjs/common';
import * as fs from 'node:fs';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { v4 as uuid } from 'uuid';
import { resolveUploadDir } from './boleta-storage.util';

export const multerConfig = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      try {
        const uploadDir = resolveUploadDir(process.env.UPLOAD_DIR);
        fs.mkdirSync(uploadDir, { recursive: true });
        cb(null, uploadDir);
      } catch (error) {
        cb(error as Error, '');
      }
    },
    filename: (_req, file, cb) => {
      const ext = extname(file.originalname) || '.pdf';
      const uniqueName = `${uuid()}${ext}`;
      cb(null, uniqueName);
    },
  }),
  fileFilter: (
    _req: any,
    file: Express.Multer.File,
    cb: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(
        new BadRequestException(
          `Tipo de archivo no permitido: "${file.mimetype}". Solo se aceptan archivos PDF (application/pdf).`,
        ),
        false,
      );
    }
  },
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
  },
};
