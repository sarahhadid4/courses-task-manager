const http = require('http');
const app = require('./app');
const env = require('./config/env');
const { attachWebSocket } = require('./services/realtime.service');
const { runDeadlineReminderJob } = require('./services/queue.service');

const server = http.createServer(app);
attachWebSocket(server);

setInterval(() => {
  runDeadlineReminderJob().catch((err) => console.error('Reminder job error:', err));
}, 6 * 60 * 60 * 1000);

server.listen(env.port, () => {
  console.log(`API listening on port ${env.port}`);
});