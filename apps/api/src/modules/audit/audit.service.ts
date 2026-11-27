import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  AuditEventRow,
  AuditRepository,
  ListAuditFilter,
  RecordAuditInput,
} from './audit.repository';

@Injectable()
export class AuditService {
  constructor(private readonly auditRepo: AuditRepository) {}

  async record(input: RecordAuditInput, client?: PoolClient): Promise<void> {
    await this.auditRepo.insert(input, client);
  }

  async list(filter: ListAuditFilter): Promise<{ items: AuditEventRow[]; total: number }> {
    const { rows, total } = await this.auditRepo.list(filter);
    return { items: rows, total };
  }
}
