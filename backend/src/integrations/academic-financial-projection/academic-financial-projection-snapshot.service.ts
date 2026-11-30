import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AcademicYearStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { AcademicFinancialProjectionConfigService } from './academic-financial-projection-config.service';
import {
  AcademicFinancialProjectionService,
  type AcademicFinancialProjectionEvent,
} from './academic-financial-projection.service';

type SourceStart = {
  readonly snapshotToken: string;
  readonly snapshot: {
    readonly snapshotId: string;
    readonly canonicalTenantId: string;
  };
};
type SourcePage = {
  readonly items: AcademicFinancialProjectionEvent['payload'][];
  readonly page: {
    readonly nextCursor: string | null;
    readonly complete: boolean;
    readonly itemCount: number;
  };
  readonly watermark: {
    readonly value: string | null;
    readonly available: boolean;
  };
};

@Injectable()
export class AcademicFinancialProjectionSnapshotService {
  private readonly logger = new Logger(
    AcademicFinancialProjectionSnapshotService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AcademicFinancialProjectionConfigService,
    private readonly projection: AcademicFinancialProjectionService,
  ) {}

  /** Refreshes year metadata only. Academic remains authoritative. */
  async syncAcademicYears(tenantId: string) {
    if (!this.config.writeEnabled()) {
      throw new ServiceUnavailableException(
        'La escritura desde Académico está deshabilitada.',
      );
    }
    const canonicalTenantId = await this.canonicalTenantId(tenantId);
    const credential = this.config.snapshotCredential(canonicalTenantId);
    const url = `${this.config.academicBaseUrl()}/api/v1/integrations/financial-projection/academic-years`;
    const source = await this.request<{
      canonicalTenantId: string;
      items: Array<{
        id: string;
        label: string;
        startDate: string;
        endDate: string;
        status: AcademicYearStatus;
      }>;
    }>(url, credential).catch(() => {
      throw new ServiceUnavailableException(
        'No se pudo consultar el catálogo de años de Académico.',
      );
    });
    if (
      !source ||
      source.canonicalTenantId !== canonicalTenantId ||
      !Array.isArray(source.items)
    ) {
      throw new BadRequestException(
        'El catálogo académico no corresponde al colegio.',
      );
    }
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const years = source.items.map((item) => {
      if (
        typeof item?.id !== 'string' ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(item.id) ||
        typeof item.label !== 'string' ||
        !item.label.trim() ||
        item.label.length > 160 ||
        !Object.values(AcademicYearStatus).includes(item.status) ||
        seenIds.has(item.id) ||
        seenLabels.has(item.label)
      ) {
        throw new BadRequestException(
          'Académico devolvió un año inválido o duplicado.',
        );
      }
      const toDate = (date: string) => {
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          throw new BadRequestException(
            'Académico devolvió una fecha inválida.',
          );
        }
        const parsed = new Date(date);
        if (
          !Number.isFinite(parsed.getTime()) ||
          parsed.toISOString().slice(0, 10) !== date
        ) {
          throw new BadRequestException(
            'Académico devolvió una fecha inválida.',
          );
        }
        return parsed;
      };
      const startDate = toDate(item.startDate);
      const endDate = toDate(item.endDate);
      if (endDate < startDate)
        throw new BadRequestException('El rango académico no es válido.');
      seenIds.add(item.id);
      seenLabels.add(item.label);
      return {
        canonicalAcademicYearId: item.id,
        label: item.label,
        status: item.status,
        startDate,
        endDate,
      };
    });

