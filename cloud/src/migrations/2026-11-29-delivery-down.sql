-- Undo the Shiprocket Quick delivery tables and columns (run by hand in phpMyAdmin, after a backup, only if the feature is removed).
-- Orders placed with the shop's own delivery are not affected; their delivery_charge stays as it was.
DROP TABLE IF EXISTS delivery_quotes;
DROP TABLE IF EXISTS delivery_attempts;
DROP TABLE IF EXISTS delivery_events;
DROP TABLE IF EXISTS delivery_refunds;
DROP TABLE IF EXISTS courier_statement;
DROP TABLE IF EXISTS delivery_areas;
ALTER TABLE customer_addresses DROP COLUMN lat, DROP COLUMN lng, DROP COLUMN recipient, DROP COLUMN recipient_phone;
ALTER TABLE online_orders DROP COLUMN delivery_provider, DROP COLUMN drop_lat, DROP COLUMN drop_lng, DROP COLUMN drop_pincode,
  DROP COLUMN recipient, DROP COLUMN recipient_phone, DROP COLUMN quote_id, DROP COLUMN pricing, DROP COLUMN simulated,
  DROP COLUMN delivery_state, DROP COLUMN pay_status, DROP COLUMN pay_verified_ref, DROP COLUMN pay_verified_paise,
  DROP COLUMN pay_verified_at, DROP COLUMN pay_verified_by, DROP COLUMN settlement, DROP COLUMN cod_status,
  DROP COLUMN cod_expected_paise, DROP COLUMN cod_collected_paise, DROP COLUMN cod_remitted_paise, DROP COLUMN cod_deduction_paise,
  DROP COLUMN cod_remit_date, DROP COLUMN cod_remit_ref;
DELETE FROM settings WHERE k LIKE 'delivery\_%' OR k LIKE 'pickup\_%' OR k LIKE 'free\_delivery\_%' OR k = '_schema';
