import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';

/**
 * Per-user AI + Whisper preferences.
 *
 * Lives inside Settings → AI Provider as a collapsible section. Each
 * logged-in user picks their own vision / text / summary / whisper
 * models. Values are persisted in ``/data/auth/user_settings/{id}.json``
 * via ``/api/auth/me/settings``.
 *
 * Admins additionally set the system defaults (OpenRouter / Gemini /
 * API keys, etc.) through the main AI Provider tab — those belong to
 * the whole install, not a single user.
 */
const FIELD_GROUPS = [
  {
    title: 'API keys',
    description: 'Your own keys for each AI provider. The pipeline uses YOUR keys for jobs you start; admin-set defaults still cover anything you leave blank.',
    secret: true,
    fields: [
      { key: 'OPENROUTER_API_KEY', label: 'OpenRouter',       placeholder: 'sk-or-v1-…' },
      { key: 'ANTHROPIC_API_KEY',  label: 'Anthropic Claude', placeholder: 'sk-ant-…' },
      { key: 'GEMINI_API_KEY',     label: 'Google Gemini',    placeholder: 'AIza…' },
      { key: 'GROQ_API_KEY',       label: 'Groq',             placeholder: 'gsk_…' },
      { key: 'HF_AUTH_TOKEN',      label: 'Hugging Face token', placeholder: 'hf_…' },
    ],
  },
  {
    title: 'AI models',
    description: 'Your preferred vision / text models. Falls back to the admin-configured default when unset.',
    fields: [
      { key: 'AI_FALLBACK_CHAIN',       label: 'Provider fallback chain',      placeholder: 'e.g. openrouter,ollama,gemini' },
      { key: 'OPENROUTER_PRESET',       label: 'OpenRouter preset',            placeholder: 'fast | balanced | quality | custom' },
      { key: 'OPENROUTER_VISION_MODEL', label: 'OpenRouter vision model',      placeholder: 'e.g. qwen/qwen2.5-vl-72b-instruct:free' },
      { key: 'OPENROUTER_TEXT_MODEL',   label: 'OpenRouter text model',        placeholder: 'e.g. google/gemini-2.5-flash-lite' },
      { key: 'OPENROUTER_SUMMARY_MODEL',label: 'OpenRouter summary model',     placeholder: 'e.g. google/gemini-2.5-pro' },
      { key: 'OLLAMA_VISION_MODEL',     label: 'Local Ollama vision model',    placeholder: 'e.g. llava:7b' },
      { key: 'OLLAMA_TEXT_MODEL',       label: 'Local Ollama text model',      placeholder: 'e.g. llama3.1:8b' },
      { key: 'OLLAMA_TRANSLATION_MODEL',label: 'Local Ollama translation',     placeholder: 'e.g. aya:8b' },
    ],
  },
  {
    title: 'Whisper',
    description: 'Transcription model + decoding options.',
    fields: [
      { key: 'WHISPER_MODEL',           label: 'Whisper model',    placeholder: 'tiny | base | small | medium | large-v3' },
      { key: 'WHISPER_BEAM_SIZE',       label: 'Beam size',         placeholder: '1 – 10' },
      { key: 'WHISPER_VAD_FILTER',      label: 'VAD filter',        placeholder: 'true | false' },
    ],
  },
  {
    title: 'Human-like reframe',
    description: 'Per-user overrides for the human-like reframer and critic loop.',
    fields: [
      { key: 'CLIPAI_HUMAN_REFRAME',    label: 'Human reframe enabled', placeholder: '1 (default) | 0' },
      { key: 'CLIPAI_CRITIC_MODE',      label: 'Critic mode',           placeholder: 'off | learned | vlm | both' },
      { key: 'CLIPAI_CRITIC_VLM_BACKEND', label: 'Critic VLM backend',  placeholder: 'auto | ollama | openrouter' },
    ],
  },
];

