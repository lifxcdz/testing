'use strict';

class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const bad = (code, msg, extra) => new HttpError(400, code, msg, extra);
const unauthorized = (msg = 'Autentikasi diperlukan', code = 'unauthorized') => new HttpError(401, code, msg);
const forbidden = (msg = 'Akses ditolak', code = 'forbidden') => new HttpError(403, code, msg);
const notFound = (msg = 'Data tidak ditemukan', code = 'not_found') => new HttpError(404, code, msg);
const conflict = (msg, code = 'conflict') => new HttpError(409, code, msg);
const tooMany = (msg = 'Terlalu banyak permintaan, coba lagi nanti') => new HttpError(429, 'rate_limited', msg);

module.exports = { HttpError, bad, unauthorized, forbidden, notFound, conflict, tooMany };
