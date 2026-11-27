import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ApiSuccessResponse, PaginationMeta } from '@pos/shared';
import { Observable, map } from 'rxjs';
import { AppRequest } from '../types/request.types';

export interface PaginatedPayload<T> {
  items: T;
  pagination: PaginationMeta;
}

function isPaginatedPayload(value: unknown): value is PaginatedPayload<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'items' in value &&
    'pagination' in value &&
    typeof (value as PaginatedPayload<unknown>).pagination === 'object'
  );
}

function isAlreadyEnveloped(value: unknown): value is ApiSuccessResponse<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'data' in value &&
    'meta' in value
  );
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AppRequest>();
    const requestId = request.requestId ?? 'unknown';

    return next.handle().pipe(
      map((value: unknown) => {
        if (isAlreadyEnveloped(value)) {
          return value;
        }

        const timestamp = new Date().toISOString();
        if (isPaginatedPayload(value)) {
          const response: ApiSuccessResponse<unknown> = {
            data: value.items,
            meta: {
              requestId,
              timestamp,
              pagination: value.pagination,
            },
          };
          return response;
        }

        const response: ApiSuccessResponse<unknown> = {
          data: value === undefined ? null : value,
          meta: {
            requestId,
            timestamp,
          },
        };
        return response;
      }),
    );
  }
}
