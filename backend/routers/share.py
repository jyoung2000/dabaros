"""Bulletproof share link routes + signed share-link API.

Two layers of "share":

1. **OG unfurl pages** under ``/share/...`` — server-rendered HTML
   for crawlers (Slack, Twitter, Facebook). These don't grant API
   access; they just produce nice link previews. Existed before the
   multi-user auth landed.

2. **Signed share links** under ``/api/share/...`` — opaque tokens
   issued by the job's owner that grant read-only API access to ONE
   job (or ONE clip) without requiring the recipient to log in.
   The middleware allow-lists ``/api/share/public/*`` so the token is
   the only credential the recipient needs.

Endpoints:

  Owner / admin only (auth required):
    POST   /api/share/links                     create a link
    GET    /api/share/links?job_id=...          list a user's links
    DELETE /api/share/links/{token}             revoke

  Public (no auth):
    GET    /api/share/public/{token}            link info + scope
    GET    /api/share/public/{token}/job        full job data (scoped)
    GET    /api/share/public/{token}/clip       single clip data (scoped)
    GET    /api/share/public/{token}/render_plan
    GET    /api/share/public/{token}/transcript
"""

import logging
import os
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, Field

from backend.middleware.og_injection import (
    render_og_html,
    _get_base_url_from_request,
    _resolve_clip_metadata,
)
from backend import database
from backend.app.auth import share_store
from backend.app.auth.deps import get_current_user
from backend.app.auth.models import Role, User

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/share/analysis/{job_id}", response_class=HTMLResponse)
async def share_analysis(job_id: str, request: Request):
    """Server-rendered share page for analysis results.

    Always returns HTML with OG tags regardless of user agent.
    Includes meta refresh to redirect human visitors to the SPA.
    """
    base_url = _get_base_url_from_request(request)
    if not base_url:
        raise HTTPException(status_code=500, detail="Cannot determine base URL")

    job = await database.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")

    title = (getattr(job, 'filename', None)
             or f"ClipAI Analysis {job_id[:8]}")
    summary = getattr(job, 'summary', None)
    if summary and hasattr(summary, 'overview'):
        description = summary.overview
    else:
        description = "AI-powered video analysis"
    image_url = f"{base_url}/thumbnails/{job_id}.jpg"
    canonical_url = f"{base_url}/analysis/{job_id}"

    html = render_og_html(
        title=title,
        description=description,
        image_url=image_url,
        canonical_url=canonical_url,
        og_type="video.other",
    )
    return HTMLResponse(content=html)


@router.get("/share/clip/{job_id}/{clip_id}", response_class=HTMLResponse)
async def share_clip(job_id: str, clip_id: int, request: Request):
    """Server-rendered share page for a specific clip.

    Always returns HTML with OG tags regardless of user agent.
    Includes meta refresh to redirect human visitors to the SPA.
    """
    base_url = _get_base_url_from_request(request)
    if not base_url:
        raise HTTPException(status_code=500, detail="Cannot determine base URL")

    job = await database.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")

    # Find the clip
    clip = None
    for c in getattr(job, 'clips', []):
        if getattr(c, 'id', None) == clip_id:
            clip = c
            break

    meta = _resolve_clip_metadata(clip, job, job_id, clip_id, base_url)

    html = render_og_html(
        title=meta["title"],
        description=meta["description"],
        image_url=meta["image_url"],
        canonical_url=meta["canonical_url"],
        og_type="video.other",
        video_url=meta["video_url"],
        image_width=meta["image_width"],
        image_height=meta["image_height"],
        video_width=meta["video_width"],
        video_height=meta["video_height"],
    )
    return HTMLResponse(content=html)


# ── Signed share-link API ──────────────────────────────────────


class CreateLinkRequest(BaseModel):
    job_id: str
    scope: str = Field(default="job", pattern="^(job|clip)$")
    clip_id: Optional[int] = None
    ttl_days: int = Field(default=365, ge=1, le=3650)
    note: str = ""


def _can_share_job(job, user) -> bool:
    """Owner or admin only."""
    if user.role == Role.ADMIN:
        return True
    owner = getattr(job, "owner_user_id", "") or ""
    return bool(owner) and owner == user.id


