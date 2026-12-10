// Attrappe für @anthropic-ai/sdk: zählt Aufrufe, schickt nichts ins Netz.
const box = (globalThis.__anthropic ??= { calls: [], next: null });
class APIError extends Error { constructor(status, message) { super(message); this.status = status; } }
class RateLimitError extends APIError {}
class AuthenticationError extends APIError {}
export const DEFAULT_PLAN = {
  name: 'Testplan', summary: 'Test', tips: 'Test',
  days: ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'].map((weekday) => ({ weekday, rest: weekday !== 'Montag', name: weekday === 'Montag' ? 'Ganzkörper' : 'Ruhetag', exercises: weekday === 'Montag' ? [{ name: 'Liegestütze', type: 'reps', targets: ['12', '12', '12'], rest_seconds: 90, note: '' }] : [] })),
};
export default class Anthropic {
  static APIError = APIError;
  static RateLimitError = RateLimitError;
  static AuthenticationError = AuthenticationError;
  constructor(opts) {
    this.opts = opts;
    this.beta = { messages: { create: async (params) => {
      box.calls.push(params);
      if (box.next instanceof Error) throw box.next;
      return box.next || { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(DEFAULT_PLAN) }] };
    } } };
  }
}
