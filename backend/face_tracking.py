"""Geometric speaker selection. No identity embeddings or frame storage."""
import math


def area(b):
    return (b[2] - b[0]) * (b[3] - b[1])


def overlap(a, b):
    width = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    height = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    shared = width * height
    return shared / (area(a) + area(b) - shared)


class SpeakerTrack:
    """Follow a clearly dominant face, or an unambiguous match to its last position."""

    def __init__(self, min_size=(32, 32)):
        self.min_size = min_size
        self.last = None
        self.misses = 0
        self.reason = ''
        self.ignored = 0

    def select(self, faces, shape, bridge=False):
        height, width = shape[:2]
        choices = []
        self.ignored = 0
        for face in faces:
            if not (.5 <= float(face.det_score) <= 1.):
                continue
            b = tuple(map(float, face.bbox))
            if not all(map(math.isfinite, b)):
                continue
            w, h = b[2] - b[0], b[3] - b[1]
            cx, cy = (b[0]+b[2])/2/width, (b[1]+b[3])/2/height
            edge = min(cx, cy, 1-cx, 1-cy) < .16
            if (int(b[2])-int(b[0]) < self.min_size[0] or int(b[3])-int(b[1]) < self.min_size[1]
                    or not .2 <= w/h <= 1.5
                    or (edge and w < .12 * min(height, width))):
                self.ignored += 1
                continue
            choices.append((b, face))
        choices.sort(key=lambda x: area(x[0]), reverse=True)
        chosen = None
        if choices:
            if self.last is not None:
                # Never jump directly to a newly arrived bystander.
                scores = [overlap(self.last.bbox, b) for b, _ in choices]
                best = max(scores)
                if best >= .20 and sum(s > best - .14 for s in scores) == 1:
                    chosen = choices[scores.index(best)][1]
            elif len(choices) == 1 or area(choices[0][0]) >= 3 * area(choices[1][0]):
                chosen = choices[0][1]
        if chosen is not None:
            self.ignored += sum(area(b) * 8 < area(chosen.bbox) for b, _ in choices)
            self.last, self.misses, self.reason = chosen, 0, ''
            return chosen
        self.misses += 1
        self.reason = ('multiple' if len(choices) > 1 else 'motion' if choices else
                       'small' if self.ignored else 'missing')
        # Only lip sync may bridge up to 80 ms of lost detections at 25 fps.
        # Restoration always passes uncertain frames through untouched.
        if bridge and not choices and self.last is not None and self.misses <= 2:
            return self.last
        if self.misses >= 3:
            self.last = None
        return None

    def require(self, faces, shape, index):
        face = self.select(faces, shape, bridge=True)
        if face is None:
            message = {
                'multiple': '检测到多张大小接近的人脸，无法确定主讲人。请裁剪到一人出镜。',
                'small': '人脸太小或靠近画面边缘。请换用主讲人的清晰近景。',
                'motion': '主讲人位置突然改变。请检查切镜或遮挡。',
                'missing': '未找到主讲人的脸。请检查遮挡、侧脸或空镜。'
            }[self.reason]
            raise RuntimeError(f'对口型在 {index / 25:.2f} 秒处{message}')
        return face


def track_latentsync(image_processor):
    """Wrap the vendor detector in this isolated worker, retaining its 106-point alignment."""
    track = SpeakerTrack((50, 80))
    base = image_processor.FaceDetector

    class TrackedDetector(base):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            detect = self.app.get

            def get(frame):
                face = track.require(detect(frame), frame.shape, self.frame_index)
                self.frame_index += 1
                return [face]

            self.frame_index = self.start_index
            self.app.get = get

    TrackedDetector.start_index = 0
    image_processor.FaceDetector = TrackedDetector
    return TrackedDetector