@router.post("/api/share/links")
async def create_share_link(
    payload: CreateLinkRequest,
    user: User = Depends(get_current_user),
):
    job = await database.load_job(payload.job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not _can_share_job(job, user):
        raise HTTPException(status_code=403, detail="not allowed")
    if payload.scope == "clip":
        # Verify the clip exists.
        clip_ids = {getattr(c, "id", None) for c in (getattr(job, "clips", None) or [])}
        if payload.clip_id is None or payload.clip_id not in clip_ids:
            raise HTTPException(status_code=404, detail="clip not found in job")
    link = await share_store.create_link(
        job_id=payload.job_id,
        scope=payload.scope,
        clip_id=payload.clip_id,
        created_by=user.id,
        ttl_days=payload.ttl_days,
        note=payload.note,
    )
    return {"link": link.to_public()}


@router.get("/api/share/links")
async def list_share_links(
    job_id: Optional[str] = Query(default=None),
    user: User = Depends(get_current_user),
):
    # Admins see all; regular users only their own.
    owner_id = None if user.role == Role.ADMIN else user.id
    links = await share_store.list_links(owner_id=owner_id, job_id=job_id)
    return {"links": [l.to_public() for l in links]}


@router.delete("/api/share/links/{token}")
async def revoke_share_link(
    token: str,
    user: User = Depends(get_current_user),
):
    link = await share_store.get_link(token)
    if link is None:
        raise HTTPException(status_code=404, detail="link not found")
    if user.role != Role.ADMIN and link.created_by != user.id:
        raise HTTPException(status_code=403, detail="not allowed")
    await share_store.delete_link(token)
    return {"ok": True}


# ── Public read endpoints (NO auth required) ─────────────────


def _serialize_clip(clip) -> dict:
    if hasattr(clip, "model_dump"):
        return clip.model_dump(mode="json")
    if isinstance(clip, dict):
        return dict(clip)
    return {}


def _scope_clip(job_dict: dict, clip_id: int) -> dict:
    """Return only the requested clip's slice of a job dict, with the
    bare minimum surrounding context (filename, duration, fps,
    speakers names) and no transcript / scenes."""
    clips = job_dict.get("clips") or []
    chosen = next((c for c in clips if c.get("id") == clip_id), None)
    if chosen is None:
        return {}
    return {
        "job_id": job_dict.get("job_id"),
        "filename": job_dict.get("filename"),
        "duration": job_dict.get("duration"),
        "fps": job_dict.get("fps"),
        "resolution": job_dict.get("resolution"),
        "speaker_names": job_dict.get("speaker_names", {}),
        "subtitle_settings": job_dict.get("subtitle_settings"),
        "clip": chosen,
    }


def _scope_full_job(job_dict: dict) -> dict:
    """Return the full job dict with admin/owner-only fields stripped."""
    safe = dict(job_dict)
    # Drop fields that look internal / sensitive.
    for k in (
        "owner_user_id",
        "estimated_cost_usd",
        "provider_used",
        "face_registry_data",
    ):
        safe.pop(k, None)
    return safe


async def _resolve_link_or_404(token: str) -> share_store.ShareLink:
    link = await share_store.get_link(token)
    if link is None:
        raise HTTPException(status_code=404, detail="share link not found or expired")
    return link


@router.get("/api/share/public/{token}")
async def public_share_info(token: str):
    """Lightweight metadata so the frontend knows which view to render."""
    link = await _resolve_link_or_404(token)
    job = await database.load_job(link.job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="job not found")
    return {
        "scope": link.scope,
        "job_id": link.job_id,
        "clip_id": link.clip_id,
        "expires_at": link.expires_at,
        "filename": getattr(job, "filename", ""),
        "duration": getattr(job, "duration", 0),
        "resolution": getattr(job, "resolution", ""),
    }


@router.get("/api/share/public/{token}/job")
async def public_share_job(token: str):
    link = await _resolve_link_or_404(token)
    job = await database.load_job(link.job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="job not found")
    job_dict = job.model_dump(mode="json")
    if link.scope == "clip":
        return _scope_clip(job_dict, link.clip_id)
    return _scope_full_job(job_dict)


@router.get("/api/share/public/{token}/clip")
async def public_share_clip(token: str):
    """Same payload as /job but always scoped to the link's clip. 404
    when the link is a full-job link without a clip_id."""
    link = await _resolve_link_or_404(token)
    if link.scope != "clip" or link.clip_id is None:
        raise HTTPException(status_code=400, detail="link is not clip-scoped")
    job = await database.load_job(link.job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="job not found")
    return _scope_clip(job.model_dump(mode="json"), link.clip_id)


@router.get("/api/share/public/{token}/render_plan")
async def public_share_render_plan(token: str):
    """Expose the cached render_plan for previewing in the share view."""
    link = await _resolve_link_or_404(token)
    job = await database.get_job(link.job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="job not found")
    rp = getattr(job, "render_plan", None) or {}
    if link.scope == "clip" and link.clip_id is not None:
        # Trim ops to the selected clip's time range when we can find it.
        clips = getattr(job, "clips", []) or []
        target = next((c for c in clips if getattr(c, "id", None) == link.clip_id), None)
        if target is not None and rp.get("ops"):
            start = float(getattr(target, "start", 0.0))
            end = float(getattr(target, "end", 0.0))
            rp = dict(rp)
            rp["ops"] = [
                op for op in rp["ops"]
                if op.get("end_sec", 0) > start and op.get("start_sec", 0) < end
            ]
    return {"render_plan": rp}


@router.get("/api/share/public/{token}/transcript.srt")
async def public_share_transcript_srt(token: str):
    link = await _resolve_link_or_404(token)
    job = await database.load_job(link.job_id)
    if job is None or not getattr(job, "transcript", None):
        raise HTTPException(status_code=404, detail="no transcript")
    from backend.models import TranscriptSegment
    from backend.services.srt_generator import generate_srt
    segments = []
    if link.scope == "clip" and link.clip_id is not None:
        clips = getattr(job, "clips", []) or []
        target = next((c for c in clips if getattr(c, "id", None) == link.clip_id), None)
        s = float(getattr(target, "start", 0)) if target else 0.0
        e = float(getattr(target, "end", 0)) if target else 0.0
        for raw in job.transcript:
            seg = TranscriptSegment(**raw) if isinstance(raw, dict) else raw
            if seg.end < s or seg.start > e:
                continue
            segments.append(seg)
    else:
        segments = [TranscriptSegment(**raw) if isinstance(raw, dict) else raw
                    for raw in job.transcript]
    body = generate_srt(segments, include_speakers=True)
    base = (getattr(job, "filename", "") or token).rsplit(".", 1)[0]
    return Response(
        content=body,
        media_type="text/srt; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{base}.srt"'},
    )
