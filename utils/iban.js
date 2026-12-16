function normalizeIban(raw) {
  return String(raw == null ? '' : raw).replace(/\s/g, '').toUpperCase();
}

function isValidIban(iban) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, letter => letter.charCodeAt(0) - 55);
  let remainder = 0;
  for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1;
}

const formatIban = iban => (iban ? iban.replace(/(.{4})/g, '$1 ').trim() : '');

// Pour le journal d'audit : assez pour reconnaître un compte, pas pour le recopier
const maskIban = iban => (iban ? `${iban.slice(0, 4)} •••• ${iban.slice(-4)}` : 'aucun');

module.exports = { normalizeIban, isValidIban, formatIban, maskIban };
