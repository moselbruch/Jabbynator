// AZM 2.0 Release – Kern der Edge Function delete-account (Art. 17 DSGVO, vollständige Kontolöschung). Rein: alle Zugriffe
// injiziert (Tests ohne Netz/Supabase). VORBEREITET, standardmäßig AUS (AZM_ACCOUNT_DELETE_ENABLED !== "true" → 503).
//
// Ablauf (nur das EIGENE Konto, Identität ausschließlich aus dem geprüften JWT, nie aus dem Body):
//   0. Schalter, Methode, ausdrückliche Bestätigung {confirm:"DELETE_ACCOUNT"}
//   1. Anmeldung prüfen (auch gesperrte Konten dürfen ihr Konto löschen – Betroffenenrecht)
//   2. Vorprüfung „letzter Admin“ (sonst würde die nächste Registrierung ohne Einladung Admin) → 409 LAST_ADMIN
//   3. Fortschrittsfotos über die Storage-API entfernen (seitenweise). Teilfehler → 502 PHOTOS_FAILED, NICHTS weiter gelöscht
//   4. azm_account_delete_prepare(uid) (service_role): löscht alle Daten wie delete_my_data('all'), prüft LAST_ADMIN verbindlich
//   5. auth.admin.deleteUser(uid): entfernt Konto, Sitzungen und (per ON DELETE CASCADE/SET NULL) alle Restzeilen
// Wiederholbar: bricht ein Schritt ab, kann der Nutzer erneut auslösen (jeder Schritt ist idempotent).
// Protokoll nur Codes (keine Nutzer-ID, keine Pfade).

export const DELETE_CONFIRM = "DELETE_ACCOUNT";
export const PHOTO_BUCKET = "progress-photos";
export type EnvLike = { get(key: string): string | undefined };
// deno-lint-ignore no-explicit-any
type Any = any;
export type DeleteDeps = {
  env: EnvLike;
  getUserId: (token: string) => Promise<string | null>;
  isLastAdmin: (userId: string) => Promise<boolean>;
  storage: { list: (prefix: string, o: { limit: number; offset: number }) => PromiseLike<{ data: Any; error: Any }>; remove: (paths: string[]) => PromiseLike<{ data: Any; error: Any }> };
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: Any; error: Any }>;
  deleteUser: (userId: string) => PromiseLike<{ error: Any }>;
  log?: (entry: unknown) => void;
};
export type DeleteResult = { status: number; body: { ok: boolean; code: string; failedPhotos?: number } };

/** Alle Fotos im Ordner <uid>/ entfernen. Nicht entfernte Pfade (und Unterordner) werden gezählt, nie verschwiegen. */
export async function removeAllPhotos(st: DeleteDeps["storage"], uid: string, pageSize = 100, maxPages = 200): Promise<{ ok: boolean; removed: number; failed: number }> {
  let removed = 0, failed = 0, offset = 0;
  for (let page = 0; page < maxPages; page++) {
    let res: Any;
    try { res = await st.list(uid, { limit: pageSize, offset }); } catch (e) { res = { error: e }; }
    if (res.error) {
      if (page === 0 && /bucket not found|not found/i.test(String(res.error?.message ?? ""))) return { ok: true, removed: 0, failed: 0 };
      return { ok: false, removed, failed: failed + 1 };
    }
    const entries: Any[] = Array.isArray(res.data) ? res.data : [];
    if (!entries.length) return { ok: failed === 0, removed, failed };
    const files = entries.filter((f) => f && f.id !== null && typeof f.name === "string");
    failed += entries.length - files.length;
    const paths = files.map((f) => `${uid}/${f.name}`);
    let gone = 0;
    if (paths.length) {
      let del: Any;
      try { del = await st.remove(paths); } catch (e) { del = { error: e }; }
      if (del.error) failed += paths.length;
      else {
        const ok = new Set((Array.isArray(del.data) ? del.data : []).map((o: Any) => o && o.name));
        for (const p of paths) { if (ok.has(p)) gone++; else failed++; }
      }
    }
    removed += gone;
    offset += entries.length - gone;
  }
  return { ok: false, removed, failed: failed + 1 };
}

export async function handleDeleteAccount(req: { method: string; token: string; body: unknown }, deps: DeleteDeps): Promise<DeleteResult> {
  const out = (status: number, code: string, extra: Record<string, unknown> = {}): DeleteResult => {
    try { deps.log?.({ fn: "delete-account", code }); } catch { /* Protokoll darf nie stören */ }
    return { status, body: { ok: code === "OK", code, ...extra } };
  };
  // Schalter zuerst: ohne Freigabe weder Anmeldung noch Datenbankzugriff.
  if (deps.env.get("AZM_ACCOUNT_DELETE_ENABLED") !== "true") return out(503, "FEATURE_NOT_RELEASED");
  if (req.method !== "POST") return out(405, "METHOD_NOT_ALLOWED");
  const b = req.body as Any;
  if (!b || typeof b !== "object" || b.confirm !== DELETE_CONFIRM) return out(400, "CONFIRMATION_REQUIRED");
  let uid: string | null = null;
  try { uid = await deps.getUserId(req.token); } catch { uid = null; }
  if (!uid) return out(401, "AUTH_REQUIRED");
  try { if (await deps.isLastAdmin(uid)) return out(409, "LAST_ADMIN"); } catch { return out(503, "PRECHECK_FAILED"); }
  const ph = await removeAllPhotos(deps.storage, uid);
  if (!ph.ok) return out(502, "PHOTOS_FAILED", { failedPhotos: ph.failed });
  let prep: Any;
  try { prep = await deps.rpc("azm_account_delete_prepare", { p_user: uid }); } catch (e) { prep = { error: e }; }
  if (prep.error || !prep.data) return out(503, "DATA_DELETE_FAILED");
  if (prep.data.ok !== true) return out(prep.data.code === "LAST_ADMIN" ? 409 : 404, String(prep.data.code || "DATA_DELETE_FAILED"));
  let du: Any;
  try { du = await deps.deleteUser(uid); } catch (e) { du = { error: e }; }
  if (du.error) return out(502, "AUTH_DELETE_FAILED"); // Daten sind gelöscht; erneuter Aufruf löscht das Konto
  return out(200, "OK");
}
