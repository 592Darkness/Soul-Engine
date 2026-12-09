import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  createSafeSupabaseStorage,
  getSafeLocalStorage,
  readSafeStorageItem,
  removeSafeStorageItem,
  writeSafeStorageItem,
} from '../utils/safeStorage';

export interface SupabaseAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  googleClientId: string;
  geminiApiKey?: string;
}

const CONFIG_STORAGE_KEY = 'soul_engine_supabase_auth_config';

export const DEFAULT_GOOGLE_CLIENT_ID =
  '293904017249-7bh2ivufv88gb5lcu3f34bt0tmm6re3e.apps.googleusercontent.com';

function sanitizeGoogleClientId(raw: string | undefined | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.startsWith('GOCSPX-')) {
    return '';
  }
  return trimmed;
}

function readBuildEnv(): {
  supabaseUrl: string;
  supabaseAnonKey: string;
  googleClientId: string;
  geminiApiKey: string;
} {
  const procEnv = typeof process !== 'undefined' && process.env ? process.env : undefined;

  let viteSupabaseUrl = '';
  let viteSupabaseAnonKey = '';
  let viteGoogleClientId = '';
  let viteGeminiApiKey = '';
  try {
    viteSupabaseUrl =
      import.meta.env?.NEXT_PUBLIC_SUPABASE_URL ||
      import.meta.env?.VITE_SUPABASE_URL ||
      '';
    viteSupabaseAnonKey =
      import.meta.env?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      import.meta.env?.VITE_SUPABASE_ANON_KEY ||
      '';
    viteGoogleClientId =
      import.meta.env?.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
      import.meta.env?.VITE_GOOGLE_CLIENT_ID ||
      '';
    viteGeminiApiKey =
      import.meta.env?.VITE_GEMINI_API_KEY ||
      import.meta.env?.NEXT_PUBLIC_GEMINI_API_KEY ||
      '';
  } catch {
    // ignore in non-Vite runtimes (e.g. tsx unit tests)
  }

  const supabaseUrl =
    viteSupabaseUrl ||
    procEnv?.NEXT_PUBLIC_SUPABASE_URL ||
    procEnv?.VITE_SUPABASE_URL ||
    '';

  const supabaseAnonKey =
    viteSupabaseAnonKey ||
    procEnv?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    procEnv?.VITE_SUPABASE_ANON_KEY ||
    '';

  const envGoogleClientId = sanitizeGoogleClientId(
    viteGoogleClientId ||
      procEnv?.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
      procEnv?.VITE_GOOGLE_CLIENT_ID ||
      ''
  );

  const geminiApiKey =
    viteGeminiApiKey ||
    procEnv?.VITE_GEMINI_API_KEY ||
    procEnv?.NEXT_PUBLIC_GEMINI_API_KEY ||
    procEnv?.GEMINI_API_KEY ||
    '';

  return {
    supabaseUrl: String(supabaseUrl).trim(),
    supabaseAnonKey: String(supabaseAnonKey).trim(),
    googleClientId: envGoogleClientId || DEFAULT_GOOGLE_CLIENT_ID,
    geminiApiKey: String(geminiApiKey).trim(),
  };
}

export function getEnvAuthConfig(): SupabaseAuthConfig {
  return readBuildEnv();
}

export function loadAuthConfig(): SupabaseAuthConfig {
  const envCfg = readBuildEnv();

  let localConfig: Partial<SupabaseAuthConfig> = {};
  const storage = getSafeLocalStorage();
  const stored = readSafeStorageItem(storage, CONFIG_STORAGE_KEY);
  if (stored) {
    try {
      localConfig = JSON.parse(stored) as Partial<SupabaseAuthConfig>;
    } catch {
      // ignore malformed JSON
    }
  }

  const localGoogleClientId = sanitizeGoogleClientId(localConfig.googleClientId);
  const localGeminiApiKey = String(localConfig.geminiApiKey || '').trim();

  return {
    supabaseUrl: localConfig.supabaseUrl?.trim() || envCfg.supabaseUrl,
    supabaseAnonKey: localConfig.supabaseAnonKey?.trim() || envCfg.supabaseAnonKey,
    googleClientId: localGoogleClientId || envCfg.googleClientId,
    geminiApiKey: localGeminiApiKey || envCfg.geminiApiKey,
  };
}

