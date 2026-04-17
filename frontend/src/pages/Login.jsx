import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';

export default function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [bootstrap, setBootstrap] = useState(null);
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    fetch('/api/auth/bootstrap', { credentials: 'include' })
      .then((r) => r.json())
      .then(setBootstrap)
      .catch(() => setBootstrap({ has_users: true }));
  }, []);

  // Already logged in? Bounce to the ``next`` redirect target (or home).
  useEffect(() => {
    if (user) {
      const params = new URLSearchParams(location.search);
      const next = params.get('next') || '/';
      navigate(next, { replace: true });
    }
  }, [user, location.search, navigate]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(username.trim(), password);
      const params = new URLSearchParams(location.search);
      const next = params.get('next') || '/';
      navigate(next, { replace: true });
    } catch (err) {
      setError(err?.message || 'Login failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'var(--bg-base, #0a0a0f)',
      color: 'var(--text-primary, #eee)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      padding: 24,
    }}>
      <div style={{
        width: '100%',
        maxWidth: 380,
        background: 'var(--bg-elevated, #151526)',
        border: '1px solid var(--border, #26263a)',
        borderRadius: 12,
        padding: 32,
        boxShadow: '0 12px 48px rgba(0, 0, 0, 0.35)',
      }}>
        <h1 style={{
          fontSize: 24, margin: 0, marginBottom: 6,
          color: 'var(--accent-cyan, #00D9FF)',
          textAlign: 'center',
        }}>
          ClipAI
        </h1>
        <p style={{
          fontSize: 13, margin: 0, marginBottom: 24,
          color: 'var(--text-muted, #888)',
          textAlign: 'center',
        }}>
          Sign in to continue.
        </p>

        <form onSubmit={handleSubmit}>
          <label style={labelStyle}>Username</label>
          <input
            autoFocus
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            style={inputStyle}
            disabled={submitting}
          />
          <label style={{ ...labelStyle, marginTop: 14 }}>Password</label>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={inputStyle}
            disabled={submitting}
          />

          {error && (
            <div style={{
              marginTop: 12,
              padding: '8px 12px',
              borderRadius: 6,
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              color: '#ffb4b4',
              fontSize: 13,
            }}>{error}</div>
          )}

          <button
            type="submit"
            disabled={submitting || !username || !password}
            style={{
              marginTop: 20,
              width: '100%',
              padding: '10px 14px',
              background: 'var(--accent-cyan, #00D9FF)',
              color: '#000',
              border: 'none',
              borderRadius: 8,
              fontSize: 14,
              fontWeight: 600,
              cursor: submitting ? 'wait' : 'pointer',
              opacity: submitting ? 0.7 : 1,
            }}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        {bootstrap && !bootstrap.has_users && (
          <div style={{
            marginTop: 20,
            padding: '10px 12px',
            borderRadius: 6,
            background: 'rgba(0, 217, 255, 0.08)',
            border: '1px solid rgba(0, 217, 255, 0.25)',
            fontSize: 12,
            color: 'var(--text-secondary, #ccc)',
          }}>
            <b>First run:</b> default admin is <code>Jadmin</code>.
            Check your server console for the initial password, or set one
            via <code>CLIPAI_ADMIN_PASSWORD</code> before starting.
          </div>
        )}
      </div>
    </div>
  );
}

const labelStyle = {
  display: 'block',
  fontSize: 12,
  color: 'var(--text-muted, #888)',
  marginBottom: 6,
  textTransform: 'uppercase',
  letterSpacing: 0.5,
};

const inputStyle = {
  width: '100%',
  padding: '10px 12px',
  fontSize: 14,
  background: 'var(--bg-base, #0a0a0f)',
  color: 'var(--text-primary, #eee)',
  border: '1px solid var(--border, #26263a)',
  borderRadius: 6,
  outline: 'none',
  boxSizing: 'border-box',
};
