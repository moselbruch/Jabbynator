// Erwarteter Wert eines Entwicklungs-Schalters im Repository: im Entwicklungsstand immer false; nach dem Produktiv-Release
// (release/active-profile.json vorhanden, geschrieben beim Aktivieren von AZM 2.0) der Wert aus dem aktiven Flag-Profil.
import { readFileSync, existsSync } from 'node:fs';

const ACTIVE = new URL('../../release/active-profile.json', import.meta.url);
/** @type {Record<string, Record<string, any>> | null} */
export const ACTIVE_PROFILE = existsSync(ACTIVE)
  ? JSON.parse(readFileSync(new URL(`../../${JSON.parse(readFileSync(ACTIVE, 'utf8')).profile}`, import.meta.url), 'utf8'))
  : null;
/** @param {string} file z. B. 'js/p7-dev-config.js' @param {string} key */
export const repoFlag = (file, key) => (ACTIVE_PROFILE && ACTIVE_PROFILE[file] && typeof ACTIVE_PROFILE[file][key] === 'boolean' ? ACTIVE_PROFILE[file][key] : false);
