import { SetMetadata } from '@nestjs/common';

export interface IdempotentOptions {
  required?: boolean;
  scope?: string;
  ttlSeconds?: number;
}

export const IDEMPOTENT_KEY = 'idempotentOptions';
export const Idempotent = (options: IdempotentOptions = {}) =>
  SetMetadata(IDEMPOTENT_KEY, options);
