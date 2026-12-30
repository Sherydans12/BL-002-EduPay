import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { requireAcademicYear } from '../academic-years/academic-years.service';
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
    const concepts = await this.prisma.paymentConcept.findMany({
      where: { deletedAt: null },
      include: {
        charges: {
          where: {
            deletedAt: null,
            status: { not: 'CANCELLED' },
            ...(year ? { enrollment: { academicYearId: year.id } } : {}),
          },
          select: { amount: true, paidAmount: true },
        },
      },
      orderBy: { name: 'asc' },
    });

    const dataWithKPIs = concepts.map(({ charges, ...concept }) => {
      const totalBilled = charges.reduce(
        (sum, charge) => sum + charge.amount,
        0,
      );
      const totalCollected = charges.reduce(
        (sum, charge) => sum + charge.paidAmount,
        0,
      );

      return { ...concept, totalBilled, totalCollected };
    });

    return dataWithKPIs;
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
