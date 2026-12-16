-- Permet les billets gratuits sans compte utilisateur
ALTER TABLE billets_emis
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS beneficiaire VARCHAR(255);

ALTER TABLE billets_utilisateurs
  ALTER COLUMN user_id DROP NOT NULL;
