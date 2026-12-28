import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  ParseEnumPipe,
  ParseIntPipe,
  DefaultValuePipe,
  Res,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { EnrollmentStatus } from '@prisma/client';
import { StudentsService } from './students.service';
import { CreateStudentDto } from './dto/create-student.dto';
import { UpdateStudentDto } from './dto/update-student.dto';
import { ReviewStudentNameDto } from './dto/review-student-name.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import {
  assertPageLimit,
  MAX_PAGE_LIMIT,
} from '../common/pagination/page-limit';

@ApiTags('students')
@Controller('students')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class StudentsController {
  constructor(private readonly studentsService: StudentsService) {}

  @Post()
  @RequirePermissions('manage:students')
  @ApiOperation({ summary: 'Registrar un nuevo alumno' })
  @ApiResponse({ status: 201, description: 'Alumno creado exitosamente' })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  @ApiResponse({ status: 409, description: 'RUT duplicado' })
  create(@Body() dto: CreateStudentDto) {
    return this.studentsService.create(dto);
  }

  @Get('name-review/queue')
  @RequirePermissions('view:students')
  @ApiOperation({
    summary:
      'Listar cola de alumnos pendientes de estructuración de nombres para Académico',
  })
  @ApiResponse({
    status: 200,
    description:
      'Cola de alumnos pendientes con motivo STUDENT_STRUCTURED_NAME_MISSING',
  })
  getNameReviewQueue(@Req() req: { user?: { tenantId?: string } }) {
    return this.studentsService.getNameReviewQueue(req.user?.tenantId);
  }

  @Post(':id/name-review')
  @RequirePermissions('manage:students')
  @ApiOperation({
    summary:
      'Guardar partición de nombres estructurados validando preservación exacta de palabras',
  })
  @ApiParam({ name: 'id', type: Number, description: 'ID del alumno' })
  @ApiResponse({
    status: 200,
    description: 'Estructuración guardada exitosamente',
  })
  @ApiResponse({
    status: 400,
    description: 'Validación de palabras fallida o datos inválidos',
  })
  @ApiResponse({ status: 404, description: 'Alumno no encontrado' })
  reviewStudentName(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewStudentNameDto,
    @Req() req: { user?: { id?: number; email?: string; role?: string } },
  ) {
    return this.studentsService.reviewStudentName(id, dto, req.user);
  }

  @Get('export')
  @RequirePermissions('view:students')
  @ApiOperation({ summary: 'Exportar alumnos a XLSX' })
  @ApiQuery({
    name: 'courseId',
    required: false,
    type: Number,
    description: 'Filtrar por ID de curso',
  })
  @ApiResponse({ status: 200, description: 'Archivo XLSX descargado' })
  async exportXlsx(
    @Query('courseId') courseId: string | undefined,
    @Res() res: Response,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    const parsedCourseId = courseId ? Number(courseId) : undefined;
    const buffer = await this.studentsService.exportToXlsx(
      parsedCourseId,
      academicYearId,
    );
    const date = new Date().toISOString().split('T')[0];
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename=alumnos_${date}.xlsx`,
      'Content-Length': String(buffer.length),
    });
    res.end(buffer);
  }

  @Get()
  @RequirePermissions('view:students')
  @ApiOperation({
    summary: 'Listar alumnos paginados (filtro opcional por curso)',
  })
  @ApiQuery({
    name: 'courseId',
    required: false,
    type: Number,
    description: 'Filtrar por ID de curso',
  })
  @ApiQuery({
    name: 'guardianId',
    required: false,
    type: Number,
    description: 'Filtrar por ID de apoderado (hermanos de una familia)',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['ACTIVE', 'INACTIVE', 'GRADUATED'],
    description: 'Filtrar por estado de la ficha del alumno',
  })
  @ApiQuery({
    name: 'enrollmentStatus',
    required: false,
    enum: EnrollmentStatus,
    description:
      'Filtrar por matrícula activa o de baja en el año indicado; sin año, INACTIVE son quienes no tienen ninguna activa',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Buscar por nombre o RUT (coincidencia parcial)',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    example: 50,
    description: `Entre 1 y ${MAX_PAGE_LIMIT}`,
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de alumnos con curso y apoderado',
  })
  findAll(
    @Query('courseId') courseId?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit = 50,
    @Query('guardianId') guardianId?: string,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
    @Query(
      'enrollmentStatus',
      new ParseEnumPipe(EnrollmentStatus, { optional: true }),
    )
    enrollmentStatus?: EnrollmentStatus,
  ) {
    assertPageLimit(page, limit);
    if (academicYearId !== undefined && academicYearId < 1) {
      throw new BadRequestException('Selecciona un año académico válido.');
    }
    const parsedCourseId = courseId ? Number(courseId) : undefined;
    let parsedGuardianId: number | undefined;
    if (guardianId !== undefined && guardianId !== '') {
      parsedGuardianId = Number(guardianId);
      if (!Number.isInteger(parsedGuardianId) || parsedGuardianId < 1) {
        throw new BadRequestException(
          'guardianId debe ser un entero positivo.',
        );
      }
    }
    const trimmed = search?.trim();
    const parsedStatus =
      status === 'ACTIVE' || status === 'INACTIVE' || status === 'GRADUATED'
        ? status
        : undefined;
    return this.studentsService.findAll(
      parsedCourseId,
      page,
      limit,
      trimmed || undefined,
      parsedStatus,
      parsedGuardianId,
      academicYearId,
      enrollmentStatus,
    );
  }

  @Get(':id')
  @RequirePermissions('view:students')
  @ApiOperation({ summary: 'Obtener un alumno por ID' })
  @ApiParam({ name: 'id', type: Number, description: 'ID del alumno' })
  @ApiResponse({
    status: 200,
    description: 'Alumno con curso, apoderado y pagos',
  })
  @ApiResponse({ status: 404, description: 'Alumno no encontrado' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.studentsService.findOne(id);
  }

  @Put(':id')
  @RequirePermissions('manage:students')
  @ApiOperation({ summary: 'Actualizar un alumno' })
  @ApiParam({ name: 'id', type: Number, description: 'ID del alumno' })
  @ApiResponse({ status: 200, description: 'Alumno actualizado' })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  @ApiResponse({ status: 404, description: 'Alumno no encontrado' })
  @ApiResponse({ status: 409, description: 'RUT duplicado' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateStudentDto) {
    return this.studentsService.update(id, dto);
  }

  @Delete(':id')
  @RequirePermissions('manage:students')
  @ApiOperation({ summary: 'Eliminar (soft delete) un alumno' })
  @ApiParam({ name: 'id', type: Number, description: 'ID del alumno' })
  @ApiResponse({ status: 200, description: 'Alumno eliminado lógicamente' })
  @ApiResponse({ status: 404, description: 'Alumno no encontrado' })
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.studentsService.remove(id);
  }
}
