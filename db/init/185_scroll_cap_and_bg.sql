-- ---------------------------------------------------------------------------
-- Expand the scroll message cap to 300 characters and swap the parchment
-- background to the new artwork (scroll_blank_v2.png, a copy of the original
-- supplied as "scroll_blank copy.png", renamed to drop the space from the URL).
-- Both the composer and the reader read scroll_bg_file, so this changes both.
-- Runs after 119 (table create) / 122 (asset defaults), so it also corrects a
-- fresh install. Idempotent — safe to re-run.
-- ---------------------------------------------------------------------------
UPDATE scrolls_settings
   SET max_chars      = 300,
       scroll_bg_file = 'scroll_blank_v2.png'
 WHERE id = TRUE;
