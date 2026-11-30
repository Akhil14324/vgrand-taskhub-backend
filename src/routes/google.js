const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const googleAccount = require('../services/googleAccount');
const { GoogleError } = require('../utils/google');

// /api/google — the organisation's Google account. Everyone may ask whether it is connected; only administrators
// (permission manage_meetings) may connect, change or disconnect it.
const router = express.Router();
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests. Try again in a few minutes.' } }));

const isAdmin = async (userId) => {
  const actor = await loadActor(userId);
  return !!actor && actor.status !== 'inactive' && actor.can('manage_meetings');
};

async function admin(req, res, next) {
  try {
    if (!(await isAdmin(req.user.id))) return res.status(403).json({ error: 'Only an administrator can change the company Google account' });
    next();
  } catch (err) {
    next(err);
  }
}

const fail = (err, res, next) => (err instanceof GoogleError ? res.status(err.status).json({ error: err.message, code: err.code }) : next(err));

router.get('/status', authenticate, async (req, res, next) => {
  try {
    res.json(await googleAccount.status(await isAdmin(req.user.id)));
  } catch (err) {
    fail(err, res, next);
  }
});

// POST /api/google/connect — { url } to open; Google asks for the company account and sends it back to the callback.
router.post('/connect', authenticate, admin, async (req, res, next) => {
  try {
    res.json({ url: await googleAccount.startConnect(req.user.id) });
  } catch (err) {
    fail(err, res, next);
  }
});

router.delete('/connection', authenticate, admin, async (req, res, next) => {
  try {
    await googleAccount.disconnect(req.user.id);
    res.json(await googleAccount.status(true));
  } catch (err) {
    fail(err, res, next);
  }
});

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (res, status, title, text) => res.status(status)
  .set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<body style="font-family:system-ui,sans-serif;max-width:30rem;margin:15vh auto;padding:0 1.25rem;line-height:1.5">
<h1 style="font-size:1.3rem">${escape(title)}</h1><p>${escape(text)}</p><p>You can close this window and return to TaskHub.</p></body>`);

// GET /api/google/oauth/callback — Google sends the administrator back here. No sign-in header: the one-time `state`
// says who started it.
router.get('/oauth/callback', async (req, res) => {
  try {
    const { email } = await googleAccount.finishConnect(req.query, isAdmin);
    page(res, 200, 'Google Meet is connected', `TaskHub will schedule meetings with ${email}.`);
  } catch (err) {
    if (!(err instanceof GoogleError)) console.error('[google] callback failed:', err.message);
    page(res, err instanceof GoogleError ? err.status : 500, 'Google Meet was not connected', err instanceof GoogleError ? err.message : 'Something went wrong. Try again from TaskHub.');
  }
});

module.exports = router;
