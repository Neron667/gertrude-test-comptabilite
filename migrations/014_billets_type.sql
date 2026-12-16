ALTER TABLE billets ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'vente' CHECK (type IN ('vente', 'sponsor', 'artiste'));
