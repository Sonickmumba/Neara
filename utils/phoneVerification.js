const { PhoneNumberUtil, PhoneNumberType, PhoneNumberFormat } = require('google-libphonenumber');
const phoneUtil = PhoneNumberUtil.getInstance();

function normalizePhone(value) {
  if (typeof value !== 'string' || !/^\+?[0-9 ()-]{9,24}$/.test(value.trim())) return null;
  const digits = value.replace(/\D/g, '');
  const match = /^(?:260|0)?([579]\d{8})$/.exec(digits);
  if (!match || (value.trim().startsWith('+') && digits.length !== 12)) return null;
  const number = phoneUtil.parse('+260' + match[1], 'ZM');
  if (phoneUtil.getNumberType(number) !== PhoneNumberType.MOBILE) return null;
  return phoneUtil.format(number, PhoneNumberFormat.E164);
}

async function reserveCode(pool, { id, userId, phone, hash }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize only competing account/destination pairs. Read after acquiring both
    // transaction locks so the new snapshot includes any prior reservation.
    await client.query('SELECT pg_advisory_xact_lock(71, hashtext($1))', [userId]);
    await client.query('SELECT pg_advisory_xact_lock(72, hashtext($1))', [phone]);
    const { rows: [limits] } = await client.query(
      `SELECT count(*) FILTER (WHERE user_id=$1) AS by_user,
              count(*) FILTER (WHERE phone=$2) AS by_phone,
              ceil(extract(epoch FROM max(created_at) + interval '60 seconds' - clock_timestamp())) AS wait,
              ceil(extract(epoch FROM min(created_at) + interval '15 minutes' - clock_timestamp())) AS window_wait
       FROM phone_verification_codes
       WHERE (user_id=$1 OR phone=$2) AND created_at > NOW() - interval '15 minutes'`,
      [userId, phone]);
    const retryAfter = Math.max(Number(limits.wait),
      limits.by_user >= 6 || limits.by_phone >= 6 ? Math.max(1, Number(limits.window_wait)) : 0);
    if (retryAfter > 0) {
      await client.query('ROLLBACK');
      return retryAfter;
    }
    await client.query(
      `INSERT INTO phone_verification_codes (id,user_id,phone,code_hash,expires_at,submission_status)
       VALUES ($1,$2,$3,$4,clock_timestamp()+interval '10 minutes','pending')`,
      [id,userId,phone,hash]);
    await client.query('COMMIT');
    return 0;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { normalizePhone, reserveCode };
