-- 014_warranty_color: warranty on listings, and searching by colour.
-- manufacturer: the maker's warranty still runs until warranty_until (e.g. Apple's one year from activation).
-- seller: the shop's own warranty for warranty_months after delivery.
ALTER TABLE listings
  ADD COLUMN warranty        text NOT NULL DEFAULT 'none' CHECK (warranty IN ('none', 'manufacturer', 'seller')),
  ADD COLUMN warranty_until  date,
  ADD COLUMN warranty_months int CHECK (warranty_months BETWEEN 1 AND 24),
  ADD CONSTRAINT listings_warranty_details CHECK (
    (warranty = 'none') OR (warranty = 'manufacturer' AND warranty_until IS NOT NULL) OR (warranty = 'seller' AND warranty_months IS NOT NULL));

CREATE INDEX listings_color_idx ON listings ((lower(specs->'color'->>'value'))) WHERE status = 'active';
