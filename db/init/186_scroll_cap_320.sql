-- ---------------------------------------------------------------------------
-- Raise the scroll message cap to 320 visible characters (line breaks are not
-- counted). Supersedes the 300 set in 185. Idempotent — safe to re-run.
-- ---------------------------------------------------------------------------
UPDATE scrolls_settings
   SET max_chars = 320
 WHERE id = TRUE;
