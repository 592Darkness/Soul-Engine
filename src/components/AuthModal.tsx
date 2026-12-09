import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Check, Key, Lock, Mail, Sparkles, User, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const AuthModal: React.FC = () => {
  const {
    authModalOpen,
    authModalView,
    setAuthModalOpen,
    setConfigModalOpen,
    isConfigured,
    signInWithEmail,
    signUpWithEmail,
    resetPasswordForEmail,
    signInWithGoogle,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [emailSentNotice, setEmailSentNotice] = useState<string | null>(null);

  useEffect(() => {
    if (authModalOpen) {
      setInlineError(null);
      setEmailSentNotice(null);
    }
  }, [authModalOpen, authModalView]);

  if (!authModalOpen) return null;

  const validateEmail = (val: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim());

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setInlineError(null);
    setEmailSentNotice(null);

    if (!email.trim()) {
      setInlineError('Email address is required.');
      return;
    }
    if (!validateEmail(email)) {
      setInlineError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setInlineError('Password is required.');
      return;
    }

    setBusy(true);
    try {
      const { error } = await signInWithEmail(email, password);
      if (error) {
        setInlineError(error.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setInlineError(null);
    setEmailSentNotice(null);

    if (!email.trim()) {
      setInlineError('Email address is required.');
      return;
    }
    if (!validateEmail(email)) {
      setInlineError('Please enter a valid email address.');
      return;
    }
    if (!password || password.length < 6) {
      setInlineError('Password must be at least 6 characters.');
      return;
    }

    setBusy(true);
    try {
      const { error, needsEmailConfirmation } = await signUpWithEmail(
        email,
        password,
        displayName.trim()
      );
      if (error) {
        setInlineError(error.message);
      } else if (needsEmailConfirmation) {
        setEmailSentNotice(
          `Confirmation link sent to ${email}. Check your inbox to verify your account and activate your Souls!`
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setInlineError(null);
    setEmailSentNotice(null);

    if (!email.trim() || !validateEmail(email)) {
      setInlineError('Please enter a valid email address to receive password reset instructions.');
      return;
    }

    setBusy(true);
    try {
      const { error } = await resetPasswordForEmail(email);
      if (error) {
        setInlineError(error.message);
      } else {
        setEmailSentNotice(`Password reset instructions sent to ${email}. Check your inbox.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleAuth = async () => {
    setInlineError(null);
    setBusy(true);
    try {
      const { error } = await signInWithGoogle();
      if (error) {
        setInlineError(error.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="User Authentication"
      className="fixed inset-0 z-50 pt-safe pb-safe bg-slate-900/45 dark:bg-black/80 flex items-center justify-center p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md max-h-full rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] dark:text-[#F2F2F5] shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] flex items-center justify-between dark:bg-[#121217]">
          <div className="flex items-center gap-2">
            {authModalView !== 'sign_in' && (
              <button
                type="button"
                onClick={() => {
                  setInlineError(null);
                  setEmailSentNotice(null);
                  setAuthModalOpen(true, 'sign_in');
                }}
                className="p-1 rounded-lg text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
                aria-label="Back to sign in"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="h-8 w-8 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm font-semibold tracking-tight text-[#111318] dark:text-[#F2F2F5]">
                {authModalView === 'sign_in' && 'Sign in to Soul Engine'}
                {authModalView === 'sign_up' && 'Create your Voyager Account'}
                {authModalView === 'forgot_password' && 'Reset your Password'}
              </h2>
              <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                Sync Souls, Mind Maps, and Google Workspace across devices
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(false)}
            aria-label="Close authentication modal"
            className="p-1.5 rounded-lg text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-4">
          {!isConfigured && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/25 p-3 space-y-2 text-xs">
              <div className="flex items-center gap-1.5 text-amber-900 dark:text-amber-200 font-semibold">
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>Supabase Credentials Required</span>
              </div>
              <p className="text-[11px] text-amber-800 dark:text-amber-300/80 leading-relaxed">
                Supabase URL &amp; Public Anon Key have not been detected in environment variables.
                Please configure them to activate live authentication.
              </p>
              <button
                type="button"
                onClick={() => {
                  setAuthModalOpen(false);
                  setConfigModalOpen(true);
                }}
                className="w-full py-2 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 dark:text-amber-200 text-xs font-semibold flex items-center justify-center gap-1.5 dark:border-amber-500/30"
              >
                <Key className="w-3.5 h-3.5" />
                Open API &amp; OAuth Configuration
              </button>
            </div>
          )}

          {/* Social Google Login Button */}
          {authModalView !== 'forgot_password' && (
            <>
              <button
                type="button"
                onClick={handleGoogleAuth}
                disabled={busy}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-[#E1E6F0] bg-white hover:bg-[#F4F6FB] hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:hover:bg-[#202026] dark:hover:border-[#D94A56] dark:text-[#F2F2F5] text-xs font-semibold flex items-center justify-center gap-2.5 transition-all shadow-sm disabled:opacity-50"
              >
                <svg viewBox="0 0 48 48" className="w-4 h-4 shrink-0" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
                <span>Continue with Google</span>
              </button>

              <div className="flex items-center gap-2">
                <div className="flex-1 h-px bg-[#E1E6F0] dark:bg-[#272730]" />
                <span className="text-[10px] uppercase tracking-wider text-[#5F677A] dark:text-[#71717A] font-semibold">
                  or email
                </span>
                <div className="flex-1 h-px bg-[#E1E6F0] dark:bg-[#272730]" />
              </div>
            </>
          )}

          {/* Form */}
          <form
            noValidate
            onSubmit={
              authModalView === 'sign_in'
                ? handleSignIn
                : authModalView === 'sign_up'
                  ? handleSignUp
                  : handleResetPassword
            }
            className="space-y-3 text-xs"
          >
            {authModalView === 'sign_up' && (
              <div className="space-y-1">
                <label htmlFor="auth-name" className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
                  Display Name
                </label>
                <div className="relative">
                  <User className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#71717A] absolute left-3 top-3 pointer-events-none" />
                  <input
                    id="auth-name"
                    type="text"
                    placeholder="e.g. Maya Lin"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] pl-9 pr-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label htmlFor="auth-email" className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#71717A] absolute left-3 top-3 pointer-events-none" />
                <input
                  id="auth-email"
                  type="email"
                  placeholder="you@domain.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] pl-9 pr-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
                />
              </div>
            </div>

            {authModalView !== 'forgot_password' && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-pass" className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
                    Password
                  </label>
                  {authModalView === 'sign_in' && (
                    <button
                      type="button"
                      onClick={() => {
                        setInlineError(null);
                        setEmailSentNotice(null);
                        setAuthModalOpen(true, 'forgot_password');
                      }}
                      className="text-[11px] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#71717A] absolute left-3 top-3 pointer-events-none" />
                  <input
                    id="auth-pass"
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] pl-9 pr-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
                  />
                </div>
              </div>
            )}

            {/* Error Message */}
            {inlineError && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-900/60 p-2.5 text-xs dark:text-rose-300 flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                <span className="leading-tight">{inlineError}</span>
              </div>
            )}

            {/* Confirmation Notice */}
            {emailSentNotice && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-900/60 p-3 text-xs dark:text-emerald-300 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-emerald-900 dark:text-emerald-200">
                  <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Check your email</span>
                </div>
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300/80 leading-relaxed">{emailSentNotice}</p>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] px-4 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold shadow-lg shadow-[#D94A56]/20 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {busy ? (
                <span>Processing...</span>
              ) : authModalView === 'sign_in' ? (
                <span>Sign In</span>
              ) : authModalView === 'sign_up' ? (
                <span>Create Account</span>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>
          </form>

          {/* Toggle between views */}
          <div className="pt-2 text-center text-xs text-[#5F677A] dark:text-[#71717A] space-y-2">
            {authModalView === 'sign_in' ? (
              <div>
                Don't have an account yet?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setInlineError(null);
                    setEmailSentNotice(null);
                    setAuthModalOpen(true, 'sign_up');
                  }}
                  className="text-[#D94A56] font-semibold hover:underline"
                >
                  Sign Up
                </button>
              </div>
            ) : authModalView === 'sign_up' ? (
              <div>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setInlineError(null);
                    setEmailSentNotice(null);
                    setAuthModalOpen(true, 'sign_in');
                  }}
                  className="text-[#D94A56] font-semibold hover:underline"
                >
                  Sign In
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setInlineError(null);
                  setEmailSentNotice(null);
                  setAuthModalOpen(true, 'sign_in');
                }}
                className="text-[#D94A56] font-semibold hover:underline"
              >
                Return to Sign In
              </button>
            )}

            <div className="pt-2 border-t border-[#E1E6F0] dark:border-[#272730]">
              <button
                type="button"
                onClick={() => {
                  setAuthModalOpen(false);
                  setConfigModalOpen(true);
                }}
                className="text-[11px] text-[#5F677A] hover:text-[#111318] dark:text-[#71717A] dark:hover:text-[#D4D4D8] inline-flex items-center gap-1.5"
              >
                <Key className="w-3 h-3" />
                <span>API &amp; OAuth Configuration</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
