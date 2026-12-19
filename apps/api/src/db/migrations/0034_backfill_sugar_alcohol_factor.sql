-- Backfill sugar_alcohol_factor for existing foods where sugar alcohols > 0
-- and the factor is still default 0, matching inferSugarAlcoholFactor().
UPDATE foods
SET sugar_alcohol_factor = CASE
  WHEN (name || ' ' || COALESCE(brand, '')) ~* '\m(erythritol|swerve|lakanto|truvia|monk\s*fruit)\M' THEN 1.0
  WHEN (name || ' ' || COALESCE(brand, '')) ~* '\m(maltitol|sorbitol|xylitol|isomalt|lactitol|mannitol|polyglycitol|hydrogenated\s+starch)\M' THEN 0.5
  ELSE sugar_alcohol_factor
END
WHERE sugar_alcohols_100g > 0
  AND sugar_alcohol_factor = 0;
