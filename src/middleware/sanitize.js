const { z } = require('zod');

// Defence in depth against stored XSS: strip anything that looks like an HTML tag and control characters
// before it reaches the database. (The front end ALSO escapes every value it renders.)
const stripTags = (s) =>
  String(s)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim();

// Safe text field: bounded length, tags removed, must still have content afterwards.
const safeText = (min, max) =>
  z.string().max(max * 4).transform(stripTags).pipe(z.string().min(min).max(max));

module.exports = { stripTags, safeText };
