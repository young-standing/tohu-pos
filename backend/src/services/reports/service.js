export class ReportError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'ReportError';
    this.statusCode = statusCode;
    this.details = details;
  }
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
    throw new ReportError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
}


function validateDate(
  value,
  fieldName
) {
  if (
    value === undefined ||
    value === null ||
    value === ''
  ) {
    return null;
  }

  const text = String(value);

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(text)
  ) {
    throw new ReportError(
      400,
      `${fieldName} must use YYYY-MM-DD`
    );
  }

  const [
    year,
    month,
    day
  ] = text
    .split('-')
    .map(Number);

  const date =
    new Date(
      Date.UTC(
        year,
        month - 1,
        day
      )
    );

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new ReportError(
      400,
      `Invalid ${fieldName}`
    );
  }

  return text;
}


function money(value) {
  return Math.round(
    (
      Number(value || 0) +
      Number.EPSILON
    ) * 100
  ) / 100;
}


function numberValue(value) {
  return Number(value || 0);
}


function resolveBranch(
  actor,
  requestedBranchId
) {
  if (
    actor.role === 'manager'
  ) {
    if (!actor.branchId) {
      throw new ReportError(
        400,
        'Manager is not assigned to a branch'
      );
    }

    if (
      requestedBranchId &&
      Number(requestedBranchId) !==
        Number(actor.branchId)
    ) {
      throw new ReportError(
        403,
        'You cannot view another branch report'
      );
    }

    return Number(
      actor.branchId
    );
  }


  if (
    requestedBranchId !== undefined &&
    requestedBranchId !== null &&
    requestedBranchId !== ''
  ) {
    return positiveInteger(
      requestedBranchId,
      'branchId'
    );
  }


  return null;
}


function buildPeriod(
  query
) {
  const from =
    validateDate(
      query.from,
      'from'
    );

  const to =
    validateDate(
      query.to,
      'to'
    );

  if (
    from &&
    to &&
    from > to
  ) {
    throw new ReportError(
      400,
      'from cannot be after to'
    );
  }


  return {
    from,
    to
  };
}


function buildBaseValues(
  branchId,
  period
) {
  return [
    branchId,
    period.from,
    period.to
  ];
}


// =====================================================
// REPORT PERIOD SQL
//
// If no date is supplied:
//   today in Asia/Yangon
//
// If from is supplied but no to:
//   one day
//
// If to is supplied but no from:
//   one day
// =====================================================

const periodSql = `
  SELECT
    CASE
      WHEN $2::date IS NOT NULL
        THEN $2::date
      WHEN $3::date IS NOT NULL
        THEN $3::date
      ELSE
        (
          CURRENT_TIMESTAMP
          AT TIME ZONE 'Asia/Yangon'
        )::date
    END AS from_date,

    CASE
      WHEN $3::date IS NOT NULL
        THEN $3::date
      WHEN $2::date IS NOT NULL
        THEN $2::date
      ELSE
        (
          CURRENT_TIMESTAMP
          AT TIME ZONE 'Asia/Yangon'
        )::date
    END AS to_date
`;


const rangeSql = `
  SELECT
    from_date,
    to_date,

    from_date::timestamp
      AT TIME ZONE 'Asia/Yangon'
      AS starts_at,

    (
      (to_date + 1)::timestamp
      AT TIME ZONE 'Asia/Yangon'
    ) AS ends_at

  FROM report_period
`;


// =====================================================
// DASHBOARD
// =====================================================

