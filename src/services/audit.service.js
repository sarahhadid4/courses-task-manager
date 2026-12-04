const pool = require('../db/pool');

// Never let a logging failure break the user's request.
async function audit(actorUserId, action, entityType, entityId = null, metadata = {}) {
  try {
    await pool.query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [actorUserId, action, entityType, entityId == null ? null : String(entityId), JSON.stringify(metadata)]
    );
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}

module.exports = { audit };
