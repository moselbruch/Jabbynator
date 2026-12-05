# Supabase einrichten

1. `setup.sql` im SQL Editor ausführen (Tabellen, Regeln, Einladungen).
2. Edge Function `analyze-food` anlegen (Dashboard → Edge Functions → Deploy a new function → Via Editor), Inhalt von `functions/analyze-food/index.ts` einfügen.
3. Secret `ANTHROPIC_API_KEY` setzen (Edge Functions → Secrets).
4. Edge Function `generate-plan` genauso anlegen, Inhalt von `functions/generate-plan/index.ts` einfügen (KI-Trainingsplan, nutzt denselben Schlüssel und dasselbe Tageslimit).
5. Buddys: `buddies.sql` im SQL Editor ausführen, dann Edge Function `push` anlegen (Inhalt von `functions/push/index.ts`). Die Push-Schlüssel erzeugt die Funktion selbst.
