import { IsInt, IsOptional, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export const CHARGE_REQUIRED =
  'Elige la cuota que se paga. Si no existe, créala en Setup Financiero.';

export class PaymentAllocationDto {
  @ApiProperty({ description: 'ID del alumno', example: 1 })
  @Type(() => Number)
  @IsInt()
  studentId: number;

  @ApiPropertyOptional({
    description:
      'Se conserva por compatibilidad: manda el concepto de la cuota',
    example: 1,
  })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  conceptId?: number;

  @ApiProperty({
    description: 'Monto asignado a este alumno (CLP)',
    example: 75000,
    minimum: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1, { message: 'El monto por alumno debe ser mayor a 0' })
  amount: number;

  @ApiProperty({
    description: 'ID de la cuota/cargo a amortizar con esta línea',
    example: 12,
  })
  @Type(() => Number)
  @IsInt({ message: CHARGE_REQUIRED })
  chargeId: number;
}
