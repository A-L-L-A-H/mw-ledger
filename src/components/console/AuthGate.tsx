import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, KeyRound, ShieldCheck } from 'lucide-react';
import type { PublicUser } from '../../../packages/contracts';
import { ApiClientError, apiRequest, setAuthToken } from '../../lib/api';

interface AuthGateProps {
  onAuthenticated: (user: PublicUser, token: string) => void;
  onBackToSite: () => void;
}

export function AuthGate({ onAuthenticated, onBackToSite }: AuthGateProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [mode, setMode] = useState<'bootstrap' | 'login' | 'register'>('login');

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{ needs_bootstrap: boolean; has_env_admin_passcode: boolean; user_count: number }>(
      'GET',
      '/v1/auth/status'
    )
      .then((res) => {
        if (!active) return;
        setNeedsBootstrap(res.needs_bootstrap);
        setMode(res.needs_bootstrap ? 'bootstrap' : 'login');
      })
      .catch(() => {
        if (active) setError('Unable to reach platform authentication service.');
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const endpoint =
        mode === 'bootstrap'
          ? '/v1/auth/bootstrap'
          : mode === 'register'
            ? '/v1/auth/register'
            : '/v1/auth/login';
      const payload =
        mode === 'login'
          ? { email, password }
          : { email, display_name: displayName, password };
      const res = await apiRequest<{ user: PublicUser; token: string }>('POST', endpoint, payload);
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Authentication failed. Please check your input.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F0E4] bg-halftone flex flex-col">
      <header className="border-b-2 border-[#111111] bg-[#FAF7F0] px-6 h-14 flex items-center justify-between">
        <span className="font-display font-extrabold text-lg tracking-tight">ROCK IT @ IT!</span>
        <button
          type="button"
          onClick={onBackToSite}
          className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#111111] hover:text-[#FF5412] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Website
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#FAF7F0] border-2 border-[#111111] p-7 zine-shadow">
          <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#FF5412]">
            {needsBootstrap ? <ShieldCheck className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
            <span>
              {needsBootstrap
                ? 'First-Run Platform Admin Claim'
                : 'Developer Console Authentication'}
            </span>
          </div>

          <h1 className="mt-2 font-display text-2xl font-extrabold text-[#111111]">
            {mode === 'bootstrap'
              ? 'Claim Platform Admin Account'
              : mode === 'register'
                ? 'Create Developer Account'
                : 'Sign In to Control Room'}
          </h1>
          <p className="mt-1.5 text-xs text-[#4A463F] leading-relaxed">
            {mode === 'bootstrap'
              ? 'No users exist yet. Create the initial platform owner account to lock first-run setup. Passwords are salted and hashed with scrypt on the server.'
              : 'Session tokens are verified on every request and held strictly in browser memory.'}
          </p>

          {!needsBootstrap && !statusLoading && (
            <div className="mt-5 grid grid-cols-2 border border-[#111111] bg-[#EBE2D0] p-1 gap-1">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  mode === 'login'
                    ? 'bg-[#111111] text-[#FFD426]'
                    : 'text-[#111111] hover:bg-[#FAF7F0]'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  mode === 'register'
                    ? 'bg-[#111111] text-[#FFD426]'
                    : 'text-[#111111] hover:bg-[#FAF7F0]'
                }`}
              >
                Register Account
              </button>
            </div>
          )}

          {statusLoading ? (
            <div className="mt-6 py-8 text-center text-xs font-mono text-[#4A463F]">
              Checking authentication state...
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              {mode !== 'login' && (
                <div>
                  <label
                    htmlFor="auth-display-name"
                    className="block text-xs font-semibold text-[#111111] mb-1"
                  >
                    Display Name
                  </label>
                  <input
                    id="auth-display-name"
                    type="text"
                    required
                    minLength={2}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Nadia Rahman"
                    className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#111111]/40 focus:border-[#111111] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-semibold text-[#111111] mb-1"
                >
                  Email Address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="engineer@moonwitness.org"
                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#111111]/40 focus:border-[#111111] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-semibold text-[#111111] mb-1"
                >
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#111111]/40 focus:border-[#111111] focus:outline-none"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="p-3 text-xs font-medium bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-bold bg-[#FF5412] text-[#FFFFFF] border-2 border-[#111111] hover:bg-[#D93F04] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {submitting
                  ? 'Authenticating...'
                  : mode === 'bootstrap'
                    ? 'Claim Admin & Open Console'
                    : mode === 'register'
                      ? 'Create Account'
                      : 'Sign In'}
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
