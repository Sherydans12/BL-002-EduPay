import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { requireAcademicYear } from '../academic-years/academic-years.service';
import { BILLED_AMOUNT, revenueCharges } from '../common/billing/billing-sql';
import { tenantContext } from '../core/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePaymentConceptDto } from './dto/create-payment-concept.dto';
import { UpdatePaymentConceptDto } from './dto/update-payment-concept.dto';
import { Prisma } from '@prisma/client';

@Injectable()
export class PaymentConceptsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreatePaymentConceptDto) {
    try {
      return await this.prisma.paymentConcept.create({ data: dto });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(
          `Ya existe un concepto con el nombre "${dto.name}"`,
        );
      }
      throw err;
    }
  }

  /** Totals of one academic year, or of every year without it. */
  async findAll(academicYearId?: number) {
    const year =
      academicYearId === undefined
        ? undefined
        : await requireAcademicYear(this.prisma, academicYearId);
    const tenantId = year?.tenantId ?? tenantContext.getStore()?.tenantId;
    const [concepts, totals] = await Promise.all([
      this.prisma.paymentConcept.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
      }),
      this.prisma.$queryRaw<
        Array<{ conceptId: number; billed: number; collected: number }>
      >(Prisma.sql`
        SELECT c."conceptId",
               SUM(${BILLED_AMOUNT})::float8 AS billed,
               SUM(c."paidAmount")::float8 AS collected
        ${revenueCharges(tenantId ?? null, year?.id)}
        GROUP BY c."conceptId"`),
    ]);
    const byConcept = new Map(totals.map((row) => [row.conceptId, row]));

    return concepts.map((concept) => ({
      ...concept,
      totalBilled: byConcept.get(concept.id)?.billed ?? 0,
      totalCollected: byConcept.get(concept.id)?.collected ?? 0,
    }));
  }

  async findOne(id: number) {
    const concept = await this.prisma.paymentConcept.findFirst({
      where: { id, deletedAt: null },
    });
    if (!concept) throw new NotFoundException(`Concepto #${id} no encontrado`);
    return concept;
  }

  async update(id: number, dto: UpdatePaymentConceptDto) {
    await this.findOne(id);
    try {
      return await this.prisma.paymentConcept.update({
        where: { id },
        data: dto,
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(
          `Ya existe un concepto con el nombre "${dto.name}"`,
        );
      }
      throw err;
    }
  }

  async remove(id: number) {
    await this.findOne(id);
    return this.prisma.paymentConcept.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  }
}
