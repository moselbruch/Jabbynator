// Ersatz je Paketname (Version egal: Edge Functions pinnen konkrete Versionen, Tests importieren teils ohne Version).
const MAP = {
  '@anthropic-ai/sdk': './fakes/anthropic.mjs',
  '@supabase/supabase-js': './fakes/supabase.mjs',
};
export async function resolve(specifier, context, next) {
  const m = /^npm:(@?[^@]+)(?:@[^/]+)?$/.exec(specifier);
  const target = m ? MAP[m[1]] : undefined;
  if (target) return { url: new URL(target, import.meta.url).href, shortCircuit: true };
  if (specifier.startsWith('npm:')) throw new Error(`Kein Test-Ersatz für ${specifier}`);
  return next(specifier, context);
}
