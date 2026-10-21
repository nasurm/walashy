-- 013_tracking: the courier and tracking number for orders sent by delivery, so buyers can follow the parcel.
ALTER TABLE orders
  ADD COLUMN carrier         text CHECK (carrier IN ('smsa', 'aramex', 'spl', 'jt', 'naqel', 'dhl', 'aymakan', 'other')),
  ADD COLUMN tracking_number text CHECK (tracking_number ~ '^[A-Za-z0-9-]{4,40}$');
