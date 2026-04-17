import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';

/**
 * Public, read-only view of a shared analysis or clip.
 *
 * Bound to ``/share/:token`` and ``/share/:token/clip/:clipId``. The
 * recipient does NOT need to sign in — the token itself is the
 * credential. The frontend only calls the public endpoints under
 * ``/api/share/public/<token>/...`` which the AuthMiddleware
 * allow-lists.
 *
 * Renders a stripped-down preview: filename + duration + summary +
 * scenes + transcript + (when available) clip details. Editing,
 * exporting, settings, and other owner-only features are not exposed.
 */
export default function SharedView() {
  const { token, clipId } = useParams();
  const [info, setInfo] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const infoRes = await fetch(`/api/share/public/${encodeURIComponent(token)}`);
        if (!infoRes.ok) {
          const body = await infoRes.json().catch(() => ({}));
          throw new Error(body?.detail || `HTTP ${infoRes.status}`);
        }
        const infoBody = await infoRes.json();
        if (cancelled) return;
        setInfo(infoBody);

        const url = infoBody.scope === 'clip'
          ? `/api/share/public/${encodeURIComponent(token)}/clip`
          : `/api/share/public/${encodeURIComponent(token)}/job`;
        const dataRes = await fetch(url);
        if (!dataRes.ok) {
          const body = await dataRes.json().catch(() => ({}));
          throw new Error(body?.detail || `HTTP ${dataRes.status}`);
        }
        const body = await dataRes.json();
        if (cancelled) return;
        setData(body);
      } catch (e) {
        if (!cancelled) setError(e?.message || 'Failed to load share');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    if (token) load();
    return () => { cancelled = true; };
  }, [token]);

  if (loading) {
    return <Frame><div style={{ color: '#aaa', textAlign: 'center', padding: 40 }}>Loading share…</div></Frame>;
  }
  if (error) {
    return (
      <Frame>
        <div style={errBlock}>
          <h2 style={{ marginTop: 0 }}>This share link can't be opened</h2>
          <p style={{ color: '#aaa', fontSize: 13 }}>{error}</p>
          <p style={{ color: '#777', fontSize: 12 }}>
            The owner may have revoked it, or it has expired.
          </p>
        </div>
      </Frame>
    );
  }
  if (!info || !data) return null;

  const isClip = info.scope === 'clip';
  const job = isClip ? null : data;
  const clip = isClip ? (data.clip || null) : null;
  const filename = info.filename || job?.filename || data?.filename || 'Shared video';

  return (
    <Frame>
      <header style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase', color: '#777' }}>
          Shared {isClip ? 'clip' : 'analysis'} · read-only
        </div>
        <h1 style={{ margin: '6px 0 6px', fontSize: 22, color: '#eee' }}>{filename}</h1>
        <div style={{ fontSize: 12, color: '#999' }}>
          {info.duration ? `${Math.round(info.duration)}s` : ''}
          {info.resolution ? `  ·  ${info.resolution}` : ''}
          {info.expires_at ? `  ·  expires ${info.expires_at.split('T')[0]}` : ''}
        </div>
      </header>

      {isClip && clip && <ClipBlock clip={clip} parent={data} token={token} />}
      {!isClip && job && <JobBlock job={job} token={token} />}

      <footer style={{ marginTop: 32, padding: 16, borderTop: '1px solid #26263a', color: '#777', fontSize: 11, textAlign: 'center' }}>
        Powered by ClipAI · this is a shared read-only view
      </footer>
    </Frame>
  );
}

function ClipBlock({ clip, parent, token }) {
  return (
    <section style={card}>
      <h3 style={h3}>Clip {clip.id}</h3>
      <Stat label="Title" value={clip.title || '—'} />
      <Stat label="Hook" value={clip.hook || '—'} />
      <Stat label="Window" value={clip.start_time != null ? `${clip.start_time.toFixed(2)}s → ${clip.end_time?.toFixed(2)}s` : '—'} />
      <Stat label="Duration" value={clip.duration ? `${clip.duration.toFixed(2)}s` : '—'} />
      <Stat label="Viral score" value={clip.viral_score != null ? clip.viral_score : '—'} />
      {clip.viral_reason && (
        <Stat label="Why" value={clip.viral_reason} />
      )}
      {(clip.hashtags?.length > 0) && (
        <Stat label="Hashtags" value={(clip.hashtags || []).map((t) => t.startsWith('#') ? t : `#${t}`).join(' ')} />
      )}
      <a
        href={`/api/share/public/${encodeURIComponent(token)}/transcript.srt`}
        download
        style={btnLink}
      >
        Download transcript (SRT)
      </a>
    </section>
  );
}

