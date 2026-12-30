import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Discount } from '@prisma/client';

import { tenantContext } from '../core/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDiscountDto, UpdateDiscountDto } from './dto/save-discount.dto';

const toItem = ({ id, name, percent, isActive }: Discount) => ({
  id,
  name,
  percent: percent === null ? null : percent.toNumber(),
  isActive,
});

/** Discounts of the school (ADR-0035). They are switched off, never deleted. */
@Injectable()
export class DiscountsService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const rows = await this.prisma.discount.findMany({
      where: { tenantId: this.tenantId() },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    return rows.map(toItem);
  }

  async create(dto: CreateDiscountDto) {
    const tenantId = this.tenantId();
    await this.assertFreeName(tenantId, dto.name);
    return this.save(() =>
      this.prisma.discount.create({ data: { ...dto, tenantId } }),
    );
  }

  /** Charges already issued keep their amounts. */
  async update(id: number, dto: UpdateDiscountDto) {
    const tenantId = this.tenantId();
    const current = await this.prisma.discount.findFirst({
      where: { id, tenantId },
      select: { id: true },
    });
    if (!current) throw new NotFoundException('Descuento no encontrado.');
    if (dto.name) await this.assertFreeName(tenantId, dto.name, id);
    return this.save(() =>
      this.prisma.discount.update({ where: { id }, data: dto }),
    );
  }

  /** "Segundo hijo" and "segundo hijo" are the same discount. */
  private async assertFreeName(tenantId: string, name: string, id?: number) {
    const taken = await this.prisma.discount.findFirst({
      where: {
        tenantId,
        name: { equals: name, mode: 'insensitive' },
        ...(id ? { id: { not: id } } : {}),
      },
      select: { id: true },
    });
    if (taken) throw this.duplicate();
  }

  private async save(run: () => Promise<Discount>) {
    try {
      return toItem(await run());
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw this.duplicate();
      throw error;
    }
  }

  private duplicate() {
    return new ConflictException('Ya existe un descuento con ese nombre.');
  }

  private tenantId(): string {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId)
      throw new ForbiddenException(
        'Selecciona un colegio para administrar sus descuentos.',
      );
    return tenantId;
  }
}
