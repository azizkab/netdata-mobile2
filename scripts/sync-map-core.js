// Copie backend/static/map-core.js (carte du dashboard) dans src/map/mapCore.ts (carte de l'application).
// À lancer depuis NetdataMobile après chaque modification de map-core.js : node scripts/sync-map-core.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'backend', 'static', 'map-core.js'), 'utf8');

if (source.includes('`') || source.includes('${')) {
  console.error('map-core.js ne doit contenir ni apostrophe inversée ni « ${ » (il est copié dans une chaîne TypeScript).');
  process.exit(1);
}

const output =
  '// Fichier généré par « node scripts/sync-map-core.js » : ne pas le modifier ici.\n' +
  '// Modifier backend/static/map-core.js puis relancer la commande.\n' +
  'export default String.raw`' + source + '`;\n';

fs.mkdirSync(path.join(root, 'src', 'map'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'map', 'mapCore.ts'), output);
console.log('src/map/mapCore.ts mis à jour');
