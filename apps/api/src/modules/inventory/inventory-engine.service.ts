import { Injectable } from '@nestjs/common';
import { MovementType } from '@pos/shared';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';

export type InventoryOperationType =
  | 'OPENING_BALANCE'
  | 'POS_SALE'
  | 'ONLINE_FULFILLMENT'
  | 'CUSTOMER_RETURN'
  | 'SUPPLIER_RECEIPT'
  | 'TRANSFER_DISPATCH'
  | 'TRANSFER_RECEIPT'
  | 'MANUAL_ADJUSTMENT'
  | 'DAMAGED_WRITE_OFF'
  | 'QUARANTINE_MOVE'
  | 'QUARANTINE_RELEASE'
  | 'STOCKTAKE_CORRECTION';

export interface InventoryMovementLineInput {
  variantId: string;
  stockLocationId: string;
  movementType: MovementType;
  qtyDelta: number;
  reservedDelta?: number;
  quarantinedDelta?: number;
  unitCost?: number | null;
  sourceReferenceType?: string | null;
  sourceReferenceId?: string | null;
  approvalReference?: string | null;
  reason?: string | null;
}

export interface PostInventoryOperationInput {
  operationType: InventoryOperationType;
  referenceType: string;
  referenceId?: string | null;
  idempotencyKey?: string | null;
  actorUserId?: string | null;
  actorType?: 'USER' | 'SYSTEM';
  approvedByUserId?: string | null;
  reason?: string | null;
  notes?: string | null;
  lines: InventoryMovementLineInput[];
}

export interface PostedMovementResult {
  movementId: string;
  variantId: string;
  stockLocationId: string;
  onHandAfter: number;
  reservedAfter: number;
  quarantinedAfter: number;
  availableAfter: number;
}

export interface PostInventoryOperationResult {
  operationId: string;
  movements: PostedMovementResult[];
}

export function sortInventoryLines<T extends { stockLocationId: string; variantId: string }>(
  lines: readonly T[],
): T[] {
  return [...lines].sort((a, b) => {
    const locCmp = a.stockLocationId.localeCompare(b.stockLocationId);
    if (locCmp !== 0) {
      return locCmp;
    }
    return a.variantId.localeCompare(b.variantId);
  });
}

@Injectable()
export class InventoryEngineService {
  constructor(private readonly db: DatabaseService) {}

  async postOperation(
    input: PostInventoryOperationInput,
    existingClient?: PoolClient,
  ): Promise<PostInventoryOperationResult> {
    if (input.lines.length === 0) {
      throw new Error('Cannot post an inventory operation with zero movement lines');
    }

    const execute = async (client: PoolClient): Promise<PostInventoryOperationResult> => {
      const opRow = await this.db.queryOne<{ id: string }>(
        `INSERT INTO public.inventory_operations (
            operation_type, reference_type, reference_id, idempotency_key,
            actor_user_id, approved_by_user_id, reason, notes
         )
         VALUES ($1, $2, $3::uuid, $4, $5::uuid, $6::uuid, $7, $8)
         RETURNING id`,
        [
          input.operationType,
          input.referenceType,
          input.referenceId ?? null,
          input.idempotencyKey ?? null,
          input.actorUserId ?? null,
          input.approvedByUserId ?? null,
          input.reason ?? null,
          input.notes ?? null,
        ],
        client,
      );

      if (!opRow) {
        throw new Error('Failed to insert inventory operation');
      }

      const sortedLines = sortInventoryLines(input.lines);
      const movements: PostedMovementResult[] = [];

      for (const line of sortedLines) {
        const movRes = await this.db.queryOne<{ movement_id: string }>(
          `SELECT public.apply_inventory_movement(
              $1::uuid,
              $2::uuid,
              $3::uuid,
              $4::text,
              $5::int,
              $6::int,
              $7::int,
              $8::numeric,
              $9::text,
              $10::uuid,
              $11::uuid,
              $12::text,
              $13::text,
              $14::text
           ) AS movement_id`,
          [
            opRow.id,
            line.variantId,
            line.stockLocationId,
            line.movementType,
            line.qtyDelta,
            line.reservedDelta ?? 0,
            line.quarantinedDelta ?? 0,
            line.unitCost ?? null,
            line.sourceReferenceType ?? input.referenceType,
            line.sourceReferenceId ?? input.referenceId ?? null,
            input.actorUserId ?? null,
            input.actorType ?? 'USER',
            line.approvalReference ?? null,
            line.reason ?? input.reason ?? null,
          ],
          client,
        );

        if (!movRes) {
          throw new Error('apply_inventory_movement did not return a movement id');
        }

        const snap = await this.db.queryOne<{
          on_hand_after: number;
          reserved_after: number;
          quarantined_after: number;
          available_after: number;
        }>(
          `SELECT on_hand_after, reserved_after, quarantined_after, available_after
             FROM public.inventory_movements
            WHERE id = $1`,
          [movRes.movement_id],
          client,
        );

        movements.push({
          movementId: movRes.movement_id,
          variantId: line.variantId,
          stockLocationId: line.stockLocationId,
          onHandAfter: snap?.on_hand_after ?? 0,
          reservedAfter: snap?.reserved_after ?? 0,
          quarantinedAfter: snap?.quarantined_after ?? 0,
          availableAfter: snap?.available_after ?? 0,
        });
      }

      await this.db.query(
        `INSERT INTO public.outbox_events (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('inventory_operation', $1::uuid, 'inventory.operation.posted', $2::jsonb)`,
        [
          opRow.id,
          JSON.stringify({
            operationId: opRow.id,
            operationType: input.operationType,
            referenceType: input.referenceType,
            referenceId: input.referenceId ?? null,
            movementCount: movements.length,
          }),
        ],
        client,
      );

      return {
        operationId: opRow.id,
        movements,
      };
    };

    if (existingClient) {
      return execute(existingClient);
    }
    return this.db.withTransaction(execute);
  }

