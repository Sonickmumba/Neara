// Use only public title words. A category alone is too broad to trigger an alert.
function matchesListing(source, candidate) {
  return `${candidate}.user_id <> ${source}.user_id
    AND ${candidate}.type <> ${source}.type
    AND ${candidate}.category = ${source}.category
    AND neara_match_words(${candidate}.title) && neara_match_words(${source}.title)`;
}

// Keep these conditions explicit so PostgreSQL can use the partial title index.
function availableListing(alias) {
  return `${alias}.status = 'active' AND ${alias}.moderation_hidden_at IS NULL
    AND ${alias}.expires_at > NOW()
    AND NOT EXISTS (SELECT 1 FROM trades t WHERE t.listing_id = ${alias}.id AND t.status = 'accepted')`;
}

const topics = {
  food: 'food meal cook baking bread produce cake vegetables fruit catering',
  creative: 'art design photography craft paint music guitar piano drawing sewing',
  sports: 'sport fitness football soccer tennis gym training bicycle bike exercise yoga',
  tech: 'tech electronics computer laptop phone tablet software coding programming keyboard printer wifi',
  home: 'home garden plants maintenance furniture sofa couch table desk chairs cleaning plumbing',
  kids: 'kids family child children baby babysitting toys tutoring school',
  pets: 'pet dog cat puppy kitten veterinary',
  transport: 'transport rides delivery moving car truck bike bicycle driver',
  events: 'event party planning hosting wedding organising organizing decoration',
};

module.exports = { matchesListing, availableListing, topics };
