-- Stock par type de billet : NULL = illimité, sinon nombre maximum de billets émis
ALTER TABLE billets ADD COLUMN IF NOT EXISTS stock INTEGER;
