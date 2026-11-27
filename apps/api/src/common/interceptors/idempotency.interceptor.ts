import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Response } from 'express';
import {
  Observable,
  catchError,
  from,
  mergeMap,
  of,
  throwError,
} from 'rxjs';
import { DatabaseService } from '../../database/database.service';
import { IDEMPOTENT_KEY, IdempotentOptions } from '../decorators/idempotent.decorator';
import { AppException } from '../errors/app.exception';
import { AppRequest } from '../types/request.types';
import { canonicalJson, sha256Hex } from '../utils/hash.util';

interface IdempotencyRow {
  id: string;
  request_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  response_status_code: number | null;
  response_body: unknown;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = this.reflector.getAllAndOverride<IdempotentOptions | undefined>(
      IDEMPOTENT_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!options) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<AppRequest>();
    const response = http.getResponse<Response>();

    const idempotencyKey = request.header('idempotency-key')?.trim();
    if (!idempotencyKey) {
      if (options.required) {
        return throwError(
          () =>
            new AppException(
              HttpStatus.BAD_REQUEST,
              'IDEMPOTENCY_KEY_REQUIRED',
              'Idempotency-Key header is required for this endpoint',
            ),
        );
      }
      return next.handle();
    }

    const routePath = (request.originalUrl || request.url).split('?')[0];
    const scope = options.scope ?? `${request.method}:${routePath}`;
    const ttlSeconds = options.ttlSeconds ?? 86400;
    const requestHash = sha256Hex(
      canonicalJson({
        method: request.method,
        path: routePath,
        body: request.body ?? null,
      }),
    );

    return from(
      this.acquireOrReplay(scope, idempotencyKey, request.user?.id ?? null, requestHash, ttlSeconds),
    ).pipe(
      mergeMap((outcome) => {
        if (outcome.mode === 'replay') {
          response.status(outcome.statusCode);
          response.setHeader('Idempotency-Replayed', 'true');
          return of(outcome.body);
        }

        const recordId = outcome.recordId;
        return next.handle().pipe(
          mergeMap((responseBody) =>
            from(
              this.db.query(
                `UPDATE public.idempotency_records
                    SET status = 'COMPLETED',
                        response_status_code = $1,
                        response_body = $2::jsonb,
                        locked_until = NULL
                  WHERE id = $3`,
                [response.statusCode, JSON.stringify(responseBody ?? null), recordId],
              ),
            ).pipe(mergeMap(() => of(responseBody))),
          ),
          catchError((error: unknown) =>
            from(
              this.db
                .query(
                  `DELETE FROM public.idempotency_records
                    WHERE id = $1 AND status = 'IN_PROGRESS'`,
                  [recordId],
                )
                .catch(() => undefined),
            ).pipe(mergeMap(() => throwError(() => error))),
          ),
        );
      }),
    );
  }

  private async acquireOrReplay(
    scope: string,
    idempotencyKey: string,
    actorUserId: string | null,
    requestHash: string,
    ttlSeconds: number,
  ): Promise<
    | { mode: 'execute'; recordId: string }
    | { mode: 'replay'; statusCode: number; body: unknown }
  > {
    return this.db.withTransaction(async (client) => {
      await client.query(
        `DELETE FROM public.idempotency_records
          WHERE scope = $1
            AND idempotency_key = $2
            AND (
              expires_at < now()
              OR status = 'FAILED'
              OR (status = 'IN_PROGRESS' AND locked_until < now())
            )`,
        [scope, idempotencyKey],
      );

      const inserted = await this.db.queryOne<{ id: string }>(
        `INSERT INTO public.idempotency_records (
            scope, idempotency_key, actor_user_id, request_hash,
            status, locked_until, expires_at
         )
         VALUES (
            $1, $2, $3, $4,
            'IN_PROGRESS',
            now() + interval '30 seconds',
            now() + ($5 || ' seconds')::interval
         )
         ON CONFLICT (scope, idempotency_key) DO NOTHING
         RETURNING id`,
        [scope, idempotencyKey, actorUserId, requestHash, String(ttlSeconds)],
        client,
      );

      if (inserted) {
        return { mode: 'execute', recordId: inserted.id };
      }

      const existing = await this.db.queryOne<IdempotencyRow>(
        `SELECT id, request_hash, status, response_status_code, response_body
           FROM public.idempotency_records
          WHERE scope = $1 AND idempotency_key = $2`,
        [scope, idempotencyKey],
        client,
      );

      if (!existing) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'IDEMPOTENCY_REQUEST_IN_PROGRESS',
          'Concurrent request conflict for Idempotency-Key; please retry',
        );
      }

      if (existing.request_hash !== requestHash) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          'Idempotency-Key was already used with a different request payload',
        );
      }

      if (existing.status === 'COMPLETED') {
        return {
          mode: 'replay',
          statusCode: existing.response_status_code ?? HttpStatus.OK,
          body: existing.response_body,
        };
      }

      throw new AppException(
        HttpStatus.CONFLICT,
        'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        'A request with this Idempotency-Key is currently in progress',
      );
    });
  }
}