function JobBlock({ job, token }) {
  return (
    <>
      {job.summary && (
        <section style={card}>
          <h3 style={h3}>Summary</h3>
          <p style={{ color: '#ccc', lineHeight: 1.6, fontSize: 14 }}>
            {job.summary.overview || ''}
          </p>
          {job.summary.key_points?.length > 0 && (
            <ul style={{ color: '#bbb', fontSize: 13 }}>
              {job.summary.key_points.map((p, i) => <li key={i}>{p}</li>)}
            </ul>
          )}
        </section>
      )}

      {job.clips?.length > 0 && (
        <section style={card}>
          <h3 style={h3}>Clips ({job.clips.length})</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {job.clips.map((c) => (
              <li key={c.id} style={{ padding: '10px 0', borderTop: '1px solid #26263a' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ fontWeight: 600, color: '#eee' }}>
                    Clip {c.id}: {c.title || c.hook || '(untitled)'}
                  </div>
                  <div style={{ fontSize: 11, color: '#888' }}>
                    {c.start_time != null && c.end_time != null
                      ? `${c.start_time.toFixed(1)}s → ${c.end_time.toFixed(1)}s`
                      : ''}
                  </div>
                </div>
                {c.viral_score != null && (
                  <div style={{ fontSize: 11, color: '#a855f7' }}>Score {c.viral_score}</div>
                )}
                {c.viral_reason && (
                  <div style={{ fontSize: 12, color: '#aaa', marginTop: 2 }}>{c.viral_reason}</div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {job.transcript?.length > 0 && (
        <section style={card}>
          <h3 style={h3}>Transcript</h3>
          <div style={{ maxHeight: 380, overflowY: 'auto', padding: 8, background: '#0a0a0f', borderRadius: 6, fontSize: 13, color: '#bbb', lineHeight: 1.6 }}>
            {job.transcript.map((s, i) => (
              <div key={i} style={{ marginBottom: 8 }}>
                <span style={{ color: '#666', fontSize: 11, marginRight: 8 }}>{Math.round(s.start)}s</span>
                {s.speaker && <span style={{ color: '#a855f7', marginRight: 6 }}>{s.speaker}:</span>}
                {s.text}
              </div>
            ))}
          </div>
          <a
            href={`/api/share/public/${encodeURIComponent(token)}/transcript.srt`}
            download
            style={btnLink}
          >
            Download as SRT
          </a>
        </section>
      )}
    </>
  );
}

function Stat({ label, value }) {
  return (
    <div style={{ display: 'flex', gap: 12, padding: '6px 0', borderBottom: '1px solid #26263a' }}>
      <div style={{ width: 110, fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ flex: 1, fontSize: 13, color: '#ddd' }}>{String(value)}</div>
    </div>
  );
}

function Frame({ children }) {
  return (
    <div style={{
      minHeight: '100vh',
      background: '#0a0a0f',
      color: '#eee',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      padding: '32px 24px',
    }}>
      <div style={{ maxWidth: 760, margin: '0 auto' }}>{children}</div>
    </div>
  );
}

const card = {
  background: '#15152a',
  border: '1px solid #26263a',
  borderRadius: 8,
  padding: 16,
  marginBottom: 16,
};
const h3 = { margin: '0 0 12px', fontSize: 15, color: '#eee' };
const errBlock = {
  background: '#15152a',
  border: '1px solid rgba(239, 68, 68, 0.4)',
  borderRadius: 8,
  padding: 24,
  textAlign: 'center',
  color: '#ffb4b4',
};
const btnLink = {
  display: 'inline-block',
  marginTop: 12,
  padding: '8px 14px',
  background: '#00D9FF',
  color: '#000',
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 600,
  textDecoration: 'none',
};