  async reserveStock(
    input: {
      orderId: string;
      orderItemId: string;
      orderAllocationId?: string | null;
      variantId: string;
      stockLocationId: string;
      quantity: number;
      expiresAt?: Date | null;
      idempotencyKey?: string | null;
    },
    existingClient?: PoolClient,
  ): Promise<string> {
    const execute = async (client: PoolClient): Promise<string> => {
      const res = await this.db.queryOne<{ reservation_id: string }>(
        `SELECT public.reserve_stock(
            $1::uuid,
            $2::uuid,
            $3::uuid,
            $4::uuid,
            $5::uuid,
            $6::int,
            $7::timestamptz,
            $8::text
         ) AS reservation_id`,
        [
          input.orderId,
          input.orderItemId,
          input.orderAllocationId ?? null,
          input.variantId,
          input.stockLocationId,
          input.quantity,
          input.expiresAt ? input.expiresAt.toISOString() : null,
          input.idempotencyKey ?? null,
        ],
        client,
      );

      if (!res) {
        throw new Error('reserve_stock did not return a reservation id');
      }
      return res.reservation_id;
    };

    if (existingClient) {
      return execute(existingClient);
    }
    return this.db.withTransaction(execute);
  }

  async releaseReservation(
    reservationId: string,
    newStatus: 'RELEASED' | 'EXPIRED' = 'RELEASED',
    reason?: string | null,
    existingClient?: PoolClient,
  ): Promise<number> {
    const execute = async (client: PoolClient): Promise<number> => {
      const res = await this.db.queryOne<{ released_qty: number }>(
        `SELECT public.release_stock_reservation($1::uuid, $2::text, $3::text) AS released_qty`,
        [reservationId, newStatus, reason ?? null],
        client,
      );
      return res?.released_qty ?? 0;
    };

    if (existingClient) {
      return execute(existingClient);
    }
    return this.db.withTransaction(execute);
  }

  async consumeReservation(
    input: {
      reservationId: string;
      operationId: string;
      consumeQty: number;
      fulfillmentId: string;
      actorUserId?: string | null;
      actorType?: 'USER' | 'SYSTEM';
    },
    existingClient?: PoolClient,
  ): Promise<string> {
    const execute = async (client: PoolClient): Promise<string> => {
      const res = await this.db.queryOne<{ movement_id: string }>(
        `SELECT public.consume_stock_reservation(
            $1::uuid,
            $2::uuid,
            $3::int,
            $4::uuid,
            $5::uuid,
            $6::text
         ) AS movement_id`,
        [
          input.reservationId,
          input.operationId,
          input.consumeQty,
          input.fulfillmentId,
          input.actorUserId ?? null,
          input.actorType ?? 'USER',
        ],
        client,
      );
      if (!res) {
        throw new Error('consume_stock_reservation did not return a movement id');
      }
      return res.movement_id;
    };

    if (existingClient) {
      return execute(existingClient);
    }
    return this.db.withTransaction(execute);
  }
}
