import {
  createHash
} from 'node:crypto';

import {
  priceCartItem,
  applyPromotion
} from './pricing.js';

import {
  buildStockPlan,
  lockAndValidateStock,
  deductStock
} from './stock.js';

import {
  generateReceiptNumber
} from './receipt.js';


import {
  requireOpenShift
} from '../shifts/service.js';

export class CheckoutError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'CheckoutError';
    this.statusCode = statusCode;
    this.details = details;
  }
}


function money(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new CheckoutError(
      400,
      'Invalid monetary value'
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 100
  ) / 100;
}


function cleanText(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const text = value.trim();

  return text || null;
}


function positiveInteger(
  value,
  fieldName
) {
  const number = Number(value);

  if (
    !Number.isInteger(number) ||
    number <= 0
  ) {
    throw new CheckoutError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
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

// =====================================================
// CHECKOUT
// =====================================================

export async function checkoutSale(
  pool,
  user,
  body
) {
  const {
    clientOrderId,

    branchId,
    orderType = 'dine_in',

    promotionId = null,
    promotionCode = null,

    customerName,
    note,

    items,
    payments = []
  } = body ?? {};


  const targetBranchId =
    positiveInteger(
      branchId ?? user.branchId,
      'branchId'
    );

const normalizedClientOrderId =
  cleanText(clientOrderId);


if (
  !normalizedClientOrderId ||
  normalizedClientOrderId.length < 8 ||
  normalizedClientOrderId.length > 100
) {
  throw new CheckoutError(
    400,
    'clientOrderId is required and must be between 8 and 100 characters'
  );
}


const requestFingerprint =
  createRequestFingerprint({
    branchId:
      targetBranchId,

    cashierId:
      Number(user.userId),

    orderType,

    promotionId:
      promotionId === null
        ? null
        : Number(promotionId),

    promotionCode:
      cleanText(promotionCode),

    customerName:
      cleanText(customerName),

    note:
      cleanText(note),

    items,

    payments
  });

  // ---------------------------------------------------
  // BRANCH PERMISSION
  // ---------------------------------------------------

  if (
    !['owner', 'admin'].includes(
      user.role
    ) &&
    Number(user.branchId) !==
      targetBranchId
  ) {
    throw new CheckoutError(
      403,
      'You cannot create sales for another branch'
    );
  }


  // ---------------------------------------------------
  // ORDER TYPE
  // ---------------------------------------------------

  if (
    ![
      'dine_in',
      'take_away'
    ].includes(orderType)
  ) {
    throw new CheckoutError(
      400,
      'Invalid order type'
    );
  }


  // ---------------------------------------------------
  // CART
  // ---------------------------------------------------

  if (
    !Array.isArray(items) ||
    items.length === 0
  ) {
    throw new CheckoutError(
      400,
      'Sale must contain at least one item'
    );
  }


  const client =
    await pool.connect();


  try {
    await client.query('BEGIN');

    // =================================================
    // IDEMPOTENCY LOCK
    // =================================================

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
        `checkout:${targetBranchId}:${normalizedClientOrderId}`
      ]
    );


    const existingSaleResult =
      await client.query(
        `
          SELECT
            id,
            request_fingerprint,
            checkout_response

          FROM sales

          WHERE branch_id = $1
            AND client_order_id = $2

          LIMIT 1
        `,
        [
          targetBranchId,
          normalizedClientOrderId
        ]
      );


    if (
      existingSaleResult.rowCount > 0
    ) {
      const existingSale =
        existingSaleResult.rows[0];


      if (
        existingSale.request_fingerprint !==
        requestFingerprint
      ) {
        throw new CheckoutError(
          409,
          'clientOrderId has already been used for a different checkout'
        );
      }


      if (
        !existingSale.checkout_response
      ) {
        throw new CheckoutError(
          409,
          'Previous checkout exists but its response is unavailable'
        );
      }


      await client.query(
        'COMMIT'
      );


      return {
        ...existingSale.checkout_response,

        replayed: true
      };
    }

    // =================================================
    // REQUIRE OPEN SHIFT
    // =================================================

    const currentShift =
      await requireOpenShift(
        client,
        user,
        targetBranchId
      );


    // =================================================
    // PRICE ITEMS
    // =================================================

    const pricedItems = [];

    for (const item of items) {
      const priced =
        await priceCartItem(
          client,
          item
        );

      pricedItems.push(priced);
    }


    const subtotal = money(
      pricedItems.reduce(
        (sum, item) =>
          sum +
          Number(item.lineSubtotal),
        0
      )
    );


    // =================================================
    // PROMOTION
    // =================================================

    const promotionResult =
      await applyPromotion(
        client,
        {
          promotionId,
          promotionCode,

          branchId:
            targetBranchId,

          orderType,

          items:
            pricedItems
        }
      );


    const discountAmount =
      money(
        promotionResult.discountAmount
      );


    const discountPercent =
      money(
        promotionResult.discountPercent
      );


    // Tax foundation.
    // Myanmar shop-specific tax rules can be added later.
    const tax = 0;


    const total = money(
      Math.max(
        0,
        subtotal -
        discountAmount +
        tax
      )
    );


    // =================================================
    // PAYMENTS
    // =================================================

    const allowedMethods = new Set([
      'cash',
      'card',
      'mobile',
      'bank',
      'other'
    ]);


    if (
      total > 0 &&
      (
        !Array.isArray(payments) ||
        payments.length === 0
      )
    ) {
      throw new CheckoutError(
        400,
        'Payment is required'
      );
    }


    if (
      total === 0 &&
      payments.length > 0
    ) {
      throw new CheckoutError(
        400,
        'Payment is not required for a zero-total sale'
      );
    }


    let paymentTotal = 0;

    const preparedPayments = [];


    for (const payment of payments) {

      if (
        !allowedMethods.has(
          payment.method
        )
      ) {
        throw new CheckoutError(
          400,
          `Invalid payment method: ${payment.method}`
        );
      }


      const amount =
        money(payment.amount);


      if (amount <= 0) {
        throw new CheckoutError(
          400,
          'Payment amount must be greater than zero'
        );
      }


      paymentTotal = money(
        paymentTotal + amount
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
        paymentTotal - total
      ) > 0.009
    ) {
      throw new CheckoutError(
        400,
        'Payment total does not match sale total',
        {
          saleTotal:
            total,

          paymentTotal
        }
      );
    }


    // =================================================
    // STOCK PLAN
    // =================================================

    const stockPlan =
      await buildStockPlan(
        client,
        pricedItems
      );


    // Lock rows before creating sale.
    await lockAndValidateStock(
      client,
      targetBranchId,
      stockPlan
    );


    // =================================================
    // RECEIPT
    // =================================================

    const receipt =
      await generateReceiptNumber(
        client,
        targetBranchId
      );


    // =================================================
    // SALE HEADER
    // =================================================

    const saleResult =
      await client.query(
        `
          INSERT INTO sales (
            branch_id,
            cashier_id,
            promotion_id,

            receipt_no,
            order_type,

            subtotal,
            discount_percent,
            discount_amount,
            tax,
            total,

            status,

            customer_name,
            note,
            
            client_order_id,
            request_fingerprint,
            shift_id
          )

          VALUES (
            $1,
            $2,
            $3,

            $4,
            $5,

            $6,
            $7,
            $8,
            $9,
            $10,

            'completed',

            $11,
            $12,

            $13,
            $14,
            $15
          )

          RETURNING *
        `,
        [
          targetBranchId,

          user.userId,

          promotionResult.promotion
            ? promotionResult.promotion.id
            : null,

          receipt.receiptNo,

          orderType,

          subtotal,

          discountPercent,

          discountAmount,

          tax,

          total,

          cleanText(customerName),

          cleanText(note),

          normalizedClientOrderId,

          requestFingerprint,

          currentShift.id
        ]
      );


    const sale =
      saleResult.rows[0];


    // =================================================
    // SALE ITEMS
    // =================================================

    const savedItems = [];


    for (
      let index = 0;
      index < pricedItems.length;
      index += 1
    ) {
      const item =
        pricedItems[index];

      const itemStockPlan =
        stockPlan.itemPlans[index];


      const saleItemResult =
        await client.query(
          `
            INSERT INTO sale_items (
              sale_id,

              product_id,
              product_name,

              variant_id,
              variant_name,

              stock_mode,

              quantity,

              unit_price,
              unit_cost,

              discount,

              line_total,

              note
            )

            VALUES (
              $1,

              $2,
              $3,

              $4,
              $5,

              $6,

              $7,

              $8,
              $9,

               0,

              $10,

              $11
            )

            RETURNING *
          `,
          [
            sale.id,

            item.productId,
            item.productName,

            item.variantId,
            item.variantName,

            itemStockPlan.stockMode,

            item.quantity,

            item.unitPrice,
            item.unitCost,

            item.lineSubtotal,

            cleanText(
              items[index]?.note
            )
          ]
        );


      const saleItem =
        saleItemResult.rows[0];


      // -----------------------------------------------
      // MODIFIER SNAPSHOTS
      // -----------------------------------------------

      for (
        const option
        of item.selectedOptions
      ) {
        await client.query(
          `
            INSERT INTO sale_item_modifiers (
              sale_item_id,

              modifier_id,
              modifier_name,

              option_id,
              option_name,

              price_adjustment
            )

            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5,
              $6
            )
          `,
          [
            saleItem.id,

            option.modifierId,
            option.modifierName,

            option.id,
            option.name,

            option.priceAdjustment
          ]
        );
      }


      // -----------------------------------------------
      // INGREDIENT SNAPSHOTS
      // -----------------------------------------------

      for (
        const ingredient
        of itemStockPlan.ingredients
      ) {
        await client.query(
          `
            INSERT INTO sale_item_ingredients (
              sale_item_id,

              ingredient_id,
              ingredient_name,

              unit,
              quantity_used
            )

            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5
            )
          `,
          [
            saleItem.id,

            ingredient.ingredientId,

            ingredient.ingredientName,

            ingredient.unit,

            ingredient.quantity
          ]
        );
      }


      savedItems.push({
        id:
          Number(saleItem.id),

        productId:
          item.productId,

        productName:
          item.productName,

        variantId:
          item.variantId,

        variantName:
          item.variantName,

        quantity:
          item.quantity,

        basePrice:
          item.basePrice,

        modifierPrice:
          item.modifierPrice,

        unitPrice:
          item.unitPrice,

        lineSubtotal:
          item.lineSubtotal,

        modifiers:
          item.selectedOptions,

        stockMode:
          itemStockPlan.stockMode,

        ingredients:
          itemStockPlan.ingredients
      });
    }


    // =================================================
    // DEDUCT STOCK
    // =================================================

    await deductStock(
      client,
      {
        branchId:
          targetBranchId,

        stockPlan,

        saleId:
          sale.id,

        receiptNo:
          receipt.receiptNo,

        userId:
          user.userId
      }
    );


    // =================================================
    // PAYMENTS
    // =================================================

    const savedPayments = [];


    for (
      const payment
      of preparedPayments
    ) {
      const result =
        await client.query(
          `
            INSERT INTO payments (
              sale_id,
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
            sale.id,
            payment.method,
            payment.amount,
            payment.reference
          ]
        );


      savedPayments.push({
        id:
          Number(
            result.rows[0].id
          ),

        method:
          result.rows[0].method,

        amount:
          money(
            result.rows[0].amount
          ),

        reference:
          result.rows[0].reference
      });
    }


    const checkoutResponse = {
      status: 'ok',

      replayed: false,

      sale: {
        id:
          Number(sale.id),

        receiptNo:
          receipt.receiptNo,

        branch:
          receipt.branch,

        cashierId:
          Number(user.userId),

        shiftId:
          currentShift.id,

        orderType,

        subtotal,

        promotion:
          promotionResult.promotion,

        discountPercent,

        discountAmount,

        tax,

        total,

        customerName:
          sale.customer_name,

        note:
          sale.note,

        status:
          sale.status,

        soldAt:
          sale.sold_at
      },

      items:
        savedItems,

      payments:
        savedPayments
    };



    // =================================================
    // SAVE IDEMPOTENT RESPONSE
    // =================================================

    await client.query(
      `
        UPDATE sales

        SET checkout_response =
          $1::jsonb

        WHERE id = $2
      `,
      [
        JSON.stringify(
          checkoutResponse
        ),

        sale.id
      ]
    );


    // =================================================
    // COMMIT
    // =================================================

    await client.query(
      'COMMIT'
    );


    return checkoutResponse;



  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback error.
    }

    throw error;

  } finally {
    client.release();
  }
}
