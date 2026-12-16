-- Tokens d'email (vérification d'adresse + reset mot de passe) persistés en base.
-- Avant : Map en mémoire (utils/verifyTokens.js, resetTokens.js), donc perdus à
-- chaque redéploiement Railway → les liens « valable 7 jours / 1 h » cassaient.
-- La base survit aux redémarrages et fonctionne avec plusieurs instances.
CREATE TABLE IF NOT EXISTS email_tokens (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_expires ON email_tokens (expires_at);
