/**
 * Debug-only Supabase project.
 *
 * Leave both values empty to keep the dev build on the production project
 * (today's behaviour). Fill them with a **separate** Supabase project to give
 * the dev variant its own auth users, chats and storage, so a test account can
 * be auto-confirmed there without touching production settings.
 *
 * Only `__DEV__` builds ever read these values; the release bundle ships them
 * empty and always uses SUPABASE_PROD_*.
 */
export const DEV_SUPABASE: { url: string; anonKey: string } = {
  url: '',
  anonKey: '',
};

export const DEV_SUPABASE_ENABLED = false;
