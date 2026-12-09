import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  loadAuthConfig,
  resetAuthConfigToEnv,
  saveAuthConfig,
  subscribeAuthConfig,
  isSupabaseConfigured,
  extractUserProfile,
  type SupabaseAuthConfig,
  type UserProfileData,
} from '../services/supabaseClient';
import {
  clearGoogleTokens,
  hydrateGoogleWorkspaceConnection,
} from '../utils/googleOAuthManager';

export interface AuthContextType {
  user: User | null;
  profile: UserProfileData | null;
  session: Session | null;
  isLoading: boolean;
  isConfigured: boolean;
  config: SupabaseAuthConfig;
  authModalOpen: boolean;
  configModalOpen: boolean;
  authModalView: 'sign_in' | 'sign_up' | 'forgot_password';
  setAuthModalOpen: (open: boolean, view?: 'sign_in' | 'sign_up' | 'forgot_password') => void;
  setConfigModalOpen: (open: boolean) => void;
  updateConfig: (patch: Partial<SupabaseAuthConfig>) => void;
  resetConfigToEnv: () => void;
  signInWithEmail: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUpWithEmail: (
    email: string,
    password: string,
    displayName: string
  ) => Promise<{ error: Error | null; needsEmailConfirmation?: boolean }>;
  resetPasswordForEmail: (email: string) => Promise<{ error: Error | null }>;
  signInWithGoogle: () => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  authNotice: string | null;
  clearAuthNotice: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [config, setConfig] = useState<SupabaseAuthConfig>(() => loadAuthConfig());
  const [isConfigured, setIsConfigured] = useState<boolean>(() => isSupabaseConfigured());
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [authModalOpen, setAuthModalOpenState] = useState<boolean>(false);
  const [authModalView, setAuthModalView] = useState<'sign_in' | 'sign_up' | 'forgot_password'>('sign_in');
  const [configModalOpen, setConfigModalOpen] = useState<boolean>(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const profile = useMemo(() => extractUserProfile(user), [user]);

  const setAuthModalOpen = useCallback(
    (open: boolean, view: 'sign_in' | 'sign_up' | 'forgot_password' = 'sign_in') => {
      setAuthModalView(view);
      setAuthModalOpenState(open);
    },
    []
  );

  const clearAuthNotice = useCallback(() => setAuthNotice(null), []);

  const updateConfig = useCallback((patch: Partial<SupabaseAuthConfig>) => {
    const updated = saveAuthConfig(patch);
    setConfig(updated);
    setIsConfigured(isSupabaseConfigured(updated));
  }, []);

  const resetConfigToEnv = useCallback(() => {
    const reset = resetAuthConfigToEnv();
    setConfig(reset);
    setIsConfigured(isSupabaseConfigured(reset));
  }, []);

  // Listen to config changes
  useEffect(() => {
    const unsub = subscribeAuthConfig((next) => {
      setConfig(next);
      setIsConfigured(isSupabaseConfigured(next));
    });
    return unsub;
  }, []);

  // Subscribe to real Supabase auth state change
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) {
      setSession(null);
      setUser(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);

    // Initial session
    client.auth
      .getSession()
      .then(({ data: { session: initialSession }, error }) => {
        if (error) {
          console.error('Supabase getSession error:', error);
        }
        setSession(initialSession);
        setUser(initialSession?.user ?? null);
        if (initialSession?.user?.id && initialSession?.access_token) {
          void hydrateGoogleWorkspaceConnection(
            initialSession.user.id,
            initialSession.access_token
          );
        } else {
          clearGoogleTokens();
        }
      })
      .catch((err) => {
        console.error('Supabase session fetch error:', err);
      })
      .finally(() => {
        setIsLoading(false);
      });

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      setUser(newSession?.user ?? null);
      setIsLoading(false);

      if (newSession?.user?.id && newSession?.access_token) {
        void hydrateGoogleWorkspaceConnection(newSession.user.id, newSession.access_token);
      } else if (event === 'SIGNED_OUT' || !newSession) {
        clearGoogleTokens();
      }

      if (event === 'SIGNED_IN') {
        setAuthNotice('Welcome back to Soul Engine!');
      } else if (event === 'SIGNED_OUT') {
        setAuthNotice('Signed out successfully.');
      } else if (event === 'USER_UPDATED') {
        setAuthNotice('Account profile updated.');
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [config.supabaseUrl, config.supabaseAnonKey]);

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<{ error: Error | null }> => {
      const client = getSupabaseClient();
      if (!client) {
        return {
          error: new Error(
            'Supabase credentials are not configured. Please enter your Supabase URL & Anon Key in API Configuration.'
          ),
        };
      }

      try {
        const { error } = await client.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) return { error };
        setAuthModalOpenState(false);
        return { error: null };
      } catch (err) {
        return { error: err as Error };
      }
    },
    []
  );

  const signUpWithEmail = useCallback(
    async (
      email: string,
      password: string,
      displayName: string
    ): Promise<{ error: Error | null; needsEmailConfirmation?: boolean }> => {
      const client = getSupabaseClient();
      if (!client) {
        return {
          error: new Error(
            'Supabase credentials are not configured. Please enter your Supabase URL & Anon Key in API Configuration.'
          ),
        };
      }

      try {
        const { data, error } = await client.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              display_name: displayName.trim() || email.split('@')[0],
              full_name: displayName.trim() || email.split('@')[0],
            },
          },
        });
        if (error) return { error };

        // If user returned without session, confirmation email was sent
        const needsEmailConfirmation = !data.session;
        if (!needsEmailConfirmation) {
          setAuthModalOpenState(false);
        }
        return { error: null, needsEmailConfirmation };
      } catch (err) {
        return { error: err as Error };
      }
    },
    []
  );

  const resetPasswordForEmail = useCallback(
    async (email: string): Promise<{ error: Error | null }> => {
      const client = getSupabaseClient();
      if (!client) {
        return {
          error: new Error(
            'Supabase credentials are not configured. Please enter your Supabase URL & Anon Key in API Configuration.'
          ),
        };
      }

      try {
        const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/`,
        });
        return { error };
      } catch (err) {
        return { error: err as Error };
      }
    },
    []
  );

  const signInWithGoogle = useCallback(async (): Promise<{ error: Error | null }> => {
    const client = getSupabaseClient();
    if (!client) {
      return {
        error: new Error(
          'Supabase is not configured yet. Configure Supabase URL & Anon Key to initiate Google OAuth.'
        ),
      };
    }

    try {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      return { error };
    } catch (err) {
      return { error: err as Error };
    }
  }, []);

  const signOut = useCallback(async () => {
    const client = getSupabaseClient();
    try {
      if (client) {
        await client.auth.signOut();
      }
    } catch (e) {
      console.error('Supabase sign out error:', e);
    }
    // Also clear GIS Google OAuth tokens
    try {
      await clearGoogleTokens();
    } catch (e) {
      console.error('GIS token clear error:', e);
    }
    setSession(null);
    setUser(null);
  }, []);

  const value: AuthContextType = {
    user,
    profile,
    session,
    isLoading,
    isConfigured,
    config,
    authModalOpen,
    configModalOpen,
    authModalView,
    setAuthModalOpen,
    setConfigModalOpen,
    updateConfig,
    resetConfigToEnv,
    signInWithEmail,
    signUpWithEmail,
    resetPasswordForEmail,
    signInWithGoogle,
    signOut,
    authNotice,
    clearAuthNotice,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
