const express = require('express');
const reviewsController = require('../controllers/reviewsController');
const ensureAuth = require('../middleware/auth');
const { profilePrivacy } = require('../middleware/profilePrivacy');
const { validateCreateReview } = require('../middleware/validation');

const router = express.Router();

// Get user's reviews (public)
router.get('/user/:userId', profilePrivacy, reviewsController.getUserReviews);

// Create review (protected)
router.post(
  '/',
  ensureAuth,
  ensureAuth.requireVerified,
  validateCreateReview,
  reviewsController.createReview
);

module.exports = router;