export async function getDashboardReport(
  pool,
  actor,
  query = {}
) {
  const branchId =
    resolveBranch(
      actor,
      query.branchId
    );

  const period =
    buildPeriod(query);

  const values =
    buildBaseValues(
      branchId,
      period
    );


  // ---------------------------------------------------
  // SUMMARY
  // ---------------------------------------------------

  const summaryResult =
    await pool.query(
      `
        WITH report_period AS (
          ${periodSql}
        ),

        report_range AS (
          ${rangeSql}
        ),

        sale_summary AS (
          SELECT
            COUNT(*)::int
              AS order_count,

            COALESCE(
              SUM(s.total),
              0
            )
              AS gross_sales

          FROM sales s

          CROSS JOIN report_range r

          WHERE
            s.sold_at >= r.starts_at
            AND s.sold_at < r.ends_at

            AND s.status <>
              'cancelled'

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )
        ),

        refund_summary AS (
          SELECT
            COUNT(*)::int
              AS refund_count,

            COALESCE(
              SUM(rf.refund_amount),
              0
            )
              AS refund_amount

          FROM refunds rf

          JOIN sales s
            ON s.id =
               rf.sale_id

          CROSS JOIN report_range r

          WHERE
            rf.created_at >=
              r.starts_at

            AND rf.created_at <
              r.ends_at

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )
        ),

        sale_cogs AS (
          SELECT
            COALESCE(
              SUM(
                si.unit_cost *
                si.quantity
              ),
              0
            )
              AS amount

          FROM sale_items si

          JOIN sales s
            ON s.id =
               si.sale_id

          CROSS JOIN report_range r

          WHERE
            s.sold_at >=
              r.starts_at

            AND s.sold_at <
              r.ends_at

            AND s.status <>
              'cancelled'

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )
        ),

        restored_cogs AS (
          SELECT
            COALESCE(
              SUM(
                si.unit_cost *
                ri.quantity
              ),
              0
            )
              AS amount

          FROM refund_items ri

          JOIN refunds rf
            ON rf.id =
               ri.refund_id

          JOIN sale_items si
            ON si.id =
               ri.sale_item_id

          JOIN sales s
            ON s.id =
               rf.sale_id

          CROSS JOIN report_range r

          WHERE
            ri.restore_stock = TRUE

            AND rf.created_at >=
              r.starts_at

            AND rf.created_at <
              r.ends_at

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )
        )

        SELECT
          r.from_date,
          r.to_date,

          ss.order_count,
          ss.gross_sales,

          rs.refund_count,
          rs.refund_amount,

          sc.amount
            AS sale_cogs,

          rc.amount
            AS restored_cogs

        FROM report_range r

        CROSS JOIN sale_summary ss
        CROSS JOIN refund_summary rs
        CROSS JOIN sale_cogs sc
        CROSS JOIN restored_cogs rc
      `,
      values
    );


  const summaryRow =
    summaryResult.rows[0];

  const grossSales =
    money(
      summaryRow.gross_sales
    );

  const refundAmount =
    money(
      summaryRow.refund_amount
    );

  const netSales =
    money(
      grossSales -
      refundAmount
    );

  const saleCogs =
    money(
      summaryRow.sale_cogs
    );

  const restoredCogs =
    money(
      summaryRow.restored_cogs
    );

  const netCogs =
    money(
      saleCogs -
      restoredCogs
    );

  const grossProfit =
    money(
      netSales -
      netCogs
    );

  const orderCount =
    Number(
      summaryRow.order_count
    );

  const averageOrder =
    orderCount > 0
      ? money(
          netSales /
          orderCount
        )
      : 0;

  const grossMarginPercent =
    netSales > 0
      ? money(
          grossProfit /
          netSales *
          100
        )
      : 0;


  // ---------------------------------------------------
  // PAYMENT BREAKDOWN
  // ---------------------------------------------------

  const paymentResult =
    await pool.query(
      `
        WITH report_period AS (
          ${periodSql}
        ),

        report_range AS (
          ${rangeSql}
        ),

        methods AS (
          SELECT unnest(
            ARRAY[
              'cash',
              'card',
              'mobile',
              'bank',
              'other'
            ]
          ) AS method
        ),

        sales_payments AS (
          SELECT
            p.method,

            SUM(p.amount)
              AS amount

          FROM payments p

          JOIN sales s
            ON s.id =
               p.sale_id

          CROSS JOIN report_range r

          WHERE
            p.paid_at >=
              r.starts_at

            AND p.paid_at <
              r.ends_at

            AND s.status <>
              'cancelled'

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )

          GROUP BY p.method
        ),

        refund_payments_sum AS (
          SELECT
            rp.method,

            SUM(rp.amount)
              AS amount

          FROM refund_payments rp

          JOIN refunds rf
            ON rf.id =
               rp.refund_id

          JOIN sales s
            ON s.id =
               rf.sale_id

          CROSS JOIN report_range r

          WHERE
            rp.created_at >=
              r.starts_at

            AND rp.created_at <
              r.ends_at

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )

          GROUP BY rp.method
        )

        SELECT
          m.method,

          COALESCE(
            sp.amount,
            0
          )
            AS sales_amount,

          COALESCE(
            rp.amount,
            0
          )
            AS refund_amount

        FROM methods m

        LEFT JOIN sales_payments sp
          ON sp.method =
             m.method

        LEFT JOIN refund_payments_sum rp
          ON rp.method =
             m.method

        ORDER BY m.method
      `,
      values
    );


  const paymentBreakdown =
    paymentResult.rows.map(
      row => {
        const sales =
          money(
            row.sales_amount
          );

        const refunds =
          money(
            row.refund_amount
          );

        return {
          method:
            row.method,

          sales,

          refunds,

          net:
            money(
              sales -
              refunds
            )
        };
      }
    );


  // ---------------------------------------------------
  // TOP PRODUCTS
  // ---------------------------------------------------

  const productResult =
    await pool.query(
      `
        WITH report_period AS (
          ${periodSql}
        ),

        report_range AS (
          ${rangeSql}
        ),

        sold AS (
          SELECT
            si.product_id,

            si.product_name,

            SUM(si.quantity)
              AS quantity,

            SUM(si.line_total)
              AS revenue

          FROM sale_items si

          JOIN sales s
            ON s.id =
               si.sale_id

          CROSS JOIN report_range r

          WHERE
            s.sold_at >=
              r.starts_at

            AND s.sold_at <
              r.ends_at

            AND s.status <>
              'cancelled'

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )

          GROUP BY
            si.product_id,
            si.product_name
        ),

        refunded AS (
          SELECT
            si.product_id,

            si.product_name,

            SUM(ri.quantity)
              AS quantity,

            SUM(ri.refund_amount)
              AS revenue

          FROM refund_items ri

          JOIN refunds rf
            ON rf.id =
               ri.refund_id

          JOIN sale_items si
            ON si.id =
               ri.sale_item_id

          JOIN sales s
            ON s.id =
               rf.sale_id

          CROSS JOIN report_range r

          WHERE
            rf.created_at >=
              r.starts_at

            AND rf.created_at <
              r.ends_at

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )

          GROUP BY
            si.product_id,
            si.product_name
        ),

        product_keys AS (
          SELECT
            product_id,
            product_name
          FROM sold

          UNION

          SELECT
            product_id,
            product_name
          FROM refunded
        )

        SELECT
          k.product_id,
          k.product_name,

          COALESCE(
            s.quantity,
            0
          )
            AS sold_quantity,

          COALESCE(
            rf.quantity,
            0
          )
            AS refunded_quantity,

          COALESCE(
            s.revenue,
            0
          )
            AS gross_revenue,

          COALESCE(
            rf.revenue,
            0
          )
            AS refund_amount

        FROM product_keys k

        LEFT JOIN sold s
          ON s.product_id
             IS NOT DISTINCT FROM
             k.product_id

         AND s.product_name =
             k.product_name

        LEFT JOIN refunded rf
          ON rf.product_id
             IS NOT DISTINCT FROM
             k.product_id

         AND rf.product_name =
             k.product_name

        ORDER BY
          (
            COALESCE(
              s.quantity,
              0
            )
            -
            COALESCE(
              rf.quantity,
              0
            )
          ) DESC,

          k.product_name ASC

        LIMIT 10
      `,
      values
    );


  const topProducts =
    productResult.rows.map(
      row => {
        const soldQuantity =
          numberValue(
            row.sold_quantity
          );

        const refundedQuantity =
          numberValue(
            row.refunded_quantity
          );

        const grossRevenue =
          money(
            row.gross_revenue
          );

        const refund =
          money(
            row.refund_amount
          );

        return {
          productId:
            row.product_id === null
              ? null
              : Number(
                  row.product_id
                ),

          productName:
            row.product_name,

          soldQuantity,

          refundedQuantity,

          netQuantity:
            soldQuantity -
            refundedQuantity,

          grossRevenue,

          refundAmount:
            refund,

          netRevenue:
            money(
              grossRevenue -
              refund
            )
        };
      }
    );


  // ---------------------------------------------------
  // LOW INGREDIENT STOCK
  // ---------------------------------------------------

  const ingredientLowResult =
    await pool.query(
      `
        SELECT
          bii.branch_id,

          b.name
            AS branch_name,

          i.id
            AS ingredient_id,

          i.name,

          i.unit,

          bii.quantity,

          bii.reorder_level

        FROM branch_ingredient_inventory bii

        JOIN ingredients i
          ON i.id =
             bii.ingredient_id

        JOIN branches b
          ON b.id =
             bii.branch_id

        WHERE
          i.is_active = TRUE

          AND b.is_active = TRUE

          AND bii.quantity <=
              bii.reorder_level

          AND (
            $1::bigint IS NULL
            OR bii.branch_id = $1
          )

        ORDER BY
          b.name,
          i.name
      `,
      [branchId]
    );


  // ---------------------------------------------------
  // LOW DIRECT PRODUCT STOCK
  // ---------------------------------------------------

  const productLowResult =
    await pool.query(
      `
        SELECT
          inv.branch_id,

          b.name
            AS branch_name,

          p.id
            AS product_id,

          p.name,

          inv.quantity,

          inv.reorder_level

        FROM inventory inv

        JOIN products p
          ON p.id =
             inv.product_id

        JOIN branches b
          ON b.id =
             inv.branch_id

        WHERE
          p.is_active = TRUE

          AND b.is_active = TRUE

          AND inv.quantity <=
              inv.reorder_level

          AND (
            $1::bigint IS NULL
            OR inv.branch_id = $1
          )

        ORDER BY
          b.name,
          p.name
      `,
      [branchId]
    );


  return {
    period: {
      from:
        summaryRow.from_date,

      to:
        summaryRow.to_date,

      timezone:
        'Asia/Yangon'
    },

    branchId,

    summary: {
      orderCount,

      refundCount:
        Number(
          summaryRow.refund_count
        ),

      grossSales,

      refunds:
        refundAmount,

      netSales,

      averageOrder,

      recordedCogs:
        netCogs,

      grossProfit,

      grossMarginPercent
    },

    payments:
      paymentBreakdown,

    topProducts,

    lowStock: {
      ingredients:
        ingredientLowResult.rows.map(
          row => ({
            branchId:
              Number(
                row.branch_id
              ),

            branchName:
              row.branch_name,

            ingredientId:
              Number(
                row.ingredient_id
              ),

            name:
              row.name,

            unit:
              row.unit,

            quantity:
              Number(
                row.quantity
              ),

            reorderLevel:
              Number(
                row.reorder_level
              )
          })
        ),

      products:
        productLowResult.rows.map(
          row => ({
            branchId:
              Number(
                row.branch_id
              ),

            branchName:
              row.branch_name,

            productId:
              Number(
                row.product_id
              ),

            name:
              row.name,

            quantity:
              Number(
                row.quantity
              ),

            reorderLevel:
              Number(
                row.reorder_level
              )
          })
        )
    }
  };
}


