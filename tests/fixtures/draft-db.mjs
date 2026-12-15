// Testhilfe: derselbe Katalog wie js/exercise-db.js, aber ALLES im Status 'draft' (Zustand vor der fachlichen Freigabe
// durch den Auftraggeber am 15.12.2026). Hält die Negativpfade (nichts geprüft → keine Automatik) weiter unter Test.
import * as DB from '../../js/exercise-db.js';

/** @param {any} [db] */
export function draftDb(db = DB) {
  const recs = db.exercises().map((/** @type {any} */ ex) => {
    const c = structuredClone(ex);
    c.provenance.status = 'draft'; c.muscleMap.status = 'draft'; c.provenance.reviewerRole = null; c.provenance.reviewedAt = null;
    return Object.freeze(c);
  });
  const byId = new Map(recs.map((/** @type {any} */ r) => [r.exerciseId, r]));
  const edges = db.edges().map((/** @type {any} */ e) => ({ ...e, status: 'draft' }));
  return {
    ...db,
    exercises: () => recs,
    byId: (/** @type {string} */ id) => byId.get(id) || null,
    edges: () => edges,
    edgesFrom: (/** @type {string} */ id, /** @type {string} */ kind, /** @type {string} */ reason) => db.edgesFrom(id, kind, reason).map((/** @type {any} */ e) => ({ ...e, status: 'draft' })),
    recommendable: (/** @type {any} */ ex) => db.recommendable(ex),
  };
}
