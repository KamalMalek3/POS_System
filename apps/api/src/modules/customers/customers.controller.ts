import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  CreateCustomerAddressDto,
  CreateCustomerDto,
  ListCustomersQueryDto,
  MergeCustomersDto,
  UpdateCustomerDto,
} from './customers.dto';
import { CustomersService } from './customers.service';

@ApiTags('Customers')
@ApiBearerAuth()
@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post()
  @RequirePermissions('customers.write')
  @ApiOperation({ summary: 'Create an omnichannel customer profile' })
  createCustomer(
    @Body() dto: CreateCustomerDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.customersService.createCustomer(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get()
  @RequirePermissions('customers.read')
  @ApiOperation({ summary: 'Search customers by name, email, phone, or customer code' })
  async listCustomers(@Query() query: ListCustomersQueryDto) {
    const { items, total } = await this.customersService.listCustomers(query);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Post('merge')
  @RequirePermissions('customers.merge')
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Merge a duplicate customer profile into a surviving target profile' })
  mergeCustomers(
    @Body() dto: MergeCustomersDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.customersService.mergeCustomers(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get(':customerId')
  @RequirePermissions('customers.read')
  @ApiOperation({ summary: 'Get customer details with contacts, addresses, and purchase counts' })
  getCustomerDetail(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.customersService.getCustomerDetail(customerId);
  }

  @Patch(':customerId')
  @RequirePermissions('customers.write')
  @ApiOperation({ summary: 'Update customer profile, contact details, or communication consent' })
  updateCustomer(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: UpdateCustomerDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.customersService.updateCustomer(customerId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post(':customerId/addresses')
  @RequirePermissions('customers.write')
  @ApiOperation({ summary: 'Add a shipping/billing address to a customer profile' })
  addAddress(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: CreateCustomerAddressDto,
  ) {
    return this.customersService.addAddress(customerId, dto);
  }

  @Get(':customerId/purchases')
  @RequirePermissions('customers.read')
  @ApiOperation({ summary: 'Get unified POS and online purchase history for a customer' })
  async listPurchases(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: PaginationQueryDto,
  ) {
    const { items, total } = await this.customersService.listPurchases(
      customerId,
      query.limit,
      query.offset,
    );
    return {
      items,
      pagination: query.toMeta(total),
    };
  }
}
