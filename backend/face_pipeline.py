"""Lightweight server-side helpers. Inference stays in isolated engine processes."""
import json
import logging
import math
import os
import shutil
import subprocess
import threading
from functools import lru_cache
from pathlib import Path

_check_slot = threading.BoundedSemaphore(1)
log = logging.getLogger(__name__)


@lru_cache(maxsize=128)
def _check(source, weights, python, revision):
    from settings import environment
    script = Path(__file__).with_name('face_check.py')
    proc = subprocess.run([str(python), str(script), str(source), str(weights)],
                          capture_output=True, timeout=25, check=True, env=environment(),
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    return json.loads(proc.stdout.decode('utf-8').strip().splitlines()[-1])


def check_upload(source, root, python):
    weights = root / 'vendor/LatentSync/checkpoints/auxiliary/models/buffalo_l/det_10g.onnx'
    if not _check_slot.acquire(timeout=2):
        return {'status': 'busy'}
    try:
        revision = (source.stat().st_mtime_ns, weights.stat().st_mtime_ns)
        counts = _check(source, weights, python, revision)
        return dict(counts, status='ok' if counts['clear'] == counts['samples'] else 'review')
    except (OSError, subprocess.SubprocessError, ValueError, IndexError, KeyError):
        log.warning('Avatar face preview unavailable', exc_info=True)
        return {'status': 'unavailable'}
    finally:
        _check_slot.release()


def media_signature(info):
    streams = {s['codec_type']: s for s in info['streams'] if s.get('codec_type') in ('video', 'audio')}
    if len(streams) != 2:
        raise ValueError('视频或配音不完整。')
    video, audio = streams['video'], streams['audio']
    seconds = float(video.get('duration') or 0)
    sound = float(audio.get('duration') or 0)
    frames = int(video.get('nb_frames') or 0)
    if (not math.isfinite(seconds + sound) or min(seconds, sound, frames) <= 0
            or abs(seconds - sound) > .25):
        raise ValueError('画面和配音时长不匹配。')
    return frames, video['width'], video['height'], seconds, sound


def restore_optional(directory, run, probe, cancelled):
    """Keep the muxed lip-sync output intact until restoration is known to be usable."""
    result = directory / 'result.mp4'
    candidate = directory / 'restored-candidate.mp4'
    raw = directory / 'unrestored.mp4'
    original = media_signature(probe(result))
    try:
        candidate.unlink(missing_ok=True)
        run()
        if cancelled():
            raise InterruptedError()
        restored = media_signature(probe(candidate))
        if restored[:3] != original[:3] or any(abs(x-y) > .05 for x,y in zip(restored[3:], original[3:])):
            raise ValueError('人脸修复输出不完整。')
        # Hard-link where supported so promotion does not require another full-sized copy.
        try:
            os.link(result, raw)
        except FileExistsError:
            raise RuntimeError('已存在修复前视频，保留原文件。')
        except OSError:
            with result.open('rb') as source, raw.open('xb') as target:
                shutil.copyfileobj(source, target)
        if cancelled():
            raise InterruptedError()
        candidate.replace(result)
        return False
    except InterruptedError:
        raise
    except (OSError, RuntimeError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        if cancelled():
            raise InterruptedError()
        log.warning('Restoration skipped for %s', directory.name, exc_info=True)
        # Do not mask a missing or damaged base export as a successful fallback.
        if media_signature(probe(result)) != original:
            raise RuntimeError('无法保留完整的对口型视频。')
        return True
