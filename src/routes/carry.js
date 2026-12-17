const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const { cleanCarrySettings } = require('../utils/carryForward');
const { loadSettings } = require('../jobs/carryForward');
const { mayManageSettings } = require('../services/vendorCentre');

/**
 * Carry-forward reminder settings (migration 107), the same for the whole organisation.
 *   GET /api/carry/settings  { settings, may_manage }
 *   PUT /api/carry/settings  { enabled, carry_hour, remind_hour, followup_hour, escalate_after, include_overdue,
 *                              skip_sundays } (any of them; leadership only)
 * The per-task routes (Stop for today, history) are in routes/todoWorkflow.js.
 */
const router = express.Router();

router.get('/settings', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    res.json({ settings: await loadSettings(), may_manage: mayManageSettings(actor) });
  } catch (err) {
    next(err);
  }
});

router.put('/settings', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    if (!mayManageSettings(actor)) return res.status(403).json({ error: 'Only leadership can change the carry-forward reminders' });
    const settings = cleanCarrySettings({ ...(await loadSettings()), ...(req.body || {}) });
    await db.query(
      `INSERT INTO carry_settings (id, settings, updated_by, updated_at) VALUES (1, $1, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [JSON.stringify(settings), actor.id]
    );
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
