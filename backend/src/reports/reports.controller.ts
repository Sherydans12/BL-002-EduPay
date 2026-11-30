import {
  Controller,
  Get,
  ParseIntPipe,
  Query,
  UseGuards,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ReportsService } from './reports.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { ApiTags, ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { FilterPaymentsDto } from '../payments/dto/filter-payments.dto';
import { MatrixReportQueryDto } from './dto/matrix-report-query.dto';
import { MonthlyReportQueryDto } from './dto/monthly-report-query.dto';

@ApiTags('reports')
@Controller('reports')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('matrix')
  @RequirePermissions('view:reports')
  @ApiOperation({
    summary: 'Obtener sábana/matriz de cuotas escolares por alumno y curso',
  })
  @ApiResponse({
    status: 200,
    description:
      'Matriz de cuotas (Matrícula + Marzo a Diciembre) por cada alumno',
  })
  getSchoolFeeMatrix(@Query() query: MatrixReportQueryDto) {
    return this.reportsService.getSchoolFeeMatrix(
      query.year,
      query.courseId,
      query.status,
      query.search,
      query.academicYearId,
    );
  }

  @Get('dashboard/revenue-trend')
  @RequirePermissions('view:reports')
  @ApiOperation({ summary: 'Tendencia de ingresos por mes (últimos N meses)' })
  @ApiQuery({
    name: 'months',
    required: false,
    type: Number,
    description: 'Cantidad de meses (default 12)',
  })
  @ApiResponse({
    status: 200,
    description: 'Array de { month, total } ordenado cronológicamente',
  })
  getRevenueTrend(
    @Query('months') months?: string,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.reportsService.getRevenueTrend(
      months ? Number(months) : 12,
      academicYearId,
    );
  }

  @Get('monthly')
  @RequirePermissions('view:reports')
  @ApiOperation({
    summary: 'Exportar reporte financiero por rango de fechas a XLSX',
  })
  @ApiResponse({
    status: 200,
    description: 'Archivo XLSX con ingresos filtrados y morosidad actual',
  })
  async exportMonthly(
    @Query() query: MonthlyReportQueryDto,
    @Res() res: Response,
  ) {
    const buffer = await this.reportsService.generateMonthlyReport(
      query.startDate,
      query.endDate,
      query.academicYearId,
    );
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition':
        'attachment; filename=Reporte_Financiero_Personalizado.xlsx',
      'Content-Length': String(buffer.length),
    });
    res.end(buffer);
  }

  @Get('export')
  @RequirePermissions('view:reports')
  @ApiOperation({ summary: 'Exportar reporte analítico a XLSX (multi-hoja)' })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'courseId', required: false })
  @ApiQuery({ name: 'studentId', required: false })
  @ApiResponse({
    status: 200,
    description:
      'Archivo XLSX con resumen, por método, por curso, por concepto y detalle de transacciones',
  })
  async exportXlsx(@Query() filters: FilterPaymentsDto, @Res() res: Response) {
    const buffer = await this.reportsService.exportToXlsx(filters);
    const date = new Date().toISOString().split('T')[0];
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename=reporte_${date}.xlsx`,
      'Content-Length': String(buffer.length),
    });
    res.end(buffer);
  }

  @Get('summary')
  @RequirePermissions('view:reports')
  @ApiOperation({ summary: 'Obtener resumen de pagos recaudados' })
  @ApiQuery({
    name: 'startDate',
    required: false,
    description: 'Fecha de inicio (ISO 8601)',
  })
  @ApiQuery({
    name: 'endDate',
    required: false,
    description: 'Fecha de fin (ISO 8601)',
  })
  @ApiQuery({
    name: 'courseId',
    required: false,
    description: 'ID del curso para filtrar',
  })
  @ApiResponse({ status: 200, description: 'Resumen calculado correctamente.' })
  getSummary(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('courseId') courseId?: string,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.reportsService.getSummary(
      startDate,
      endDate,
      courseId,
      academicYearId,
    );
  }
}
