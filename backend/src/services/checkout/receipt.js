export class ReceiptError extends Error {
  constructor(statusCode, message, details = {}) {
    super(message);
    this.name = 'ReceiptError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

export async function generateReceiptNumber(
  client,
  branchId
) {
  const branchResult = await client.query(
    `
      SELECT
        id,
        name,
        code
      FROM branches
      WHERE id = $1
        AND is_active = TRUE
    `,
    [branchId]
  );

  if (branchResult.rowCount === 0) {
    throw new ReceiptError(
      404,
      'Branch not found or inactive'
    );
  }

  const branch = branchResult.rows[0];

  const sequenceResult = await client.query(
    `
      WITH next_sequence AS (
        INSERT INTO receipt_sequences (
          branch_id,
          business_date,
          last_number
        )
        VALUES (
          $1,
          (
            CURRENT_TIMESTAMP
            AT TIME ZONE 'Asia/Yangon'
          )::date,
          1
        )

        ON CONFLICT (
          branch_id,
          business_date
        )

        DO UPDATE SET
          last_number =
            receipt_sequences.last_number + 1

        RETURNING
          business_date,
          last_number
      )

      SELECT
        TO_CHAR(
          business_date,
          'YYYYMMDD'
        ) AS date_code,

        last_number

      FROM next_sequence
    `,
    [branchId]
  );

  const sequence =
    sequenceResult.rows[0];

  const branchCode =
    branch.code?.trim() ||
    `B${branchId}`;

  const receiptNo =
    `${branchCode}-${sequence.date_code}-${String(
      sequence.last_number
    ).padStart(4, '0')}`;

  return {
    receiptNo,

    branch: {
      id: Number(branch.id),
      name: branch.name,
      code: branchCode
    },

    sequenceNumber:
      Number(sequence.last_number)
  };
}
