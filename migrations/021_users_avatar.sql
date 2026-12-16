-- Photo de profil (Google ou autre) affichée dans l'avatar du header.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
