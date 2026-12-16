ALTER TABLE signature_signers DROP CONSTRAINT IF EXISTS signature_signers_signature_method_check;
ALTER TABLE signature_signers ADD CONSTRAINT signature_signers_signature_method_check
  CHECK (signature_method IN ('draw', 'type', 'import'));
