import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { DiscountsService } from './discounts.service';
import { CreateDiscountDto, UpdateDiscountDto } from './dto/save-discount.dto';

@ApiTags('discounts')
@Controller('discounts')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DiscountsController {
  constructor(private readonly service: DiscountsService) {}

  @Get()
  @RequirePermissions('view:payment-concepts')
  list() {
    return this.service.list();
  }

  @Post()
  @RequirePermissions('manage:payment-concepts')
  create(@Body() dto: CreateDiscountDto) {
    return this.service.create(dto);
  }

  @Put(':id')
  @RequirePermissions('manage:payment-concepts')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateDiscountDto,
  ) {
    return this.service.update(id, dto);
  }
}
