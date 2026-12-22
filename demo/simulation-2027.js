// Hypothèses du budget 2027 établies avec le trésorier (22/12/2026). Le simulateur est lié au journal :
// la colonne 2026, les dettes et l'argent disponible viennent des comptes ; seules ces hypothèses sont posées.
module.exports = {
  v: 2,
  hyp: { payants: 200, invites: 0, membres: 9, cotisation: 12, presence: 84.8, prix: 12.2, bar: 12.69, coutBar: 63.3, resto: 3.6, coutResto: 49.9, reprises27: 0, reserve: 0 },
  postes: {
    'R-SPON': 2600, 'R-STAN': 32, 'R-VHF': 0, 'R-AUTR': 0, 'R-SUBS': 0, 'R-DONS': 0, 'R-MERC': 0, 'R-COTI': 0,
    'D-ART': 3062, 'D-TECH': 1675.34, 'D-LOC': 369, 'D-COM': 428.54, 'D-LOG': 974.2, 'D-ASSU': 230.63, 'D-SINI': 1255,
    'D-ADM': 42.55, 'D-FRAI': 83, 'D-BENE': 80, 'D-TAXE': 262.88, 'D-AUTR': 239.6, 'D-CAUT': 103.03,
    'D-SECU': 0, 'D-LOGI': 0, 'D-MERC': 0,
  },
  extras: { recettes: [{ nom: 'Vente du stock de bières (80 × 3,50 €)', v: 280 }], depenses: [] },
  dettes: {},
  dettesExtra: [],
};
