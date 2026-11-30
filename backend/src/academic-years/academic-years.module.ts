import { Module } from '@nestjs/common';

import { AcademicYearsController } from './academic-years.controller';
import { AcademicYearsService } from './academic-years.service';
import { AcademicFinancialProjectionModule } from '../integrations/academic-financial-projection/academic-financial-projection.module';

@Module({
  imports: [AcademicFinancialProjectionModule],
  controllers: [AcademicYearsController],
  providers: [AcademicYearsService],
  exports: [AcademicYearsService],
})
export class AcademicYearsModule {}
