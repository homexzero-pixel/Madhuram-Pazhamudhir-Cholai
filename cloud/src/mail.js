'use strict';
// Sends email (login codes) through the shop's own mailbox at Hostinger, over SMTP with TLS. No extra packages.
// Set in Hostinger → the app's environment variables:
//   SMTP_HOST=smtp.hostinger.com  SMTP_PORT=465  SMTP_USER=<the shop's email ID>  SMTP_PASS=<its password>
//   SMTP_FROM=<the shop's email ID> (optional; defaults to SMTP_USER)
// Without SMTP_HOST, SMTP_USER and SMTP_PASS, email codes are switched off and the site says so.
const tls = require('tls');
const net = require('net');
const os = require('os');
const config = require('./config');
const { UserError } = require('./money');

const env = process.env;
const testMode = () => config.test && env.MAIL_PROVIDER === 'test';
const enabled = () => testMode() || !!(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
const sentForTests = [];

// One SMTP conversation: read a reply (possibly several lines), check its code, send the next command.
function talk(sock) {
  let buf = '';
  let waiting = null;
  const check = () => {
    const lines = buf.split('\r\n');
    const done = lines.findIndex((l, i) => i < lines.length - 1 && /^\d{3} /.test(l));
    if (done >= 0 && waiting) {
      const reply = lines.slice(0, done + 1).join('\n');
      buf = lines.slice(done + 1).join('\r\n');
      const w = waiting; waiting = null; w.resolve(reply);
    }
  };
  sock.on('data', (d) => { buf += d.toString('utf8'); check(); });
  const fail = (e) => { if (waiting) { const w = waiting; waiting = null; w.reject(e); } };
  sock.on('error', fail);
  sock.on('close', () => fail(new Error('connection closed')));
  return (cmd, want) => new Promise((resolve, reject) => {
    waiting = { resolve, reject };
    if (cmd != null) sock.write(`${cmd}\r\n`);
    else check();
  }).then((reply) => {
    if (!String(reply).startsWith(String(want))) throw new Error(`SMTP ${cmd ? cmd.split(' ')[0] : 'greeting'}: ${String(reply).slice(0, 120)}`);
    return reply;
  });
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

async function send({ to, subject, text }) {
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) throw new UserError('Please check the email ID.');
  if (testMode()) { sentForTests.push({ to, subject, text }); return; }
  if (!enabled()) throw new UserError('Email codes are not set up yet. Please log in with your mobile number.');
  const host = env.SMTP_HOST;
  const port = Number(env.SMTP_PORT) || 465;
  const from = env.SMTP_FROM || env.SMTP_USER;
  const name = env.SMTP_NAME || 'Madhuram Pazhamudhir Solai';
  let sock = port === 465 ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  sock.setTimeout(20000, () => sock.destroy(new Error('timeout')));
  try {
    let say = talk(sock);
    await say(null, 220);
    const me = os.hostname().replace(/[^a-z0-9.-]/gi, '') || 'localhost';
    const hello = await say(`EHLO ${me}`, 250);
    if (port !== 465 && /STARTTLS/i.test(hello)) {                                 // port 587: switch to TLS first
      await say('STARTTLS', 220);
      sock.removeAllListeners('data');
      sock = tls.connect({ socket: sock, servername: host });
      sock.setTimeout(20000, () => sock.destroy(new Error('timeout')));
      say = talk(sock);
      await new Promise((ok, no) => { sock.once('secureConnect', ok); sock.once('error', no); });
      await say(`EHLO ${me}`, 250);
    }
    await say('AUTH LOGIN', 334);
    await say(b64(env.SMTP_USER), 334);
    await say(b64(env.SMTP_PASS), 235);
    await say(`MAIL FROM:<${from}>`, 250);
    await say(`RCPT TO:<${to}>`, 25);
    await say('DATA', 354);
    const body = [
      `From: ${header(name)} <${from}>`, `To: <${to}>`, `Subject: ${header(subject)}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@${from.split('@')[1]}>`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      b64(text).replace(/.{1,76}/g, '$&\r\n').trimEnd(),
    ].join('\r\n');
    await say(`${body}\r\n.`, 250);
    await say('QUIT', 221).catch(() => {});
  } catch (e) {
    console.error('email not sent:', e.message);
    throw new UserError('Could not send the email right now. Please try again in a minute.');
  } finally {
    sock.destroy();
  }
}

module.exports = { send, enabled, sentForTests };
