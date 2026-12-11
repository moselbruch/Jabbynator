const MAP = {
  'npm:@anthropic-ai/sdk': './fakes/anthropic.mjs',
  'npm:@supabase/supabase-js@2': './fakes/supabase.mjs',
};
export async function resolve(specifier, context, next) {
  const target = MAP[specifier];
  if (target) return { url: new URL(target, import.meta.url).href, shortCircuit: true };
  if (specifier.startsWith('npm:')) throw new Error(`Kein Test-Ersatz für ${specifier}`);
  return next(specifier, context);
}
