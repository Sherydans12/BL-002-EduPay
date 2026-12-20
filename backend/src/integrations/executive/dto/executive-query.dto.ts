import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  EXECUTIVE_DEFAULT_LIMIT,
  EXECUTIVE_MAX_LIMIT,
} from '../executive.constants';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class AcademicYearQueryDto {
  @IsUUID()
  canonicalAcademicYearId!: string;
}

export class PagedYearQueryDto extends AcademicYearQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EXECUTIVE_MAX_LIMIT)
  limit: number = EXECUTIVE_DEFAULT_LIMIT;
}

export class EnrollmentSummaryQueryDto extends PagedYearQueryDto {}

export class GuardianListQueryDto extends PagedYearQueryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  search?: string;

  @IsOptional()
  @IsIn(['true'])
  onlyOverdue?: 'true';

  @IsOptional()
  @IsIn(['true'])
  includeTotal?: 'true';
}

export class DelinquentsQueryDto extends PagedYearQueryDto {
  @IsOptional()
  @IsUUID()
  canonicalCourseId?: string;

  @IsOptional()
  @IsIn(['overdueAmount', 'oldestDueDate'])
  sortBy: 'overdueAmount' | 'oldestDueDate' = 'overdueAmount';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';

  @IsOptional()
  @IsIn(['true'])
  includeTotal?: 'true';
}

export class StudentFinancialSummaryQueryDto extends AcademicYearQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EXECUTIVE_MAX_LIMIT)
  chargesLimit: number = EXECUTIVE_DEFAULT_LIMIT;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  paymentsCursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  paymentsLimit: number = 20;
}

export class GuardianLookupDto {
  /** Se valida sin eco: ningún mensaje de error incluye el valor recibido. */
  @IsString()
  @MinLength(2)
  @MaxLength(20)
  rut!: string;

  @IsOptional()
  @IsUUID()
  canonicalAcademicYearId?: string;
}
