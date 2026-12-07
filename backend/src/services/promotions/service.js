import {
  writeAuditLog
} from '../audit/service.js';

export class PromotionError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'PromotionError';
    this.statusCode = statusCode;
    this.details = details;
  }
}


function positiveInteger(value, fieldName) {
  const number = Number(value);

  if (
    !Number.isInteger(number) ||
    number <= 0
  ) {
    throw new PromotionError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
}


function cleanText(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new PromotionError(
      400,
      'Expected text value'
    );
  }

  const text = value.trim();

  return text || null;
}


function requiredName(value) {
  const name = cleanText(value);

  if (!name) {
    throw new PromotionError(
      400,
      'Promotion name is required'
    );
  }

  if (name.length > 150) {
    throw new PromotionError(
      400,
      'Promotion name is too long'
    );
  }

  return name;
}


function normalizeCode(value) {
  const code = cleanText(value);

  if (!code) {
    return null;
  }

  if (code.length > 50) {
    throw new PromotionError(
      400,
      'Promotion code is too long'
    );
  }

  return code.toUpperCase();
}


function numberValue(
  value,
  fieldName,
  {
    nullable = false,
    minimum = 0
  } = {}
) {
  if (
    nullable &&
    (
      value === null ||
      value === ''
    )
  ) {
    return null;
  }

  const number = Number(value);

  if (
    !Number.isFinite(number) ||
    number < minimum
  ) {
    throw new PromotionError(
      400,
      `Invalid ${fieldName}`
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 100
  ) / 100;
}


function normalizeDate(
  value,
  fieldName
) {
  if (
    value === null ||
    value === undefined ||
    value === ''
  ) {
    return null;
  }

  const date = new Date(value);

  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    throw new PromotionError(
      400,
      `Invalid ${fieldName}`
    );
  }

  return date.toISOString();
}


function normalizeIds(
  value,
  fieldName
) {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new PromotionError(
      400,
      `${fieldName} must be an array`
    );
  }

  const ids = value.map(
    item =>
      positiveInteger(
        item,
        fieldName
      )
  );

  return [
    ...new Set(ids)
  ];
}


function validatePromotionValues({
  discountType,
  discountValue,
  minimumSpend,
  maxDiscountAmount,
  orderScope,
  startsAt,
  endsAt
}) {
  if (
    ![
      'percentage',
      'fixed'
    ].includes(discountType)
  ) {
    throw new PromotionError(
      400,
      'discountType must be percentage or fixed'
    );
  }

  if (
    discountType === 'percentage' &&
    discountValue > 100
  ) {
    throw new PromotionError(
      400,
      'Percentage discount cannot exceed 100'
    );
  }

  if (minimumSpend < 0) {
    throw new PromotionError(
      400,
      'minimumSpend cannot be negative'
    );
  }

  if (
    maxDiscountAmount !== null &&
    maxDiscountAmount < 0
  ) {
    throw new PromotionError(
      400,
      'maxDiscountAmount cannot be negative'
    );
  }

  if (
    ![
      'all',
      'dine_in',
      'take_away'
    ].includes(orderScope)
  ) {
    throw new PromotionError(
      400,
      'Invalid orderScope'
    );
  }

  if (
    startsAt &&
    endsAt &&
    new Date(endsAt) <=
      new Date(startsAt)
  ) {
    throw new PromotionError(
      400,
      'endsAt must be after startsAt'
    );
  }
}


async function assertIdsExist(
  client,
  table,
  ids,
  fieldName
) {
  if (!ids || ids.length === 0) {
    return;
  }

  const result =
    await client.query(
      `
        SELECT id
        FROM ${table}
        WHERE id = ANY($1::bigint[])
      `,
      [ids]
    );

  const existing =
    new Set(
      result.rows.map(
        row => Number(row.id)
      )
    );

  const missing =
    ids.filter(
      id => !existing.has(id)
    );

  if (missing.length > 0) {
    throw new PromotionError(
      400,
      `Invalid ${fieldName}`,
      {
        missingIds: missing
      }
    );
  }
}


async function replaceMappings(
  client,
  promotionId,
  table,
  column,
  ids
) {
  await client.query(
    `
      DELETE FROM ${table}
      WHERE promotion_id = $1
    `,
    [promotionId]
  );

  if (!ids || ids.length === 0) {
    return;
  }

  await client.query(
    `
      INSERT INTO ${table} (
        promotion_id,
        ${column}
      )

      SELECT
        $1,
        id

      FROM unnest(
        $2::bigint[]
      ) AS id
    `,
    [
      promotionId,
      ids
    ]
  );
}


