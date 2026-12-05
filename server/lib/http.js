'use strict';
const { HttpError } = require('./errors');

async function readRaw(req, limit = 262144) {
  // Jika runtime sudah mem-parse body, bangun ulang dari req.body.
  if (req.readableEnded || req.complete === true && req.readable === false) {
    if (req.body == null) return Buffer.alloc(0);
    if (Buffer.isBuffer(req.body)) return req.body;
    return Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'payload_too_large', 'Ukuran request terlalu besar');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

function send(res, status, data, headers = {}) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(data === undefined ? '' : JSON.stringify(data));
}

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || '';
}

function header(req, name) {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

module.exports = { readRaw, send, clientIp, header };
