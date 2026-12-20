import { IsOptional, IsString, Matches } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { BOLETA_FILE_URL_REGEX } from '../boleta-storage.util';

export class AttachBoletaDto {
  @ApiPropertyOptional({
    description:
      'URL pública HTTP(S) de la boleta PDF. Se puede enviar en lugar del archivo multipart.',
    example: 'https://archivos.ejemplo.cl/boletas/BOL-00587.pdf',
  })
  @IsOptional()
  @IsString()
  @Matches(BOLETA_FILE_URL_REGEX, {
    message:
      'boletaFileUrl debe ser una URL HTTP(S) o una ruta /uploads que apunte a un PDF',
  })
  boletaFileUrl?: string;
}
