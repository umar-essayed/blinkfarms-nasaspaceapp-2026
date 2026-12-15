// Mailer unit tests (r13): configuration honesty + a real SMTP
// conversation against a local fake server (no external provider, no
// invented key). Compiled by `npm run test:password-reset`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mailerConfig, mailerConfigured, resetEmailContent, sendPasswordResetEmail } =
  require('../.test-dist/mailer.js');

test('unconfigured mailer says so and sends nothing', async () => {
  assert.equal(mailerConfig({}), null);
  assert.equal(mailerConfigured({}), false);
  // A key without a sender (or a sender without a provider) is not config.
  assert.equal(mailerConfig({ RESEND_API_KEY: 'x' }), null);
  assert.equal(mailerConfig({ MAIL_FROM: 'a@b.example' }), null);
  assert.equal(mailerConfig({ SMTP_HOST: 'smtp.example' }), null);
  const result = await sendPasswordResetEmail('farmer@example.com', 'https://x/reset', 'ar', {});
  assert.deepEqual(result, { configured: false, sent: false, error: 'mail_not_configured' });
});

test('resend config wins over smtp when both are set', () => {
  const config = mailerConfig({
    RESEND_API_KEY: 're_test', MAIL_FROM: 'BlinkFarms <no-reply@example.com>',
    SMTP_HOST: 'smtp.example.com',
  });
  assert.equal(config.provider, 'resend');
  assert.equal(config.from, 'BlinkFarms <no-reply@example.com>');
});

test('smtp defaults: 587 + STARTTLS, 465 implicit TLS with SMTP_SECURE=1', () => {
  const plain = mailerConfig({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'a@b.example' });
  assert.equal(plain.smtp.port, 587);
  assert.equal(plain.smtp.secure, false);
  assert.equal(plain.smtp.starttls, true);
  const secure = mailerConfig({
    SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'a@b.example', SMTP_SECURE: '1',
  });
  assert.equal(secure.smtp.port, 465);
  assert.equal(secure.smtp.secure, true);
  const relay = mailerConfig({
    SMTP_HOST: '127.0.0.1', MAIL_FROM: 'a@b.example', SMTP_STARTTLS: '0', SMTP_PORT: '2525',
  });
  assert.equal(relay.smtp.starttls, false);
  assert.equal(relay.smtp.port, 2525);
});

test('email content carries the link and the 30-minute bound, ar + en', () => {
  const url = 'https://farm.example/reset-password?token=abc123';
  for (const lang of ['ar', 'en']) {
    const { subject, text } = resetEmailContent(url, lang);
    assert.ok(text.includes(url));
    assert.ok(text.includes('30'));
    assert.ok(!/nasa/i.test(subject + text));
  }
});

/** Minimal scripted SMTP server; records the conversation. */
function fakeSmtp({ authOk = true } = {}) {
  const seen = { commands: [], data: '' };
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 fake.local ESMTP\r\n');
    let buffer = '';
    let inData = false;
    let authStage = 0;
    socket.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            socket.write('250 queued\r\n');
          } else {
            seen.data += line + '\n';
          }
          continue;
        }
        seen.commands.push(line);
        if (line.startsWith('EHLO')) socket.write('250-fake.local\r\n250 AUTH LOGIN\r\n');
        else if (line === 'AUTH LOGIN') { authStage = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
        else if (authStage === 1) { authStage = 2; seen.user = Buffer.from(line, 'base64').toString(); socket.write('334 UGFzc3dvcmQ6\r\n'); }
        else if (authStage === 2) {
          authStage = 0;
          seen.pass = Buffer.from(line, 'base64').toString();
          socket.write(authOk ? '235 ok\r\n' : '535 bad credentials\r\n');
        }
        else if (line.startsWith('MAIL FROM')) socket.write('250 ok\r\n');
        else if (line.startsWith('RCPT TO')) socket.write('250 ok\r\n');
        else if (line === 'DATA') { inData = true; socket.write('354 go\r\n'); }
        else if (line === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('502 nope\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port }));
  });
}

test('smtp send: AUTH LOGIN + envelope + base64 body with the reset link', async () => {
  const { server, seen, port } = await fakeSmtp();
  try {
    const url = 'https://farm.example/reset-password?token=tok-123';
    const result = await sendPasswordResetEmail('farmer@example.com', url, 'ar', {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_STARTTLS: '0',
      SMTP_USER: 'mailer', SMTP_PASS: 's3cret',
      MAIL_FROM: 'BlinkFarms <no-reply@example.com>',
    });
    assert.deepEqual(result, { configured: true, sent: true, provider: 'smtp' });
    assert.equal(seen.user, 'mailer');
    assert.equal(seen.pass, 's3cret');
    assert.ok(seen.commands.includes('MAIL FROM:<no-reply@example.com>'));
    assert.ok(seen.commands.includes('RCPT TO:<farmer@example.com>'));
    assert.ok(seen.data.includes('Subject: =?UTF-8?B?'), 'Arabic subject is RFC2047-encoded');
    const bodyB64 = seen.data.split('\n\n')[1].replace(/\n/g, '');
    assert.ok(Buffer.from(bodyB64, 'base64').toString('utf8').includes(url));
  } finally {
    server.close();
  }
});

test('smtp auth failure is reported, never faked as sent', async () => {
  const { server, port } = await fakeSmtp({ authOk: false });
  try {
    const result = await sendPasswordResetEmail('farmer@example.com', 'https://x/reset', 'en', {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_STARTTLS: '0',
      SMTP_USER: 'mailer', SMTP_PASS: 'wrong', MAIL_FROM: 'no-reply@example.com',
    });
    assert.equal(result.configured, true);
    assert.equal(result.sent, false);
    assert.equal(result.error, 'smtp_unexpected_535');
  } finally {
    server.close();
  }
});
