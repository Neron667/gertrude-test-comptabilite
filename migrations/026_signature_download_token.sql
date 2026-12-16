ALTER TABLE signature_documents ADD COLUMN IF NOT EXISTS download_token TEXT UNIQUE;
