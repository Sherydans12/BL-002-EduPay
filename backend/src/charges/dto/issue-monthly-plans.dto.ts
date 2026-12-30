import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class MonthlyPlanStudentDto {
  @IsInt()
  @Min(1)
  enrollmentId: number;

  /** Monthly amount to bill; 0 only with a full discount. */
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  amount: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  discountId?: number | null;
}

/** Monthly charges of the students of one course (ADR-0035). */
export class IssueMonthlyPlansDto {
  @IsInt()
  @Min(1)
  academicYearId: number;

  @IsInt()
  @Min(1)
  courseId: number;

  @IsInt()
  @Min(1)
  conceptId: number;

  /** Normal monthly amount of the course. */
  @IsInt()
  @Min(50)
  @Max(10_000_000)
  listAmount: number;

  @IsInt()
  @Min(1)
  @Max(12)
  firstMonth: number;

  @IsInt()
  @Min(1)
  @Max(12)
  installments: number;

  /** Up to 28, so every month has that day. */
  @IsInt()
  @Min(1)
  @Max(28)
  dueDay: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((student: MonthlyPlanStudentDto) => student.enrollmentId)
  @ValidateNested({ each: true })
  @Type(() => MonthlyPlanStudentDto)
  students: MonthlyPlanStudentDto[];
}
