const express = require('express');
const pool = require('../db/pool');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    return res.status(200).json({
      status: 'ok',
      service: 'courses-task-manager-api',
      timestamp: new Date().toISOString(),
    });
  } catch {
    return res.status(503).json({ status: 'degraded', db: 'unreachable' });
  }
});

module.exports = router;