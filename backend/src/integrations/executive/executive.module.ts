import { Module } from '@nestjs/common';
import { ExecutiveClock } from './executive-clock';
import { ExecutiveCollectionsService } from './executive-collections.service';
import { ExecutiveConfigService } from './executive-config.service';
import { ExecutiveOverviewService } from './executive-overview.service';
import { ExecutiveLookupRateLimitGuard } from './executive-rate-limit.guard';
import { ExecutiveScopeService } from './executive-scope.service';
import { ExecutiveStudentService } from './executive-student.service';
import { ExecutiveController } from './executive.controller';
import { IdentityAccessTokenVerifier } from './identity-access-token-verifier';
import { IdentityJwksReadGuard } from './identity-jwks-read.guard';

/**
 * Namespace ejecutivo de solo lectura para el Panel de Dirección (ADR-0031).
 * No toca los módulos administrativos ni la autenticación local de BL-002.
 */
@Module({
  controllers: [ExecutiveController],
  providers: [
    ExecutiveClock,
    ExecutiveConfigService,
    IdentityAccessTokenVerifier,
    IdentityJwksReadGuard,
    ExecutiveLookupRateLimitGuard,
    ExecutiveScopeService,
    ExecutiveOverviewService,
    ExecutiveStudentService,
    ExecutiveCollectionsService,
  ],
})
export class ExecutiveModule {}
