/**
 * Supabase configuration for livOn.
 * Replace these with values from your Supabase project:
 * Project Settings > API > Project URL and anon public key
 */
import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEV_SUPABASE, DEV_SUPABASE_ENABLED } from './supabase.dev';

const PROD_SUPABASE_URL = 'https://kysruqhxuwybsunpxudr.supabase.co';
const PROD_SUPABASE_ANON_KEY = 'sb_publishable_jKYFxY69dqqc29QwbJiTtg_-6upG65c';

/**
 * Dev builds may point at their own project (src/supabase.dev.ts). The flag is
 * false by default, and `__DEV__` is false in release bundles, so production
 * always uses the production project.
 */
const useDevProject =
  __DEV__ && DEV_SUPABASE_ENABLED && !!DEV_SUPABASE.url && !!DEV_SUPABASE.anonKey;

export const SUPABASE_URL = useDevProject ? DEV_SUPABASE.url : PROD_SUPABASE_URL;
export const SUPABASE_ANON_KEY = useDevProject ? DEV_SUPABASE.anonKey : PROD_SUPABASE_ANON_KEY;

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
