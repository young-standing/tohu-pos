import {
  writeAuditLog
} from '../audit/service.js';

export class ShiftError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'ShiftError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

function positiveInteger(value, fieldName) {
  const number = Number(value);

  if (!Number.isInteger(number) || number <= 0) {
    throw new ShiftError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
}

function money(value, fieldName) {
  const number = Number(value);

  if (!Number.isFinite(number) || number < 0) {
    throw new ShiftError(
      400,
      `Invalid ${fieldName}`
    );
  }

  return Math.round(
    (number + Number.EPSILON) * 100
  ) / 100;
}

function cleanText(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new ShiftError(
      400,
      'Expected text value'
    );
  }

  const text = value.trim();

  return text || null;
}

async function validateBranch(
  client,
  actor,
  requestedBranchId
) {
  let branchId;

  if (
    actor.role === 'owner' ||
    actor.role === 'admin'
  ) {
    branchId =
      requestedBranchId ??
      actor.branchId;

    if (!branchId) {
      throw new ShiftError(
        400,
        'branchId is required'
      );
    }

  } else {
    branchId =
      actor.branchId;

    if (!branchId) {
      throw new ShiftError(
        400,
        'User is not assigned to a branch'
      );
    }

    if (
      requestedBranchId !== undefined &&
      requestedBranchId !== null &&
      Number(requestedBranchId) !==
        Number(actor.branchId)
    ) {
      throw new ShiftError(
        403,
        'You cannot open a shift for another branch'
      );
    }
  }

  const id =
    positiveInteger(
      branchId,
      'branchId'
    );

  const result =
    await client.query(
      `
        SELECT id, name, code, is_active
        FROM branches
        WHERE id = $1
        LIMIT 1
      `,
      [id]
    );

  if (result.rowCount === 0) {
    throw new ShiftError(
      404,
      'Branch not found'
    );
  }

  if (!result.rows[0].is_active) {
    throw new ShiftError(
      400,
      'Branch is inactive'
    );
  }

  return result.rows[0];
}

function assertShiftAccess(
  actor,
  shift
) {
  if (
    actor.role === 'owner' ||
    actor.role === 'admin'
  ) {
    return;
  }

  if (
    actor.role === 'manager' &&
    Number(actor.branchId) ===
      Number(shift.branch_id)
  ) {
    return;
  }

  if (
    actor.role === 'cashier' &&
    Number(actor.userId) ===
      Number(shift.user_id)
  ) {
    return;
  }

  throw new ShiftError(
    403,
    'You cannot access this shift'
  );
}

function mapShift(row) {
  return {
    id:
      Number(row.id),

    branchId:
      Number(row.branch_id),

    branchName:
      row.branch_name ?? null,

    userId:
      Number(row.user_id),

    username:
      row.username ?? null,

    status:
      row.status,

    openingCash:
      Number(row.opening_cash),

    expectedCash:
      row.expected_cash === null
        ? null
        : Number(row.expected_cash),

    closingCash:
      row.closing_cash === null
        ? null
        : Number(row.closing_cash),

    difference:
      row.difference === null
        ? null
        : Number(row.difference),

    openingNote:
      row.opening_note,

    closingNote:
      row.closing_note,

    openedAt:
      row.opened_at,

    closedAt:
      row.closed_at,

    createdAt:
      row.created_at,

    updatedAt:
      row.updated_at
  };
}

async function getShiftRow(
  client,
  shiftId,
  { lock = false } = {}
) {
  const id =
    positiveInteger(
      shiftId,
      'shiftId'
    );

  const result =
    await client.query(
      `
        SELECT
          s.*,
          b.name AS branch_name,
          u.username

        FROM shifts s

        JOIN branches b
          ON b.id = s.branch_id

        JOIN users u
          ON u.id = s.user_id

        WHERE s.id = $1

        ${lock ? 'FOR UPDATE OF s' : ''}
      `,
      [id]
    );

  if (result.rowCount === 0) {
    throw new ShiftError(
      404,
      'Shift not found'
    );
  }

  return result.rows[0];
}

