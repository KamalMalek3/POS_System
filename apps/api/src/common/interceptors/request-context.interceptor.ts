import * as crypto from 'node:crypto';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Response } from 'express';
import { Observable, catchError, tap, throwError } from 'rxjs';
import { AppRequest } from '../types/request.types';

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<AppRequest>();
    const response = http.getResponse<Response>();

    const incomingId = request.header('x-request-id')?.trim();
    const requestId = incomingId && incomingId.length <= 128 ? incomingId : crypto.randomUUID();
    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);

    const startedAt = Date.now();
    const method = request.method;
    const path = request.originalUrl || request.url;

    return next.handle().pipe(
      tap(() => {
        if (process.env.NODE_ENV !== 'test') {
          this.logger.log(
            JSON.stringify({
              requestId,
              method,
              path,
              statusCode: response.statusCode,
              durationMs: Date.now() - startedAt,
              userId: request.user?.id ?? null,
            }),
          );
        }
      }),
      catchError((error: unknown) => {
        if (process.env.NODE_ENV !== 'test') {
          this.logger.warn(
            JSON.stringify({
              requestId,
              method,
              path,
              statusCode: response.statusCode,
              durationMs: Date.now() - startedAt,
              userId: request.user?.id ?? null,
              failed: true,
            }),
          );
        }
        return throwError(() => error);
      }),
    );
  }
}
