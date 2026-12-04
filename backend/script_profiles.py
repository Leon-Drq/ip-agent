"""Saved IP profiles for the authenticated, built-in desktop service."""
import hashlib
import json
import threading
import unicodedata
import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from script_service import atomic_json
from topic_sources import SourceKey


class ArticlePreferences(BaseModel):
    model_config = ConfigDict(extra='forbid')
    article_length: Literal[800, 1500, 2500]
    mode: Literal['plan', 'topic', 'rewrite']
    prefix_prompt: str = Field(max_length=4000)
    structure: Literal['insight', 'solution', 'story', 'explain', 'product']
    model: str = Field(max_length=140)
    trend_mode: bool
    topic_sources: list[SourceKey] = Field(default_factory=list, max_length=4)


class ProfileSettings(BaseModel):
    article_writing: ArticlePreferences | None = None
    model_config = ConfigDict(extra='forbid')
    ip_name: str = Field(min_length=1, max_length=120)
    industry: str = Field(max_length=200)
    audience: str = Field(max_length=200)
    strengths: str = Field(max_length=1500)
    bio: str = Field(max_length=2000)
    prefix_prompt: str = Field(max_length=4000)
    variant_prompts: list[Annotated[str, Field(max_length=2000)]] = Field(min_length=3, max_length=3)
    mode: Literal['plan', 'topic', 'rewrite']
    duration: Literal[30, 60, 90, 180]
    structure: Literal['insight', 'solution', 'story', 'explain', 'product']
    model: str = Field(max_length=140)
    topic_sources: list[SourceKey] = Field(default_factory=list, max_length=4)
    trend_mode: bool | None = None


class ProfileSave(BaseModel):
    settings: ProfileSettings
    expected_revision: str | None = Field(default=None, max_length=64)


def profile_router(root):
    root.mkdir(parents=True, exist_ok=True)
    router = APIRouter(prefix='/api/desktop-script-profiles')
    lock = threading.Lock()

    @router.get('')
    def profiles():
        with lock:
            return [json.loads(path.read_text(encoding='utf-8')) for path in root.glob('*.json')]

    @router.post('')
    def save(payload: ProfileSave):
        settings = payload.settings.model_dump(exclude_defaults=True)
        key = unicodedata.normalize('NFKC', settings['ip_name'].strip()).lower()
        if not key:
            raise HTTPException(400, '请填写 IP 名称。')
        path = root / (hashlib.sha256(key.encode()).hexdigest() + '.json')
        with lock:
            old = json.loads(path.read_text(encoding='utf-8')) if path.exists() else None
            if old and 'article_writing' not in payload.settings.model_fields_set and 'article_writing' in old['settings']:
                settings['article_writing'] = old['settings']['article_writing']
            if old and old['revision'] != payload.expected_revision:
                if not payload.expected_revision and old['settings'] == settings:
                    return old
                raise HTTPException(409, '已有同名档案或档案已更新，请重新选择该 IP 后再保存。')
            record = {'key': key, 'revision': uuid.uuid4().hex, 'settings': settings}
            atomic_json(path, record)
            return record

    return router
