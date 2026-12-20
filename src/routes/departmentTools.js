const express = require('express');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const t = require('../services/deptTools');

/**
 * /api/department-tools (Part G, migration 115): codes and ordering, links, status columns, custom columns, editors.
 *   GET  /codes?business_id                    task id -> code
 *   GET  /search?business_id&q                 tasks by code or words
 *   POST /tasks/:id/move                       { parent_id?, index }
 *   GET  /tasks/:id/links                      waits for / unblocks, with codes
 *   POST /tasks/:id/links  DELETE              { other_id, direction: waits_for | unblocks, type?, lag_days? }
 *   GET  /tasks/:id/vendors-quoted             vendors who quoted on its category and steps
 *   POST /tasks/:id/vendor-profile             { quote_id }  makes or links the profile only (never sets the vendor)
 *   POST /tasks/:id/current-vendor             { vendor_id | quote_id }
 *   PUT  /tasks/:id/columns/:cid               { value }
 *   GET|POST /departments/:id/status-labels, PATCH /status-labels/:lid, PUT /departments/:id/status-labels/order { ids }
 *   GET  /departments/:id/kanban?category
 *   POST /tasks/:id/card                       { label_id }  moving a card sets the status
 *   GET|POST /departments/:id/columns, PATCH /columns/:cid, GET /departments/:id/column-values
 *   GET|POST|DELETE /editors                   business_id, user_id;  PUT /departments/:id/letter { letter }
 */
const router = express.Router();
router.use(authenticate, async (req, res, next) => {
  try { req.actor = await loadActor(req.user.id); if (!req.actor) return res.status(401).json({ error: 'Not signed in' }); next(); } catch (e) { next(e); }
});
const h = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message, code: err.code, blocking: err.blocking });
    console.error('[department-tools]', req.method, req.path, err); res.status(500).json({ error: 'Something went wrong' });
  }
};
const id = (req, k = 'id') => parseInt(req.params[k], 10);
const biz = (req) => parseInt(req.query.business_id || req.body?.business_id, 10);

router.get('/me', h(async (req) => ({ editor: t.mayEdit(req.actor, biz(req)) })));
router.get('/codes', h((req) => t.codes(req.actor, biz(req))));
router.get('/search', h((req) => t.searchTasks(req.actor, biz(req), req.query.q)));
router.post('/tasks/:id/move', h((req) => t.move(req.actor, id(req), req.body || {})));
router.get('/tasks/:id/links', h((req) => t.linksOf(req.actor, id(req))));
router.post('/tasks/:id/links', h((req) => t.setLink(req.actor, id(req), { ...(req.body || {}), remove: false })));
router.delete('/tasks/:id/links', h((req) => t.setLink(req.actor, id(req), { ...(req.body || {}), remove: true })));
router.get('/tasks/:id/vendors-quoted', h((req) => t.vendorsQuoted(req.actor, id(req))));
router.post('/tasks/:id/vendor-profile', h((req) => t.vendorProfileOfQuote(req.actor, id(req), req.body || {})));
router.post('/tasks/:id/current-vendor', h((req) => t.setCurrentVendor(req.actor, id(req), req.body || {})));
router.put('/tasks/:id/columns/:cid', h((req) => t.setValue(req.actor, id(req), id(req, 'cid'), req.body?.value)));
router.post('/tasks/:id/card', h((req) => t.moveCard(req.actor, id(req), parseInt(req.body?.label_id, 10), { overrideReason: req.body?.override_reason })));
router.get('/departments/:id/status-labels', h((req) => t.statusLabels(req.actor, id(req))));
router.post('/departments/:id/status-labels', h((req) => t.saveLabel(req.actor, id(req), null, req.body || {})));
router.put('/departments/:id/status-labels/order', h((req) => t.reorderLabels(req.actor, id(req), (req.body?.ids || []).map(Number))));
router.patch('/departments/:id/status-labels/:lid', h((req) => t.saveLabel(req.actor, id(req), id(req, 'lid'), req.body || {})));
router.get('/departments/:id/kanban', h((req) => t.kanban(req.actor, id(req), { category: parseInt(req.query.category, 10) || null })));
router.get('/departments/:id/columns', h((req) => t.listColumns(req.actor, id(req))));
router.post('/departments/:id/columns', h((req) => t.saveColumn(req.actor, id(req), null, req.body || {})));
router.patch('/departments/:id/columns/:cid', h((req) => t.saveColumn(req.actor, id(req), id(req, 'cid'), req.body || {})));
router.get('/departments/:id/column-values', h((req) => t.columnValues(req.actor, id(req))));
router.put('/departments/:id/letter', h((req) => t.setLetter(req.actor, id(req), req.body?.letter)));
router.get('/editors', h((req) => t.editors(req.actor, biz(req))));
router.post('/editors', h((req) => t.addEditor(req.actor, biz(req), parseInt(req.body?.user_id, 10))));
router.delete('/editors', h((req) => t.removeEditor(req.actor, biz(req), parseInt(req.body?.user_id || req.query.user_id, 10))));

module.exports = router;
