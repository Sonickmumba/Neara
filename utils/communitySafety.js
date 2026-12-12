// Arguments are internal SQL column names or placeholders, never request data.
function blockedSql(a, b) {
  return `EXISTS (SELECT 1 FROM user_blocks ub
    WHERE (ub.blocker_id = ${a} AND ub.blocked_id = ${b})
       OR (ub.blocker_id = ${b} AND ub.blocked_id = ${a}))`;
}

async function isBlocked(db, a, b) {
  const { rows } = await db.query(`SELECT ${blockedSql('$1', '$2')} AS blocked`, [a, b]);
  return rows[0].blocked;
}

function canModerate(user) {
  const ids = (process.env.MODERATOR_USER_IDS || '').split(',').map(id => id.trim());
  return Boolean(user?.id && ids.includes(user.id));
}

module.exports = { blockedSql, isBlocked, canModerate };
