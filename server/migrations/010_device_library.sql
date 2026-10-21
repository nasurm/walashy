-- 010_device_library: new (retail) prices come from the device library (device-library/devices.json), checked against
-- Saudi stores, unless staff set a price themselves. Staff prices always win and the library never overwrites them.

ALTER TABLE products ADD COLUMN new_price_by_staff boolean NOT NULL DEFAULT false;

-- Prices staff already set by hand are theirs.
UPDATE products p SET new_price_by_staff = true
WHERE EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'admin.product.new_price' AND a.target_type = 'product' AND a.target_id = p.id::text);
