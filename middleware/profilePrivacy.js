const { isBlocked } = require('../utils/communitySafety');
const pool = require('../config/database');

async function profilePrivacy(req, res, next) {
  const id = req.params.userId ?? req.params.id;
  if (id === 'me' || id === req.user?.id) {
    if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized' });
    return next();
  }
  const { rows } = await pool.query(
    'SELECT public_profile, show_email, show_phone, show_location FROM user_privacy_settings WHERE user_id = $1',
    [id]
  );
  const settings = rows[0] || {};
  if (settings.public_profile === false || (req.user && await isBlocked(pool, req.user.id, id))) {
    return res.status(404).json({ success: false, message: 'Profile unavailable' });
  }
  req.profilePrivacy = settings;
  next();
}

function filterProfile(user, settings) {
  if (!settings) return;
  delete user.location_lat;
  delete user.location_lng;
  if (!settings.show_email) delete user.email;
  if (!settings.show_phone) delete user.phone;
  if (settings.show_location === false) delete user.neighborhood;
}

module.exports = { profilePrivacy, filterProfile };