    await this.prisma
      .$transaction(
        async (tx) => {
          const mapping = await tx.tenantCanonicalMapping.findUnique({
            where: { tenantId },
          });
          if (mapping?.canonicalTenantId !== canonicalTenantId) {
            throw new ConflictException(
              'Cambió el vínculo del colegio. Vuelve a sincronizar.',
            );
          }
          for (const data of years) {
            const matches = await tx.academicYear.findMany({
              where: {
                tenantId,
                OR: [
                  { canonicalAcademicYearId: data.canonicalAcademicYearId },
                  { label: data.label },
                ],
              },
              select: { id: true, canonicalAcademicYearId: true },
            });
            const current = matches[0];
            if (
              matches.length > 1 ||
              (current?.canonicalAcademicYearId &&
                current.canonicalAcademicYearId !==
                  data.canonicalAcademicYearId)
            ) {
              throw new ConflictException(
                'El catálogo tiene un año vinculado a otro registro. Revisa el vínculo antes de sincronizar.',
              );
            }
            if (current)
              await tx.academicYear.update({ where: { id: current.id }, data });
            else await tx.academicYear.create({ data: { tenantId, ...data } });
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2002', 'P2034'].includes(error.code)
        ) {
          throw new ConflictException(
            'El catálogo cambió durante la sincronización. Vuelve a intentarlo.',
          );
        }
        throw error;
      });
    return { synchronized: years.length };
  }

  async bootstrap(tenantId: string) {
    const canonicalTenantId = await this.canonicalTenantId(tenantId);
    const credential = this.config.snapshotCredential(canonicalTenantId);
    const baseUrl = this.config.academicBaseUrl();
    const start = await this.request<SourceStart>(
      `${baseUrl}/api/v1/integrations/financial-projection/snapshots`,
      credential,
      { method: 'POST' },
    );
    if (
      !start ||
      typeof start.snapshotToken !== 'string' ||
      !start.snapshot ||
      start.snapshot.canonicalTenantId !== canonicalTenantId ||
      typeof start.snapshot.snapshotId !== 'string'
    )
      throw new BadRequestException(
        'Academic returned an invalid snapshot descriptor.',
      );
    const local = await this.prisma.academicFinancialProjectionSnapshot.create({
      data: {
        tenantId,
        canonicalTenantId,
        sourceSnapshotId: start.snapshot.snapshotId,
        sourceSnapshotToken: start.snapshotToken,
        status: 'STARTED',
      },
    });
    return this.resume(tenantId, local.id);
  }

  async resume(tenantId: string, localSnapshotId: string) {
    const snapshot =
      await this.prisma.academicFinancialProjectionSnapshot.findFirst({
        where: { id: localSnapshotId, tenantId },
      });
    if (!snapshot)
      throw new BadRequestException(
        'The local snapshot was not found for this tenant.',
      );
    if (snapshot.status === 'RECONCILED')
      return this.projection.reconcileSnapshot(tenantId, snapshot.id);
    const canonicalTenantId = await this.canonicalTenantId(tenantId);
    if (canonicalTenantId !== snapshot.canonicalTenantId) {
      throw new BadRequestException(
        'The tenant canonical mapping changed while the snapshot was pending.',
      );
    }
    const credential = this.config.snapshotCredential(canonicalTenantId);
    const baseUrl = this.config.academicBaseUrl();
    let cursor = snapshot.nextCursor ?? undefined;
    let received = snapshot.receivedItemCount;
    try {
      for (;;) {
        const query = new URLSearchParams({
          limit: '100',
          ...(cursor ? { cursor } : {}),
        });
        const page = await this.request<SourcePage>(
          `${baseUrl}/api/v1/integrations/financial-projection/snapshots/${snapshot.sourceSnapshotToken}/enrollments?${query.toString()}`,
          credential,
        );
        this.assertPage(page, canonicalTenantId);
        for (const item of page.items) {
          await this.projection.applySnapshotItem({
            tenantId,
            canonicalTenantId,
            snapshotId: snapshot.id,
            item,
          });
        }
        received += page.items.length;
        cursor = page.page.nextCursor ?? undefined;
        await this.prisma.academicFinancialProjectionSnapshot.update({
          where: { id: snapshot.id },
          data: {
            status: page.page.complete ? 'COMPLETE' : 'INCOMPLETE',
            receivedItemCount: received,
            nextCursor: cursor ?? null,
          },
        });
        if (!page.page.complete) continue;
        const complete = await this.request<{ watermark?: unknown }>(
          `${baseUrl}/api/v1/integrations/financial-projection/snapshots/${snapshot.sourceSnapshotToken}/complete`,
          credential,
        );
        const watermark =
          typeof complete?.watermark === 'string'
            ? complete.watermark
            : page.watermark.value;
        if (!watermark)
          throw new BadRequestException(
            'Academic did not confirm a terminal snapshot watermark.',
          );
        await this.prisma.academicFinancialProjectionSnapshot.update({
          where: { id: snapshot.id },
          data: {
            status: 'COMPLETE',
            watermark,
            expectedItemCount: received,
            completedAt: new Date(),
            nextCursor: null,
            errorCode: null,
          },
        });
        return this.projection.reconcileSnapshot(tenantId, snapshot.id);
      }
    } catch (error) {
      await this.prisma.academicFinancialProjectionSnapshot.update({
        where: { id: snapshot.id },
        data: {
          // A failure after a page has been committed is resumable. Keep the
          // durable cursor and advertise that no reconciliation is allowed
          // until the remaining pages are drained.
          status: cursor ? 'INCOMPLETE' : 'FAILED',
          errorCode: this.safeErrorCode(error),
          nextCursor: cursor ?? null,
        },
      });
      this.logger.warn({
        action: 'ACADEMIC_FINANCIAL_PROJECTION_SNAPSHOT_FAILED',
        snapshotId: snapshot.id,
        tenantId,
        code: this.safeErrorCode(error),
      });
      throw error;
    }
  }

  private async canonicalTenantId(tenantId: string): Promise<string> {
    const mapping = await this.prisma.tenantCanonicalMapping.findUnique({
      where: { tenantId },
      select: { canonicalTenantId: true },
    });
    if (!mapping)
      throw new BadRequestException(
        'The local tenant has no explicit canonical tenant mapping.',
      );
    return mapping.canonicalTenantId;
  }

  private async request<T>(
    url: string,
    credential: { keyId: string; token: string },
    init: RequestInit = {},
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.timeoutMs(),
    );
    try {
      const response = await fetch(url, {
        ...init,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${credential.token}`,
          'X-EduPay-Service': 'BL_SHADOW',
          'X-EduPay-Service-Key-Id': credential.keyId,
          ...(init.method === 'POST'
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP_${response.status}`);
      return (await response.json()) as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  private assertPage(page: SourcePage, canonicalTenantId: string): void {
    if (
      !page ||
      !Array.isArray(page.items) ||
      !page.page ||
      page.page.itemCount !== page.items.length ||
      page.page.complete !== (page.page.nextCursor === null)
    ) {
      throw new BadRequestException(
        'Academic returned an invalid snapshot page.',
      );
    }
    if (
      page.items.some((item) => item.canonicalTenantId !== canonicalTenantId)
    ) {
      throw new BadRequestException(
        'Academic returned a cross-tenant snapshot item.',
      );
    }
  }

  private safeErrorCode(error: unknown): string {
    const value = error instanceof Error ? error.message : 'UNKNOWN_ERROR';
    return value.replace(/[^A-Z0-9_:-]/gi, '_').slice(0, 80) || 'UNKNOWN_ERROR';
  }
}
