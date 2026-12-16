const editions = require('../utils/editions');

const ARCHIVE_MESSAGE = 'Cette édition est archivée : elle est en lecture seule.';

function refuse(req, res, status, message) {
    if (req.get('X-Requested-With') === 'gfApi' || req.is('json')) return res.status(status).json({ error: message });
    res.status(status).send(message);
}

// Une archive se consulte : ses types, codes promo, billets et artistes ne se modifient plus
function currentEditionOnly(req, res, next) {
    if (editions.selected(req).courante) return next();
    refuse(req, res, 409, ARCHIVE_MESSAGE);
}

currentEditionOnly.refuse = refuse;
module.exports = currentEditionOnly;
