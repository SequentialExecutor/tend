import { Firestore } from '@google-cloud/firestore';
import { createApp } from './app.js';

for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY', 'PUBLIC_URL', 'APP_ORIGIN']) {
  if (!process.env[name]) throw new Error('Missing configuration: ' + name);
}
const app = createApp({
  db: new Firestore(),
  clientId: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  encryptionKey: process.env.TOKEN_ENCRYPTION_KEY,
  publicUrl: process.env.PUBLIC_URL,
  origin: process.env.APP_ORIGIN
});
app.listen(Number(process.env.PORT || 8080), '0.0.0.0');
