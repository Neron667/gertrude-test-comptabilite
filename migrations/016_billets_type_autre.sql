ALTER TABLE billets DROP CONSTRAINT IF EXISTS billets_type_check;
ALTER TABLE billets ADD CONSTRAINT billets_type_check CHECK (type IN ('vente', 'sponsor', 'artiste', 'autre'));
