// Conexión con Supabase, compartida por toda la app.
import { createClient } from './vendor/supabase.js'; // supabase-js 2.120.1, empaquetada dentro de la app

export const SUPABASE_URL = 'https://rfwlzcxdzvhwhfygaakr.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_9asAn6qUKxJg0JiHrt9H-Q_WZJN2Cjz'; // clave pública

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});
