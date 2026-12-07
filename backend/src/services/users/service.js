import {
  writeAuditLog
} from '../audit/service.js';

import bcrypt from 'bcryptjs';


export class UserError extends Error {
  constructor(
    statusCode,
    message,
    details = {}
  ) {
    super(message);

    this.name = 'UserError';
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
    throw new UserError(
      400,
      `${fieldName} must be a positive integer`
    );
  }

  return number;
}


function normalizeUsername(value) {
  if (typeof value !== 'string') {
    throw new UserError(
      400,
      'Username is required'
    );
  }

  const username =
    value.trim().toLowerCase();

  if (
    username.length < 3 ||
    username.length > 100
  ) {
    throw new UserError(
      400,
      'Username must be between 3 and 100 characters'
    );
  }

  if (
    !/^[a-z0-9._-]+$/.test(username)
  ) {
    throw new UserError(
      400,
      'Username may contain only letters, numbers, dot, underscore and hyphen'
    );
  }

  return username;
}


function validatePassword(value) {
  if (typeof value !== 'string') {
    throw new UserError(
      400,
      'Password is required'
    );
  }

  if (value.length < 8) {
    throw new UserError(
      400,
      'Password must be at least 8 characters'
    );
  }

  if (
    Buffer.byteLength(
      value,
      'utf8'
    ) > 72
  ) {
    throw new UserError(
      400,
      'Password is too long'
    );
  }

  return value;
}


function validateRole(role) {
  const roles = [
    'owner',
    'admin',
    'manager',
    'cashier'
  ];

  if (!roles.includes(role)) {
    throw new UserError(
      400,
      'Invalid user role'
    );
  }

  return role;
}


function assertActorCanManageRole(
  actor,
  role
) {
  if (
    actor.role === 'admin' &&
    (
      role === 'owner' ||
      role === 'admin'
    )
  ) {
    throw new UserError(
      403,
      'Admin cannot manage owner or admin accounts'
    );
  }
}


async function validateBranch(
  client,
  branchId,
  role
) {
  if (
    branchId === null ||
    branchId === undefined ||
    branchId === ''
  ) {
    if (
      role === 'manager' ||
      role === 'cashier'
    ) {
      throw new UserError(
        400,
        `${role} must be assigned to a branch`
      );
    }

    return null;
  }

  const id =
    positiveInteger(
      branchId,
      'branchId'
    );

  const result =
    await client.query(
      `
        SELECT
          id,
          is_active
        FROM branches
        WHERE id = $1
        LIMIT 1
      `,
      [id]
    );

  if (result.rowCount === 0) {
    throw new UserError(
      400,
      'Branch not found'
    );
  }

  if (!result.rows[0].is_active) {
    throw new UserError(
      400,
      'Branch is inactive'
    );
  }

  return id;
}


async function assertCanRemoveOwner(
  client,
  userId
) {
  const result =
    await client.query(
      `
        SELECT COUNT(*)::int AS count
        FROM users
        WHERE role = 'owner'
          AND is_active = TRUE
          AND id <> $1
      `,
      [userId]
    );

  if (
    Number(result.rows[0].count) < 1
  ) {
    throw new UserError(
      400,
      'Cannot remove the last active owner'
    );
  }
}


function mapUser(row) {
  return {
    id:
      Number(row.id),

    username:
      row.username,

    role:
      row.role,

    branchId:
      row.branch_id === null
        ? null
        : Number(row.branch_id),

    branchName:
      row.branch_name ?? null,

    isActive:
      row.is_active,

    createdAt:
      row.created_at,

    updatedAt:
      row.updated_at
  };
}


// =====================================================
// LIST USERS
// =====================================================

export async function getUsers(
  pool,
  query = {}
) {
  const values = [];
  const conditions = [];

  if (
    query.active === 'true' ||
    query.active === 'false'
  ) {
    values.push(
      query.active === 'true'
    );

    conditions.push(
      `u.is_active = $${values.length}`
    );
  }


  if (query.role) {
    validateRole(query.role);

    values.push(query.role);

    conditions.push(
      `u.role = $${values.length}`
    );
  }


  if (query.branchId) {
    const branchId =
      positiveInteger(
        query.branchId,
        'branchId'
      );

    values.push(branchId);

    conditions.push(
      `u.branch_id = $${values.length}`
    );
  }


  const where =
    conditions.length > 0
      ? `WHERE ${conditions.join(' AND ')}`
      : '';


  const result =
    await pool.query(
      `
        SELECT
          u.id,
          u.username,
          u.role,
          u.branch_id,
          u.is_active,
          u.created_at,
          u.updated_at,

          b.name AS branch_name

        FROM users u

        LEFT JOIN branches b
          ON b.id = u.branch_id

        ${where}

        ORDER BY
          u.is_active DESC,
          u.username ASC
      `,
      values
    );


  return {
    users:
      result.rows.map(mapUser)
  };
}


