import { useCallback, useState } from 'react';
import { BrandShowcasePanel } from './components/auth/BrandShowcasePanel';
import { LoginForm } from './components/auth/LoginForm';
import { SignupForm } from './components/auth/SignupForm';
import { WarranzyDashboard } from './components/warranty/WarranzyDashboard';
import { useSignupForm } from './hooks/useSignupForm';

const SESSION_KEY = 'warranzy_session';

function readStoredSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.token && parsed?.user ? parsed : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [mode, setMode] = useState('signup'); // 'signup' | 'login'
  const [session, setSession] = useState(readStoredSession);

  const handleAuthenticated = useCallback((nextSession) => {
    setSession(nextSession);
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(nextSession));
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, []);

  const handleUserUpdated = useCallback((updatedUser) => {
    if (!updatedUser) return;
    setSession((prev) => {
      if (!prev) return prev;
      const nextSession = { ...prev, user: updatedUser };
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(nextSession));
      } catch {
        // Ignore storage errors in restricted environments
      }
      return nextSession;
    });
  }, []);

  const signupForm = useSignupForm({ onAuthenticated: handleAuthenticated });

  const handleSignOut = useCallback(() => {
    setSession(null);
    signupForm.resetForm();
    setMode('login');
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore storage errors
    }
  }, [signupForm]);

  return (
    <div className={`auth-viewport ${session ? 'auth-viewport--dashboard' : ''}`}>
      {/* Lightweight layered mesh & grid canvas */}
      <div className="ambient-canvas" aria-hidden="true">
        <div className="ambient-grid" />
      </div>

      {session ? (
        <WarranzyDashboard
          session={session}
          onUserUpdated={handleUserUpdated}
          onSignOut={handleSignOut}
        />
      ) : (
        <main className="auth-shell">
          <BrandShowcasePanel mode={mode} progress={signupForm.progress} />

          <section className="glass-card" aria-label="Authentication form">
            {mode === 'signup' ? (
              <SignupForm
                form={signupForm}
                onSwitchToLogin={() => setMode('login')}
              />
            ) : (
              <LoginForm
                onSwitchToSignup={() => setMode('signup')}
                onAuthenticated={handleAuthenticated}
              />
            )}
          </section>
        </main>
      )}
    </div>
  );
}
