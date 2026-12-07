export class SalesReadError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'SalesReadError';
    this.statusCode = statusCode;
  }
}

function numberOrNull(value) {
  if (value === null || value === undefined) {
    return null;
  }

  return Number(value);
}

function checkBranchAccess(user, requestedBranchId) {
  const branchId = Number(
    requestedBranchId ?? user.branchId
  );

  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new SalesReadError(
      400,
      'Invalid branch ID'
    );
  }

  if (
    !['owner', 'admin'].includes(user.role) &&
    Number(user.branchId) !== branchId
  ) {
    throw new SalesReadError(
      403,
      'Forbidden'
    );
  }

  return branchId;
}


// =====================================================
// SALES LIST
// =====================================================

export async function getSalesList(
  pool,
  user,
  query = {}
) {
  const branchId = checkBranchAccess(
    user,
    query.branchId
  );

  const limit = Math.min(
    Math.max(Number(query.limit) || 50, 1),
    100
  );

  const offset = Math.max(
    Number(query.offset) || 0,
    0
  );

  const allowedStatuses = [
    'pending',
    'completed',
    'partially_refunded',
    'cancelled',
    'refunded'
  ];

  const values = [branchId];
  const conditions = [
    `s.branch_id = $1`
  ];

  if (query.status) {
    if (!allowedStatuses.includes(query.status)) {
      throw new SalesReadError(
        400,
        'Invalid sale status'
      );
    }

    values.push(query.status);

    conditions.push(
      `s.status = $${values.length}`
    );
  }

  values.push(limit);

  const limitIndex = values.length;

  values.push(offset);

  const offsetIndex = values.length;

  const result = await pool.query(
    `
      SELECT
        s.id,
        s.receipt_no,
        s.order_type,

        s.subtotal,
        s.discount_amount,
        s.tax,
        s.total,

        s.status,
        s.customer_name,

        s.sold_at,

        u.username AS cashier_username,

        p.name AS promotion_name

      FROM sales s

      LEFT JOIN users u
        ON u.id = s.cashier_id

      LEFT JOIN promotions p
        ON p.id = s.promotion_id

      WHERE ${conditions.join(' AND ')}

      ORDER BY s.sold_at DESC, s.id DESC

      LIMIT $${limitIndex}
      OFFSET $${offsetIndex}
    `,
    values
  );

  return {
    branchId,
    limit,
    offset,

    sales: result.rows.map(row => ({
      id: Number(row.id),

      receiptNo:
        row.receipt_no,

      orderType:
        row.order_type,

      subtotal:
        Number(row.subtotal),

      discountAmount:
        Number(row.discount_amount),

      tax:
        Number(row.tax),

      total:
        Number(row.total),

      status:
        row.status,

      customerName:
        row.customer_name,

      cashierUsername:
        row.cashier_username,

      promotionName:
        row.promotion_name,

      soldAt:
        row.sold_at
    }))
  };
}


// =====================================================
// SALE DETAILS
// =====================================================

