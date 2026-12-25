const express = require('express');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const g = require('../services/glossary');

/**
 * /api/glossary: the short forms (FSSAI, PESO, FS, wd ...) with their full form and a plain meaning.
 *   GET    /          { terms: [{ id, abbr, full_form, meaning, aliases }], can_edit }   every signed-in person
 *   POST   /          { abbr, full_form, meaning?, aliases? }      leadership and department editors
 *   PATCH  /:id       the same fields, any of them
 *   DELETE /:id
 */
const router = express.Router();
router.use(authenticate, async (req, res, next) => {
  try { req.actor = await loadActor(req.user.id); if (!req.actor) return res.status(401).json({ error: 'Not signed in' }); next(); } catch (e) { next(e); }
});
const h = (fn, status = 200) => async (req, res) => {
  try { res.status(status).json(await fn(req)); } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error('[glossary]', req.method, req.path, err); res.status(500).json({ error: 'Something went wrong' });
  }
};
router.get('/', h((req) => g.list(req.actor)));
router.post('/', h((req) => g.create(req.actor, req.body || {}), 201));
router.patch('/:id(\\d+)', h((req) => g.update(req.actor, parseInt(req.params.id, 10), req.body || {})));
router.delete('/:id(\\d+)', h((req) => g.remove(req.actor, parseInt(req.params.id, 10))));

module.exports = router;