export function saveAuthConfig(config: Partial<SupabaseAuthConfig>): SupabaseAuthConfig {
  const current = loadAuthConfig();
  const next: SupabaseAuthConfig = {
    supabaseUrl: config.supabaseUrl !== undefined ? config.supabaseUrl.trim() : current.supabaseUrl,
    supabaseAnonKey:
      config.supabaseAnonKey !== undefined ? config.supabaseAnonKey.trim() : current.supabaseAnonKey,
    googleClientId:
      config.googleClientId !== undefined ? config.googleClientId.trim() : current.googleClientId,
    geminiApiKey:
      config.geminiApiKey !== undefined ? config.geminiApiKey.trim() : current.geminiApiKey,
  };

  writeSafeStorageItem(getSafeLocalStorage(), CONFIG_STORAGE_KEY, JSON.stringify(next));

  cachedClient = null;
  notifyConfigSubscribers(next);
  return next;
}

export function resetAuthConfigToEnv(): SupabaseAuthConfig {
  removeSafeStorageItem(getSafeLocalStorage(), CONFIG_STORAGE_KEY);
  cachedClient = null;
  const envCfg = readBuildEnv();
  notifyConfigSubscribers(envCfg);
  return envCfg;
}

export function isSupabaseConfigured(cfg?: SupabaseAuthConfig): boolean {
  const config = cfg || loadAuthConfig();
  return Boolean(config.supabaseUrl && config.supabaseAnonKey && isValidUrl(config.supabaseUrl));
}

function isValidUrl(url: string): boolean {
  if (!url || /\s/.test(url)) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function getAuthConfigWarnings(cfg?: SupabaseAuthConfig): string[] {
  const config = cfg || loadAuthConfig();
  const warnings: string[] = [];
  if (config.supabaseUrl && /\s/.test(config.supabaseUrl)) {
    warnings.push(
      'Supabase Project URL contains whitespace or concatenated text. Keep only the https://<project-ref>.supabase.co origin.'
    );
  } else if (config.supabaseUrl && !isValidUrl(config.supabaseUrl)) {
    warnings.push('Supabase Project URL is not a valid http(s) origin.');
  }
  if (config.googleClientId) {
    if (config.googleClientId.startsWith('GOCSPX-')) {
      warnings.push(
        'Google Client ID currently contains an OAuth Client Secret (GOCSPX-...). Replace it with your public Web Client ID ending in .apps.googleusercontent.com.'
      );
    } else if (!config.googleClientId.endsWith('.apps.googleusercontent.com')) {
      warnings.push(
        'Google Client ID usually ends with .apps.googleusercontent.com. Verify your Google Cloud OAuth 2.0 Web Client ID.'
      );
    }
  }
  return warnings;
}

let cachedClient: SupabaseClient | null = null;
const configSubscribers = new Set<(cfg: SupabaseAuthConfig) => void>();

function notifyConfigSubscribers(cfg: SupabaseAuthConfig) {
  configSubscribers.forEach((cb) => {
    try {
      cb(cfg);
    } catch (e) {
      console.error('Config subscriber error:', e);
    }
  });
}

export function subscribeAuthConfig(cb: (cfg: SupabaseAuthConfig) => void): () => void {
  configSubscribers.add(cb);
  return () => {
    configSubscribers.delete(cb);
  };
}

export function getSupabaseClient(): SupabaseClient | null {
  const config = loadAuthConfig();
  if (!isSupabaseConfigured(config)) {
    return null;
  }

  if (cachedClient) {
    return cachedClient;
  }

  try {
    cachedClient = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'soul_engine_supabase_auth_token',
        storage: createSafeSupabaseStorage(),
      },
    });
    return cachedClient;
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
    return null;
  }
}

export interface UserProfileData {
  id: string;
  email: string;
  fullName: string;
  avatarUrl: string;
  provider?: string;
  confirmedAt?: string;
}

export function extractUserProfile(user: User | null): UserProfileData | null {
  if (!user) return null;

  const metadata = user.user_metadata || {};
  const email = user.email || '';
  const fullName =
    metadata.full_name ||
    metadata.name ||
    metadata.display_name ||
    email.split('@')[0] ||
    'Soul Voyager';

  const avatarUrl =
    (typeof metadata.avatar_url === 'string' && metadata.avatar_url) ||
    (typeof metadata.picture === 'string' && metadata.picture) ||
    '';

  return {
    id: user.id,
    email,
    fullName,
    avatarUrl,
    provider: user.app_metadata?.provider || 'email',
    confirmedAt: user.email_confirmed_at,
  };
}
