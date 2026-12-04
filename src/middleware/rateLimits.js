const rateLimit = require('express-rate-limit');

// Broad limiter for the whole API and a much stricter one for login/register (brute-force protection).
function createLimiters({ windowMs, apiMax, authMax }) {
  const common = {
    windowMs,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' },
  };
  return {
    api: rateLimit({ ...common, max: apiMax }),
    auth: rateLimit({
      ...common,
      max: authMax,
      message: { error: 'Too many login attempts, please try again later.' },
    }),
  };
}

module.exports = { createLimiters };
