import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

export function getConfig() {
  return {
    port: Number(process.env.PORT || 4001),
    clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5174',
    warranzyApiUrl: process.env.WARRANZY_API_URL || 'http://localhost:4000',
    defaultMaxResults: Math.min(Math.max(Number(process.env.GMAIL_MAX_RESULTS || 20), 1), 50),
  };
}
