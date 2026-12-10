// Leitet die npm:-Importe der Edge Function in den Tests auf Attrappen um.
// So laufen die Tests ohne Netz, ohne Supabase und ohne echte (kostenpflichtige) KI-Aufrufe.
import { register } from 'node:module';
register('./npm-stubs.mjs', import.meta.url);
