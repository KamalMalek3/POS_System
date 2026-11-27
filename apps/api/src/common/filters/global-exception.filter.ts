import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ApiErrorResponse, ErrorCode } from '@pos/shared';
import { Request, Response } from 'express';
import { AppException } from '../errors/app.exception';

interface PgErrorShape {
  code?: string;
  message?: string;
  detail?: string;
  constraint?: string;
}

function isPgError(err: unknown): err is PgErrorShape {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as PgErrorShape).code === 'string'
  );
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const res = ctx.getResponse<Response>();

    const requestId = req.requestId ?? 'unknown';
    const path = req.originalUrl || req.url;
    const timestamp = new Date().toISOString();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected error occurred';
    let details: unknown;

    if (exception instanceof AppException) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (status === HttpStatus.TOO_MANY_REQUESTS) {
        code = 'RATE_LIMIT_EXCEEDED';
        message = 'Rate limit exceeded';
      } else if (status === HttpStatus.BAD_REQUEST) {
        code = 'VALIDATION_ERROR';
        if (typeof body === 'object' && body !== null && 'message' in body) {
          const msgField = (body as { message?: unknown }).message;
          message = Array.isArray(msgField) ? 'Request validation failed' : String(msgField);
          if (Array.isArray(msgField)) {
            details = { validationErrors: msgField };
          }
        } else {
          message = exception.message;
        }
      } else if (status === HttpStatus.UNAUTHORIZED) {
        code = 'UNAUTHORIZED';
        message = exception.message;
      } else if (status === HttpStatus.FORBIDDEN) {
        code = 'FORBIDDEN';
        message = exception.message;
      } else if (status === HttpStatus.NOT_FOUND) {
        code = 'NOT_FOUND';
        message = exception.message;
      } else if (status === HttpStatus.CONFLICT) {
        code = 'CONFLICT';
        message = exception.message;
      } else {
        message = exception.message;
      }
    } else if (isPgError(exception)) {
      const mapped = this.mapPgError(exception);
      status = mapped.status;
      code = mapped.code;
      message = mapped.message;
      details = mapped.details;
    } else if (exception instanceof Error) {
      this.logger.error(
        JSON.stringify({
          event: 'unhandled_error',
          requestId,
          path,
          errorName: exception.name,
          errorMessage: exception.message,
        }),
      );
    }

    const payload: ApiErrorResponse = {
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
        requestId,
        timestamp,
        path,
      },
    };

    res.status(status).json(payload);
  }

  private mapPgError(err: PgErrorShape): {
    status: HttpStatus;
    code: ErrorCode;
    message: string;
    details?: unknown;
  } {
    switch (err.code) {
      case '23505':
        return {
          status: HttpStatus.CONFLICT,
          code: 'CONFLICT',
          message: 'A record with the same unique key already exists',
          details: err.constraint ? { constraint: err.constraint } : undefined,
        };
      case '23503':
        return {
          status: HttpStatus.BAD_REQUEST,
          code: 'REFERENCE_VIOLATION',
          message: 'Referenced record does not exist or cannot be removed',
          details: err.constraint ? { constraint: err.constraint } : undefined,
        };
      case '23514':
        return {
          status: HttpStatus.BAD_REQUEST,
          code: 'CONSTRAINT_VIOLATION',
          message: 'Data violates a database integrity rule',
          details: err.constraint ? { constraint: err.constraint } : undefined,
        };
      case '22P02':
        return {
          status: HttpStatus.BAD_REQUEST,
          code: 'INVALID_INPUT',
          message: 'Invalid identifier or value syntax',
        };
      case '42501':
        return {
          status: HttpStatus.FORBIDDEN,
          code: 'IMMUTABLE_RECORD',
          message: 'Append-only records cannot be modified or deleted',
        };
      case 'P0001': {
        const msg = err.message ?? 'Domain business rule rejected the operation';
        const match = /^([A-Z][A-Z0-9_]+):/.exec(msg);
        return {
          status: HttpStatus.CONFLICT,
          code: 'DOMAIN_RULE_VIOLATION',
          message: msg,
          details: match ? { domainCode: match[1] } : undefined,
        };
      }
      default:
        this.logger.error(
          JSON.stringify({
            event: 'postgres_error',
            pgCode: err.code,
            constraint: err.constraint,
            message: err.message,
          }),
        );
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Database operation failed',
        };
    }
  }
}
