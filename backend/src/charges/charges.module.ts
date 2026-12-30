import { Module } from '@nestjs/common';
import { ChargesService } from './charges.service';
import { StudentWithdrawalsService } from './student-withdrawals.service';
import { MonthlyPlansService } from './monthly-plans.service';
import { ChargesController } from './charges.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AcademicYearsModule } from '../academic-years/academic-years.module';

@Module({
  imports: [PrismaModule, AcademicYearsModule],
  controllers: [ChargesController],
  providers: [ChargesService, StudentWithdrawalsService, MonthlyPlansService],
})
export class ChargesModule {}