function mapPromotion(row) {
  return {
    id:
      Number(row.id),

    name:
      row.name,

    description:
      row.description,

    code:
      row.code,

    discountType:
      row.discount_type,

    discountValue:
      Number(
        row.discount_value
      ),

    minimumSpend:
      Number(
        row.minimum_spend
      ),

    maxDiscountAmount:
      row.max_discount_amount === null
        ? null
        : Number(
            row.max_discount_amount
          ),

    orderScope:
      row.order_scope,

    startsAt:
      row.starts_at,

    endsAt:
      row.ends_at,

    isActive:
      row.is_active,

    branchIds:
      (row.branch_ids ?? [])
        .map(Number),

    categoryIds:
      (row.category_ids ?? [])
        .map(Number),

    productIds:
      (row.product_ids ?? [])
        .map(Number),

    createdAt:
      row.created_at,

    updatedAt:
      row.updated_at
  };
}


const promotionSelect = `
  SELECT
    p.*,

    COALESCE(
      (
        SELECT json_agg(
          pb.branch_id
          ORDER BY pb.branch_id
        )
        FROM promotion_branches pb
        WHERE pb.promotion_id = p.id
      ),
      '[]'::json
    ) AS branch_ids,

    COALESCE(
      (
        SELECT json_agg(
          pc.category_id
          ORDER BY pc.category_id
        )
        FROM promotion_categories pc
        WHERE pc.promotion_id = p.id
      ),
      '[]'::json
    ) AS category_ids,

    COALESCE(
      (
        SELECT json_agg(
          pp.product_id
          ORDER BY pp.product_id
        )
        FROM promotion_products pp
        WHERE pp.promotion_id = p.id
      ),
      '[]'::json
    ) AS product_ids

  FROM promotions p
`;


export async function getPromotions(
  pool,
  query = {}
) {
  const conditions = [];
  const values = [];

  if (
    String(query.activeOnly)
      .toLowerCase() === 'true'
  ) {
    conditions.push(
      `p.is_active = TRUE`
    );
  }

  const result =
    await pool.query(
      `
        ${promotionSelect}

        ${
          conditions.length
            ? `WHERE ${conditions.join(' AND ')}`
            : ''
        }

        ORDER BY
          p.created_at DESC,
          p.id DESC
      `,
      values
    );

  return {
    promotions:
      result.rows.map(
        mapPromotion
      )
  };
}


export async function getPromotionById(
  pool,
  promotionId
) {
  const id =
    positiveInteger(
      promotionId,
      'promotionId'
    );

  const result =
    await pool.query(
      `
        ${promotionSelect}

        WHERE p.id = $1
      `,
      [id]
    );

  if (result.rowCount === 0) {
    throw new PromotionError(
      404,
      'Promotion not found'
    );
  }

  return {
    promotion:
      mapPromotion(
        result.rows[0]
      )
  };
}


