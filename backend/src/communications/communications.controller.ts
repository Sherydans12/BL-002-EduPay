import {
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { SkipTransform } from '../common/decorators/skip-transform.decorator';
import { renderEmailTemplatePreview } from '../mail/templates/email-templates';
import { CommunicationsService } from './communications.service';
import { FindSentCommunicationsQueryDto } from './dto/find-sent-communications-query.dto';
import { PreviewEmailTemplateQueryDto } from './dto/preview-email-template-query.dto';
import { RetryCommunicationParamsDto } from './dto/retry-communication-params.dto';
import { SendCustomCommunicationDto } from './dto/send-custom-communication.dto';
import {
  AcademicYearCommunicationProgressDto,
  SendAcademicYearCommunicationDto,
} from './dto/send-academic-year-communication.dto';
import { UpdateTenantEmailConfigDto } from './dto/update-tenant-email-config.dto';

@ApiTags('communications')
@Controller('v1/communications')
@UseGuards(JwtAuthGuard)
export class CommunicationsController {
  constructor(
    private readonly communicationsService: CommunicationsService,
    private readonly config: ConfigService,
  ) {}

  @Get('stats')
  @ApiOperation({
    summary: 'Obtener métricas y KPIs de comunicaciones y entregabilidad',
  })
  getCommunicationStats() {
    return this.communicationsService.getCommunicationStats();
  }

  @Post('custom')
  @ApiOperation({
    summary: 'Enviar una comunicación personalizada a un apoderado o alumno',
  })
  @ApiResponse({
    status: 201,
    description: 'Comunicación personalizada enviada y registrada',
  })
  sendCustomCommunication(@Body() dto: SendCustomCommunicationDto) {
    return this.communicationsService.sendCustomCommunication(dto);
  }

  @Get('custom/academic-year/:yearId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('manage:payments')
  getAcademicYearAudience(@Param('yearId', ParseIntPipe) yearId: number) {
    return this.communicationsService.getAcademicYearAudience(yearId);
  }

  @Post('custom/academic-year/:yearId')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('manage:payments')
  sendAcademicYearBatch(
    @Param('yearId', ParseIntPipe) yearId: number,
    @Body() dto: SendAcademicYearCommunicationDto,
  ) {
    return this.communicationsService.sendAcademicYearBatch(yearId, dto);
  }

  @Post('custom/academic-year/:yearId/progress')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('manage:payments')
  getAcademicYearProgress(
    @Param('yearId', ParseIntPipe) yearId: number,
    @Body() dto: AcademicYearCommunicationProgressDto,
  ) {
    return this.communicationsService.getAcademicYearProgress(yearId, dto);
  }

  @Post('delivery/sync')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('manage:payments')
  syncDeliveryStatuses() {
    return this.communicationsService.syncDeliveryStatuses();
  }

  @Get('templates/preview')
  @Public()
  @SkipTransform()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'Vista previa local de plantillas de correo' })
  getTemplatePreview(@Query() query: PreviewEmailTemplateQueryDto): string {
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new NotFoundException();
    }

    return renderEmailTemplatePreview(query.type);
  }

  @Get('settings')
  @ApiOperation({ summary: 'Obtener la configuración de correo del tenant' })
  getEmailSettings() {
    return this.communicationsService.getEmailSettings();
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Actualizar la configuración de correo del tenant' })
  updateEmailSettings(@Body() dto: UpdateTenantEmailConfigDto) {
    return this.communicationsService.updateEmailSettings(dto);
  }

  @Get()
  @ApiOperation({ summary: 'Listar correos enviados del colegio actual' })
  @ApiResponse({
    status: 200,
    description: 'Bandeja paginada de comunicaciones enviadas',
  })
  getSentCommunications(@Query() query: FindSentCommunicationsQueryDto) {
    const { page = 1, limit = 20, ...filters } = query;
    return this.communicationsService.getSentCommunications(
      page,
      limit,
      filters,
    );
  }

  @Post(':id/retry')
  @ApiOperation({ summary: 'Reintentar una comunicación fallida o rebotada' })
  @ApiResponse({
    status: 201,
    description: 'La comunicación fue reenviada y su trazabilidad actualizada',
  })
  retryCommunication(@Param() params: RetryCommunicationParamsDto) {
    return this.communicationsService.retryCommunication(params.id);
  }
}
