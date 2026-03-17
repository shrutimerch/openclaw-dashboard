#!/usr/bin/env node
'use strict';

const http = require('http');
const { router } = require('./router');

const PORT = 7891;

const server = http.createServer((req, res) => {
  router(req, res).catch((err) => {
    console.error('Unhandled error:', err);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Internal server error' }));
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`OpenClaw Dashboard running at http://localhost:${PORT}`);
});
