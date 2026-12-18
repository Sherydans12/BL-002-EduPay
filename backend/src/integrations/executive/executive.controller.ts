import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../auth/decorators/public.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import {
  AcademicYearQueryDto,
  DelinquentsQueryDto,
  EnrollmentSummaryQueryDto,
  GuardianListQueryDto,
  GuardianLookupDto,
  StudentFinancialSummaryQueryDto,
} from './dto/executive-query.dto';
import { ExecutiveLookupRateLimitGuard } from './executive-rate-limit.guard';
import { ExecutiveCollectionsService } from './executive-collections.service';
import { ExecutiveOverviewService } from './executive-overview.service';
import { ExecutiveStudentService } from './executive-student.service';
import type { ExecutiveRequest } from './executive.types';
import { IdentityJwksReadGuard } from './identity-jwks-read.guard';

/**
 * Namespace ejecutivo de SOLO LECTURA (ADR-0031). Autenticado únicamente con
 * el JWT de EduPay Identity (`@Public` omite el guard HS256 local). El único
 * POST es el lookup exacto por RUT, sin efectos secundarios.
 */
@Public()
@SkipTransform()
@ApiTags('executive')
@ApiBearerAuth('identity-access-token')
@UseGuards(IdentityJwksReadGuard)
@Controller('integrations/executive/v1')
export class ExecutiveController {
  constructor(
    private readonly overview: ExecutiveOverviewService,
    private readonly students: ExecutiveStudentService,
    private readonly collections: ExecutiveCollectionsService,
  ) {}

  @Get('academic-years')
  academicYears(@Req() request: ExecutiveRequest) {
    return this.overview.academicYears(request.executivePrincipal);
  }

  @Get('dashboard')
  dashboard(
    @Req() request: ExecutiveRequest,
    @Query() query: AcademicYearQueryDto,
  ) {
    return this.overview.dashboard(
      request.executivePrincipal,
      query.canonicalAcademicYearId,
    );
  }

  @Get('students/by-canonical/:canonicalStudentId/financial-summary')
  financialSummary(
    @Req() request: ExecutiveRequest,
    @Param('canonicalStudentId', new ParseUUIDPipe())
    canonicalStudentId: string,
    @Query() query: StudentFinancialSummaryQueryDto,
  ) {
    return this.students.financialSummary(
      request.executivePrincipal,
      canonicalStudentId,
      query,
    );
  }

  @Get('guardians')
  guardians(
    @Req() request: ExecutiveRequest,
    @Query() query: GuardianListQueryDto,
  ) {
    return this.collections.guardians(request.executivePrincipal, query);
  }

  @Post('guardians/lookup')
  @HttpCode(200)
  @UseGuards(ExecutiveLookupRateLimitGuard)
  @Header('Cache-Control', 'private, no-store')
  lookup(@Req() request: ExecutiveRequest, @Body() body: GuardianLookupDto) {
    return this.collections.lookup(
      request.executivePrincipal,
      request.executiveRequestId,
      body,
    );
  }

  @Get('guardians/:id')
  guardian(
    @Req() request: ExecutiveRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: AcademicYearQueryDto,
  ) {
    return this.collections.guardian(
      request.executivePrincipal,
      id,
      query.canonicalAcademicYearId,
    );
  }

  @Get('delinquents')
  delinquents(
    @Req() request: ExecutiveRequest,
    @Query() query: DelinquentsQueryDto,
  ) {
    return this.collections.delinquents(request.executivePrincipal, query);
  }

  @Get('enrollment-summary')
  enrollmentSummary(
    @Req() request: ExecutiveRequest,
    @Query() query: EnrollmentSummaryQueryDto,
  ) {
    return this.overview.enrollmentSummary(request.executivePrincipal, query);
  }
}