async function calculateCashSummary(
  client,
  shiftId,
  openingCash
) {
  const result =
    await client.query(
      `
        SELECT

          COALESCE(
            (
              SELECT SUM(p.amount)
              FROM payments p
              JOIN sales s
                ON s.id = p.sale_id
              WHERE s.shift_id = $1
                AND p.method = 'cash'
                AND s.status <> 'cancelled'
            ),
            0
          ) AS cash_sales,

          COALESCE(
            (
              SELECT SUM(rp.amount)
              FROM refund_payments rp
              JOIN refunds r
                ON r.id = rp.refund_id
              WHERE r.shift_id = $1
                AND rp.method = 'cash'
            ),
            0
          ) AS cash_refunds,

          COALESCE(
            (
              SELECT SUM(amount)
              FROM cash_movements
              WHERE shift_id = $1
                AND movement_type = 'cash_in'
            ),
            0
          ) AS cash_in,

          COALESCE(
            (
              SELECT SUM(amount)
              FROM cash_movements
              WHERE shift_id = $1
                AND movement_type = 'cash_out'
            ),
            0
          ) AS cash_out
      `,
      [shiftId]
    );

  const row =
    result.rows[0];

  const cashSales =
    Number(row.cash_sales);

  const cashRefunds =
    Number(row.cash_refunds);

  const cashIn =
    Number(row.cash_in);

  const cashOut =
    Number(row.cash_out);

  const expectedCash =
    Math.round(
      (
        Number(openingCash) +
        cashSales -
        cashRefunds +
        cashIn -
        cashOut +
        Number.EPSILON
      ) * 100
    ) / 100;

  return {
    openingCash:
      Number(openingCash),

    cashSales,

    cashRefunds,

    cashIn,

    cashOut,

    expectedCash
  };
}


// =====================================================
// OPEN SHIFT
// =====================================================

export async function openShift(
  pool,
  actor,
  body = {}
) {
  const openingCash =
    money(
      body.openingCash ?? 0,
      'openingCash'
    );

  const openingNote =
    cleanText(
      body.openingNote
    );

  const client =
    await pool.connect();

  try {
    await client.query('BEGIN');

    const branch =
      await validateBranch(
        client,
        actor,
        body.branchId
      );

    const existing =
      await client.query(
        `
          SELECT id
          FROM shifts
          WHERE user_id = $1
            AND status = 'open'
          LIMIT 1
          FOR UPDATE
        `,
        [actor.userId]
      );

    if (existing.rowCount > 0) {
      throw new ShiftError(
        409,
        'You already have an open shift',
        {
          shiftId:
            Number(
              existing.rows[0].id
            )
        }
      );
    }

    const result =
      await client.query(
        `
          INSERT INTO shifts (
            branch_id,
            user_id,
            opening_cash,
            opening_note
          )

          VALUES (
            $1,
            $2,
            $3,
            $4
          )

          RETURNING id
        `,
        [
          branch.id,
          actor.userId,
          openingCash,
          openingNote
        ]
      );

    const shiftId =
      Number(
        result.rows[0].id
      );


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'SHIFT_OPENED',

        entityType:
          'shift',

        entityId:
          shiftId,

        branchId:
          branch.id,

        after: {
          id:
            shiftId,

          branchId:
            Number(branch.id),

          userId:
            Number(actor.userId),

          status:
            'open',

          openingCash,

          openingNote
        }
      }
    );


    await client.query('COMMIT');

    return getShiftById(
      pool,
      actor,
      shiftId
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
      throw new ShiftError(
        409,
        'You already have an open shift'
      );
    }

    throw error;

  } finally {
    client.release();
  }
}


// =====================================================
// CURRENT SHIFT
// =====================================================

export async function getCurrentShift(
  pool,
  actor
) {
  const result =
    await pool.query(
      `
        SELECT id
        FROM shifts
        WHERE user_id = $1
          AND status = 'open'
        ORDER BY opened_at DESC
        LIMIT 1
      `,
      [actor.userId]
    );

  if (result.rowCount === 0) {
    return {
      shift: null
    };
  }

  return getShiftById(
    pool,
    actor,
    result.rows[0].id
  );
}


// =====================================================
// LIST SHIFTS
// =====================================================

