require('dotenv').config();
const pool = require('./pool');

// One-off cleanup for databases seeded by the OLD seed script, which created
// 4 demo courses (and 4 demo tasks) for student@campusflow.edu.
// Only removes courses with those exact codes+titles owned by that demo account.
async function clean() {
  const { rowCount } = await pool.query(
    `DELETE FROM courses c
     USING users u
     WHERE c.owner_id = u.id AND u.email = 'student@campusflow.edu'
       AND (c.code, c.title) IN (
         ('CS301', 'Algorithms & Data Structures'),
         ('CS305', 'Database Systems'),
         ('MATH204', 'Probability & Linear Algebra'),
         ('ENG210', 'Technical Communication')
       )`
  );
  console.log(`Removed ${rowCount} old demo course(s) (their tasks were removed with them).`);
  await pool.end();
}

clean().catch((err) => {
  console.error('Cleanup error:', err);
  process.exit(1);
});
