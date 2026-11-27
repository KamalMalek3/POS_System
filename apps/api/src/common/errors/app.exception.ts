import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@pos/shared';

export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(
    statusCode: HttpStatus,
    code: ErrorCode,
    message: string,
    details?: unknown,
  ) {
    super({ code, message, details }, statusCode);
    this.code = code;
    this.details = details;
  }
}
