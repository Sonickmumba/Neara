const express = require('express');
const listingsController = require('../controllers/listingsController');
const ensureAuth = require('../middleware/auth');
const {
  validateCreateListing,
  validateUpdateListing,
  validateListingId,
} = require('../middleware/validation');

const router = express.Router();
const { listSearches, saveSearch, removeSearch } = require('../controllers/listingSearch');

router.get('/recommendations', ensureAuth, require('../controllers/recommendationsController').recommendations);
router.get('/saved-searches', ensureAuth, listSearches);
router.post('/saved-searches', ensureAuth, saveSearch);
router.delete('/saved-searches/:id', ensureAuth, removeSearch);

// GET /api/listings - Get all listings (with filters)
router.get('/', listingsController.getAllListings);

// GET /api/listings/:id - Get listing by ID
router.get('/:id', validateListingId, listingsController.getListingsById);

// GET /api/listings/:id/similar - Get similar listings
router.get(
  '/:id/similar',
  validateListingId,
  listingsController.getSimilarListings
);

// POST /api/listings - Create listing (protected)
router.post(
  '/',
  ensureAuth,
  validateCreateListing,
  listingsController.createListing
);

// PUT /api/listings/:id - Update listing (protected)
router.put(
  '/:id',
  ensureAuth,
  validateUpdateListing,
  listingsController.updateListing
);

// DELETE /api/listings/:id - Delete listing (protected)
router.delete(
  '/:id',
  ensureAuth,
  validateListingId,
  listingsController.deleteListing
);

module.exports = router;
