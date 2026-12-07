export class StockError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'StockError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

function qty(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new StockError(
      500,
      'Invalid stock quantity in database'
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 1000
  ) / 1000;
}

function addRequirement(map, id, data) {
  const existing = map.get(id);

  if (existing) {
    existing.quantity = qty(
      existing.quantity + data.quantity
    );
  } else {
    map.set(id, {
      ...data,
      quantity: qty(data.quantity)
    });
  }
}


// =====================================================
// FIND RECIPE FOR ONE PRICED ITEM
// Exact variant recipe first, then base recipe.
// =====================================================

async function findRecipe(client, item) {
  if (item.variantId !== null) {
    const result = await client.query(
      `
        SELECT
          id,
          product_id,
          variant_id,
          yield_quantity
        FROM recipes
        WHERE product_id = $1
          AND is_active = TRUE
          AND (
            variant_id = $2
            OR variant_id IS NULL
          )
        ORDER BY
          CASE
            WHEN variant_id = $2 THEN 0
            ELSE 1
          END
        LIMIT 1
      `,
      [
        item.productId,
        item.variantId
      ]
    );

    return result.rows[0] ?? null;
  }

  const result = await client.query(
    `
      SELECT
        id,
        product_id,
        variant_id,
        yield_quantity
      FROM recipes
      WHERE product_id = $1
        AND variant_id IS NULL
        AND is_active = TRUE
      LIMIT 1
    `,
    [item.productId]
  );

  return result.rows[0] ?? null;
}


// =====================================================
// BUILD STOCK PLAN
//
// No stock is modified here.
// It only calculates what checkout will consume.
// =====================================================

export async function buildStockPlan(
  client,
  pricedItems
) {
  const productRequirements = new Map();
  const ingredientRequirements = new Map();

  const itemPlans = [];

  for (const item of pricedItems) {
    const recipe = await findRecipe(
      client,
      item
    );

    const itemIngredients = new Map();

    // -------------------------------------------------
    // RECIPE PRODUCT
    // -------------------------------------------------

    if (recipe) {
      const yieldQuantity = Number(
        recipe.yield_quantity
      );

      if (
        !Number.isFinite(yieldQuantity) ||
        yieldQuantity <= 0
      ) {
        throw new StockError(
          500,
          `Invalid recipe yield for ${item.productName}`
        );
      }

      const recipeItemsResult =
        await client.query(
          `
            SELECT
              ri.ingredient_id,
              ri.quantity_required,
              ri.waste_percent,
              i.name AS ingredient_name,
              i.unit,
              i.is_active
            FROM recipe_items ri

            JOIN ingredients i
              ON i.id = ri.ingredient_id

            WHERE ri.recipe_id = $1
          `,
          [recipe.id]
        );

      if (
        recipeItemsResult.rowCount === 0
      ) {
        throw new StockError(
          400,
          `Recipe for ${item.productName} has no ingredients`
        );
      }

      for (
        const row of recipeItemsResult.rows
      ) {
        if (!row.is_active) {
          throw new StockError(
            400,
            `Ingredient ${row.ingredient_name} is inactive`
          );
        }

        const required = Number(
          row.quantity_required
        );

        const wastePercent = Number(
          row.waste_percent
        );

        const totalRequired = qty(
          (
            required *
            (1 + wastePercent / 100) /
            yieldQuantity
          ) *
          item.quantity
        );

        const ingredientId = Number(
          row.ingredient_id
        );

        addRequirement(
          itemIngredients,
          ingredientId,
          {
            ingredientId,
            ingredientName:
              row.ingredient_name,
            unit:
              row.unit,
            quantity:
              totalRequired,
            source:
              'recipe'
          }
        );
      }

    // -------------------------------------------------
    // DIRECT-STOCK PRODUCT
    //
    // No active recipe => deduct product inventory.
    // -------------------------------------------------

    } else {
      addRequirement(
        productRequirements,
        item.productId,
        {
          productId:
            item.productId,

          productName:
            item.productName,

          quantity:
            item.quantity
        }
      );
    }


    // -------------------------------------------------
    // MODIFIER INGREDIENTS
    // Extra Shot, topping, etc.
    // -------------------------------------------------

    const selectedOptionIds =
      item.selectedOptions.map(
        option => option.id
      );

    if (selectedOptionIds.length > 0) {
      const modifierIngredientResult =
        await client.query(
          `
            SELECT
              moi.modifier_option_id,
              moi.ingredient_id,
              moi.quantity_required,

              i.name AS ingredient_name,
              i.unit,
              i.is_active

            FROM modifier_option_ingredients moi

            JOIN ingredients i
              ON i.id = moi.ingredient_id

            WHERE moi.modifier_option_id
              = ANY($1::bigint[])
          `,
          [selectedOptionIds]
        );

      for (
        const row
        of modifierIngredientResult.rows
      ) {
        if (!row.is_active) {
          throw new StockError(
            400,
            `Ingredient ${row.ingredient_name} is inactive`
          );
        }

        const ingredientId = Number(
          row.ingredient_id
        );

        const totalRequired = qty(
          Number(row.quantity_required) *
          item.quantity
        );

        addRequirement(
          itemIngredients,
          ingredientId,
          {
            ingredientId,
            ingredientName:
              row.ingredient_name,
            unit:
              row.unit,
            quantity:
              totalRequired,
            source:
              'modifier'
          }
        );
      }
    }


    // -------------------------------------------------
    // Add this item's ingredient usage to checkout total
    // -------------------------------------------------

    for (
      const [
        ingredientId,
        requirement
      ] of itemIngredients
    ) {
      addRequirement(
        ingredientRequirements,
        ingredientId,
        requirement
      );
    }


    itemPlans.push({
      productId:
        item.productId,

      variantId:
        item.variantId,

      stockMode:
        recipe
          ? 'recipe'
          : 'product',

      recipeId:
        recipe
          ? Number(recipe.id)
          : null,

      productQuantity:
        recipe
          ? 0
          : item.quantity,

      ingredients:
        Array.from(
          itemIngredients.values()
        )
    });
  }


  return {
    products:
      Array.from(
        productRequirements.values()
      ),

    ingredients:
      Array.from(
        ingredientRequirements.values()
      ),

    itemPlans
  };
}


