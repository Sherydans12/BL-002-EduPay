import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ExecutiveClock } from './executive-clock';
import type { ExecutivePrincipal } from './executive.types';

export type ExecutiveYear = {
  id: number;
  canonicalAcademicYearId: string;
  label: string;
  startDate: Date;
  endDate: Date;
};

/**
 * Defensa en profundidad: cada método del servicio ejecutivo exige un tenant
 * local no nulo y resuelve el año por (tenantId, canonicalAcademicYearId).
 */
@Injectable()
export class ExecutiveScopeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ExecutiveClock,
  ) {}

  /** Instante único de la solicitud: dashboard y listados lo comparten. */
  asOf(): Date {
    return this.clock.now();
  }

  tenantOf(principal: ExecutivePrincipal | undefined): string {
    const tenantId = principal?.localTenantId;
    if (!tenantId) {
      throw new ForbiddenException({
        code: 'EXECUTIVE_TENANT_CONTEXT_UNAVAILABLE',
        message: 'No hay un colegio resuelto para esta solicitud',
      });
    }
    return tenantId;
  }

  async requireYear(
    tenantId: string,
    canonicalAcademicYearId: string,
  ): Promise<ExecutiveYear> {
    const year = await this.prisma.academicYear.findFirst({
      where: { tenantId, canonicalAcademicYearId },
      select: {
        id: true,
        label: true,
        startDate: true,
        endDate: true,
      },
    });
    if (!year) {
      throw new NotFoundException({
        code: 'EXECUTIVE_ACADEMIC_YEAR_NOT_FOUND',
        message: 'El año académico no existe o no está vinculado',
      });
    }
    return { ...year, canonicalAcademicYearId };
  }
}