export default function UserPreferencesPanel() {
  const { user, apiFetch } = useAuth();
  const [settings, setSettings] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch('/api/auth/me/settings');
      setSettings(data?.settings || {});
    } catch (e) {
      setErr(e?.message || 'Failed to load preferences');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    setSaving(true);
    setErr('');
    setSaved(false);
    try {
      // Don't send back the masked sentinel "<set>" — that would
      // overwrite the real secret with the literal string "<set>".
      // Only fields whose value differs from the masked indicator are
      // actually persisted on this round-trip.
      const data = {};
      for (const [k, v] of Object.entries(settings)) {
        if (v === '<set>') continue;
        data[k] = v;
      }
      const resp = await apiFetch('/api/auth/me/settings', {
        method: 'PUT',
        body: { data },
      });
      if (resp?.settings) setSettings(resp.settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setErr(e?.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  if (!user) return null;

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 14 }}>Your preferences</h3>
          <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--text-muted)' }}>
            Saved to your account only. Admin-set defaults still apply for any key you leave blank.
          </p>
        </div>
        <button style={primaryBtn} onClick={save} disabled={saving || loading}>
          {saving ? 'Saving…' : (saved ? 'Saved ✓' : 'Save')}
        </button>
      </div>

      {err && <div style={errBox}>{err}</div>}

      {FIELD_GROUPS.map((g) => (
        <div key={g.title} style={{ marginTop: 10, padding: '10px 0', borderTop: '1px solid var(--border, #26263a)' }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>{g.title}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>{g.description}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
            {g.fields.map((f) => {
              const isSecret = !!g.secret;
              const masked = settings[f.key] === '<set>';
              const display = masked ? '' : (settings[f.key] ?? '');
              return (
                <label key={f.key} style={{ display: 'block' }}>
                  <div style={lbl}>
                    {f.label}
                    {isSecret && masked && (
                      <span style={{ color: 'var(--accent-cyan, #00D9FF)', marginLeft: 6, fontWeight: 600 }}>
                        · saved
                      </span>
                    )}
                  </div>
                  <input
                    type={isSecret ? 'password' : 'text'}
                    value={display}
                    placeholder={masked ? '••••••• stored — leave blank to keep, type to replace' : f.placeholder}
                    onChange={(e) => setSettings((s) => ({ ...s, [f.key]: e.target.value }))}
                    autoComplete={isSecret ? 'new-password' : 'off'}
                    spellCheck={false}
                    style={inp}
                    disabled={loading}
                  />
                  {isSecret && masked && (
                    <button
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, [f.key]: '' }))}
                      style={{
                        marginTop: 4,
                        background: 'transparent',
                        border: 'none',
                        color: '#ffb4b4',
                        fontSize: 10,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      Clear stored key
                    </button>
                  )}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

const card = {
  background: 'var(--bg-panel, #1a1a2e)',
  border: '1px solid var(--border, #26263a)',
  borderRadius: 8,
  padding: 16,
  marginBottom: 16,
};
const lbl = { display: 'block', fontSize: 10, color: 'var(--text-muted, #888)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 };
const inp = {
  width: '100%',
  padding: '6px 10px',
  background: 'var(--bg-base, #0a0a0f)',
  border: '1px solid var(--border, #26263a)',
  color: 'var(--text-primary, #eee)',
  borderRadius: 6,
  fontSize: 12,
  boxSizing: 'border-box',
  fontFamily: 'var(--font-mono, ui-monospace)',
};
const primaryBtn = {
  padding: '8px 16px',
  background: 'var(--accent-cyan, #00D9FF)',
  color: '#000',
  border: 'none',
  borderRadius: 6,
  cursor: 'pointer',
  fontSize: 12,
  fontWeight: 600,
};
const errBox = {
  padding: '8px 12px',
  marginBottom: 12,
  borderRadius: 6,
  background: 'rgba(239, 68, 68, 0.12)',
  border: '1px solid rgba(239, 68, 68, 0.35)',
  color: '#ffb4b4',
  fontSize: 12,
};
