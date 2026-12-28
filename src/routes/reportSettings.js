const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const { mayManageSettings } = require('../services/vendorCentre');
const { cleanReportSettings, nowIn } = require('../utils/report');
const { loadReportSettings } = require('../services/report');

/**
 * Daily accountability settings (migration 118), one set for the whole organisation. Leadership only.
 *   GET /api/report-settings  { settings }
 *   PUT /api/report-settings  any of the fields in utils/report.js DEFAULTS
 * Turning it on sets `start_date` to today unless one is given.
 */
const router = express.Router();

router.use(authenticate, async (req, res, next) => {
  try {
    req.actor = await loadActor(req.user.id);
    if (!mayManageSettings(req.actor)) return res.status(403).json({ error: 'Only leadership can see or change the daily report settings' });
    next();
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    res.json({ settings: await loadReportSettings() });
  } catch (err) {
    next(err);
  }
});

router.put('/', async (req, res, next) => {
  try {
    const before = await loadReportSettings();
    const body = req.body || {};
    const settings = cleanReportSettings({ ...before, ...body });
    if (settings.enabled && (!before.enabled || !settings.start_date) && !body.start_date) settings.start_date = nowIn().date;
    await db.query(
      `INSERT INTO report_settings (id, settings, updated_by, updated_at) VALUES (1, $1, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [JSON.stringify(settings), req.actor.id]
    );
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
