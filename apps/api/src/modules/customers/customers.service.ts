import * as crypto from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { AuthenticatedUser } from '../../common/types/request.types';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import {
  CreateCustomerAddressDto,
  CreateCustomerDto,
  ListCustomersQueryDto,
  MergeCustomersDto,
  UpdateCustomerDto,
} from './customers.dto';
import { CustomersRepository } from './customers.repository';

export interface CustomerRequestCtx {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

function generateCustomerCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CUST-${datePart}-${rand}`;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly customersRepo: CustomersRepository,
    private readonly db: DatabaseService,
    private readonly auditService: AuditService,
  ) {}

  async createCustomer(dto: CreateCustomerDto, actor: AuthenticatedUser, ctx: CustomerRequestCtx) {
    return this.db.withTransaction(async (client) => {
      const created = await this.customersRepo.createCustomer(
        {
          customerCode: generateCustomerCode(),
          firstName: dto.firstName,
          lastName: dto.lastName ?? null,
          primaryEmail: dto.primaryEmail ?? null,
          primaryPhone: dto.primaryPhone ?? null,
          marketingEmailConsent: dto.marketingEmailConsent ?? false,
          marketingSmsConsent: dto.marketingSmsConsent ?? false,
          metadata: dto.metadata ?? {},
          createdBy: actor.id,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'CUSTOMER_CREATED',
          entityType: 'customer',
          entityId: created.id,
          afterState: {
            customerCode: created.customer_code,
            primaryEmail: created.primary_email,
            primaryPhone: created.primary_phone,
          },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return created;
    });
  }

  async listCustomers(query: ListCustomersQueryDto) {
    const { rows, total } = await this.customersRepo.listCustomers({
      search: query.search,
      includeMerged: query.includeMerged ?? false,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getCustomerDetail(customerId: string) {
    const detail = await this.customersRepo.findDetailById(customerId);
    if (!detail) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Customer '${customerId}' not found`);
    }
    return detail;
  }

  async updateCustomer(
    customerId: string,
    dto: UpdateCustomerDto,
    actor: AuthenticatedUser,
    ctx: CustomerRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const existing = await this.customersRepo.findById(customerId, client);
      if (!existing) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Customer '${customerId}' not found`);
      }
      if (existing.status !== 'ACTIVE') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          `Cannot update customer in status '${existing.status}'`,
        );
      }

      const updated = await this.customersRepo.updateCustomer(customerId, dto, client);

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'CUSTOMER_UPDATED',
          entityType: 'customer',
          entityId: customerId,
          beforeState: existing,
          afterState: updated,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return updated;
    });
  }

  async addAddress(customerId: string, dto: CreateCustomerAddressDto) {
    return this.db.withTransaction(async (client) => {
      const customer = await this.customersRepo.findById(customerId, client);
      if (!customer || customer.status !== 'ACTIVE') {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active customer '${customerId}' not found`,
        );
      }

      return this.customersRepo.addAddress(
        {
          customerId,
          label: dto.label ?? null,
          recipientName: dto.recipientName,
          phone: dto.phone ?? null,
          addressLine1: dto.addressLine1,
          addressLine2: dto.addressLine2 ?? null,
          city: dto.city,
          stateRegion: dto.stateRegion ?? null,
          postalCode: dto.postalCode ?? null,
          countryCode: dto.countryCode ?? 'US',
          isDefaultShipping: dto.isDefaultShipping ?? false,
          isDefaultBilling: dto.isDefaultBilling ?? false,
        },
        client,
      );
    });
  }

  async listPurchases(customerId: string, limit: number, offset: number) {
    const customer = await this.customersRepo.findById(customerId);
    if (!customer) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Customer '${customerId}' not found`);
    }
    const { rows, total } = await this.customersRepo.listPurchases(customerId, limit, offset);
    return { items: rows, total };
  }

  async mergeCustomers(dto: MergeCustomersDto, actor: AuthenticatedUser, ctx: CustomerRequestCtx) {
    if (dto.sourceCustomerId === dto.targetCustomerId) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'sourceCustomerId and targetCustomerId must be different',
      );
    }

    return this.db.withTransaction(async (client) => {
      const locked = await this.customersRepo.lockCustomersForMerge(
        [dto.sourceCustomerId, dto.targetCustomerId],
        client,
      );

      const source = locked.find((c) => c.id === dto.sourceCustomerId);
      const target = locked.find((c) => c.id === dto.targetCustomerId);

      if (!source || !target) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          'Both source and target customer records must exist',
        );
      }

      if (source.status !== 'ACTIVE' || target.status !== 'ACTIVE') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          'Both source and target customer records must be ACTIVE to merge',
        );
      }

      const mergedSource = await this.customersRepo.mergeCustomerReferences(
        dto.sourceCustomerId,
        dto.targetCustomerId,
        actor.id,
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'CUSTOMERS_MERGED',
          entityType: 'customer',
          entityId: dto.targetCustomerId,
          beforeState: { sourceCustomerId: dto.sourceCustomerId, targetCustomerId: dto.targetCustomerId },
          afterState: { mergedIntoCustomerId: dto.targetCustomerId, reason: dto.reason },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return {
        mergedSource,
        target: await this.customersRepo.findDetailById(dto.targetCustomerId),
      };
    });
  }
}
