const jsonState = require('./jsonState');

// Persisté : sans cela, un simple redémarrage désarmait le verrouillage d'urgence.
let { active, activatedAt } = jsonState.read('panic', { active: false, activatedAt: null });

const save = () => jsonState.write('panic', { active, activatedAt });

function activate()   { active = true; activatedAt = Date.now(); save(); }
function deactivate() { active = false; activatedAt = null; save(); }
function isActive()   { return active; }

module.exports = { activate, deactivate, isActive };
