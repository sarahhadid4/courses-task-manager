require('dotenv').config();
const fs = require('fs');
const path = require('path');
const argon2 = require('argon2');
const pool = require('./pool');

// Creates the schema, the three roles and ONE built-in account per role.
// It deliberately creates NO courses and NO tasks: every user starts empty
// and adds their own courses from the app.
async function seed() {
  const schemaSql = fs.readFileSync(path.join(__dirname, '../../sql/001_schema.sql'), 'utf8');
  await pool.query(schemaSql);

  const rolesSql = fs.readFileSync(path.join(__dirname, '../../sql/002_seed.sql'), 'utf8');
  await pool.query(rolesSql);

  const demoUsers = [
    { role: 'SUPER_ADMIN', name: 'Platform Admin', email: 'admin@campusflow.edu', pass: 'Admin#2026' },
    { role: 'INSTRUCTOR', name: 'Prof. Samira Haddad', email: 'instructor@campusflow.edu', pass: 'Instructor#2026' },
    { role: 'STUDENT', name: 'Karim El-Masry', email: 'student@campusflow.edu', pass: 'Student#2026' },
  ];

  for (const u of demoUsers) {
    const hash = await argon2.hash(u.pass, { type: argon2.argon2id });
    await pool.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, account_status)
       SELECT id, $1, $2, $3, 'active' FROM roles WHERE name = $4
       ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name, account_status = 'active'`,
      [u.name, u.email, hash, u.role]
    );
  }

  console.log('Database schema applied. Built-in admin, instructor and student accounts ready (no courses or tasks).');
  await pool.end();
}

seed().catch((err) => {
  console.error('Seed error:', err);
  process.exit(1);
});