export async function getShifts(
  pool,
  actor,
  query = {}
) {
  const values = [];
  const conditions = [];

  if (
    actor.role === 'cashier'
  ) {
    values.push(
      actor.userId
    );

    conditions.push(
      `s.user_id = $${values.length}`
    );

  } else if (
    actor.role === 'manager'
  ) {
    values.push(
      actor.branchId
    );

    conditions.push(
      `s.branch_id = $${values.length}`
    );
  }


  if (query.status) {
    if (
      ![
        'open',
        'closed'
      ].includes(query.status)
    ) {
      throw new ShiftError(
        400,
        'Invalid shift status'
      );
    }

    values.push(
      query.status
    );

    conditions.push(
      `s.status = $${values.length}`
    );
  }


  if (
    query.branchId &&
    (
      actor.role === 'owner' ||
      actor.role === 'admin'
    )
  ) {
    const branchId =
      positiveInteger(
        query.branchId,
        'branchId'
      );

    values.push(branchId);

    conditions.push(
      `s.branch_id = $${values.length}`
    );
  }


  if (
    query.userId &&
    actor.role !== 'cashier'
  ) {
    const userId =
      positiveInteger(
        query.userId,
        'userId'
      );

    values.push(userId);

    conditions.push(
      `s.user_id = $${values.length}`
    );
  }


  const limit =
    Math.min(
      Math.max(
        Number(query.limit) || 50,
        1
      ),
      100
    );

  const offset =
    Math.max(
      Number(query.offset) || 0,
      0
    );


  values.push(limit);

  const limitIndex =
    values.length;


  values.push(offset);

  const offsetIndex =
    values.length;


  const where =
    conditions.length
      ? `WHERE ${conditions.join(' AND ')}`
      : '';


  const result =
    await pool.query(
      `
        SELECT
          s.*,
          b.name AS branch_name,
          u.username

        FROM shifts s

        JOIN branches b
          ON b.id = s.branch_id

        JOIN users u
          ON u.id = s.user_id

        ${where}

        ORDER BY
          s.opened_at DESC,
          s.id DESC

        LIMIT $${limitIndex}
        OFFSET $${offsetIndex}
      `,
      values
    );


  return {
    limit,
    offset,

    shifts:
      result.rows.map(
        mapShift
      )
  };
}


// =====================================================
// SHIFT DETAILS
// =====================================================

export async function getShiftById(
  pool,
  actor,
  shiftId
) {
  const client =
    await pool.connect();

  try {
    const shift =
      await getShiftRow(
        client,
        shiftId
      );

    assertShiftAccess(
      actor,
      shift
    );

    const summary =
      await calculateCashSummary(
        client,
        shift.id,
        shift.opening_cash
      );

    const movementResult =
      await client.query(
        `
          SELECT
            cm.id,
            cm.movement_type,
            cm.amount,
            cm.reason,
            cm.created_by,
            cm.created_at,

            u.username
              AS created_by_username

          FROM cash_movements cm

          LEFT JOIN users u
            ON u.id =
               cm.created_by

          WHERE cm.shift_id = $1

          ORDER BY
            cm.created_at ASC,
            cm.id ASC
        `,
        [shift.id]
      );

    return {
      shift:
        mapShift(shift),

      summary,

      cashMovements:
        movementResult.rows.map(
          row => ({
            id:
              Number(row.id),

            movementType:
              row.movement_type,

            amount:
              Number(row.amount),

            reason:
              row.reason,

            createdBy:
              row.created_by === null
                ? null
                : Number(
                    row.created_by
                  ),

            createdByUsername:
              row.created_by_username,

            createdAt:
              row.created_at
          })
        )
    };

  } finally {
    client.release();
  }
}


// =====================================================
// CASH IN / CASH OUT
// =====================================================

