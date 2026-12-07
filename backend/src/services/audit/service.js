function positiveIntegerOrNull(value) {
  const number = Number(value);

  if (
    !Number.isInteger(number) ||
    number <= 0
  ) {
    return null;
  }

  return number;
}


export async function writeAuditLog(
  db,
  {
    actor,
    action,
    entityType,
    entityId = null,
    branchId = null,
    before = null,
    after = null,
    metadata = {}
  }
) {
  if (
    typeof action !== 'string' ||
    action.trim() === ''
  ) {
    throw new Error(
      'Audit action is required'
    );
  }

  if (
    typeof entityType !== 'string' ||
    entityType.trim() === ''
  ) {
    throw new Error(
      'Audit entityType is required'
    );
  }


  const userId =
    positiveIntegerOrNull(
      actor?.userId
    );

  const resolvedBranchId =
    positiveIntegerOrNull(
      branchId ??
      actor?.branchId
    );

  const resolvedEntityId =
    positiveIntegerOrNull(
      entityId
    );


  const result =
    await db.query(
      `
        INSERT INTO audit_logs (
          user_id,
          username,
          user_role,
          branch_id,
          action,
          entity_type,
          entity_id,
          before_data,
          after_data,
          metadata
        )

        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8::jsonb,
          $9::jsonb,
          $10::jsonb
        )

        RETURNING
          id,
          created_at
      `,
      [
        userId,

        actor?.username ??
          null,

        actor?.role ??
          null,

        resolvedBranchId,

        action.trim(),

        entityType.trim(),

        resolvedEntityId,

        JSON.stringify(
          before ?? null
        ),

        JSON.stringify(
          after ?? null
        ),

        JSON.stringify(
          metadata ?? {}
        )
      ]
    );


  return {
    id:
      Number(
        result.rows[0].id
      ),

    createdAt:
      result.rows[0]
        .created_at
  };
}
