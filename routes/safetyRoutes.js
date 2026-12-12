const router = require('express').Router();
const ensureAuth = require('../middleware/auth');
const safety = require('../controllers/safetyController');
const { canModerate } = require('../utils/communitySafety');

router.use(ensureAuth);
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/', safety.getSafety);
router.post('/reports', safety.report);
router.put('/blocks/:id', safety.block);
router.delete('/blocks/:id', safety.unblock);

router.use('/queue', (req, res, next) => {
  if (!canModerate(req.user)) return res.status(403).json({ message: 'Moderator access required.' });
  next();
});
router.get('/queue', safety.queue);
router.patch('/queue/:id', safety.review);

module.exports = router;
