-- Page view statistics: anonymous counts only, no visitor identifiers.
-- page_id is a wiki page ID; it carries no foreign key so that counts
-- outlive a deleted page and writes never wait on the pages table.

CREATE TABLE page_view_hourly (
  page_id UUID NOT NULL,
  hour TIMESTAMPTZ NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, hour)
);
CREATE INDEX idx_page_view_hourly_hour ON page_view_hourly (hour);

CREATE TABLE page_view_daily (
  page_id UUID NOT NULL,
  day DATE NOT NULL,
  lang VARCHAR(16) NOT NULL,
  device VARCHAR(16) NOT NULL,
  source VARCHAR(16) NOT NULL,
  signed_in BOOLEAN NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, day, lang, device, source, signed_in)
);
CREATE INDEX idx_page_view_daily_day ON page_view_daily (day);

CREATE TABLE page_view_daily_country (
  page_id UUID NOT NULL,
  day DATE NOT NULL,
  country VARCHAR(8) NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, day, country)
);
CREATE INDEX idx_page_view_daily_country_day ON page_view_daily_country (day, country);

CREATE TABLE site_view_daily (
  day DATE NOT NULL,
  kind VARCHAR(16) NOT NULL,
  country VARCHAR(8) NOT NULL,
  device VARCHAR(16) NOT NULL,
  source VARCHAR(16) NOT NULL,
  signed_in BOOLEAN NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, country, device, source, signed_in)
);

CREATE TABLE page_view_closed_days (
  day DATE PRIMARY KEY,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
