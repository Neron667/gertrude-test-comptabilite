const jsonState = require('./jsonState');

const whitelist = new Set(jsonState.read('whitelist', []));
const clean = ip => ip.replace(/^::ffff:/, '');
const save = () => jsonState.write('whitelist', [...whitelist]);

function add(ip)           { whitelist.add(clean(ip)); save(); }
function remove(ip)        { whitelist.delete(clean(ip)); save(); }
function isWhitelisted(ip) { return whitelist.has(clean(ip)); }
function list()            { return [...whitelist]; }

module.exports = { add, remove, isWhitelisted, list };
