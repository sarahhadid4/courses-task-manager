const path = require('path');
require('dotenv').config();

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

const required = ['DATABASE_URL', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'];
for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

const corsOrigins = (process.env.CORS_ORIGINS || (isProd ? '' : 'http://localhost:3000'))
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);

// Fail fast on unsafe production configuration (OWASP A05: security misconfiguration).
if (isProd) {
  const access = process.env.JWT_ACCESS_SECRET;
  const refresh = process.env.JWT_REFRESH_SECRET;
  for (const [name, value] of [['JWT_ACCESS_SECRET', access], ['JWT_REFRESH_SECRET', refresh]]) {
    if (value.length < 32 || /change-this/i.test(value)) {
      throw new Error(`${name} must be a random string of at least 32 characters in production`);
    }
  }
  if (access === refresh) throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  if (corsOrigins.length === 0) throw new Error('CORS_ORIGINS must list the deployed front-end URL(s) in production');
  if (corsOrigins.some((o) => o === '*' || o === 'null')) {
    throw new Error('CORS_ORIGINS must not contain "*" or "null" in production');
  }
}

module.exports = {
  nodeEnv,
  isProd,
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL,
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET,
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
  refreshTokenDays: Number(process.env.REFRESH_TOKEN_DAYS || 7),
  corsOrigins,
  // Behind Render/Railway/Heroku there is one proxy hop; needed for correct client IPs (rate limiting) and req.secure.
  trustProxy: Number(process.env.TRUST_PROXY || (isProd ? 1 : 0)),
  rateLimit: {
    windowMs: 15 * 60 * 1000,
    apiMax: Number(process.env.API_RATE_LIMIT_MAX || 300),
    authMax: Number(process.env.AUTH_RATE_LIMIT_MAX || 20),
  },
  // Only used to read files uploaded before attachments moved into the database.
  uploadDir: path.resolve(__dirname, '../..', process.env.UPLOAD_DIR || 'uploads'),
};