export async function createPromotion(
  pool,
  body = {},
  actor = null
) {
  const name =
    requiredName(body.name);

  const description =
    cleanText(
      body.description
    );

  const code =
    normalizeCode(
      body.code
    );

  const discountType =
    body.discountType ??
    'percentage';

  if (
    body.discountValue ===
    undefined
  ) {
    throw new PromotionError(
      400,
      'discountValue is required'
    );
  }

  const discountValue =
    numberValue(
      body.discountValue,
      'discountValue'
    );

  const minimumSpend =
    numberValue(
      body.minimumSpend ?? 0,
      'minimumSpend'
    );

  const maxDiscountAmount =
    numberValue(
      body.maxDiscountAmount ?? null,
      'maxDiscountAmount',
      {
        nullable: true
      }
    );

  const orderScope =
    body.orderScope ??
    'all';

  const startsAt =
    normalizeDate(
      body.startsAt,
      'startsAt'
    );

  const endsAt =
    normalizeDate(
      body.endsAt,
      'endsAt'
    );

  const isActive =
    body.isActive === undefined
      ? true
      : Boolean(
          body.isActive
        );

  const branchIds =
    normalizeIds(
      body.branchIds ?? [],
      'branchIds'
    );

  const categoryIds =
    normalizeIds(
      body.categoryIds ?? [],
      'categoryIds'
    );

  const productIds =
    normalizeIds(
      body.productIds ?? [],
      'productIds'
    );


  validatePromotionValues({
    discountType,
    discountValue,
    minimumSpend,
    maxDiscountAmount,
    orderScope,
    startsAt,
    endsAt
  });


  const client =
    await pool.connect();

  try {
    await client.query(
      'BEGIN'
    );


    await assertIdsExist(
      client,
      'branches',
      branchIds,
      'branchIds'
    );

    await assertIdsExist(
      client,
      'categories',
      categoryIds,
      'categoryIds'
    );

    await assertIdsExist(
      client,
      'products',
      productIds,
      'productIds'
    );


    const result =
      await client.query(
        `
          INSERT INTO promotions (
            name,
            description,
            code,

            discount_type,
            discount_value,

            minimum_spend,
            max_discount_amount,

            order_scope,

            starts_at,
            ends_at,

            is_active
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

            $11
          )

          RETURNING id
        `,
        [
          name,
          description,
          code,

          discountType,
          discountValue,

          minimumSpend,
          maxDiscountAmount,

          orderScope,

          startsAt,
          endsAt,

          isActive
        ]
      );


    const promotionId =
      Number(
        result.rows[0].id
      );


    await replaceMappings(
      client,
      promotionId,
      'promotion_branches',
      'branch_id',
      branchIds
    );

    await replaceMappings(
      client,
      promotionId,
      'promotion_categories',
      'category_id',
      categoryIds
    );

    await replaceMappings(
      client,
      promotionId,
      'promotion_products',
      'product_id',
      productIds
    );


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'PROMOTION_CREATED',

        entityType:
          'promotion',

        entityId:
          promotionId,

        after: {
          id:
            promotionId,

          name,
          description,
          code,

          discountType,
          discountValue,

          minimumSpend,
          maxDiscountAmount,

          orderScope,

          startsAt,
          endsAt,

          isActive
        },

        metadata: {
          branchIds,
          categoryIds,
          productIds
        }
      }
    );


    await client.query(
      'COMMIT'
    );


    return getPromotionById(
      pool,
      promotionId
    );


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback error.
    }

    if (error.code === '23505') {
      throw new PromotionError(
        409,
        'Promotion code already exists'
      );
    }

    throw error;

  } finally {
    client.release();
  }
}


