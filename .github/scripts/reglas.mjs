// Publica firestore.rules con la API de Reglas de Firebase usando la cuenta de servicio.
import { readFileSync } from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
const P = 'inventario-ganancias', API = 'https://firebaserules.googleapis.com/v1/projects/' + P;
const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
const rs = await client.request({ url: API + '/rulesets', method: 'POST',
  data: { source: { files: [{ name: 'firestore.rules', content: readFileSync('firestore.rules', 'utf8') }] } } });
console.log('Reglas revisadas y guardadas:', rs.data.name);
const name = 'projects/' + P + '/releases/cloud.firestore';
await client.request({ url: 'https://firebaserules.googleapis.com/v1/' + name, method: 'PATCH',
  data: { release: { name, rulesetName: rs.data.name } } });
console.log('Reglas activas en Firestore');