// =====================================================
// SINGLE USER
// =====================================================

export async function getUserById(
  pool,
  userId
) {
  const id =
    positiveInteger(
      userId,
      'userId'
    );


  const result =
    await pool.query(
      `
        SELECT
          u.id,
          u.username,
          u.role,
          u.branch_id,
          u.is_active,
          u.created_at,
          u.updated_at,

          b.name AS branch_name

        FROM users u

        LEFT JOIN branches b
          ON b.id = u.branch_id

        WHERE u.id = $1
      `,
      [id]
    );


  if (result.rowCount === 0) {
    throw new UserError(
      404,
      'User not found'
    );
  }


  return {
    user:
      mapUser(result.rows[0])
  };
}


// =====================================================
// CREATE USER
// =====================================================

export async function createUser(
  pool,
  actor,
  body = {}
) {
  const username =
    normalizeUsername(
      body.username
    );

  const password =
    validatePassword(
      body.password
    );

  const role =
    validateRole(
      body.role ?? 'cashier'
    );


  assertActorCanManageRole(
    actor,
    role
  );


  const client =
    await pool.connect();


  try {
    await client.query('BEGIN');


    const branchId =
      await validateBranch(
        client,
        body.branchId,
        role
      );


    const passwordHash =
      await bcrypt.hash(
        password,
        12
      );


    const result =
      await client.query(
        `
          INSERT INTO users (
            branch_id,
            username,
            password_hash,
            role,
            is_active
          )

          VALUES (
            $1,
            $2,
            $3,
            $4,
            $5
          )

          RETURNING id
        `,
        [
          branchId,
          username,
          passwordHash,
          role,

          body.isActive === undefined
            ? true
            : Boolean(body.isActive)
        ]
      );


    const newId =
      Number(result.rows[0].id);


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'USER_CREATED',

        entityType:
          'user',

        entityId:
          newId,

        branchId,

        after: {
          id:
            newId,

          username,

          role,

          branchId,

          isActive:
            body.isActive === undefined
              ? true
              : Boolean(body.isActive)
        }
      }
    );


    await client.query('COMMIT');


    return getUserById(
      pool,
      newId
    );


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback failure.
    }


    if (error.code === '23505') {
      throw new UserError(
        409,
        'Username already exists'
      );
    }


    throw error;

  } finally {
    client.release();
  }
}


// =====================================================
// UPDATE USER
// =====================================================

export async function updateUser(
  pool,
  actor,
  userId,
  body = {}
) {
  const id =
    positiveInteger(
      userId,
      'userId'
    );


  const client =
    await pool.connect();


  try {
    await client.query('BEGIN');


    const currentResult =
      await client.query(
        `
          SELECT *
          FROM users
          WHERE id = $1
          FOR UPDATE
        `,
        [id]
      );


    if (
      currentResult.rowCount === 0
    ) {
      throw new UserError(
        404,
        'User not found'
      );
    }


    const current =
      currentResult.rows[0];


    assertActorCanManageRole(
      actor,
      current.role
    );


    const username =
      body.username === undefined
        ? current.username
        : normalizeUsername(
            body.username
          );


    const role =
      body.role === undefined
        ? current.role
        : validateRole(
            body.role
          );


    assertActorCanManageRole(
      actor,
      role
    );


    if (
      Number(actor.userId) === id &&
      role !== current.role
    ) {
      throw new UserError(
        400,
        'You cannot change your own role'
      );
    }


    if (
      current.role === 'owner' &&
      current.is_active &&
      role !== 'owner'
    ) {
      await assertCanRemoveOwner(
        client,
        id
      );
    }


    const requestedBranch =
      body.branchId === undefined
        ? current.branch_id
        : body.branchId;


    const branchId =
      await validateBranch(
        client,
        requestedBranch,
        role
      );


    await client.query(
      `
        UPDATE users

        SET
          username = $1,
          role = $2,
          branch_id = $3,
          updated_at = NOW()

        WHERE id = $4
      `,
      [
        username,
        role,
        branchId,
        id
      ]
    );


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'USER_UPDATED',

        entityType:
          'user',

        entityId:
          id,

        branchId,

        before: {
          username:
            current.username,

          role:
            current.role,

          branchId:
            current.branch_id === null
              ? null
              : Number(
                  current.branch_id
                ),

          isActive:
            Boolean(
              current.is_active
            )
        },

        after: {
          username,

          role,

          branchId,

          isActive:
            Boolean(
              current.is_active
            )
        }
      }
    );


    await client.query('COMMIT');


    return getUserById(
      pool,
      id
    );


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback failure.
    }


    if (error.code === '23505') {
      throw new UserError(
        409,
        'Username already exists'
      );
    }


    throw error;

  } finally {
    client.release();
  }
}


