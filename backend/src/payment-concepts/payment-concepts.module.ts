import { Module } from '@nestjs/common';
import { PaymentConceptsService } from './payment-concepts.service';
import { PaymentConceptsController } from './payment-concepts.controller';
import { DiscountsController } from './discounts.controller';
import { DiscountsService } from './discounts.service';

@Module({
  controllers: [PaymentConceptsController, DiscountsController],
  providers: [PaymentConceptsService, DiscountsService],
  exports: [PaymentConceptsService],
})
export class PaymentConceptsModule {}
