-- Emails en minuscules : la casse saisie à l'inscription ne doit plus empêcher de retrouver un compte.
-- Une adresse déjà prise sous une autre casse est laissée telle quelle (à traiter à la main).
UPDATE users u SET email = LOWER(TRIM(u.email))
 WHERE u.email <> LOWER(TRIM(u.email))
   AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id <> u.id AND LOWER(TRIM(o.email)) = LOWER(TRIM(u.email)));

DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (LOWER(email));
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'users_email_lower_idx non créé : des comptes partagent la même adresse à la casse près';
END $$;

-- Dernière fenêtre TOTP acceptée : un code ne sert qu'une fois
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;

-- Changement d'adresse depuis « Mon compte » : confirmé par un lien envoyé à la nouvelle adresse
ALTER TABLE email_tokens DROP CONSTRAINT IF EXISTS email_tokens_kind_check;
ALTER TABLE email_tokens ADD CONSTRAINT email_tokens_kind_check CHECK (kind IN ('verify', 'reset', 'change'));
