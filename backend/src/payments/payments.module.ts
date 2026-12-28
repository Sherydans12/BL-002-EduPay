import { Module } from '@nestjs/common';
import { AnnualPrepaymentsService } from './annual-prepayments.service';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';

@Module({
  controllers: [PaymentsController],
  providers: [PaymentsService, AnnualPrepaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
