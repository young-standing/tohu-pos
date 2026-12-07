function positiveIntegerOrNull(value) {
  if (
    value === undefined ||
    value === null ||
    value === ''
  ) {
    return null;
  }

  const number = Number(value);

  if (
    !Number.isInteger(number) ||
    number <= 0
  ) {
    return null;
  }

  return number;
}


function getLimit(value) {
  const number =
    Number(value ?? 50);

  if (
    !Number.isInteger(number) ||
    number < 1
  ) {
    return 50;
  }

  return Math.min(number, 200);
}


function getOffset(value) {
  const number =
    Number(value ?? 0);

  if (
    !Number.isInteger(number) ||
    number < 0
  ) {
    return 0;
  }

  return number;
}

function dateOrNull(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error(`${fieldName} must use YYYY-MM-DD`);
    error.statusCode = 400;
    throw error;
  }
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    const error = new Error(`Invalid ${fieldName}`);
    error.statusCode = 400;
    throw error;
  }
  return text;
}


export async function getAuditLogs(
  pool,
  query = {}
) {
  const conditions = [];
  const values = [];

  function addCondition(
    expression,
    value
  ) {
    values.push(value);

    conditions.push(
      expression.replace(
        '?',
        `$${values.length}`
      )
    );
  }


  const userId =
    positiveIntegerOrNull(
      query.userId
    );

  const branchId =
    positiveIntegerOrNull(
      query.branchId
    );

  const entityId =
    positiveIntegerOrNull(
      query.entityId
    );

  const startDate = dateOrNull(query.startDate, 'startDate');
  const endDate = dateOrNull(query.endDate, 'endDate');

  if (startDate && endDate && startDate > endDate) {
    const error = new Error('startDate cannot be after endDate');
    error.statusCode = 400;
    throw error;
  }


  if (userId) {
    addCondition(
      'al.user_id = ?',
      userId
    );
  }

  if (branchId) {
    addCondition(
      'al.branch_id = ?',
      branchId
    );
  }

  if (query.action) {
    addCondition(
      'al.action = ?',
      String(query.action)
    );
  }

  if (query.entityType) {
    addCondition(
      'al.entity_type = ?',
      String(query.entityType)
    );
  }

  if (entityId) {
    addCondition(
      'al.entity_id = ?',
      entityId
    );
  }

  if (startDate) {
    addCondition("al.created_at >= (?::date AT TIME ZONE 'Asia/Yangon')", startDate);
  }

  if (endDate) {
    addCondition("al.created_at < ((?::date + 1) AT TIME ZONE 'Asia/Yangon')", endDate);
  }


  const where =
    conditions.length > 0
      ? `WHERE ${conditions.join(' AND ')}`
      : '';


  const limit =
    getLimit(query.limit);

  const offset =
    getOffset(query.offset);


  values.push(limit);
  const limitParam =
    `$${values.length}`;

  values.push(offset);
  const offsetParam =
    `$${values.length}`;


  const result =
    await pool.query(
      `
        SELECT
          al.id,
          al.user_id,
          al.username,
          al.user_role,
          al.branch_id,

          b.name AS branch_name,

          al.action,
          al.entity_type,
          al.entity_id,

          al.before_data,
          al.after_data,
          al.metadata,

          al.created_at

        FROM audit_logs al

        LEFT JOIN branches b
          ON b.id = al.branch_id

        ${where}

        ORDER BY
          al.created_at DESC,
          al.id DESC

        LIMIT ${limitParam}
        OFFSET ${offsetParam}
      `,
      values
    );


  return {
    limit,
    offset,

    logs:
      result.rows.map(
        row => ({
          id:
            Number(row.id),

          userId:
            row.user_id === null
              ? null
              : Number(row.user_id),

          username:
            row.username,

          userRole:
            row.user_role,

          branchId:
            row.branch_id === null
              ? null
              : Number(row.branch_id),

          branchName:
            row.branch_name,

          action:
            row.action,

          entityType:
            row.entity_type,

          entityId:
            row.entity_id === null
              ? null
              : Number(row.entity_id),

          before:
            row.before_data,

          after:
            row.after_data,

          metadata:
            row.metadata,

          createdAt:
            row.created_at
        })
      )
  };
}