export async function getSaleDetails(
  pool,
  user,
  saleId
) {
  const id = Number(saleId);

  if (!Number.isInteger(id) || id <= 0) {
    throw new SalesReadError(
      400,
      'Invalid sale ID'
    );
  }

  const saleResult = await pool.query(
    `
      SELECT
        s.*,

        b.name AS branch_name,
        b.code AS branch_code,

        u.username AS cashier_username,

        p.name AS promotion_name,
        p.code AS promotion_code

      FROM sales s

      JOIN branches b
        ON b.id = s.branch_id

      LEFT JOIN users u
        ON u.id = s.cashier_id

      LEFT JOIN promotions p
        ON p.id = s.promotion_id

      WHERE s.id = $1
    `,
    [id]
  );

  if (saleResult.rowCount === 0) {
    throw new SalesReadError(
      404,
      'Sale not found'
    );
  }

  const sale = saleResult.rows[0];

  checkBranchAccess(
    user,
    sale.branch_id
  );


  // ---------------------------------------------------
  // ITEMS
  // ---------------------------------------------------

  const itemResult = await pool.query(
    `
      SELECT
        si.*,
        COALESCE(
          (
            SELECT SUM(ri.quantity)
            FROM refund_items ri
            JOIN refunds r ON r.id = ri.refund_id
            WHERE ri.sale_item_id = si.id
              AND r.sale_id = $1
          ),
          0
        ) AS refunded_quantity
      FROM sale_items si
      WHERE si.sale_id = $1
      ORDER BY id ASC
    `,
    [id]
  );

  const itemIds = itemResult.rows.map(
    row => Number(row.id)
  );


  // ---------------------------------------------------
  // MODIFIERS
  // ---------------------------------------------------

  let modifierRows = [];

  if (itemIds.length > 0) {
    const result = await pool.query(
      `
        SELECT
          sale_item_id,
          modifier_id,
          modifier_name,
          option_id,
          option_name,
          price_adjustment

        FROM sale_item_modifiers

        WHERE sale_item_id
          = ANY($1::bigint[])

        ORDER BY id ASC
      `,
      [itemIds]
    );

    modifierRows = result.rows;
  }


  // ---------------------------------------------------
  // INGREDIENT SNAPSHOTS
  // ---------------------------------------------------

  let ingredientRows = [];

  if (itemIds.length > 0) {
    const result = await pool.query(
      `
        SELECT
          sale_item_id,
          ingredient_id,
          ingredient_name,
          unit,
          quantity_used

        FROM sale_item_ingredients

        WHERE sale_item_id
          = ANY($1::bigint[])

        ORDER BY id ASC
      `,
      [itemIds]
    );

    ingredientRows = result.rows;
  }


  const modifiersByItem = new Map();
  const ingredientsByItem = new Map();


  for (const row of modifierRows) {
    const itemId =
      Number(row.sale_item_id);

    if (!modifiersByItem.has(itemId)) {
      modifiersByItem.set(itemId, []);
    }

    modifiersByItem.get(itemId).push({
      modifierId:
        numberOrNull(row.modifier_id),

      modifierName:
        row.modifier_name,

      optionId:
        numberOrNull(row.option_id),

      optionName:
        row.option_name,

      priceAdjustment:
        Number(row.price_adjustment)
    });
  }


  for (const row of ingredientRows) {
    const itemId =
      Number(row.sale_item_id);

    if (!ingredientsByItem.has(itemId)) {
      ingredientsByItem.set(itemId, []);
    }

    ingredientsByItem.get(itemId).push({
      ingredientId:
        numberOrNull(row.ingredient_id),

      ingredientName:
        row.ingredient_name,

      quantityUsed:
        Number(row.quantity_used),

      unit:
        row.unit
    });
  }


  const items = itemResult.rows.map(row => {
    const itemId = Number(row.id);

    return {
      id: itemId,

      productId:
        numberOrNull(row.product_id),

      productName:
        row.product_name,

      variantId:
        numberOrNull(row.variant_id),

      variantName:
        row.variant_name,

      quantity:
        Number(row.quantity),

      originalQuantity:
        Number(row.quantity),

      refundedQuantity:
        Math.max(0, Number(row.refunded_quantity)),

      remainingRefundableQuantity:
        Math.max(
          0,
          Number(row.quantity) - Number(row.refunded_quantity)
        ),

      unitPrice:
        Number(row.unit_price),

      unitCost:
        Number(row.unit_cost),

      discount:
        Number(row.discount),

      lineTotal:
        Number(row.line_total),

      note:
        row.note,

      modifiers:
        modifiersByItem.get(itemId) ?? [],

      ingredients:
        ingredientsByItem.get(itemId) ?? []
    };
  });


  // ---------------------------------------------------
  // PAYMENTS
  // ---------------------------------------------------

  const paymentResult = await pool.query(
    `
      SELECT
        id,
        method,
        amount,
        reference,
        paid_at

      FROM payments

      WHERE sale_id = $1

      ORDER BY id ASC
    `,
    [id]
  );

  const refundMoneyResult = await pool.query(
    `
      SELECT COALESCE(SUM(refund_amount), 0) AS refunded_amount
      FROM refunds
      WHERE sale_id = $1
    `,
    [id]
  );

  const refundedAmount = Math.round(
    (Number(refundMoneyResult.rows[0].refunded_amount) + Number.EPSILON) * 100
  ) / 100;

  const remainingRefundableAmount = Math.round(
    (Math.max(0, Number(sale.total) - refundedAmount) + Number.EPSILON) * 100
  ) / 100;


  return {
    sale: {
      id:
        Number(sale.id),

      branchId:
        Number(sale.branch_id),

      branchName:
        sale.branch_name,

      branchCode:
        sale.branch_code,

      receiptNo:
        sale.receipt_no,

      cashierId:
        numberOrNull(sale.cashier_id),

      cashierUsername:
        sale.cashier_username,

      orderType:
        sale.order_type,

      subtotal:
        Number(sale.subtotal),

      discountPercent:
        Number(sale.discount_percent),

      discountAmount:
        Number(sale.discount_amount),

      tax:
        Number(sale.tax),

      total:
        Number(sale.total),

      refundedAmount,

      remainingRefundableAmount,

      promotionId:
        numberOrNull(sale.promotion_id),

      promotionName:
        sale.promotion_name,

      promotionCode:
        sale.promotion_code,

      status:
        sale.status,

      customerName:
        sale.customer_name,

      note:
        sale.note,

      soldAt:
        sale.sold_at,

      createdAt:
        sale.created_at
    },

    items,

    payments:
      paymentResult.rows.map(row => ({
        id:
          Number(row.id),

        method:
          row.method,

        amount:
          Number(row.amount),

        reference:
          row.reference,

        paidAt:
          row.paid_at
      }))
  };
}


// =====================================================
// FIND BY RECEIPT NUMBER
// =====================================================

export async function getSaleByReceipt(
  pool,
  user,
  receiptNo,
  requestedBranchId = null
) {
  const receipt = String(
    receiptNo ?? ''
  ).trim();

  if (!receipt) {
    throw new SalesReadError(
      400,
      'Receipt number is required'
    );
  }

  const branchId = checkBranchAccess(
    user,
    requestedBranchId
  );

  const result = await pool.query(
    `
      SELECT id
      FROM sales
      WHERE branch_id = $1
        AND receipt_no = $2
      LIMIT 1
    `,
    [
      branchId,
      receipt
    ]
  );

  if (result.rowCount === 0) {
    throw new SalesReadError(
      404,
      'Receipt not found'
    );
  }

  return getSaleDetails(
    pool,
    user,
    result.rows[0].id
  );
}
