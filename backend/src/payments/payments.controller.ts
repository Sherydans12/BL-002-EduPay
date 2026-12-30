import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  ParseIntPipe,
  UseInterceptors,
  UploadedFile,
  Res,
  StreamableFile,
  UseGuards,
  ParseArrayPipe,
  Req,
} from '@nestjs/common';
import { createReadStream } from 'node:fs';
import type { Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiConsumes,
  ApiBody,
  ApiQuery,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { AnnualPrepaymentsService } from './annual-prepayments.service';
import { PaymentsService, ResolvedBoletaDownload } from './payments.service';
import { RegisterAnnualPrepaymentDto } from './dto/register-annual-prepayment.dto';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { CreatePaymentBatchDto } from './dto/create-payment-batch.dto';
import { FilterPaymentsDto } from './dto/filter-payments.dto';
import { MarkChargePaidDto } from './dto/mark-charge-paid.dto';
import { UpdatePaymentGroupDto } from './dto/update-payment-group.dto';
import { VoidPaymentDto } from './dto/void-payment.dto';
import { AttachBoletaDto } from './dto/attach-boleta.dto';
import { multerConfig } from './multer.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { SkipTransform } from '../common/decorators/skip-transform.decorator';

@ApiTags('payments')
@Controller(['payments', 'v1/payments'])
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly prepaymentsService: AnnualPrepaymentsService,
  ) {}

  @Post()
  @RequirePermissions('create:payment')
  @ApiOperation({
    summary: 'Registrar un nuevo pago',
    description:
      'Registra un pago asociado a un alumno. Acepta multipart/form-data ' +
      'para enviar simultáneamente los datos del pago y el archivo PDF de la boleta.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'Payload del pago con archivo PDF opcional',
    schema: {
      type: 'object',
      required: ['amount', 'method', 'paymentDate', 'studentId'],
      properties: {
        amount: {
          type: 'integer',
          minimum: 1,
          example: 75000,
          description: 'Monto en pesos chilenos',
        },
        method: {
          type: 'string',
          enum: ['CASH', 'DEBIT', 'CREDIT', 'CHECK', 'TRANSFER'],
          example: 'CASH',
          description: 'Método de pago',
        },
        paymentDate: {
          type: 'string',
          format: 'date',
          example: '2026-04-30',
          description: 'Fecha del pago (YYYY-MM-DD)',
        },
        studentId: {
          type: 'integer',
          example: 1,
          description: 'ID del alumno',
        },
        payerName: {
          type: 'string',
          nullable: true,
          example: 'Pedro Soto',
          description: 'Nombre del pagador alternativo (null = apoderado)',
        },
        payerRut: {
          type: 'string',
          nullable: true,
          example: '11.222.333-4',
          description: 'RUT del pagador alternativo',
        },
        referenceCode: {
          type: 'string',
          nullable: true,
          example: 'TRX-2026-00142',
          description: 'Código de referencia de la transacción',
        },
        notes: {
          type: 'string',
          nullable: true,
          description: 'Notas u observaciones',
        },
        boletaNumber: {
          type: 'string',
          nullable: true,
          example: 'BOL-00587',
          description: 'Número de boleta SII',
        },
        conceptId: {
          type: 'integer',
          nullable: true,
          example: 1,
          description: 'ID del concepto de pago (Mensualidad, Matrícula, etc.)',
        },
        boleta: {
          type: 'string',
          format: 'binary',
          description: 'Archivo PDF de la boleta (máximo 10 MB)',
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Pago registrado exitosamente' })
  @ApiResponse({
    status: 400,
    description: 'Datos inválidos o archivo no es PDF',
  })
  @ApiResponse({ status: 404, description: 'Alumno no encontrado' })
  @UseInterceptors(FileInterceptor('boleta', multerConfig))
  create(
    @Body() dto: CreatePaymentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const fileUrl = file ? `/uploads/${file.filename}` : undefined;
    return this.paymentsService.create(dto, fileUrl);
  }

  @Post('batch')
  @RequirePermissions('create:payment')
  @ApiOperation({
    summary: 'Registrar pago agrupado (varios alumnos, una boleta)',
    description:
      'Crea un PaymentGroup y un Payment por cada allocation. ' +
      'Acepta multipart/form-data; el campo allocations debe ser un JSON array.',
  })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody({
    description: 'Cobro agrupado con allocations y PDF opcional',
    schema: {
      type: 'object',
      required: ['totalAmount', 'method', 'paymentDate', 'allocations'],
      properties: {
        totalAmount: { type: 'integer', minimum: 1, example: 150000 },
        method: {
          type: 'string',
          enum: ['CASH', 'DEBIT', 'CREDIT', 'CHECK', 'TRANSFER'],
        },
        paymentDate: { type: 'string', format: 'date', example: '2026-05-25' },
        boletaNumber: { type: 'string', nullable: true },
        isBoletaPending: {
          type: 'boolean',
          nullable: true,
          description:
            'Si true, marca la transacción como pendiente de boleta posterior',
        },
        notes: { type: 'string', nullable: true },
        allocations: {
          type: 'string',
          description:
            'JSON array: [{ studentId, conceptId, amount }]. Suma de amount = totalAmount.',
          example:
            '[{"studentId":1,"conceptId":1,"amount":75000},{"studentId":2,"conceptId":1,"amount":75000}]',
        },
        boleta: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'PaymentGroup creado con sus payments',
  })
  @ApiResponse({
    status: 400,
    description: 'Validación fallida (suma de montos, allocations vacío)',
  })
  @UseInterceptors(FileInterceptor('boleta', multerConfig))
  createBatch(
    @Body() dto: CreatePaymentBatchDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const fileUrl = file ? `/uploads/${file.filename}` : undefined;
    return this.paymentsService.createBatch(dto, fileUrl);
  }

  @Get('annual-prepayment/:academicYearId')
  @RequirePermissions('manage:payments')
  @ApiOperation({
    summary: 'Promoción Año completo por adelantado: términos y elegibilidad',
    description:
      'Devuelve `offer: null` si el colegio no tiene la promoción habilitada para ese año. ' +
      '`discountPercents` o `discountAmounts` (pesos), opcionales, siguen el orden de `studentIds`.',
  })
  previewAnnualPrepayment(
    @Param('academicYearId', ParseIntPipe) academicYearId: number,
    @Query('studentIds', new ParseArrayPipe({ items: Number }))
    studentIds: number[],
    @Query(
      'discountPercents',
      new ParseArrayPipe({ items: Number, optional: true }),
    )
    discountPercents?: number[],
    @Query(
      'discountAmounts',
      new ParseArrayPipe({ items: Number, optional: true }),
    )
    discountAmounts?: number[],
  ) {
    return this.prepaymentsService.preview(academicYearId, studentIds, {
      discountPercents,
      discountAmounts,
    });
  }

  @Post('annual-prepayment')
  @RequirePermissions('manage:payments')
  @ApiOperation({
    summary: 'Registrar la promoción Año completo por adelantado',
    description:
      'El servidor calcula los montos. `expectedAmount` solo confirma el total visto en pantalla.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiResponse({ status: 201, description: 'Promoción y pago registrados' })
  @ApiResponse({
    status: 409,
    description: 'Promoción cerrada, alumno no elegible o total distinto',
  })
  @UseInterceptors(FileInterceptor('boleta', multerConfig))
  registerAnnualPrepayment(
    @Body() dto: RegisterAnnualPrepaymentDto,
    @Req() req: { user: { id: string; name: string } },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const fileUrl = file ? `/uploads/${file.filename}` : undefined;
    return this.prepaymentsService.register(dto, req.user, fileUrl);
  }

  @Post('charges/:chargeId/mark-paid')
  @RequirePermissions('create:payment')
  @ApiOperation({
    summary: 'Marcar una cuota como pagada con registro contable rápido',
    description:
      'Crea un PaymentGroup y un Payment asociados a la cuota por el saldo pendiente. ' +
      'La boleta queda pendiente para completarla posteriormente.',
  })
  @ApiParam({
    name: 'chargeId',
    type: Number,
    description: 'ID de la cuota/cargo a marcar como pagada',
  })
  @ApiResponse({
    status: 201,
    description: 'Pago rápido creado y cuota actualizada',
  })
  markChargePaid(
    @Param('chargeId', ParseIntPipe) chargeId: number,
    @Body() dto: MarkChargePaidDto,
  ) {
    return this.paymentsService.markChargePaid(chargeId, dto);
  }

  @Patch('groups/:id')
  @RequirePermissions('manage:payments')
  @ApiOperation({
    summary: 'Editar datos administrativos de una transacción de pago',
  })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID del grupo/transacción de pago',
  })
  @ApiResponse({ status: 200, description: 'Transacción actualizada' })
  @UseInterceptors(FileInterceptor('boleta', multerConfig))
  updateGroupDetails(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePaymentGroupDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const fileUrl = file ? `/uploads/${file.filename}` : undefined;
    return this.paymentsService.updateGroupDetails(id, dto, fileUrl);
  }

  @Patch('groups/:id/boleta')
  @RequirePermissions('manage:payments')
  @ApiOperation({ summary: 'Resolver boleta pendiente de un PaymentGroup' })
  @ApiConsumes('multipart/form-data')
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID del grupo/transacción de pago',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['boletaNumber'],
      properties: {
        boletaNumber: {
          type: 'string',
          example: 'BOL-00587',
          description: 'Número de boleta emitida en SII',
        },
        boleta: {
          type: 'string',
          format: 'binary',
          description: 'PDF de boleta opcional',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Boleta resuelta' })
  @ApiResponse({ status: 404, description: 'Transacción no encontrada' })
  @UseInterceptors(FileInterceptor('boleta', multerConfig))
  resolvePendingBoleta(
    @Param('id', ParseIntPipe) id: number,
    @Body('boletaNumber') boletaNumber: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const fileUrl = file ? `/uploads/${file.filename}` : undefined;
    return this.paymentsService.resolvePendingBoleta(id, boletaNumber, fileUrl);
  }

  @Patch('groups/:id/attach-boleta')
  @RequirePermissions('manage:payments')
  @ApiOperation({
    summary: 'Adjuntar PDF a una boleta pendiente y notificar al apoderado',
  })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID del grupo/transacción de pago',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        boletaFileUrl: {
          type: 'string',
          description: 'URL pública alternativa al archivo PDF',
        },
        boleta: {
          type: 'string',
          format: 'binary',
          description: 'Archivo PDF de la boleta',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Boleta adjuntada y envío iniciado',
  })
  @ApiResponse({
    status: 400,
    description: 'La boleta ya fue resuelta o no se adjuntó un PDF/URL',
  })
  @ApiResponse({ status: 404, description: 'Transacción no encontrada' })
  @UseInterceptors(FileInterceptor('boleta', multerConfig))
  attachBoleta(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AttachBoletaDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const fileUrl = file ? `/uploads/${file.filename}` : undefined;
    return this.paymentsService.attachBoleta(id, dto, fileUrl);
  }

  @Get('export')
  @RequirePermissions('view:payments')
  @ApiOperation({
    summary: 'Exportar pagos a XLSX',
    description:
      'Genera y descarga un archivo Excel con todos los pagos que cumplan los filtros. ' +
      'Los parámetros page y limit son ignorados.',
  })
  @ApiResponse({ status: 200, description: 'Archivo XLSX descargado' })
  async exportXlsx(@Query() filters: FilterPaymentsDto, @Res() res: Response) {
    const buffer = await this.paymentsService.exportToXlsx(filters);
    const date = new Date().toISOString().split('T')[0];
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename=pagos_${date}.xlsx`,
      'Content-Length': String(buffer.length),
    });
    res.end(buffer);
  }

  @Get('groups')
  @RequirePermissions('view:payments')
  @ApiOperation({
    summary: 'Listar transacciones (PaymentGroup) paginadas',
    description:
      'Historial agrupado por cobro. Incluye líneas de pago por alumno. ' +
      'Soporta filtros por fecha, curso y alumno.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de grupos con payments',
  })
  findGroups(@Query() filters: FilterPaymentsDto) {
    return this.paymentsService.findGroups(filters);
  }

  @Get('groups/:id/boleta')
  @RequirePermissions('view:payments')
  @SkipTransform()
  @ApiOperation({
    summary: 'Descargar o visualizar la boleta PDF de una transacción',
  })
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID del grupo/transacción de pago',
  })
  @ApiResponse({ status: 200, description: 'Archivo PDF de la boleta' })
  @ApiResponse({
    status: 404,
    description: 'Transacción o boleta no encontrada',
  })
  async downloadGroupBoleta(
    @Param('id', ParseIntPipe) id: number,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.paymentsService.getPaymentGroupBoletaFile(id);
    return this.buildBoletaStream(file, res);
  }

  @Delete('groups/:id')
  @RequirePermissions('manage:payments')
  @ApiOperation({ summary: 'Anular una transacción de pago completa' })
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID del grupo/transacción de pago',
  })
  @ApiResponse({ status: 200, description: 'Transacción anulada' })
  @ApiResponse({ status: 404, description: 'Transacción no encontrada' })
  removeGroup(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidPaymentDto,
    @Req() req: { user: { id: string; name: string } },
  ) {
    return this.paymentsService.removeGroup(id, req.user, dto.reason);
  }

  @Get()
  @RequirePermissions('view:payments')
  @ApiOperation({
    summary: 'Listar pagos con filtros avanzados',
    description:
      'Retorna pagos paginados. Permite filtrar por rango de fechas, ' +
      'ID de curso (a través del alumno) e ID de alumno.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de pagos con meta de paginación',
  })
  findAll(@Query() filters: FilterPaymentsDto) {
    return this.paymentsService.findAll(filters);
  }

  @Get('summary/by-course')
  @RequirePermissions('view:payments')
  @ApiOperation({
    summary: 'Resumen de pagos agrupados por curso',
    description: 'Devuelve total recaudado y cantidad de pagos por cada curso.',
  })
  @ApiQuery({
    name: 'dateFrom',
    required: false,
    type: String,
    description: 'Fecha inicio (ISO 8601)',
  })
  @ApiQuery({
    name: 'dateTo',
    required: false,
    type: String,
    description: 'Fecha fin (ISO 8601)',
  })
  @ApiResponse({ status: 200, description: 'Resumen por curso' })
  summaryByCourse(
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('academicYearId', new ParseIntPipe({ optional: true }))
    academicYearId?: number,
  ) {
    return this.paymentsService.summaryByCourse(
      dateFrom,
      dateTo,
      academicYearId,
    );
  }

  @Get(':id/boleta')
  @RequirePermissions('view:payments')
  @SkipTransform()
  @ApiOperation({
    summary: 'Descargar o visualizar la boleta PDF de un pago',
  })
  @ApiParam({ name: 'id', type: Number, description: 'ID del pago' })
  @ApiResponse({ status: 200, description: 'Archivo PDF de la boleta' })
  @ApiResponse({ status: 404, description: 'Pago o boleta no encontrada' })
  async downloadPaymentBoleta(
    @Param('id', ParseIntPipe) id: number,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.paymentsService.getPaymentBoletaFile(id);
    return this.buildBoletaStream(file, res);
  }

  @Get(':id')
  @RequirePermissions('view:payments')
  @ApiOperation({ summary: 'Obtener un pago por ID' })
  @ApiParam({ name: 'id', type: Number, description: 'ID del pago' })
  @ApiResponse({
    status: 200,
    description: 'Pago encontrado con detalle de alumno, curso y apoderado',
  })
  @ApiResponse({ status: 404, description: 'Pago no encontrado' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.paymentsService.findOne(id);
  }

  private buildBoletaStream(
    file: ResolvedBoletaDownload,
    res: Response,
  ): StreamableFile {
    const disposition = `inline; filename="${file.filename}"`;
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': disposition,
      'Content-Length': String(file.size),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });

    return new StreamableFile(createReadStream(file.filePath), {
      type: 'application/pdf',
      disposition,
      length: file.size,
    });
  }
}
