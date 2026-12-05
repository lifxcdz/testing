const test = require('node:test');
const assert = require('node:assert');
const totp = require('../server/lib/totp');
const { isPrivateIp } = require('../server/lib/safeFetch');
const paths = require('../server/lib/paths');
const { parseUA } = require('../server/lib/ua');

test('TOTP: vektor uji RFC 6238 (SHA-1)', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.strictEqual(totp.codeAt(secret, 59 * 1000), '287082');
  assert.strictEqual(totp.codeAt(secret, 1111111109 * 1000), '081804');
  assert.strictEqual(totp.codeAt(secret, 2000000000 * 1000), '279037');
});

test('TOTP: verify menerima kode valid dan menolak yang salah', () => {
  const s = totp.generateSecret();
  const now = Date.now();
  assert.ok(totp.verify(s, totp.codeAt(s, now), { time: now }));
  assert.ok(!totp.verify(s, '000000', { time: now }) || totp.codeAt(s, now) === '000000');
});

test('SSRF: alamat privat/loopback/link-local diblokir', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34']) assert.ok(!isPrivateIp(ip), ip);
});

test('paths: normalisasi menolak traversal dan NUL', () => {
  assert.strictEqual(paths.normalize('/a//b/./c'), 'a/b/c');
  assert.throws(() => paths.normalize('../etc/passwd'));
  assert.throws(() => paths.normalize('a/../../b'));
  assert.throws(() => paths.normalize('a\0b'));
});

test('paths: file sensitif ditolak walau berada di jalur diizinkan', () => {
  for (const p of ['.env', 'config/.env.production', '.git/config', 'node_modules/x/index.js', 'id_rsa']) assert.ok(paths.isDenied(p), p);
  assert.ok(!paths.isDenied('js/app.js'));
  assert.ok(paths.isAllowed('js/app.js', ['js']));
  assert.ok(!paths.isAllowed('css/a.css', ['js']));
  assert.ok(!paths.isAllowed('.env', ['']));
  assert.ok(!paths.isAllowed('jsx/a.js', ['js']));
});

test('ua: browser, perangkat, bot', () => {
  const c = parseUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36');
  assert.strictEqual(c.browser, 'Chrome'); assert.ok(!c.isBot);
  assert.ok(parseUA('Googlebot/2.1 (+http://www.google.com/bot.html)').isBot);
});
