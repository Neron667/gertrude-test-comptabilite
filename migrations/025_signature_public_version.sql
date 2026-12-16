-- signed_* désigne l'archive complète avec certificat ; public_* la version diffusable.
ALTER TABLE signature_documents ADD COLUMN IF NOT EXISTS public_file_name TEXT;
ALTER TABLE signature_documents ADD COLUMN IF NOT EXISTS public_sha256 TEXT;
CREATE INDEX IF NOT EXISTS idx_signature_documents_public_sha ON signature_documents (public_sha256);
CREATE INDEX IF NOT EXISTS idx_signature_documents_signed_sha ON signature_documents (signed_sha256);
