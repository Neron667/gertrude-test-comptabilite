-- Réglages personnels de la messagerie : la boîte est partagée, pas la signature ni les habitudes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS mail_prefs JSONB NOT NULL DEFAULT '{}'::jsonb;
