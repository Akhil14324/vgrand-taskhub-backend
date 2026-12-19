const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor, managesBusiness } = require('../utils/org');
const { cleanVendor, cleanSettings } = require('../utils/vendorFollowups');
const {
  centreFor, listVendors, mayUseVendor, vendorProfile, loadSettings, mayManageSettings, VENDOR_COLS, myBusinesses,
} = require('../services/vendorCentre');
const { emitToUsers } = require('../utils/notify');

/**
 * Vendors and the Vendor Follow-up Centre (migration 106). Vendors and contractors are contacts kept by the internal
 * team; they never log in.
 *   GET    /api/vendors/centre?scope=mine|team|all&business_id=&department_id=&person_id=
 *   GET    /api/vendors/settings          reminder settings (everyone may read them)
 *   PUT    /api/vendors/settings          leadership only
 *   GET    /api/vendors?q=&business_id=   vendor profiles of my businesses
 *   POST   /api/vendors                   { business_id, name, kind, trade, contact_name, phone, whatsapp, email, notes }
 *   GET    /api/vendors/:id               profile: details, tasks I can see, communication history
 *   PATCH  /api/vendors/:id               any member of its business keeps the details current
 *   DELETE /api/vendors/:id               archive (its tasks and history stay): its creator, a manager of the business, level 0
 * Communications are logged per task: POST /api/todos/:id/communications (routes/todoWorkflow.js).
 */
const router = express.Router();

const int = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

router.get('/centre', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    res.json(await centreFor(actor, {
      scope: req.query.scope, businessId: int(req.query.business_id), departmentId: req.query.department_id === 'none' ? 'none' : int(req.query.department_id), personId: int(req.query.person_id),
    }));
  } catch (err) {
    next(err);
  }
});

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
    if (!mayManageSettings(actor)) return res.status(403).json({ error: 'Only leadership can change the vendor reminders' });
    const settings = cleanSettings({ ...(await loadSettings()), ...(req.body || {}), kinds: { ...(await loadSettings()).kinds, ...(req.body?.kinds || {}) } });
    await db.query(
      `INSERT INTO vendor_settings (id, settings, updated_by, updated_at) VALUES (1, $1, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [JSON.stringify(settings), actor.id]
    );
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

router.get('/', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    res.json({
      vendors: await listVendors(actor, { q, businessId: int(req.query.business_id), includeArchived: req.query.archived === '1' }),
      businesses: await myBusinesses(actor),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const businessId = int(req.body?.business_id);
    if (businessId && actor.global !== 0 && !actor.memberships.has(businessId)) {
      return res.status(403).json({ error: 'You can only add vendors to your own companies' });
    }
    const out = cleanVendor(req.body);
    if (out.error) return res.status(400).json({ error: out.error });
    const v = out.value;
    const dup = (await db.query(
      `SELECT ${VENDOR_COLS} FROM vendors WHERE COALESCE(business_id, 0) = $1 AND LOWER(name) = LOWER($2) AND archived_at IS NULL`,
      [businessId || 0, v.name]
    )).rows[0];
    if (dup) return res.status(409).json({ error: `${dup.name} is already a vendor here`, vendor: dup });
    const row = (await db.query(
      `INSERT INTO vendors (business_id, name, kind, trade, contact_name, phone, whatsapp, email, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${VENDOR_COLS}`,
      [businessId, v.name, v.kind, v.trade, v.contact_name, v.phone, v.whatsapp, v.email, v.notes, actor.id]
    )).rows[0];
    res.status(201).json({ vendor: row });
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const profile = await vendorProfile(actor, int(req.params.id));
    if (!profile) return res.status(404).json({ error: 'Vendor not found' });
    res.json(profile);
  } catch (err) {
    next(err);
  }
});

async function loadVendor(req, res) {
  const actor = await loadActor(req.user.id);
  const vendor = (await db.query(`SELECT ${VENDOR_COLS}, created_by FROM vendors WHERE id = $1`, [int(req.params.id)])).rows[0];
  if (!mayUseVendor(actor, vendor)) {
    res.status(404).json({ error: 'Vendor not found' });
    return {};
  }
  return { actor, vendor };
}

/** Everyone who sees a task of this vendor gets a refresh. */
async function touchTasks(vendorId) {
  const rows = (await db.query(
    `SELECT t.id, t.assignee_id, NULLIF(t.workflow->>'coordinator_id', '')::int AS coordinator_id FROM todos t
      WHERE NULLIF(t.workflow->>'vendor_id', '')::int = $1 OR NULLIF(t.workflow->>'contractor_id', '')::int = $1`, [vendorId]
  )).rows;
  const users = [...new Set(rows.flatMap((r) => [r.assignee_id, r.coordinator_id]).filter(Boolean))];
  if (users.length) emitToUsers(users, 'todo:changed', { action: 'vendor' });
}

router.patch('/:id(\\d+)', authenticate, async (req, res, next) => {
  try {
    const { vendor } = await loadVendor(req, res);
    if (!vendor) return;
    const out = cleanVendor(req.body, { partial: true });
    if (out.error) return res.status(400).json({ error: out.error });
    const keys = Object.keys(out.value);
    if (!keys.length) return res.json({ vendor });
    if (out.value.name && out.value.name.toLowerCase() !== vendor.name.toLowerCase()) {
      const dup = (await db.query(
        'SELECT 1 FROM vendors WHERE COALESCE(business_id, 0) = $1 AND LOWER(name) = LOWER($2) AND archived_at IS NULL AND id <> $3',
        [vendor.business_id || 0, out.value.name, vendor.id]
      )).rows[0];
      if (dup) return res.status(409).json({ error: `${out.value.name} is already a vendor here` });
    }
    const sets = keys.map((k, i) => `${k} = $${i + 2}`);
    const row = (await db.query(
      `UPDATE vendors SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING ${VENDOR_COLS}`,
      [vendor.id, ...keys.map((k) => out.value[k])]
    )).rows[0];
    // Tasks keep the vendor's name next to its id so lists and old screens show it; a rename follows.
    if (out.value.name && out.value.name !== vendor.name) {
      await db.query(
        `UPDATE todos SET workflow = jsonb_set(workflow, '{vendor}', to_jsonb($2::text))
          WHERE NULLIF(workflow->>'vendor_id', '')::int = $1`, [vendor.id, row.name]
      );
    }
    await touchTasks(vendor.id);
    res.json({ vendor: row });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id(\\d+)', authenticate, async (req, res, next) => {
  try {
    const { actor, vendor } = await loadVendor(req, res);
    if (!vendor) return;
    const may = actor.global === 0 || vendor.created_by === actor.id || (vendor.business_id && managesBusiness(actor, vendor.business_id));
    if (!may) return res.status(403).json({ error: 'Only the person who added it or a manager of the company can archive a vendor' });
    await db.query('UPDATE vendors SET archived_at = NOW(), updated_at = NOW() WHERE id = $1', [vendor.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