export async function addCashMovement(
  pool,
  actor,
  shiftId,
  body = {}
) {
  const movementType =
    body.movementType;

  if (
    ![
      'cash_in',
      'cash_out'
    ].includes(movementType)
  ) {
    throw new ShiftError(
      400,
      'movementType must be cash_in or cash_out'
    );
  }


  const amount =
    money(
      body.amount,
      'amount'
    );

  if (amount <= 0) {
    throw new ShiftError(
      400,
      'Cash movement amount must be greater than zero'
    );
  }


  const reason =
    cleanText(body.reason);

  if (!reason) {
    throw new ShiftError(
      400,
      'Cash movement reason is required'
    );
  }


  const client =
    await pool.connect();

  try {
    await client.query('BEGIN');

    const shift =
      await getShiftRow(
        client,
        shiftId,
        {
          lock: true
        }
      );

    assertShiftAccess(
      actor,
      shift
    );

    if (shift.status !== 'open') {
      throw new ShiftError(
        400,
        'Shift is already closed'
      );
    }


    const result =
      await client.query(
        `
          INSERT INTO cash_movements (
            shift_id,
            movement_type,
            amount,
            reason,
            created_by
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
          shift.id,
          movementType,
          amount,
          reason,
          actor.userId
        ]
      );


    const cashMovement =
      result.rows[0];


    await writeAuditLog(
      client,
      {
        actor,

        action:
          movementType === 'cash_in'
            ? 'CASH_IN'
            : 'CASH_OUT',

        entityType:
          'cash_movement',

        entityId:
          Number(
            cashMovement.id
          ),

        branchId:
          Number(
            shift.branch_id
          ),

        after: {
          id:
            Number(
              cashMovement.id
            ),

          shiftId:
            Number(
              cashMovement.shift_id
            ),

          movementType:
            cashMovement
              .movement_type,

          amount:
            Number(
              cashMovement.amount
            ),

          reason:
            cashMovement.reason,

          createdBy:
            cashMovement.created_by === null
              ? null
              : Number(
                  cashMovement.created_by
                )
        }
      }
    );


    await client.query('COMMIT');


    return {
      branchId:
        Number(shift.branch_id),

      cashMovement: {
        id:
          Number(
            result.rows[0].id
          ),

        shiftId:
          Number(
            result.rows[0].shift_id
          ),

        movementType:
          result.rows[0]
            .movement_type,

        amount:
          Number(
            result.rows[0].amount
          ),

        reason:
          result.rows[0].reason,

        createdBy:
          Number(
            result.rows[0]
              .created_by
          ),

        createdAt:
          result.rows[0]
            .created_at
      }
    };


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


// =====================================================
// CLOSE SHIFT
// =====================================================

export async function closeShift(
  pool,
  actor,
  shiftId,
  body = {}
) {
  const closingCash =
    money(
      body.closingCash,
      'closingCash'
    );

  const closingNote =
    cleanText(
      body.closingNote
    );


  const client =
    await pool.connect();

  try {
    await client.query('BEGIN');

    const shift =
      await getShiftRow(
        client,
        shiftId,
        {
          lock: true
        }
      );


    assertShiftAccess(
      actor,
      shift
    );


    if (shift.status !== 'open') {
      throw new ShiftError(
        400,
        'Shift is already closed'
      );
    }


    const summary =
      await calculateCashSummary(
        client,
        shift.id,
        shift.opening_cash
      );


    const difference =
      Math.round(
        (
          closingCash -
          summary.expectedCash +
          Number.EPSILON
        ) * 100
      ) / 100;


    await client.query(
      `
        UPDATE shifts

        SET
          status = 'closed',
          expected_cash = $1,
          closing_cash = $2,
          difference = $3,
          closing_note = $4,
          closed_at = NOW(),
          updated_at = NOW()

        WHERE id = $5
      `,
      [
        summary.expectedCash,
        closingCash,
        difference,
        closingNote,
        shift.id
      ]
    );


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'SHIFT_CLOSED',

        entityType:
          'shift',

        entityId:
          Number(
            shift.id
          ),

        branchId:
          Number(
            shift.branch_id
          ),

        before: {
          status:
            shift.status,

          openingCash:
            Number(
              shift.opening_cash
            ),

          openedAt:
            shift.opened_at
        },

        after: {
          status:
            'closed',

          expectedCash:
            summary.expectedCash,

          closingCash,

          difference,

          closingNote
        },

        metadata: {
          cashSales:
            summary.cashSales,

          cashRefunds:
            summary.cashRefunds,

          cashIn:
            summary.cashIn,

          cashOut:
            summary.cashOut
        }
      }
    );


    await client.query('COMMIT');


    return getShiftById(
      pool,
      actor,
      shift.id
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


// =====================================================
// REQUIRE CURRENT USER OPEN SHIFT
// Used by checkout / refund transactions.
// =====================================================

export async function requireOpenShift(
  client,
  actor,
  branchId
) {
  const targetBranchId =
    positiveInteger(
      branchId,
      'branchId'
    );

  const result =
    await client.query(
      `
        SELECT
          id,
          branch_id,
          user_id,
          status,
          opened_at

        FROM shifts

        WHERE user_id = $1
          AND status = 'open'

        ORDER BY opened_at DESC
        LIMIT 1

        FOR UPDATE
      `,
      [
        actor.userId
      ]
    );


  if (result.rowCount === 0) {
    throw new ShiftError(
      409,
      'Open shift is required before this operation'
    );
  }


  const shift =
    result.rows[0];


  if (
    Number(shift.branch_id) !==
    targetBranchId
  ) {
    throw new ShiftError(
      409,
      'Your open shift belongs to another branch',
      {
        shiftId:
          Number(shift.id),

        shiftBranchId:
          Number(shift.branch_id),

        requestedBranchId:
          targetBranchId
      }
    );
  }


  return {
    id:
      Number(shift.id),

    branchId:
      Number(shift.branch_id),

    userId:
      Number(shift.user_id),

    openedAt:
      shift.opened_at
  };
}
