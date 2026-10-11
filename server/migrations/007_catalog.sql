-- 007_catalog: the browse catalog, managed by staff instead of hard-coded.
-- Category → brand → series → model, each with its own English and Arabic name, display order and visibility.
-- Products point at their model, so renaming or regrouping a model never touches listings.
--
-- Visibility: a hidden category is closed for buying and selling. A hidden brand, series or model only loses
-- its browse tab; its listings stay findable under the level above.
-- Models a seller types that staff haven't added yet are created hidden and flagged for review.

CREATE TABLE catalog_categories (
  key        text PRIMARY KEY CHECK (key IN ('phone', 'laptop')),
  label_en   text NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 60),
  label_ar   text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 60),
  position   int NOT NULL DEFAULT 0,
  visible    boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO catalog_categories (key, label_en, label_ar, position, visible) VALUES
  ('phone', 'Phones', 'الجوالات', 0, true),
  ('laptop', 'Laptops', 'اللابتوبات', 1, false);

CREATE TABLE catalog_brands (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category     text NOT NULL REFERENCES catalog_categories(key),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  label_en     text NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 60),
  label_ar     text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 60),
  position     int NOT NULL DEFAULT 0,
  visible      boolean NOT NULL DEFAULT true,
  needs_review boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX catalog_brands_name ON catalog_brands (category, lower(name));

CREATE TABLE catalog_series (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES catalog_brands(id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  label_en     text NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 60),
  label_ar     text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 60),
  position     int NOT NULL DEFAULT 0,
  visible      boolean NOT NULL DEFAULT true,
  needs_review boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX catalog_series_name ON catalog_series (brand_id, lower(name));

CREATE TABLE catalog_models (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  series_id    uuid NOT NULL REFERENCES catalog_series(id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  label_en     text NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 60),
  label_ar     text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 60),
  position     int NOT NULL DEFAULT 0,
  visible      boolean NOT NULL DEFAULT true,
  needs_review boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX catalog_models_name ON catalog_models (series_id, lower(name));

-- Filled for existing products by the catalog sync at startup; new products get it when published.
ALTER TABLE products ADD COLUMN catalog_model_id uuid REFERENCES catalog_models(id);
CREATE INDEX products_catalog_model_idx ON products (catalog_model_id);

ALTER TABLE catalog_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_models ENABLE ROW LEVEL SECURITY;

CREATE POLICY catalog_categories_read ON catalog_categories FOR SELECT USING (true);
CREATE POLICY catalog_categories_write ON catalog_categories FOR UPDATE USING (app_staff_in('{admin}') OR app_is_system());

CREATE POLICY catalog_brands_read ON catalog_brands FOR SELECT USING (true);
CREATE POLICY catalog_brands_write ON catalog_brands FOR ALL USING (app_staff_in('{admin}') OR app_is_system())
  WITH CHECK (app_staff_in('{admin}') OR app_is_system());
-- A seller publishing an unknown phone may only suggest it: hidden and waiting for review.
CREATE POLICY catalog_brands_suggest ON catalog_brands FOR INSERT WITH CHECK (app_uid() IS NOT NULL AND NOT visible AND needs_review);

CREATE POLICY catalog_series_read ON catalog_series FOR SELECT USING (true);
CREATE POLICY catalog_series_write ON catalog_series FOR ALL USING (app_staff_in('{admin}') OR app_is_system())
  WITH CHECK (app_staff_in('{admin}') OR app_is_system());
CREATE POLICY catalog_series_suggest ON catalog_series FOR INSERT WITH CHECK (app_uid() IS NOT NULL AND NOT visible AND needs_review);

CREATE POLICY catalog_models_read ON catalog_models FOR SELECT USING (true);
CREATE POLICY catalog_models_write ON catalog_models FOR ALL USING (app_staff_in('{admin}') OR app_is_system())
  WITH CHECK (app_staff_in('{admin}') OR app_is_system());
CREATE POLICY catalog_models_suggest ON catalog_models FOR INSERT WITH CHECK (app_uid() IS NOT NULL AND NOT visible AND needs_review);

GRANT SELECT, UPDATE ON catalog_categories TO :app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_brands, catalog_series, catalog_models TO :app_role;
