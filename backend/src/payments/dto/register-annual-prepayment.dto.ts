import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const MANUAL_METHODS = [
  'CASH',
  'DEBIT',
  'CREDIT',
  'CHECK',
  'TRANSFER',
] as const;

/** Multipart sends lists as JSON arrays. */
function toList(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export class RegisterAnnualPrepaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  academicYearId: number;

  @Transform(({ value }: { value: unknown }) => toList(value))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  studentIds: number[];

  /**
   * Discount of each student, in the order of `studentIds`. Without it everyone
   * gets the promotion's. The service checks limits and who can have another.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toList(value))
  @IsArray()
  @IsNumber({}, { each: true })
  discountPercents?: number[];

  /** The same discounts in pesos, for an agreed amount. One list or the other. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toList(value))
  @IsArray()
  @IsInt({ each: true })
  discountAmounts?: number[];

  /** Total confirmed on screen. It never sets the price: a mismatch is a 409. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedAmount: number;

  /**
   * BL-002 does not store who has a reduced fee, nor who authorized a sibling
   * discount: the operator confirms both.
   */
  // Read from the raw body: implicit conversion turns the text "false" into true.
  @Transform(
    ({ obj }: { obj: { regularFeeConfirmed?: unknown } }) =>
      obj.regularFeeConfirmed === true || obj.regularFeeConfirmed === 'true',
  )
  @Equals(true, {
    message:
      'Confirma la mensualidad normal y los descuentos de hermanos autorizados.',
  })
  regularFeeConfirmed: boolean;

  @IsIn(MANUAL_METHODS, { message: 'Medio de pago inválido.' })
  method: (typeof MANUAL_METHODS)[number];

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  paymentDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  boletaNumber?: string;
}
