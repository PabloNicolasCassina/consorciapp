// The first matching rule wins, so "agua" inside an elevator or near a switchboard
// goes to the riskier trade. Specialties without a rule are only chosen by hand.
const RULES = [
  ['Gas', /\bgas\b|gasista|calef[oó]n|termotanque|estufa/i],
  ['Ascensores', /ascensor|montacargas/i],
  ['Electricidad', /el[eé]ctric|tablero|cortocircuito|chispa|enchufe|t[eé]rmica|disyuntor|l[aá]mpara|\bluz\b|\bluces\b/i],
  ['Plomería', /agua|ca[nñ]er[ií]a|inund|filtraci|canilla|cloaca|desag[uü]e|inodoro|pileta|llave de paso/i],
  ['Cerrajería', /cerradura|cerrajer|candado|port[oó]n|puerta|\bllaves?\b/i],
];
export const SPECIALTIES = [...RULES.map(([name]) => name), 'Albañilería y pintura', 'Limpieza', 'Desinfección', 'Mantenimiento general'];
export const suggestSpecialty = text => RULES.find(([, rule]) => rule.test(text))?.[0] ?? null;

// Providers stored before deactivation existed have no `active` field.
export const isActive = provider => provider.active !== false;
export function pickProvider(s, specialty) {
  const available = s.providers.filter(p => isActive(p) && p.specialty === specialty);
  return available.find(p => p.consent) || available[0] || null;
}