export async function updatePromotion(
  pool,
  promotionId,
  body = {},
  actor = null
) {
  const id =
    positiveInteger(
      promotionId,
      'promotionId'
    );


  const client =
    await pool.connect();

  try {
    await client.query(
      'BEGIN'
    );


    const existingResult =
      await client.query(
        `
          SELECT *
          FROM promotions
          WHERE id = $1
          FOR UPDATE
        `,
        [id]
      );


    if (
      existingResult.rowCount === 0
    ) {
      throw new PromotionError(
        404,
        'Promotion not found'
      );
    }


    const current =
      existingResult.rows[0];


    const name =
      body.name === undefined
        ? current.name
        : requiredName(
            body.name
          );


    const description =
      body.description === undefined
        ? current.description
        : cleanText(
            body.description
          );


    const code =
      body.code === undefined
        ? current.code
        : normalizeCode(
            body.code
          );


    const discountType =
      body.discountType === undefined
        ? current.discount_type
        : body.discountType;


    const discountValue =
      body.discountValue === undefined
        ? Number(
            current.discount_value
          )
        : numberValue(
            body.discountValue,
            'discountValue'
          );


    const minimumSpend =
      body.minimumSpend === undefined
        ? Number(
            current.minimum_spend
          )
        : numberValue(
            body.minimumSpend,
            'minimumSpend'
          );


    const maxDiscountAmount =
      body.maxDiscountAmount === undefined
        ? (
            current.max_discount_amount === null
              ? null
              : Number(
                  current.max_discount_amount
                )
          )
        : numberValue(
            body.maxDiscountAmount,
            'maxDiscountAmount',
            {
              nullable: true
            }
          );


    const orderScope =
      body.orderScope === undefined
        ? current.order_scope
        : body.orderScope;


    const startsAt =
      body.startsAt === undefined
        ? current.starts_at
        : normalizeDate(
            body.startsAt,
            'startsAt'
          );


    const endsAt =
      body.endsAt === undefined
        ? current.ends_at
        : normalizeDate(
            body.endsAt,
            'endsAt'
          );


    const isActive =
      body.isActive === undefined
        ? current.is_active
        : Boolean(
            body.isActive
          );


    validatePromotionValues({
      discountType,
      discountValue,
      minimumSpend,
      maxDiscountAmount,
      orderScope,
      startsAt,
      endsAt
    });


    const branchIds =
      normalizeIds(
        body.branchIds,
        'branchIds'
      );

    const categoryIds =
      normalizeIds(
        body.categoryIds,
        'categoryIds'
      );

    const productIds =
      normalizeIds(
        body.productIds,
        'productIds'
      );


    if (branchIds !== undefined) {
      await assertIdsExist(
        client,
        'branches',
        branchIds,
        'branchIds'
      );
    }

    if (
      categoryIds !==
      undefined
    ) {
      await assertIdsExist(
        client,
        'categories',
        categoryIds,
        'categoryIds'
      );
    }

    if (
      productIds !==
      undefined
    ) {
      await assertIdsExist(
        client,
        'products',
        productIds,
        'productIds'
      );
    }


    await client.query(
      `
        UPDATE promotions

        SET
          name = $1,
          description = $2,
          code = $3,

          discount_type = $4,
          discount_value = $5,

          minimum_spend = $6,
          max_discount_amount = $7,

          order_scope = $8,

          starts_at = $9,
          ends_at = $10,

          is_active = $11,
          updated_at = NOW()

        WHERE id = $12
      `,
      [
        name,
        description,
        code,

        discountType,
        discountValue,

        minimumSpend,
        maxDiscountAmount,

        orderScope,

        startsAt,
        endsAt,

        isActive,

        id
      ]
    );


    if (branchIds !== undefined) {
      await replaceMappings(
        client,
        id,
        'promotion_branches',
        'branch_id',
        branchIds
      );
    }


    if (
      categoryIds !==
      undefined
    ) {
      await replaceMappings(
        client,
        id,
        'promotion_categories',
        'category_id',
        categoryIds
      );
    }


    if (
      productIds !==
      undefined
    ) {
      await replaceMappings(
        client,
        id,
        'promotion_products',
        'product_id',
        productIds
      );
    }


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'PROMOTION_UPDATED',

        entityType:
          'promotion',

        entityId:
          id,

        before: {
          name:
            current.name,

          description:
            current.description,

          code:
            current.code,

          discountType:
            current.discount_type,

          discountValue:
            Number(
              current.discount_value
            ),

          minimumSpend:
            Number(
              current.minimum_spend
            ),

          maxDiscountAmount:
            current.max_discount_amount === null
              ? null
              : Number(
                  current.max_discount_amount
                ),

          orderScope:
            current.order_scope,

          startsAt:
            current.starts_at,

          endsAt:
            current.ends_at,

          isActive:
            Boolean(
              current.is_active
            )
        },

        after: {
          name,
          description,
          code,

          discountType,
          discountValue,

          minimumSpend,
          maxDiscountAmount,

          orderScope,

          startsAt,
          endsAt,

          isActive
        },

        metadata: {
          branchIds:
            branchIds === undefined
              ? 'unchanged'
              : branchIds,

          categoryIds:
            categoryIds === undefined
              ? 'unchanged'
              : categoryIds,

          productIds:
            productIds === undefined
              ? 'unchanged'
              : productIds
        }
      }
    );


    await client.query(
      'COMMIT'
    );


    return getPromotionById(
      pool,
      id
    );


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback error.
    }


    if (error.code === '23505') {
      throw new PromotionError(
        409,
        'Promotion code already exists'
      );
    }


    throw error;

  } finally {
    client.release();
  }
}


export async function setPromotionActive(
  pool,
  promotionId,
  isActive,
  actor = null
) {
  const id =
    positiveInteger(
      promotionId,
      'promotionId'
    );


  const client =
    await pool.connect();


  try {
    await client.query(
      'BEGIN'
    );


    const existingResult =
      await client.query(
        `
          SELECT
            id,
            name,
            is_active

          FROM promotions

          WHERE id = $1

          FOR UPDATE
        `,
        [id]
      );


    if (
      existingResult.rowCount === 0
    ) {
      throw new PromotionError(
        404,
        'Promotion not found'
      );
    }


    const current =
      existingResult.rows[0];


    await client.query(
      `
        UPDATE promotions

        SET
          is_active = $1,
          updated_at = NOW()

        WHERE id = $2
      `,
      [
        Boolean(isActive),
        id
      ]
    );


    await writeAuditLog(
      client,
      {
        actor,

        action:
          Boolean(isActive)
            ? 'PROMOTION_ACTIVATED'
            : 'PROMOTION_DEACTIVATED',

        entityType:
          'promotion',

        entityId:
          id,

        before: {
          name:
            current.name,

          isActive:
            Boolean(
              current.is_active
            )
        },

        after: {
          name:
            current.name,

          isActive:
            Boolean(
              isActive
            )
        }
      }
    );


    await client.query(
      'COMMIT'
    );


    return getPromotionById(
      pool,
      id
    );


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

