const ensureAuth = (req, res, next) => {
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.status(401).json({ success: false, message: 'Unauthorized', });
  }
  next();
};

module.exports = ensureAuth;

module.exports.requireVerified = (req, res, next) => {
  if (req.user?.email_verified !== true || req.user?.phone_verified !== true || !req.user.phone) {
    return res.status(403).json({
      success: false,
      code: 'VERIFICATION_REQUIRED',
      message: 'Verify your email and phone before continuing.',
    });
  }
  next();
};