// =====================================================
// LOCK + VALIDATE STOCK
//
// Must be called inside an open DB transaction.
// =====================================================

export async function lockAndValidateStock(
  client,
  branchId,
  stockPlan
) {

  // ---------------------------------------------------
  // DIRECT PRODUCT INVENTORY
  // ---------------------------------------------------

  const productIds =
    stockPlan.products
      .map(item => item.productId)
      .sort((a, b) => a - b);

  if (productIds.length > 0) {
    const result = await client.query(
      `
        SELECT
          product_id,
          quantity
        FROM inventory

        WHERE branch_id = $1
          AND product_id = ANY($2::bigint[])

        ORDER BY product_id

        FOR UPDATE
      `,
      [
        branchId,
        productIds
      ]
    );

    const availableMap = new Map(
      result.rows.map(row => [
        Number(row.product_id),
        Number(row.quantity)
      ])
    );

    for (
      const requirement
      of stockPlan.products
    ) {
      const available =
        availableMap.get(
          requirement.productId
        );

      if (available === undefined) {
        throw new StockError(
          400,
          `No product stock record for ${requirement.productName}`,
          {
            productId:
              requirement.productId
          }
        );
      }

      if (
        available <
        requirement.quantity
      ) {
        throw new StockError(
          400,
          `Insufficient stock for ${requirement.productName}`,
          {
            productId:
              requirement.productId,

            available:
              qty(available),

            required:
              qty(
                requirement.quantity
              )
          }
        );
      }
    }
  }


  // ---------------------------------------------------
  // INGREDIENT INVENTORY
  // ---------------------------------------------------

  const ingredientIds =
    stockPlan.ingredients
      .map(
        item => item.ingredientId
      )
      .sort((a, b) => a - b);

  if (ingredientIds.length > 0) {
    const result = await client.query(
      `
        SELECT
          ingredient_id,
          quantity

        FROM branch_ingredient_inventory

        WHERE branch_id = $1
          AND ingredient_id
            = ANY($2::bigint[])

        ORDER BY ingredient_id

        FOR UPDATE
      `,
      [
        branchId,
        ingredientIds
      ]
    );

    const availableMap = new Map(
      result.rows.map(row => [
        Number(row.ingredient_id),
        Number(row.quantity)
      ])
    );

    for (
      const requirement
      of stockPlan.ingredients
    ) {
      const available =
        availableMap.get(
          requirement.ingredientId
        );

      if (available === undefined) {
        throw new StockError(
          400,
          `No ingredient stock record for ${requirement.ingredientName}`,
          {
            ingredientId:
              requirement.ingredientId
          }
        );
      }

      if (
        available <
        requirement.quantity
      ) {
        throw new StockError(
          400,
          `Insufficient stock for ${requirement.ingredientName}`,
          {
            ingredientId:
              requirement.ingredientId,

            available:
              qty(available),

            required:
              qty(
                requirement.quantity
              ),

            unit:
              requirement.unit
          }
        );
      }
    }
  }

  return true;
}


// =====================================================
// DEDUCT STOCK + CREATE MOVEMENT HISTORY
//
// Must run AFTER lockAndValidateStock()
// and inside the SAME transaction.
// =====================================================

export async function deductStock(
  client,
  {
    branchId,
    stockPlan,
    saleId,
    receiptNo,
    userId
  }
) {

  // ---------------------------------------------------
  // PRODUCT STOCK
  // ---------------------------------------------------

  for (
    const requirement
    of stockPlan.products
  ) {
    const updateResult =
      await client.query(
        `
          UPDATE inventory

          SET
            quantity =
              quantity - $1,

            updated_at =
              NOW()

          WHERE branch_id = $2
            AND product_id = $3
            AND quantity >= $1

          RETURNING quantity
        `,
        [
          requirement.quantity,
          branchId,
          requirement.productId
        ]
      );

    if (
      updateResult.rowCount !== 1
    ) {
      throw new StockError(
        409,
        `Stock changed while selling ${requirement.productName}`
      );
    }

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
          'sale',
          $3,
          'sale',
          $4,
          $5,
          $6
        )
      `,
      [
        branchId,
        requirement.productId,
        -requirement.quantity,
        saleId,
        receiptNo,
        userId
      ]
    );
  }


  // ---------------------------------------------------
  // INGREDIENT STOCK
  // ---------------------------------------------------

  for (
    const requirement
    of stockPlan.ingredients
  ) {
    const updateResult =
      await client.query(
        `
          UPDATE branch_ingredient_inventory

          SET
            quantity =
              quantity - $1,

            updated_at =
              NOW()

          WHERE branch_id = $2
            AND ingredient_id = $3
            AND quantity >= $1

          RETURNING quantity
        `,
        [
          requirement.quantity,
          branchId,
          requirement.ingredientId
        ]
      );

    if (
      updateResult.rowCount !== 1
    ) {
      throw new StockError(
        409,
        `Stock changed while selling ${requirement.ingredientName}`
      );
    }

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
          'sale',
          $3,
          'sale',
          $4,
          $5,
          $6
        )
      `,
      [
        branchId,
        requirement.ingredientId,
        -requirement.quantity,
        saleId,
        receiptNo,
        userId
      ]
    );
  }
}
