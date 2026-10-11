-- 009_banners: the home page slideshow, managed by staff. A slide is a picture (one per language) or a text
-- slide in a house style, with an optional button linking inside the store, shown between optional dates.

CREATE TABLE banners (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title_ar    text NOT NULL DEFAULT '' CHECK (char_length(title_ar) <= 80),
  title_en    text NOT NULL DEFAULT '' CHECK (char_length(title_en) <= 80),
  subtitle_ar text NOT NULL DEFAULT '' CHECK (char_length(subtitle_ar) <= 160),
  subtitle_en text NOT NULL DEFAULT '' CHECK (char_length(subtitle_en) <= 160),
  cta_ar      text NOT NULL DEFAULT '' CHECK (char_length(cta_ar) <= 30),
  cta_en      text NOT NULL DEFAULT '' CHECK (char_length(cta_en) <= 30),
  -- Inside the store only (a path like /?brand=Apple), so a banner can never send buyers elsewhere.
  link        text NOT NULL DEFAULT '/' CHECK (link ~ '^/[^/\\]' OR link = '/'),
  theme       text NOT NULL DEFAULT 'ink' CHECK (theme IN ('ink', 'green', 'light')),
  -- Off when the picture already carries its own words; the title still names it for screen readers.
  show_text   boolean NOT NULL DEFAULT true,
  image_ar    text,   -- storage key prefix; variants wide.webp and small.webp
  image_en    text,
  starts_at   timestamptz,
  ends_at     timestamptz CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at),
  position    int NOT NULL DEFAULT 0,
  visible     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE banners ENABLE ROW LEVEL SECURITY;
CREATE POLICY banners_read ON banners FOR SELECT USING (true);
CREATE POLICY banners_write ON banners FOR ALL USING (app_staff_in('{admin}') OR app_is_system())
  WITH CHECK (app_staff_in('{admin}') OR app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON banners TO :app_role;
