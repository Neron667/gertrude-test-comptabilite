const { Parser } = require('json2csv');

// Un tableur exécute comme formule toute cellule qui commence par = + - @ : un nom de compte
// choisi par un visiteur pouvait ainsi agir dans l'export ouvert par l'équipe.
const RISKY = /^[=+\-@\t\r]/;
const NUMERIC = /^-?\d+([.,]\d+)?$/;

const cell = value => (typeof value === 'string' && RISKY.test(value) && !NUMERIC.test(value) ? `'${value}` : value);

const csvSafe = rows => rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cell(value)])));

// Seul chemin d'écriture CSV du panel : BOM UTF-8 et point-virgule, attendus par Excel en français.
function sendCsv(res, fileName, fields, rows) {
  res.header('Content-Type', 'text/csv; charset=utf-8');
  res.attachment(fileName.endsWith('.csv') ? fileName : `gertrude_${fileName}_${new Date().toISOString().slice(0, 10)}.csv`);
  res.send('﻿' + new Parser({ fields, delimiter: ';' }).parse(csvSafe(rows)));
}

csvSafe.cell = cell;
csvSafe.sendCsv = sendCsv;
module.exports = csvSafe;
