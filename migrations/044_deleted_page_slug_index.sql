CREATE INDEX idx_pages_deleted_current_slug
  ON pages (slug, _rev_date DESC)
  WHERE _old_rev_of IS NULL AND _rev_deleted = true;
