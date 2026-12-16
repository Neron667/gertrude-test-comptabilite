// « 1 billet », « 3 billets » : 0 et 1 restent au singulier, comme en français.
module.exports = (n, un, plusieurs) => `${n} ${n > 1 ? (plusieurs || un + 's') : un}`;
