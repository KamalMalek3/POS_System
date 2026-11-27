export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ResponseMeta {
  requestId: string;
  timestamp: string;
  pagination?: PaginationMeta;
}

export interface ApiSuccessResponse<T> {
  data: T;
  meta: ResponseMeta;
}

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED'
  | 'INVALID_CREDENTIALS'
  | 'SESSION_REVOKED'
  | 'FORBIDDEN'
  | 'INSUFFICIENT_PERMISSIONS'
  | 'BRANCH_ACCESS_DENIED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'REFERENCE_VIOLATION'
  | 'CONSTRAINT_VIOLATION'
  | 'IMMUTABLE_RECORD'
  | 'DOMAIN_RULE_VIOLATION'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH'
  | 'IDEMPOTENCY_REQUEST_IN_PROGRESS'
  | 'DISCOUNT_LIMIT_EXCEEDED'
  | 'REGISTER_SESSION_CLOSED'
  | 'RATE_LIMIT_EXCEEDED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_SERVER_ERROR';

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  details?: unknown;
  requestId: string;
  timestamp: string;
  path: string;
}

export interface ApiErrorResponse {
  error: ApiErrorBody;
}
