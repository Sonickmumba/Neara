BEGIN;

ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS match_alerts BOOLEAN NOT NULL DEFAULT FALSE;

-- Use one vocabulary for matching, notifications and the expression index.
CREATE OR REPLACE FUNCTION neara_match_words(value text)
RETURNS text[] LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT ARRAY(
    SELECT word FROM unnest(tsvector_to_array(to_tsvector('english'::regconfig, value))) AS word
    WHERE length(word) >= 3 AND word NOT IN (
      'need','want','look','offer','seek','help','anyth','anyon','someon',
      'request','avail','free','trade','swap','sell','sale','buy','rent','borrow',
      'good','new','use','great','condit','like','give','away','pleas','local',
      'servic','item','skill','lesson','class','teach','learn','begin','profession',
      'experienc','urgent','today','weekend','time','small','larg','size'
    )
  )
$$;

CREATE INDEX IF NOT EXISTS idx_listings_match_words
  ON listings USING GIN (neara_match_words(title))
  WHERE status = 'active' AND moderation_hidden_at IS NULL;

COMMIT;
