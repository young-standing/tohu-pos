import {
  createHash
} from 'node:crypto';

import {
  requireOpenShift
} from '../shifts/service.js';


import {
  writeAuditLog
} from '../audit/service.js';

export class RefundError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'RefundError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

function money(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new RefundError(
      500,
      'Invalid monetary value'
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 100
  ) / 100;
}

function qty(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new RefundError(
      500,
      'Invalid quantity'
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 1000
  ) / 1000;
}

function cleanText(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const text = value.trim();

  return text || null;
}

function stableStringify(value) {
  if (
    value === null ||
    typeof value !== 'object'
  ) {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return (
      '[' +
      value
        .map(stableStringify)
        .join(',') +
      ']'
    );
  }

  const keys =
    Object.keys(value).sort();

  return (
    '{' +
    keys
      .map(key =>
        JSON.stringify(key) +
        ':' +
        stableStringify(value[key])
      )
      .join(',') +
    '}'
  );
}


function createRequestFingerprint(value) {
  return createHash('sha256')
    .update(
      stableStringify(value)
    )
    .digest('hex');
}


function positiveInteger(value, fieldName) {
  const number = Number(value);

  if (
    !Number.isInteger(number) ||
    number <= 0
  ) {
    throw new RefundError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
}


// =====================================================
// REFUND SALE
// =====================================================

export async function refundSale(
  pool,
  user,
  saleId,
  body
) {
  const id = positiveInteger(
    saleId,
    'saleId'
  );

  const {
    clientRefundId,
    reason,
    items,
    payments = []
  } = body ?? {};

  const normalizedClientRefundId =
    cleanText(clientRefundId);

  if (
    !normalizedClientRefundId ||
    normalizedClientRefundId.length < 8 ||
    normalizedClientRefundId.length > 100
  ) {
    throw new RefundError(
      400,
      'clientRefundId is required and must be between 8 and 100 characters'
    );
  }

  const requestFingerprint =
    createRequestFingerprint({
      saleId:
        id,

      processedBy:
        Number(user.userId),

      reason:
        cleanText(reason),

      items,

      payments
    });

  if (
    !Array.isArray(items) ||
    items.length === 0
  ) {
    throw new RefundError(
      400,
      'Refund must contain at least one item'
    );
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');


    // =================================================
    // LOCK SALE
    // Serializes refunds for the same sale.
    // =================================================

    const saleResult = await client.query(
      `
        SELECT *
        FROM sales
        WHERE id = $1
        FOR UPDATE
      `,
      [id]
    );

    if (saleResult.rowCount === 0) {
      throw new RefundError(
        404,
        'Sale not found'
      );
    }

    const sale = saleResult.rows[0];


    // =================================================
    // IDEMPOTENCY
    // =================================================

    if (
      !['owner', 'admin'].includes(
        user.role
      ) &&
      Number(user.branchId) !==
        Number(sale.branch_id)
    ) {
      throw new RefundError(
        403,
        'You cannot refund sales from another branch'
      );
    }

    await client.query(
      `
        SELECT pg_advisory_xact_lock(
          hashtextextended(
            $1,
            0
          )
        )
      `,
      [
        `refund:${id}:${normalizedClientRefundId}`
      ]
    );

    const existingRefundResult =
      await client.query(
        `
          SELECT
            id,
            request_fingerprint,
            refund_response

          FROM refunds

          WHERE sale_id = $1
            AND client_refund_id = $2

          LIMIT 1
        `,
        [
          id,
          normalizedClientRefundId
        ]
      );

    if (
      existingRefundResult.rowCount > 0
    ) {
      const existingRefund =
        existingRefundResult.rows[0];

      if (
        existingRefund.request_fingerprint !==
        requestFingerprint
      ) {
        throw new RefundError(
          409,
          'clientRefundId has already been used for a different refund'
        );
      }

      if (
        !existingRefund.refund_response
      ) {
        throw new RefundError(
          409,
          'Previous refund exists but its response is unavailable'
        );
      }

      await client.query(
        'COMMIT'
      );

      return {
        ...existingRefund.refund_response,

        replayed: true
      };
    }


    // =================================================
    // BRANCH ACCESS
    // =================================================

    if (
      !['owner', 'admin'].includes(user.role) &&
      Number(user.branchId) !==
        Number(sale.branch_id)
    ) {
      throw new RefundError(
        403,
        'You cannot refund another branch sale'
      );
    }


    if (
      ![
        'completed',
        'partially_refunded'
      ].includes(sale.status)
    ) {
      throw new RefundError(
        400,
        `Sale cannot be refunded while status is ${sale.status}`
      );
    }


    // =================================================
    // REQUIRE OPEN SHIFT
    // =================================================

    const currentShift =
      await requireOpenShift(
        client,
        user,
        Number(sale.branch_id)
      );


    // =================================================
    // LOCK SALE ITEMS
    // =================================================

    const saleItemsResult =
      await client.query(
        `
          SELECT
            id,
            product_id,
            product_name,

            variant_id,
            variant_name,

            stock_mode,

            quantity,
            line_total

          FROM sale_items

          WHERE sale_id = $1

          ORDER BY id

          FOR UPDATE
        `,
        [id]
      );


    const saleItems = new Map(
      saleItemsResult.rows.map(row => [
        Number(row.id),
        row
      ])
    );


    // =================================================
    // PREVIOUS REFUNDED QUANTITIES
    // =================================================

    const previousQuantityResult =
      await client.query(
        `
          SELECT
            ri.sale_item_id,
            COALESCE(
              SUM(ri.quantity),
              0
            ) AS refunded_quantity

          FROM refund_items ri

          JOIN refunds r
            ON r.id = ri.refund_id

          WHERE r.sale_id = $1

          GROUP BY ri.sale_item_id
        `,
        [id]
      );


    const previouslyRefunded =
      new Map(
        previousQuantityResult.rows.map(
          row => [
            Number(row.sale_item_id),
            Number(row.refunded_quantity)
          ]
        )
      );


    // Prevent same item appearing twice in one request
    const seenSaleItemIds = new Set();

    const preparedItems = [];


    // =================================================
    // VALIDATE REFUND ITEMS
    // =================================================

    for (const input of items) {

      const saleItemId =
        positiveInteger(
          input.saleItemId,
          'saleItemId'
        );

      if (
        seenSaleItemIds.has(
          saleItemId
        )
      ) {
        throw new RefundError(
          400,
          `Duplicate saleItemId ${saleItemId}`
        );
      }

      seenSaleItemIds.add(
        saleItemId
      );


      const saleItem =
        saleItems.get(
          saleItemId
        );

      if (!saleItem) {
        throw new RefundError(
          400,
          `Sale item ${saleItemId} does not belong to this sale`
        );
      }


      const refundQuantity =
        Number(input.quantity);

      if (
        !Number.isFinite(
          refundQuantity
        ) ||
        refundQuantity <= 0
      ) {
        throw new RefundError(
          400,
          'Refund quantity must be greater than zero'
        );
      }


      const originalQuantity =
        Number(
          saleItem.quantity
        );

      const oldRefundedQuantity =
        previouslyRefunded.get(
          saleItemId
        ) ?? 0;


      const remainingQuantity = qty(
        originalQuantity -
        oldRefundedQuantity
      );


      if (
        refundQuantity >
        remainingQuantity + 0.0001
      ) {
        throw new RefundError(
          400,
          `Refund quantity exceeds remaining quantity for ${saleItem.product_name}`,
          {
            saleItemId,
            originalQuantity,
            previouslyRefunded:
              oldRefundedQuantity,
            remainingQuantity
          }
        );
      }


      const ratio =
        refundQuantity /
        originalQuantity;


      // -----------------------------------------------
      // Gross share of this line
      // -----------------------------------------------

      const grossRefund = money(
        Number(
          saleItem.line_total
        ) * ratio
      );


      // -----------------------------------------------
      // Allocate sale-level discount proportionally
      // -----------------------------------------------

      let discountShare = 0;
      let taxShare = 0;

      const saleSubtotal =
        Number(sale.subtotal);


      if (saleSubtotal > 0) {

        const lineShare =
          Number(
            saleItem.line_total
          ) /
          saleSubtotal;


        discountShare = money(
          Number(
            sale.discount_amount
          ) *
          lineShare *
          ratio
        );


        taxShare = money(
          Number(
            sale.tax
          ) *
          lineShare *
          ratio
        );
      }


      const lineRefundAmount =
        money(
          Math.max(
            0,
            grossRefund -
            discountShare +
            taxShare
          )
        );


      preparedItems.push({
        saleItemId,

        saleItem,

        quantity:
          qty(refundQuantity),

        restoreStock:
          Boolean(
            input.restoreStock
          ),

        refundAmount:
          lineRefundAmount
      });
    }


    // =================================================
    // PREVIOUS REFUND TOTAL
    // =================================================

    const previousRefundResult =
      await client.query(
        `
          SELECT
            COALESCE(
              SUM(refund_amount),
              0
            ) AS refunded_amount

          FROM refunds

          WHERE sale_id = $1
        `,
        [id]
      );


    const previousRefundAmount =
      money(
        previousRefundResult
          .rows[0]
          .refunded_amount
      );


    const remainingSaleAmount =
      money(
        Math.max(
          0,
          Number(sale.total) -
          previousRefundAmount
        )
      );


    // =================================================
    // WILL SALE BE FULLY REFUNDED?
    // =================================================

    let fullyRefunded = true;


    for (
      const saleItem
      of saleItems.values()
    ) {
      const saleItemId =
        Number(saleItem.id);

      const previousQty =
        previouslyRefunded.get(
          saleItemId
        ) ?? 0;


      const current =
        preparedItems.find(
          item =>
            item.saleItemId ===
            saleItemId
        );


      const currentQty =
        current?.quantity ?? 0;


      const totalRefundedQty =
        qty(
          previousQty +
          currentQty
        );


      if (
        totalRefundedQty <
        Number(saleItem.quantity) -
        0.0001
      ) {
        fullyRefunded = false;
        break;
      }
    }


    let refundAmount = money(
      preparedItems.reduce(
        (sum, item) =>
          sum +
          item.refundAmount,
        0
      )
    );


    // Final refund absorbs any rounding difference.
    if (fullyRefunded) {
      refundAmount =
        remainingSaleAmount;
    } else {
      refundAmount =
        money(
          Math.min(
            refundAmount,
            remainingSaleAmount
          )
        );
    }


    if (refundAmount < 0) {
      throw new RefundError(
        500,
        'Invalid refund amount'
      );
    }


    // Make item refund totals match header exactly
    // when final rounding adjustment occurs.
    const itemAmountTotal =
      money(
        preparedItems.reduce(
          (sum, item) =>
            sum +
            item.refundAmount,
          0
        )
      );


    const roundingDifference =
      money(
        refundAmount -
        itemAmountTotal
      );


    if (
      preparedItems.length > 0 &&
      Math.abs(
        roundingDifference
      ) >= 0.01
    ) {
      const lastItem =
        preparedItems[
          preparedItems.length - 1
        ];

      lastItem.refundAmount =
        money(
          Math.max(
            0,
            lastItem.refundAmount +
            roundingDifference
          )
        );
    }


    // =================================================
    // REFUND PAYMENTS
    // =================================================

    const allowedMethods = new Set([
      'cash',
      'card',
      'mobile',
      'bank',
      'other'
    ]);


    const preparedPayments = [];

    let refundPaymentTotal = 0;


    if (refundAmount > 0) {

      if (
        !Array.isArray(payments) ||
        payments.length === 0
      ) {
        throw new RefundError(
          400,
          'Refund payment is required'
        );
      }


      for (const payment of payments) {

        if (
          !allowedMethods.has(
            payment.method
          )
        ) {
          throw new RefundError(
            400,
            `Invalid refund payment method: ${payment.method}`
          );
        }


        const amount =
          money(
            payment.amount
          );


        if (amount <= 0) {
          throw new RefundError(
            400,
            'Refund payment amount must be greater than zero'
          );
        }


        refundPaymentTotal =
          money(
            refundPaymentTotal +
            amount
          );


        preparedPayments.push({
          method:
            payment.method,

          amount,

          reference:
            cleanText(
              payment.reference
            )
        });
      }


      if (
        Math.abs(
          refundPaymentTotal -
          refundAmount
        ) > 0.009
      ) {
        throw new RefundError(
          400,
          'Refund payment total does not match refund amount',
          {
            refundAmount,
            paymentTotal:
              refundPaymentTotal
          }
        );
      }

    } else if (
      Array.isArray(payments) &&
      payments.length > 0
    ) {
      throw new RefundError(
        400,
        'Refund payment is not required for zero refund amount'
      );
    }


    // =================================================
    // CREATE REFUND HEADER
    // =================================================

    const refundResult =
      await client.query(
        `
          INSERT INTO refunds (
            sale_id,
            processed_by,
            reason,
            refund_amount,
            shift_id,
            client_refund_id,
            request_fingerprint
          )

          VALUES (
            $1,
            $2,
            $3,
            $4,
            $5,
            $6,
            $7
          )

          RETURNING *
        `,
        [
          id,
          user.userId,
          cleanText(reason),
          refundAmount,
          currentShift.id,
          normalizedClientRefundId,
          requestFingerprint
        ]
      );


    const refund =
      refundResult.rows[0];


    // =================================================
    // REFUND ITEMS + STOCK RESTORE
    // =================================================

    const responseItems = [];


    for (
      const item
      of preparedItems
    ) {

      const refundItemResult =
        await client.query(
          `
            INSERT INTO refund_items (
              refund_id,
              sale_item_id,
              quantity,
              refund_amount,
              restore_stock
            )

            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5
            )

            RETURNING *
          `,
          [
            refund.id,
            item.saleItemId,
            item.quantity,
            item.refundAmount,
            item.restoreStock
          ]
        );


      // ===============================================
      // RESTORE STOCK
      // ===============================================

      if (item.restoreStock) {

        const originalQuantity =
          Number(
            item.saleItem.quantity
          );

        const restoreRatio =
          item.quantity /
          originalQuantity;


        // ---------------------------------------------
        // Direct product stock
        // ---------------------------------------------

        if (
          item.saleItem.stock_mode ===
          'product'
        ) {

          if (
            item.saleItem.product_id ===
            null
          ) {
            throw new RefundError(
              400,
              `Cannot restore deleted product ${item.saleItem.product_name}`
            );
          }


          const productId =
            Number(
              item.saleItem.product_id
            );


          await client.query(
            `
              INSERT INTO inventory (
                branch_id,
                product_id,
                quantity
              )

              VALUES (
                $1,
                $2,
                $3
              )

              ON CONFLICT (
                branch_id,
                product_id
              )

              DO UPDATE SET
                quantity =
                  inventory.quantity +
                  EXCLUDED.quantity,

                updated_at =
                  NOW()
            `,
            [
              sale.branch_id,
              productId,
              item.quantity
            ]
          );


          await client.query(
            `
              INSERT INTO stock_movements (
                branch_id,
                product_id,
                movement_type,
                quantity_change,
                reference_type,
                reference_id,
                note,
                created_by
              )

              VALUES (
                $1,
                $2,
                'return',
                $3,
                'refund',
                $4,
                $5,
                $6
              )
            `,
            [
              sale.branch_id,
              productId,
              item.quantity,
              refund.id,
              cleanText(reason) ??
                sale.receipt_no,
              user.userId
            ]
          );
        }


        // ---------------------------------------------
        // Ingredient snapshots
        //
        // Recipe product:
        //   restores recipe + modifier ingredients.
        //
        // Direct product:
        //   restores modifier ingredients, if any.
        // ---------------------------------------------

        const ingredientResult =
          await client.query(
            `
              SELECT
                ingredient_id,
                ingredient_name,
                unit,
                quantity_used

              FROM sale_item_ingredients

              WHERE sale_item_id = $1

              ORDER BY id
            `,
            [
              item.saleItemId
            ]
          );


        for (
          const ingredient
          of ingredientResult.rows
        ) {

          if (
            ingredient.ingredient_id ===
            null
          ) {
            throw new RefundError(
              400,
              `Cannot restore deleted ingredient ${ingredient.ingredient_name}`
            );
          }


          const ingredientId =
            Number(
              ingredient.ingredient_id
            );


          const restoreQuantity =
            qty(
              Number(
                ingredient.quantity_used
              ) *
              restoreRatio
            );


          if (
            restoreQuantity <= 0
          ) {
            continue;
          }


          await client.query(
            `
              INSERT INTO branch_ingredient_inventory (
                branch_id,
                ingredient_id,
                quantity
              )

              VALUES (
                $1,
                $2,
                $3
              )

              ON CONFLICT (
                branch_id,
                ingredient_id
              )

              DO UPDATE SET
                quantity =
                  branch_ingredient_inventory.quantity +
                  EXCLUDED.quantity,

                updated_at =
                  NOW()
            `,
            [
              sale.branch_id,
              ingredientId,
              restoreQuantity
            ]
          );


          await client.query(
            `
              INSERT INTO ingredient_stock_movements (
                branch_id,
                ingredient_id,
                movement_type,
                quantity_change,
                reference_type,
                reference_id,
                note,
                created_by
              )

              VALUES (
                $1,
                $2,
                'return',
                $3,
                'refund',
                $4,
                $5,
                $6
              )
            `,
            [
              sale.branch_id,
              ingredientId,
              restoreQuantity,
              refund.id,
              cleanText(reason) ??
                sale.receipt_no,
              user.userId
            ]
          );
        }
      }


      responseItems.push({
        id:
          Number(
            refundItemResult
              .rows[0]
              .id
          ),

        saleItemId:
          item.saleItemId,

        productName:
          item.saleItem
            .product_name,

        variantName:
          item.saleItem
            .variant_name,

        quantity:
          item.quantity,

        refundAmount:
          item.refundAmount,

        restoreStock:
          item.restoreStock
      });
    }


    // =================================================
    // REFUND PAYMENT RECORDS
    // =================================================

    const responsePayments = [];


    for (
      const payment
      of preparedPayments
    ) {

      const result =
        await client.query(
          `
            INSERT INTO refund_payments (
              refund_id,
              method,
              amount,
              reference
            )

            VALUES (
              $1,
              $2,
              $3,
              $4
            )

            RETURNING *
          `,
          [
            refund.id,
            payment.method,
            payment.amount,
            payment.reference
          ]
        );


      responsePayments.push({
        id:
          Number(
            result.rows[0].id
          ),

        method:
          result.rows[0].method,

        amount:
          Number(
            result.rows[0].amount
          ),

        reference:
          result.rows[0].reference
      });
    }


    // =================================================
    // SALE STATUS
    // =================================================

    const statusResult =
      await client.query(
        `
          SELECT
            NOT EXISTS (
              SELECT 1

              FROM sale_items si

              LEFT JOIN (
                SELECT
                  ri.sale_item_id,
                  SUM(ri.quantity)
                    AS refunded_quantity

                FROM refund_items ri

                JOIN refunds r
                  ON r.id =
                     ri.refund_id

                WHERE r.sale_id = $1

                GROUP BY
                  ri.sale_item_id
              ) rq

                ON rq.sale_item_id =
                   si.id

              WHERE si.sale_id = $1

                AND COALESCE(
                  rq.refunded_quantity,
                  0
                ) <
                si.quantity
            ) AS fully_refunded
        `,
        [id]
      );


    const finalFullyRefunded =
      Boolean(
        statusResult
          .rows[0]
          .fully_refunded
      );


    const newSaleStatus =
      finalFullyRefunded
        ? 'refunded'
        : 'partially_refunded';


    await client.query(
      `
        UPDATE sales
        SET status = $1
        WHERE id = $2
      `,
      [
        newSaleStatus,
        id
      ]
    );


    // =================================================
    // AUDIT REFUND
    // =================================================

    await writeAuditLog(
      client,
      {
        actor:
          user,

        action:
          'REFUND_CREATED',

        entityType:
          'refund',

        entityId:
          Number(refund.id),

        branchId:
          Number(sale.branch_id),

        before: {
          saleStatus:
            sale.status,

          previouslyRefundedAmount:
            previousRefundAmount
        },

        after: {
          refundId:
            Number(refund.id),

          saleId:
            id,

          shiftId:
            currentShift.id,

          refundAmount,

          reason:
            refund.reason,

          saleStatus:
            newSaleStatus
        },

        metadata: {
          itemCount:
            preparedItems.length,

          paymentCount:
            preparedPayments.length,

          fullyRefunded:
            finalFullyRefunded,

          items:
            preparedItems.map(
              item => ({
                saleItemId:
                  item.saleItemId,

                quantity:
                  item.quantity,

                refundAmount:
                  item.refundAmount,

                restoreStock:
                  item.restoreStock
              })
            )
        }
      }
    );


    // =================================================
    // SAVE IDEMPOTENT RESPONSE
    // =================================================

    const refundResponse = {
      status: 'ok',

      refund: {
        id:
          Number(refund.id),

        saleId:
          id,

        branchId:
          Number(sale.branch_id),

        clientRefundId:
          normalizedClientRefundId,

        shiftId:
          currentShift.id,

        refundAmount,

        reason:
          refund.reason,

        saleStatus:
          newSaleStatus,

        createdAt:
          refund.created_at
      },

      items:
        responseItems,

      payments:
        responsePayments
    };

    await client.query(
      `
        UPDATE refunds

        SET refund_response =
          $1::jsonb

        WHERE id = $2
      `,
      [
        JSON.stringify(
          refundResponse
        ),

        refund.id
      ]
    );


    // =================================================
    // COMMIT
    // =================================================

    await client.query(
      'COMMIT'
    );

    return refundResponse;


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback error
    }

    throw error;

  } finally {
    client.release();
  }
}
