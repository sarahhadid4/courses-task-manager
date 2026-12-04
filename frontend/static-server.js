// Tiny static file server for local use (`npm start`) and for the front-end tests.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const PUBLIC = new Set(['index.html', 'app.js', 'style.css', 'config.js']);

function createServer() {
  return http.createServer((req, res) => {
    const name = req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0].slice(1);
    if (!PUBLIC.has(name)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(name)]}; charset=utf-8` });
    return fs.createReadStream(path.join(ROOT, name)).pipe(res);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createServer().listen(port, () => console.log(`Front end on http://localhost:${port}`));
}

module.exports = { createServer };