// =====================================================
// ACTIVATE / DEACTIVATE
// =====================================================

export async function setUserActive(
  pool,
  actor,
  userId,
  isActive
) {
  const id =
    positiveInteger(
      userId,
      'userId'
    );


  const client =
    await pool.connect();


  try {
    await client.query('BEGIN');


    const result =
      await client.query(
        `
          SELECT
            id,
            username,
            role,
            branch_id,
            is_active

          FROM users

          WHERE id = $1

          FOR UPDATE
        `,
        [id]
      );


    if (result.rowCount === 0) {
      throw new UserError(
        404,
        'User not found'
      );
    }


    const target =
      result.rows[0];


    assertActorCanManageRole(
      actor,
      target.role
    );


    if (
      !isActive &&
      Number(actor.userId) === id
    ) {
      throw new UserError(
        400,
        'You cannot deactivate your own account'
      );
    }


    if (
      !isActive &&
      target.role === 'owner' &&
      target.is_active
    ) {
      await assertCanRemoveOwner(
        client,
        id
      );
    }


    await client.query(
      `
        UPDATE users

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
            ? 'USER_ACTIVATED'
            : 'USER_DEACTIVATED',

        entityType:
          'user',

        entityId:
          id,

        branchId:
          target.branch_id,

        before: {
          username:
            target.username,

          role:
            target.role,

          isActive:
            Boolean(
              target.is_active
            )
        },

        after: {
          username:
            target.username,

          role:
            target.role,

          isActive:
            Boolean(
              isActive
            )
        }
      }
    );


    await client.query('COMMIT');


    return getUserById(
      pool,
      id
    );


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback failure.
    }

    throw error;

  } finally {
    client.release();
  }
}


// =====================================================
// RESET PASSWORD
// =====================================================

export async function resetUserPassword(
  pool,
  actor,
  userId,
  password
) {
  const id =
    positiveInteger(
      userId,
      'userId'
    );


  const newPassword =
    validatePassword(
      password
    );


  const client =
    await pool.connect();


  try {
    await client.query(
      'BEGIN'
    );


    const userResult =
      await client.query(
        `
          SELECT
            id,
            username,
            role,
            branch_id,
            is_active

          FROM users

          WHERE id = $1

          FOR UPDATE
        `,
        [id]
      );


    if (
      userResult.rowCount === 0
    ) {
      throw new UserError(
        404,
        'User not found'
      );
    }


    const target =
      userResult.rows[0];


    assertActorCanManageRole(
      actor,
      target.role
    );


    const passwordHash =
      await bcrypt.hash(
        newPassword,
        12
      );


    await client.query(
      `
        UPDATE users

        SET
          password_hash = $1,
          updated_at = NOW()

        WHERE id = $2
      `,
      [
        passwordHash,
        id
      ]
    );


    await writeAuditLog(
      client,
      {
        actor,

        action:
          'USER_PASSWORD_RESET',

        entityType:
          'user',

        entityId:
          id,

        branchId:
          target.branch_id,

        metadata: {
          targetUsername:
            target.username,

          passwordChanged:
            true
        }
      }
    );


    await client.query(
      'COMMIT'
    );


    return {
      status:
        'ok',

      userId:
        id
    };


  } catch (error) {

    try {
      await client.query(
        'ROLLBACK'
      );
    } catch {
      // Ignore rollback failure.
    }

    throw error;

  } finally {
    client.release();
  }
}


export async function getBranches(
  pool,
  actor
) {
  let result;


  if (
    actor.role === 'owner' ||
    actor.role === 'admin'
  ) {
    result =
      await pool.query(
        `
          SELECT
            id,
            name,
            code,
            address,
            phone,
            is_active

          FROM branches

          ORDER BY
            is_active DESC,
            name ASC
        `
      );

  } else {

    result =
      await pool.query(
        `
          SELECT
            id,
            name,
            code,
            address,
            phone,
            is_active

          FROM branches

          WHERE id = $1
        `,
        [actor.branchId]
      );
  }


  return {
    branches:
      result.rows.map(
        row => ({
          id:
            Number(row.id),

          name:
            row.name,

          code:
            row.code,

          address:
            row.address,

          phone:
            row.phone,

          isActive:
            row.is_active
        })
      )
  };
}
