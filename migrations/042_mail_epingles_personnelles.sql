-- Les épingles deviennent personnelles : une par personne, boîte et message. Elles partent avec le compte.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_epingles_user_pk') THEN
    DELETE FROM mail_epingles WHERE user_id IS NULL;
    ALTER TABLE mail_epingles DROP CONSTRAINT IF EXISTS mail_epingles_user_id_fkey;
    ALTER TABLE mail_epingles DROP CONSTRAINT IF EXISTS mail_epingles_pkey;
    ALTER TABLE mail_epingles ALTER COLUMN user_id SET NOT NULL;
    ALTER TABLE mail_epingles ADD CONSTRAINT mail_epingles_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
    ALTER TABLE mail_epingles ADD CONSTRAINT mail_epingles_user_pk PRIMARY KEY (compte_id, user_id, cle);
  END IF;
END $$;
