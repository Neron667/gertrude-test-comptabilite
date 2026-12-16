-- Statut d'envoi de l'email de billets, par billet émis.
-- NULL = pas encore tenté, true = envoyé, false = échec (visible sur la page merci).
ALTER TABLE billets_emis ADD COLUMN IF NOT EXISTS email_envoye BOOLEAN;
