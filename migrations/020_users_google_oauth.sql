-- Connexion/inscription via Google : le mot de passe devient optionnel
-- (comptes Google sans mot de passe) et on stocke l'identifiant Google.
ALTER TABLE users ALTER COLUMN password DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(64) UNIQUE;
