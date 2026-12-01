const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const meetings = require('../services/meetings');
const googleAccount = require('../services/googleAccount');
const { GoogleError } = require('../utils/google');

// /api/meetings — Google Meet meetings on tasks and projects, made with the company's Google account.
const router = express.Router();

/** Invitations go out under the company's name, so changes are limited per person. */
const changes = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyGenerator: (req) => `meet:${req.user.id}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many meeting changes. Try again in a few minutes.' },
});

const handle = (work) => async (req, res, next) => {
  try {
    const viewer = await meetings.viewerOf(req.user.id);
    await work(req, res, viewer);
  } catch (err) {
    if (err instanceof meetings.MeetingError || err instanceof GoogleError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    next(err);
  }
};

// GET /api/meetings?task_id= | project_id= | when=upcoming|past — what I may see, and whether Google is connected.
router.get('/', authenticate, handle(async (req, res, viewer) => {
  const [list, google] = await Promise.all([meetings.list(viewer, req.query), googleAccount.status(viewer.isAdmin)]);
  res.json({ meetings: list, google });
}));

// GET /api/meetings/people — colleagues who can be invited, and whether an e-mail invitation can reach them.
router.get('/people', authenticate, async (req, res, next) => {
  try {
    const people = (await db.query(
      `SELECT id, name, username, profile_picture, COALESCE(email ~ '^[^@ ]+@[^@ ]+[.][^@ ]+$', FALSE) AS has_email
       FROM users WHERE status <> 'inactive' AND id <> $1 ORDER BY name`, [req.user.id]
    )).rows;
    res.json({ people });
  } catch (err) {
    next(err);
  }
});

// GET /api/meetings/:id?refresh=1 — one meeting; refresh asks Google for its current state.
router.get('/:id(\\d+)', authenticate, handle(async (req, res, viewer) => {
  res.json(await meetings.get(viewer, req.params.id, { refresh: req.query.refresh === '1' }));
}));

// POST /api/meetings { task_id | project_id, title?, description?, starts_at?, minutes?, participant_ids?, participant_emails?, request_key? }
router.post('/', authenticate, changes, handle(async (req, res, viewer) => {
  const out = await meetings.create(viewer, req.body || {});
  res.status(out.repeated ? 200 : 201).json(out);
}));

router.put('/:id(\\d+)', authenticate, changes, handle(async (req, res, viewer) => {
  res.json(await meetings.update(viewer, req.params.id, req.body || {}));
}));

router.post('/:id(\\d+)/cancel', authenticate, changes, handle(async (req, res, viewer) => {
  res.json(await meetings.cancel(viewer, req.params.id));
}));

module.exports = router;
