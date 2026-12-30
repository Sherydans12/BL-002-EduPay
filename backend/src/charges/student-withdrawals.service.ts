import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChargeStatus, Prisma } from '@prisma/client';

import { todayInChile } from '../common/today-in-chile';
import { tenantContext } from '../core/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterWithdrawalDto } from './dto/register-withdrawal.dto';

export type WithdrawalItem = {
  chargeId: number;
  conceptName: string;
  academicYearLabel: string;
  dueDate: string;
  amount: number;
  paidAmount: number;
  cancelledAmount: number;
};

const CHANGED =
  'Las cuotas o los pagos del alumno cambiaron. Revisa el detalle actualizado antes de confirmar.';

const chargeSelect = {
  id: true,
  amount: true,
  paidAmount: true,
  dueDate: true,
  status: true,
  notes: true,
  isEnrollmentFee: true,
  concept: { select: { name: true } },
  enrollment: {
    select: { academicYear: { select: { label: true, startDate: true } } },
  },
} satisfies Prisma.ChargeSelect;

/**
 * Financial side of a student's withdrawal (ADR-0032). It cancels the unpaid
 * charges the operator selects and never touches a payment. The enrollment is
 * closed in Académico, which owns it.
 */
@Injectable()
export class StudentWithdrawalsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(studentId: number) {
    const tenantId = this.tenantId();
    const student = await this.prisma.student.findFirst({
      where: { id: studentId, tenantId, deletedAt: null },
      select: {
        enrollments: {
          where: { tenantId },
          orderBy: { academicYear: { startDate: 'asc' } },
          select: {
            status: true,
            course: { select: { name: true } },
            academicYear: { select: { id: true, label: true, status: true } },
          },
        },
        charges: {
          where: {
            tenantId,
            deletedAt: null,
            status: { not: ChargeStatus.CANCELLED },
          },
          orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
          select: chargeSelect,
        },
        withdrawals: {
          where: { tenantId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            withdrawalDate: true,
            reason: true,
            cancelledAmount: true,
            items: true,
            createdByName: true,
            createdAt: true,
          },
        },
      },
    });
    if (!student) throw new NotFoundException('Alumno no encontrado.');

    const today = todayInChile();
    return {
      today,
      enrollments: student.enrollments.map((enrollment) => ({
        academicYearId: enrollment.academicYear.id,
        academicYearLabel: enrollment.academicYear.label,
        academicYearStatus: enrollment.academicYear.status,
        courseName: enrollment.course.name,
        status: enrollment.status,
      })),
      paidAmount: student.charges.reduce(
        (total, charge) => total + charge.paidAmount,
        0,
      ),
      charges: student.charges
        .filter((charge) => charge.amount > charge.paidAmount)
        .map((charge) => ({
          id: charge.id,
          conceptName: charge.concept.name,
          academicYearLabel: charge.enrollment.academicYear.label,
          dueDate: charge.dueDate.toISOString().slice(0, 10),
          amount: charge.amount,
          paidAmount: charge.paidAmount,
          balance: charge.amount - charge.paidAmount,
          isEnrollmentFee: charge.isEnrollmentFee,
          cancellable: !(charge.isEnrollmentFee && charge.paidAmount > 0),
        })),
      /** Money already received for a year that has not started. */
      futurePayments: student.charges
        .filter(
          (charge) =>
            charge.paidAmount > 0 &&
            charge.enrollment.academicYear.startDate
              .toISOString()
              .slice(0, 10) > today,
        )
        .map((charge) => ({
          conceptName: charge.concept.name,
          academicYearLabel: charge.enrollment.academicYear.label,
          paidAmount: charge.paidAmount,
        })),
      withdrawals: student.withdrawals.map((withdrawal) => ({
        ...withdrawal,
        withdrawalDate: withdrawal.withdrawalDate.toISOString().slice(0, 10),
      })),
    };
  }

  async register(
    studentId: number,
    dto: RegisterWithdrawalDto,
    actor: { id: string; name: string },
  ) {
    const tenantId = this.tenantId();
    if (dto.withdrawalDate > todayInChile()) {
      throw new BadRequestException(
        'La fecha de retiro no puede ser posterior a hoy.',
      );
    }
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const student = await tx.student.findFirst({
            where: { id: studentId, tenantId, deletedAt: null },
            select: { id: true },
          });
          if (!student) throw new NotFoundException('Alumno no encontrado.');

          const charges = await tx.charge.findMany({
            where: {
              id: { in: dto.chargeIds },
              studentId,
              tenantId,
              deletedAt: null,
              status: { notIn: [ChargeStatus.CANCELLED, ChargeStatus.PAID] },
            },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            select: chargeSelect,
          });
          const items: WithdrawalItem[] = charges.map((charge) => ({
            chargeId: charge.id,
            conceptName: charge.concept.name,
            academicYearLabel: charge.enrollment.academicYear.label,
            dueDate: charge.dueDate.toISOString().slice(0, 10),
            amount: charge.amount,
            paidAmount: charge.paidAmount,
            cancelledAmount: charge.amount - charge.paidAmount,
          }));
          const cancelledAmount = items.reduce(
            (total, item) => total + item.cancelledAmount,
            0,
          );
          if (
            charges.length !== dto.chargeIds.length ||
            items.some((item) => item.cancelledAmount <= 0) ||
            cancelledAmount !== dto.expectedAmount
          ) {
            throw new ConflictException(CHANGED);
          }
          // Settling a partial enrollment fee would confirm the enrollment in
          // Académico as paid (ADR-0029).
          if (
            charges.some(
              (charge) => charge.isEnrollmentFee && charge.paidAmount > 0,
            )
          ) {
            throw new BadRequestException(
              'La matrícula tiene un abono. Resuelve primero ese pago para poder anular el cargo.',
            );
          }

          const [year, month, day] = dto.withdrawalDate.split('-');
          const note = `Retiro del alumno el ${day}-${month}-${year}. ${dto.reason}`;
          for (const charge of charges) {
            await tx.charge.update({
              where: { id: charge.id },
              data: {
                notes: charge.notes ? `${charge.notes}\n${note}` : note,
                // A partial payment is real income: the charge is settled at
                // what was paid instead of leaving the totals.
                ...(charge.paidAmount > 0
                  ? {
                      amount: charge.paidAmount,
                      status: ChargeStatus.PAID,
                      // The rest was cancelled, not discounted (ADR-0035).
                      listAmount: null,
                      discountId: null,
                    }
                  : { status: ChargeStatus.CANCELLED }),
              },
            });
          }
          const withdrawal = await tx.studentWithdrawal.create({
            data: {
              tenantId,
              studentId,
              withdrawalDate: new Date(`${dto.withdrawalDate}T00:00:00.000Z`),
              reason: dto.reason,
              cancelledAmount,
              items,
              createdById: actor.id,
              createdByName: actor.name,
            },
            select: { id: true },
          });
          return { id: withdrawal.id, cancelledAmount, count: items.length };
        },
        { isolationLevel: 'Serializable', timeout: 30_000 },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(CHANGED);
      }
      throw error;
    }
  }

  private tenantId(): string {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException(
        'Selecciona un colegio para registrar retiros.',
      );
    }
    return tenantId;
  }
}