// =====================================================
// SALES BY DAY
// =====================================================

export async function getSalesByDay(
  pool,
  actor,
  query = {}
) {
  const branchId =
    resolveBranch(
      actor,
      query.branchId
    );

  const period =
    buildPeriod(query);

  const values =
    buildBaseValues(
      branchId,
      period
    );


  const result =
    await pool.query(
      `
        WITH report_period AS (
          ${periodSql}
        ),

        report_range AS (
          ${rangeSql}
        ),

        days AS (
          SELECT
            generate_series(
              from_date,
              to_date,
              interval '1 day'
            )::date AS day

          FROM report_range
        ),

        daily_sales AS (
          SELECT
            (
              s.sold_at
              AT TIME ZONE
                'Asia/Yangon'
            )::date AS day,

            COUNT(*)::int
              AS orders,

            SUM(s.total)
              AS gross_sales

          FROM sales s

          CROSS JOIN report_range r

          WHERE
            s.sold_at >=
              r.starts_at

            AND s.sold_at <
              r.ends_at

            AND s.status <>
              'cancelled'

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )

          GROUP BY day
        ),

        daily_refunds AS (
          SELECT
            (
              rf.created_at
              AT TIME ZONE
                'Asia/Yangon'
            )::date AS day,

            SUM(rf.refund_amount)
              AS refunds

          FROM refunds rf

          JOIN sales s
            ON s.id =
               rf.sale_id

          CROSS JOIN report_range r

          WHERE
            rf.created_at >=
              r.starts_at

            AND rf.created_at <
              r.ends_at

            AND (
              $1::bigint IS NULL
              OR s.branch_id = $1
            )

          GROUP BY day
        )

        SELECT
          d.day,

          COALESCE(
            ds.orders,
            0
          )
            AS orders,

          COALESCE(
            ds.gross_sales,
            0
          )
            AS gross_sales,

          COALESCE(
            dr.refunds,
            0
          )
            AS refunds

        FROM days d

        LEFT JOIN daily_sales ds
          ON ds.day = d.day

        LEFT JOIN daily_refunds dr
          ON dr.day = d.day

        ORDER BY d.day
      `,
      values
    );


  return {
    timezone:
      'Asia/Yangon',

    branchId,

    days:
      result.rows.map(
        row => {
          const grossSales =
            money(
              row.gross_sales
            );

          const refunds =
            money(
              row.refunds
            );

          return {
            date:
              row.day,

            orders:
              Number(
                row.orders
              ),

            grossSales,

            refunds,

            netSales:
              money(
                grossSales -
                refunds
              )
          };
        }
      )
  };
}
