import {
  BadRequestException,
  Controller,
  Get,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AcademicYearsService } from './academic-years.service';
import { tenantContext } from '../core/tenant/tenant.context';
import { AcademicFinancialProjectionSnapshotService } from '../integrations/academic-financial-projection/academic-financial-projection-snapshot.service';

@ApiTags('academic-years')
@Controller('academic-years')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AcademicYearsController {
  constructor(
    private readonly academicYears: AcademicYearsService,
    private readonly snapshots: AcademicFinancialProjectionSnapshotService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Años académicos del colegio, del más reciente al más antiguo',
  })
  list() {
    return this.academicYears.list();
  }

  @Post('sync')
  @RequirePermissions('manage:courses')
  sync() {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId)
      throw new BadRequestException(
        'Selecciona un colegio para sincronizar sus años.',
      );
    return this.snapshots.syncAcademicYears(tenantId);
  }
}
