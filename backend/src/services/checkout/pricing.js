export class PricingError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'PricingError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

function money(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new PricingError(
      500,
      'Invalid monetary value in database'
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 100
  ) / 100;
}

function positiveInteger(value, fieldName) {
  const number = Number(value);

  if (
    !Number.isInteger(number) ||
    number <= 0
  ) {
    throw new PricingError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
}


// =====================================================
// PRICE ONE CART ITEM
// =====================================================

export async function priceCartItem(
  client,
  inputItem
) {
  const productId = positiveInteger(
    inputItem?.productId,
    'productId'
  );

  const quantity = positiveInteger(
    inputItem?.quantity ?? 1,
    'quantity'
  );


  // ---------------------------------------------------
  // PRODUCT
  // ---------------------------------------------------

  const productResult = await client.query(
    `
      SELECT
        id,
        category_id,
        name,
        selling_price,
        cost_price,
        is_active
      FROM products
      WHERE id = $1
    `,
    [productId]
  );

  if (productResult.rowCount === 0) {
    throw new PricingError(
      404,
      'Product not found'
    );
  }

  const product = productResult.rows[0];

  if (!product.is_active) {
    throw new PricingError(
      400,
      `${product.name} is inactive`
    );
  }


  // ---------------------------------------------------
  // VARIANT
  // ---------------------------------------------------

  let variant = null;

  if (
    inputItem.variantId !== undefined &&
    inputItem.variantId !== null
  ) {
    const variantId = positiveInteger(
      inputItem.variantId,
      'variantId'
    );

    const variantResult = await client.query(
      `
        SELECT
          id,
          product_id,
          name,
          selling_price,
          cost_price,
          is_default,
          is_active
        FROM product_variants
        WHERE id = $1
          AND product_id = $2
      `,
      [
        variantId,
        productId
      ]
    );

    if (variantResult.rowCount === 0) {
      throw new PricingError(
        400,
        'Variant does not belong to product'
      );
    }

    variant = variantResult.rows[0];

    if (!variant.is_active) {
      throw new PricingError(
        400,
        `${variant.name} variant is inactive`
      );
    }

  } else {

    const defaultVariantResult =
      await client.query(
        `
          SELECT
            id,
            product_id,
            name,
            selling_price,
            cost_price,
            is_default,
            is_active
          FROM product_variants
          WHERE product_id = $1
            AND is_default = TRUE
            AND is_active = TRUE
          LIMIT 1
        `,
        [productId]
      );

    if (
      defaultVariantResult.rowCount > 0
    ) {
      variant =
        defaultVariantResult.rows[0];

    } else {

      const variantCountResult =
        await client.query(
          `
            SELECT COUNT(*)::int AS count
            FROM product_variants
            WHERE product_id = $1
              AND is_active = TRUE
          `,
          [productId]
        );

      const activeVariantCount =
        Number(
          variantCountResult.rows[0].count
        );

      if (activeVariantCount > 0) {
        throw new PricingError(
          400,
          `variantId is required for ${product.name}`
        );
      }
    }
  }


  // ---------------------------------------------------
  // BASE PRICE / COST
  // ---------------------------------------------------

  const basePrice = money(
    variant?.selling_price !== null &&
    variant?.selling_price !== undefined
      ? variant.selling_price
      : product.selling_price
  );

  const unitCost = money(
    variant?.cost_price !== null &&
    variant?.cost_price !== undefined
      ? variant.cost_price
      : product.cost_price
  );


  // ---------------------------------------------------
  // AVAILABLE MODIFIERS
  // ---------------------------------------------------

  const modifierResult = await client.query(
    `
      SELECT
        m.id AS modifier_id,
        m.name AS modifier_name,
        m.selection_type,
        m.minimum_select,
        m.maximum_select,
        m.is_required,

        mo.id AS option_id,
        mo.name AS option_name,
        mo.price_adjustment,
        mo.is_default

      FROM product_modifiers pm

      JOIN modifiers m
        ON m.id = pm.modifier_id

      LEFT JOIN modifier_options mo
        ON mo.modifier_id = m.id
       AND mo.is_active = TRUE

      WHERE pm.product_id = $1
        AND m.is_active = TRUE

      ORDER BY
        pm.sort_order,
        m.id,
        mo.sort_order,
        mo.id
    `,
    [productId]
  );


  const modifierGroups = new Map();
  const optionLookup = new Map();

  for (const row of modifierResult.rows) {
    const modifierId =
      Number(row.modifier_id);

    if (!modifierGroups.has(modifierId)) {
      modifierGroups.set(
        modifierId,
        {
          id: modifierId,
          name: row.modifier_name,

          selectionType:
            row.selection_type,

          minimumSelect:
            Number(row.minimum_select),

          maximumSelect:
            Number(row.maximum_select),

          isRequired:
            Boolean(row.is_required),

          options: new Map()
        }
      );
    }

    if (row.option_id !== null) {
      const optionId =
        Number(row.option_id);

      const option = {
        id: optionId,

        modifierId,

        modifierName:
          row.modifier_name,

        name:
          row.option_name,

        priceAdjustment:
          money(row.price_adjustment),

        isDefault:
          Boolean(row.is_default)
      };

      modifierGroups
        .get(modifierId)
        .options
        .set(optionId, option);

      optionLookup.set(
        optionId,
        option
      );
    }
  }


  // ---------------------------------------------------
  // USER SELECTED OPTIONS
  // ---------------------------------------------------

  const rawOptionIds =
    Array.isArray(
      inputItem.modifierOptionIds
    )
      ? inputItem.modifierOptionIds
      : [];

  const selectedIds =
    rawOptionIds.map(value =>
      positiveInteger(
        value,
        'modifierOptionId'
      )
    );


  if (
    new Set(selectedIds).size !==
    selectedIds.length
  ) {
    throw new PricingError(
      400,
      'Duplicate modifier option selected'
    );
  }


  const selectedByGroup = new Map();


  // Validate explicitly selected IDs first
  for (const optionId of selectedIds) {
    const option =
      optionLookup.get(optionId);

    if (!option) {
      throw new PricingError(
        400,
        `Modifier option ${optionId} is not available for ${product.name}`
      );
    }

    if (
      !selectedByGroup.has(
        option.modifierId
      )
    ) {
      selectedByGroup.set(
        option.modifierId,
        []
      );
    }

    selectedByGroup
      .get(option.modifierId)
      .push(option);
  }


  // ---------------------------------------------------
  // APPLY DEFAULT OPTIONS
  // Only when user selected nothing in that group.
  // ---------------------------------------------------

  for (
    const group
    of modifierGroups.values()
  ) {
    const alreadySelected =
      selectedByGroup.get(group.id) ?? [];

    if (alreadySelected.length > 0) {
      continue;
    }

    const defaults =
      Array.from(
        group.options.values()
      ).filter(option =>
        option.isDefault
      );

    if (defaults.length > 0) {
      selectedByGroup.set(
        group.id,
        defaults
      );
    }
  }


  // ---------------------------------------------------
  // VALIDATE GROUP RULES
  // ---------------------------------------------------

  const selectedOptions = [];

  for (
    const group
    of modifierGroups.values()
  ) {
    const selections =
      selectedByGroup.get(group.id) ?? [];

    const minimumRequired =
      Math.max(
        group.minimumSelect,
        group.isRequired ? 1 : 0
      );

    if (
      selections.length <
      minimumRequired
    ) {
      throw new PricingError(
        400,
        `${group.name} requires at least ${minimumRequired} selection(s)`
      );
    }

    if (
      selections.length >
      group.maximumSelect
    ) {
      throw new PricingError(
        400,
        `${group.name} allows maximum ${group.maximumSelect} selection(s)`
      );
    }

    if (
      group.selectionType === 'single' &&
      selections.length > 1
    ) {
      throw new PricingError(
        400,
        `${group.name} only allows one selection`
      );
    }

    selectedOptions.push(
      ...selections
    );
  }


  // ---------------------------------------------------
  // FINAL ITEM PRICE
  // ---------------------------------------------------

  const modifierPrice = money(
    selectedOptions.reduce(
      (total, option) =>
        total +
        option.priceAdjustment,
      0
    )
  );

  const unitPrice = money(
    basePrice +
    modifierPrice
  );

  const lineSubtotal = money(
    unitPrice * quantity
  );


  return {
    productId:
      Number(product.id),

    categoryId:
      product.category_id === null
        ? null
        : Number(product.category_id),

    productName:
      product.name,

    variantId:
      variant
        ? Number(variant.id)
        : null,

    variantName:
      variant
        ? variant.name
        : null,

    quantity,

    basePrice,
    modifierPrice,
    unitPrice,
    unitCost,
    lineSubtotal,

    selectedOptions
  };
}


// =====================================================
// APPLY ONE PROMOTION
// =====================================================

export async function applyPromotion(
  client,
  {
    promotionId = null,
    promotionCode = null,
    branchId,
    orderType,
    items
  }
) {

  if (!promotionId && !promotionCode) {
    return {
      promotion: null,
      eligibleSubtotal: 0,
      discountPercent: 0,
      discountAmount: 0
    };
  }


  if (promotionId && promotionCode) {
    throw new PricingError(
      400,
      'Use either promotionId or promotionCode, not both'
    );
  }


  let promotionResult;


  if (promotionId) {
    const id = positiveInteger(
      promotionId,
      'promotionId'
    );

    promotionResult =
      await client.query(
        `
          SELECT *
          FROM promotions
          WHERE id = $1
        `,
        [id]
      );

  } else {

    const code =
      String(promotionCode)
        .trim();

    if (!code) {
      throw new PricingError(
        400,
        'Promotion code is required'
      );
    }

    promotionResult =
      await client.query(
        `
          SELECT *
          FROM promotions
          WHERE UPPER(code) = UPPER($1)
        `,
        [code]
      );
  }


  if (
    promotionResult.rowCount === 0
  ) {
    throw new PricingError(
      404,
      'Promotion not found'
    );
  }


  const promotion =
    promotionResult.rows[0];


  // ---------------------------------------------------
  // ACTIVE / DATE
  // ---------------------------------------------------

  if (!promotion.is_active) {
    throw new PricingError(
      400,
      'Promotion is inactive'
    );
  }

  const now = new Date();

  if (
    promotion.starts_at &&
    now <
      new Date(
        promotion.starts_at
      )
  ) {
    throw new PricingError(
      400,
      'Promotion has not started yet'
    );
  }

  if (
    promotion.ends_at &&
    now >
      new Date(
        promotion.ends_at
      )
  ) {
    throw new PricingError(
      400,
      'Promotion has expired'
    );
  }


  // ---------------------------------------------------
  // ORDER TYPE
  // ---------------------------------------------------

  if (
    promotion.order_scope !== 'all' &&
    promotion.order_scope !== orderType
  ) {
    throw new PricingError(
      400,
      `Promotion is not available for ${orderType}`
    );
  }


  // ---------------------------------------------------
  // BRANCH RESTRICTION
  //
  // No promotion_branches rows = all branches.
  // ---------------------------------------------------

  const branchRestrictionResult =
    await client.query(
      `
        SELECT
          EXISTS (
            SELECT 1
            FROM promotion_branches
            WHERE promotion_id = $1
          ) AS has_restrictions,

          EXISTS (
            SELECT 1
            FROM promotion_branches
            WHERE promotion_id = $1
              AND branch_id = $2
          ) AS branch_allowed
      `,
      [
        promotion.id,
        branchId
      ]
    );


  const branchRestriction =
    branchRestrictionResult.rows[0];

  if (
    branchRestriction.has_restrictions &&
    !branchRestriction.branch_allowed
  ) {
    throw new PricingError(
      400,
      'Promotion is not available at this branch'
    );
  }


  // ---------------------------------------------------
  // PRODUCT / CATEGORY RESTRICTIONS
  //
  // If neither mapping exists:
  // promotion applies to all items.
  //
  // If mappings exist:
  // matching product OR category is eligible.
  // ---------------------------------------------------

  const [
    productRestrictionResult,
    categoryRestrictionResult
  ] = await Promise.all([
    client.query(
      `
        SELECT product_id
        FROM promotion_products
        WHERE promotion_id = $1
      `,
      [promotion.id]
    ),

    client.query(
      `
        SELECT category_id
        FROM promotion_categories
        WHERE promotion_id = $1
      `,
      [promotion.id]
    )
  ]);


  const allowedProducts =
    new Set(
      productRestrictionResult.rows.map(
        row =>
          Number(row.product_id)
      )
    );


  const allowedCategories =
    new Set(
      categoryRestrictionResult.rows.map(
        row =>
          Number(row.category_id)
      )
    );


  const hasItemRestrictions =
    allowedProducts.size > 0 ||
    allowedCategories.size > 0;


  let eligibleSubtotal = 0;


  for (const item of items) {

    let eligible =
      !hasItemRestrictions;

    if (
      allowedProducts.has(
        item.productId
      )
    ) {
      eligible = true;
    }

    if (
      item.categoryId !== null &&
      allowedCategories.has(
        item.categoryId
      )
    ) {
      eligible = true;
    }


    if (eligible) {
      eligibleSubtotal = money(
        eligibleSubtotal +
        item.lineSubtotal
      );
    }
  }


  if (eligibleSubtotal <= 0) {
    throw new PricingError(
      400,
      'No cart items are eligible for this promotion'
    );
  }


  const minimumSpend =
    money(
      promotion.minimum_spend
    );


  if (
    eligibleSubtotal <
    minimumSpend
  ) {
    throw new PricingError(
      400,
      'Minimum spend requirement not met',
      {
        minimumSpend,
        eligibleSubtotal
      }
    );
  }


  // ---------------------------------------------------
  // DISCOUNT
  // ---------------------------------------------------

  const discountValue =
    money(
      promotion.discount_value
    );

  let discountAmount = 0;
  let discountPercent = 0;


  if (
    promotion.discount_type ===
    'percentage'
  ) {
    discountPercent =
      discountValue;

    discountAmount =
      money(
        eligibleSubtotal *
        discountValue /
        100
      );

  } else if (
    promotion.discount_type ===
    'fixed'
  ) {

    discountAmount =
      money(
        Math.min(
          discountValue,
          eligibleSubtotal
        )
      );

  } else {
    throw new PricingError(
      500,
      'Invalid promotion discount type'
    );
  }


  if (
    promotion.max_discount_amount !== null &&
    promotion.max_discount_amount !== undefined
  ) {
    discountAmount =
      money(
        Math.min(
          discountAmount,
          Number(
            promotion.max_discount_amount
          )
        )
      );
  }


  discountAmount =
    money(
      Math.min(
        discountAmount,
        eligibleSubtotal
      )
    );


  return {
    promotion: {
      id:
        Number(promotion.id),

      name:
        promotion.name,

      code:
        promotion.code,

      discountType:
        promotion.discount_type,

      discountValue:
        money(
          promotion.discount_value
        )
    },

    eligibleSubtotal,
    discountPercent,
    discountAmount
  };
}
