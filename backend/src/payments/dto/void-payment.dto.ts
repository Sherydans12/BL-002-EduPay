import { ApiProperty } from '@nestjs/swagger';

import { IsReason } from '../../common/decorators/is-reason.decorator';

export class VoidPaymentDto {
  @ApiProperty({
    description: 'Por qué se anula el pago',
    example: 'Se registró dos veces',
  })
  @IsReason('Indica el motivo de la anulación (al menos 5 caracteres).')
  reason: string;
}
