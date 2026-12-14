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

## Release AZM 2.0 (Entwurf, nicht ausgerollt)

- **Migration** `migrations/20261217_release.sql` nach `20261216_n2_privacy.sql`: Export/Löschung auch für gesperrte Konten (C-192), Kontolöschung vorbereitet (`azm_account_delete_prepare`, nur service_role, letzter Admin geschützt), Bereinigung schließt hängengebliebene `sent`-Zeilen ab (C-162). Selbstprüfung danach wie oben.
- **Rollback**: je Migration seit P0.2 ein Skript in `rollback/` (`<migration>.down.sql`), streng in umgekehrter Reihenfolge (die Skripte brechen sonst mit `ROLLBACK_ORDER` ab). Datenverlust steht jeweils im Kopf (neue Tabellen); die Tabellenrechte-Härtung aus `20261216` bleibt bewusst bestehen. Lokal geprüft mit `tests/db/release-rollback.test.mjs`.
- **KI-Konfiguration** zentral in `functions/_shared/ai-config.ts`: Modell **nur** aus der Variable `AZM_AI_MODEL` (Allowlist: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`). Ohne sie antworten `analyze-food` und `generate-plan` mit 503 `AI_MODEL_NOT_CONFIGURED` (kein KI-Aufruf, kein Kontingent). Optional `AZM_AI_PRICE_INPUT_USD_PER_MTOK` / `AZM_AI_PRICE_OUTPUT_USD_PER_MTOK` (Kostenschätzung im Function-Log).
- **Deployment nur noch per Supabase CLI** (`supabase functions deploy <name>`): die Functions importieren `../_shared/ai-config.ts` bzw. mehrere Dateien; das Einfügen einer einzelnen `index.ts` im Dashboard-Editor reicht nicht mehr.
- **Edge Function `delete-account`** (Art. 17): vorbereitet, standardmäßig aus (`AZM_ACCOUNT_DELETE_ENABLED` muss `"true"` sein). Nicht deployen, solange die Freigabe fehlt.
