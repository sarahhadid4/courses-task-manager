const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const env = require('../config/env');

const clientsByUser = new Map();

function attachWebSocket(server) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    // Same strict origin allow-list as CORS (prevents cross-site WebSocket hijacking).
    verifyClient: ({ origin }, done) => {
      if (!origin || env.corsOrigins.includes(origin)) return done(true);
      return done(false, 403, 'Origin not allowed');
    },
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    if (!token) return ws.close(1008, 'Missing token');

    try {
      const payload = jwt.verify(token, env.jwtAccessSecret, { algorithms: ['HS256'] });
      const userId = Number(payload.sub);
      if (!clientsByUser.has(userId)) clientsByUser.set(userId, new Set());
      clientsByUser.get(userId).add(ws);

      ws.on('close', () => {
        clientsByUser.get(userId)?.delete(ws);
      });
    } catch {
      ws.close(1008, 'Invalid token');
    }
  });
}

function pushNotification(userId, eventPayload) {
  const sockets = clientsByUser.get(Number(userId));
  if (!sockets) return;
  const msg = JSON.stringify(eventPayload);
  for (const ws of sockets) {
    if (ws.readyState === ws.OPEN) ws.send(msg);
  }
}

function isOnline(userId) {
  const sockets = clientsByUser.get(Number(userId));
  if (!sockets) return false;
  for (const ws of sockets) if (ws.readyState === ws.OPEN) return true;
  return false;
}

module.exports = { attachWebSocket, pushNotification, isOnline };