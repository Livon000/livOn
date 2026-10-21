/**
 * Supabase configuration for livOn.
 * Replace these with values from your Supabase project:
 * Project Settings > API > Project URL and anon public key
 */
import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const SUPABASE_URL = 'https://kysruqhxuwybsunpxudr.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_jKYFxY69dqqc29QwbJiTtg_-6upG65c';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
