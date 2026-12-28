import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ChargesService } from './charges.service';
import { StudentWithdrawalsService } from './student-withdrawals.service';
import { RegisterWithdrawalDto } from './dto/register-withdrawal.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import {
  IssueEnrollmentFeesDto,
  PreviewEnrollmentFeesDto,
  SetupFinancialPlanDto,
  UpdateFinancialPlanDto,
} from './dto/create-charge.dto';

@Controller('charges')
export class ChargesController {
  constructor(
    private readonly chargesService: ChargesService,
    private readonly withdrawalsService: StudentWithdrawalsService,
  ) {}

  /** ADR-0032: what a withdrawal would cancel, and the ones registered. */
  @Get('withdrawals/:studentId')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('manage:payments')
  withdrawalOverview(@Param('studentId', ParseIntPipe) studentId: number) {
    return this.withdrawalsService.overview(studentId);
  }

  @Post('withdrawals/:studentId')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('manage:payments')
  registerWithdrawal(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Body() dto: RegisterWithdrawalDto,
    @Req() req: { user: { id: string; name: string } },
  ) {
    return this.withdrawalsService.register(studentId, dto, req.user);
  }

  @Get('enrollment-fees/draft/:academicYearId')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('manage:payments')
  enrollmentFeeDraft(
    @Param('academicYearId', ParseIntPipe) academicYearId: number,
  ) {
    return this.chargesService.getEnrollmentFeeDraft(academicYearId);
  }

  @Put('enrollment-fees/draft')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('manage:payments')
  saveEnrollmentFeeDraft(@Body() input: PreviewEnrollmentFeesDto) {
    return this.chargesService.saveEnrollmentFeeDraft(input);
  }

  @Post('enrollment-fees/preview')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('manage:payments')
  previewEnrollmentFees(@Body() input: PreviewEnrollmentFeesDto) {
    return this.chargesService.issueEnrollmentFees(input);
  }

  @Post('enrollment-fees/issue')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('manage:payments')
  issueEnrollmentFees(@Body() input: IssueEnrollmentFeesDto) {
    return this.chargesService.issueEnrollmentFees(input, input.fingerprint);
  }

  /**
   * Plans belong to an enrollment (student + academic year). Without
   * `academicYearId` the endpoints use the ACTIVE academic year.
   */
  @Post('setup/:studentId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('manage:payments')
  setupStudentFinancialPlan(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Body() dto: SetupFinancialPlanDto,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.chargesService.setupStudentFinancialPlan(
      studentId,
      dto,
      academicYearId,
    );
  }

  @Get('plan/:studentId')
  findPlanByStudent(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.chargesService.findPlanByStudent(studentId, academicYearId);
  }

  /** Without `academicYearId` the statement covers every year. */
  @Get('statement/:studentId')
  getStudentAccountStatement(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.chargesService.getStudentAccountStatement(
      studentId,
      academicYearId,
    );
  }

  @Put('plan/:studentId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('manage:payments')
  updateStudentFinancialPlan(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Body() dto: UpdateFinancialPlanDto,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.chargesService.updateStudentFinancialPlan(
      studentId,
      dto,
      academicYearId,
    );
  }

  @Get('pending/:studentId')
  findPendingByStudent(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.chargesService.findPendingByStudent(studentId, academicYearId);
  }
}
