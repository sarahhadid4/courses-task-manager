const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const env = require('./config/env');
const { createLimiters } = require('./middleware/rateLimits');
const healthRoutes = require('./routes/health.routes');
const authRoutes = require('./routes/auth.routes');
const tasksRoutes = require('./routes/tasks.routes');
const workflowsRoutes = require('./routes/workflows.routes');
const coursesRoutes = require('./routes/courses.routes');
const adminRoutes = require('./routes/admin.routes');
const { errorHandler } = require('./middleware/errorHandler');

const app = express();
const limiters = createLimiters(env.rateLimit);

app.disable('x-powered-by');
app.set('trust proxy', env.trustProxy);

// HTTPS only in production (the platform terminates TLS and tells us via X-Forwarded-Proto).
if (env.isProd) {
  app.use((req, res, next) => {
    if (req.secure || req.path === '/api/health') return next();
    return res.redirect(308, `https://${req.headers.host}${req.originalUrl}`);
  });
}

// Security headers. This service only returns JSON/files, so the CSP can be fully locked down.
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  })
);

// Strict CORS: only the origins listed in CORS_ORIGINS may call the API from a browser.
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || env.corsOrigins.includes(origin)) return cb(null, true);
      return cb(Object.assign(new Error('CORS origin not allowed'), { status: 403 }));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  })
);
app.use(express.json({ limit: '100kb' }));

// Health check is registered before the rate limiter so platform probes are never throttled.
app.use('/api/health', healthRoutes);

// API rate limiting: broad limit everywhere, strict limit on credential endpoints.
app.use('/api/', limiters.api);
app.use('/api/v1/auth/login', limiters.auth);
app.use('/api/v1/auth/register', limiters.auth);

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/tasks', tasksRoutes);
app.use('/api/v1/workflows', workflowsRoutes);
app.use('/api/v1/courses', coursesRoutes);
app.use('/api/v1/admin', adminRoutes);

app.use((req, res) => res.status(404).json({ error: 'Endpoint not found' }));
app.use(errorHandler);

module.exports = app;
