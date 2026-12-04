const pool = require('../db/pool');
const { pushNotification } = require('./realtime.service');

async function runDeadlineReminderJob(targetUserId = null) {
  const params = [];
  const userFilter = targetUserId ? (params.push(targetUserId), 'AND t.user_id = $1') : '';

  const { rows: dueTasks } = await pool.query(
    `SELECT t.id, t.user_id, t.title, TO_CHAR(t.due_date, 'DD/MM/YYYY') AS due_date
     FROM tasks t
     WHERE t.done = FALSE
       AND t.due_date <= CURRENT_DATE + INTERVAL '2 days'
       ${userFilter}`,
    params
  );

  let createdCount = 0;
  for (const task of dueTasks) {
    const message = `Reminder: "${task.title}" is due on ${task.due_date}.`;
    const ins = await pool.query(
      `INSERT INTO notifications (user_id, channel, message)
       VALUES ($1, 'reminder_job', $2)
       RETURNING id, message, is_read, created_at`,
      [task.user_id, message]
    );
    pushNotification(task.user_id, { type: 'NOTIFICATION', notification: ins.rows[0] });
    createdCount += 1;
  }

  await pool.query(
    `INSERT INTO audit_logs (actor_user_id, action, entity_type, metadata)
     VALUES ($1, 'DEADLINE_REMINDER_JOB', 'notification', $2::jsonb)`,
    [targetUserId, JSON.stringify({ createdCount })]
  );

  return { scannedTasks: dueTasks.length, notificationsCreated: createdCount };
}

module.exports = { runDeadlineReminderJob };