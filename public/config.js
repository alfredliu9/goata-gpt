// Public Supabase settings (safe to ship: the publishable key only reaches the `api` function, and every table is locked).
export const SUPABASE_URL = 'https://kkjycxavwbwlqejrudzm.supabase.co';
export const API = `${SUPABASE_URL}/functions/v1/api`;
/** Ranked matchmaking. false = shown as coming soon (admins can still play it). Friend 1v1s always work. */
export const RANKED_OPEN = false;
