# Supabase einrichten

1. `setup.sql` im SQL Editor ausführen (Tabellen, Regeln, Einladungen).
2. Edge Function `analyze-food` anlegen (Dashboard → Edge Functions → Deploy a new function → Via Editor), Inhalt von `functions/analyze-food/index.ts` einfügen.
3. Secret `ANTHROPIC_API_KEY` setzen (Edge Functions → Secrets).
4. Edge Function `generate-plan` genauso anlegen, Inhalt von `functions/generate-plan/index.ts` einfügen (KI-Trainingsplan, nutzt denselben Schlüssel und dasselbe Tageslimit).
5. Buddys: `buddies.sql` im SQL Editor ausführen, dann Edge Function `push` anlegen (Inhalt von `functions/push/index.ts`). Die Push-Schlüssel erzeugt die Funktion selbst.
6. Erinnerungen: Edge Function `reminders` anlegen (Inhalt von `functions/reminders/index.ts`), in ihren Einstellungen „Verify JWT“ ausschalten. Danach `reminders.sql` im SQL Editor ausführen (legt Zeitplan alle 15 Minuten an).
7. Sicherheit, KI-Übersicht, automatische Sicherung: `update-security-backup.sql` im SQL Editor ausführen.

## Hinweis ab App-Version 1.69 (KI-Trainingsplan und KI-Ernährungsplan, Phase 2.1 bis 3.2)

Die App schickt für den KI-Trainingsplan ein strukturiertes Profil mit Bestätigungen und verbindlichen Übungsausschlüssen, für den KI-Ernährungsplan die Angaben aus dem Bedarfsrechner (die Function rechnet die Ziele selbst nach, `js/nutrition-rules.js` = gleicher Code wie in `functions/generate-plan/index.ts`). Die neue Function lehnt Anfragen älterer App-Versionen ab und bittet darum, die App neu zu laden. Ab 1.69 (Phase 3.2) braucht der KI-Ernährungsplan außerdem die beantwortete Frage nach Lebensmittelallergien (`foodAllergy`); bei einer Allergie oder einem Allergie-Hinweis im Wunschtext gibt es vorerst keinen KI-Plan.

Ab 1.70 (Phase 4.1) prüft die Function jeden KI-Trainingsplan mit dem AZM-Trainingsvalidator (`js/training-validator.js` und AZM-Katalog = gleicher Code wie in `functions/generate-plan/index.ts`). Ist der Plan ungültig, versucht sie höchstens eine Korrektur (nur wenn Tageslimit und Zeitbudget reichen); bleibt er ungültig, antwortet sie mit `PLAN_INVALID` und es wird nichts gezählt. Die App prüft den Plan zusätzlich vor der Vorschau und direkt vor dem Übernehmen.

Reihenfolge beim Ausrollen: **zuerst** die Edge Function `generate-plan` mit dem neuen Inhalt von `functions/generate-plan/index.ts` aktualisieren, **direkt danach** die neue App-Version veröffentlichen (Merge). So wird nie eine Anfrage ohne die neuen Prüfungen an die KI geschickt; in der kurzen Zeit dazwischen bekommen Nutzer der alten App beim KI-Plan nur die Bitte, die App neu zu laden.

Lokale Tests (ohne Netz, ohne echte KI-Aufrufe, Node.js ab 22.18): im Hauptordner `npm test`. Fragebogen im Browser (Chromium + Playwright nötig): `npm run test:ui`.


## Migrationen (AZM 2.0, ENTWURF – nicht produktiv ausgeführt)

Reihenfolge, Wartungsfenster, Flags, Kontrollen und Rollback: `audit/AZM_N2_ROLLOUT_RUNBOOK.md`. Kurz: Altskripte oben (setup, buddies, photos, nutrition, reminders, update-security-backup), dann `migrations/` in Dateinamen-Reihenfolge, `catalog/azm-exercise-catalog.generated.sql` direkt nach `20261215_n1_server.sql`. Altskripte danach **nie** erneut einspielen (sonst alle Migrationen erneut). Selbstprüfung nach jedem Schritt: `select public.azm_rollout_check();` (ab `20261216_n2_privacy.sql`). Lokal geprüft mit `AZM_PG=<socket>:<port> npm run test:db`.
