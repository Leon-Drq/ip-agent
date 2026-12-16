"""Short CPU-only probe in the engine environment. Only counts leave this process."""
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

from face_tracking import SpeakerTrack


def sample(source, weights):
    os.environ['NO_ALBUMENTATIONS_UPDATE'] = '1'
    import cv2
    import onnxruntime as ort
    from insightface.model_zoo.retinaface import RetinaFace

    cv2.setNumThreads(2)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.log_severity_level = 3
    session = ort.InferenceSession(str(weights), options, providers=['CPUExecutionProvider'])
    detector = RetinaFace(model_file=str(weights), session=session)
    detector.prepare(ctx_id=0, input_size=(512, 512), det_thresh=.5)
    video = cv2.VideoCapture(str(source))
    counts = dict(samples=0, clear=0, multiple=0, small=0, missing=0, overlays=0)
    try:
        total = max(1, int(video.get(cv2.CAP_PROP_FRAME_COUNT)))
        indexes = sorted({round((total-1)*p) for p in (0, .06, .24, .48, .72, .94)})
        for index in indexes:
            if index and not video.set(cv2.CAP_PROP_POS_FRAMES, index):
                continue
            ok, frame = video.read()
            if not ok:
                continue
            boxes, _ = detector.detect(frame)
            faces = [SimpleNamespace(bbox=b[:4], det_score=b[4]) for b in boxes]
            # Widely spaced samples must not borrow a previous frame's track.
            track = SpeakerTrack()
            face = track.select(faces, frame.shape)
            counts['samples'] += 1
            counts['clear' if face is not None else track.reason] += 1
            counts['overlays'] += int(face is not None and track.ignored > 0)
    finally:
        video.release()
    if not counts['samples']:
        raise ValueError('No readable frames')
    return counts


if __name__ == '__main__':
    print(json.dumps(sample(Path(sys.argv[1]), Path(sys.argv[2]))))
