// Attrappe für @anthropic-ai/sdk: zählt Aufrufe, schickt nichts ins Netz.
// box.next: eine feste Antwort (oder ein Fehler) für jeden Aufruf.
// box.queue: Antworten der Reihe nach (für Repair-Tests); hat Vorrang vor box.next.
const box = (globalThis.__anthropic ??= { calls: [], next: null, queue: [] });
box.queue ??= [];
class APIError extends Error { constructor(status, message) { super(message); this.status = status; } }
class RateLimitError extends APIError {}
class AuthenticationError extends APIError {}
const WEEK = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export function planFor(trainingDays) {
  return {
    name: 'Testplan', summary: 'Test', tips: 'Test',
    days: WEEK.map((weekday) => {
      const on = trainingDays.includes(weekday);
      return { weekday, rest: !on, name: on ? 'Ganzkörper' : 'Ruhetag', exercises: on ? [{ name: 'Liegestütze', type: 'reps', targets: ['12', '12', '12'], rest_seconds: 90, note: '' }] : [] };
    }),
  };
}
export const DEFAULT_PLAN = planFor(['Montag']);
// Standardplan: passt zu den Trainingstagen, die im Prompt stehen (Liegestütze: Katalogübung ohne Geräte).
function defaultFor(params) {
  const text = JSON.stringify(params.messages ?? '');
  const m = text.match(/Trainingstage: ([^(\\]+) \(/);
  const days = m ? m[1].split(',').map((s) => s.trim()).filter((d) => WEEK.includes(d)) : ['Montag'];
  return planFor(days.length ? days : ['Montag']);
}
export default class Anthropic {
  static APIError = APIError;
  static RateLimitError = RateLimitError;
  static AuthenticationError = AuthenticationError;
  constructor(opts) {
    this.opts = opts;
    this.beta = { messages: { create: async (params) => {
      box.calls.push(params);
      const r = box.queue.length ? box.queue.shift() : box.next;
      if (r instanceof Error) throw r;
      return r || { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(defaultFor(params)) }] };
    } } };
  }
}
