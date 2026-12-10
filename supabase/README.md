# Supabase einrichten

1. `setup.sql` im SQL Editor ausführen (Tabellen, Regeln, Einladungen).
2. Edge Function `analyze-food` anlegen (Dashboard → Edge Functions → Deploy a new function → Via Editor), Inhalt von `functions/analyze-food/index.ts` einfügen.
3. Secret `ANTHROPIC_API_KEY` setzen (Edge Functions → Secrets).
4. Edge Function `generate-plan` genauso anlegen, Inhalt von `functions/generate-plan/index.ts` einfügen (KI-Trainingsplan, nutzt denselben Schlüssel und dasselbe Tageslimit).
5. Buddys: `buddies.sql` im SQL Editor ausführen, dann Edge Function `push` anlegen (Inhalt von `functions/push/index.ts`). Die Push-Schlüssel erzeugt die Funktion selbst.
6. Erinnerungen: Edge Function `reminders` anlegen (Inhalt von `functions/reminders/index.ts`), in ihren Einstellungen „Verify JWT“ ausschalten. Danach `reminders.sql` im SQL Editor ausführen (legt Zeitplan alle 15 Minuten an).
7. Sicherheit, KI-Übersicht, automatische Sicherung: `update-security-backup.sql` im SQL Editor ausführen.

## Hinweis ab App-Version 1.66 (KI-Trainingsplan, Phase 2.1)

Die App schickt das Profil für den KI-Trainingsplan jetzt strukturiert. Deshalb **zuerst** die Edge Function `generate-plan` mit dem neuen Inhalt von `functions/generate-plan/index.ts` aktualisieren, **danach** die neue App-Version veröffentlichen. Die neue Funktion versteht auch noch Anfragen älterer App-Versionen (bis 1.65); fehlen dort Sicherheitsangaben, lehnt sie ab und bittet ums Neuladen der App.

Lokale Tests (ohne Netz, ohne echte KI-Aufrufe, Node.js ab 22.18): im Hauptordner `npm test`.

