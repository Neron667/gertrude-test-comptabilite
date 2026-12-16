-- Une demande peut viser un autre IBAN que celui de l'ASBL, sans le modifier : la demande le signale.
ALTER TABLE demandes_paiement ADD COLUMN IF NOT EXISTS iban_autre BOOLEAN NOT NULL DEFAULT false;
