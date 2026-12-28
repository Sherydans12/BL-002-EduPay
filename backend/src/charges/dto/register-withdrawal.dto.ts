import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsInt,
  IsString,
  Length,
  Matches,
  Min,
} from 'class-validator';

export class RegisterWithdrawalDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  withdrawalDate: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(5, 500)
  reason: string;

  /** Unpaid charges to cancel; empty when the student leaves without debt. */
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  chargeIds: number[];

  /** Total the operator confirmed on screen; a different balance is a 409. */
  @IsInt()
  @Min(0)
  expectedAmount: number;
}
