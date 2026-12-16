"""Model-free tests for speaker selection and safe restoration promotion."""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

backend = Path(__file__).resolve().parent.parent / 'backend'
if backend.is_dir():
    sys.path.insert(0, str(backend))
from face_pipeline import check_upload, media_signature, restore_optional
from face_tracking import SpeakerTrack, track_latentsync


def face(x, y, w, h, score=.86):
    return SimpleNamespace(bbox=(x, y, x+w, y+h), det_score=score)


shape = (1920, 864, 3)
host = face(180, 390, 330, 510)
icon = face(50, 135, 23, 27, .95)
guest = face(530, 400, 320, 510)


class SelectionTests(unittest.TestCase):
    def test_icon_never_wins(self):
        track = SpeakerTrack()
        for detections in ([icon, host], [host, icon], [host, face(0, 85, 85, 100)], [host]):
            self.assertIs(track.select(detections, shape), host)
            self.assertEqual(track.ignored, len(detections)-1)
        self.assertIsNone(track.select([icon], shape))
        self.assertIsNone(SpeakerTrack().select([face(10, 25, 60, 80)], shape))

    def test_ambiguous_group_and_continuity(self):
        track = SpeakerTrack()
        with self.assertRaisesRegex(RuntimeError, '1.00 秒.*多张'):
            track.require([host, guest], shape, 25)
        self.assertIs(track.select([host], shape), host)
        self.assertIs(track.select([guest, host], shape), host)
        self.assertIsNone(track.select([guest], shape))
        self.assertIsNone(track.select([host, face(196, 390, 330, 510)], shape))

    def test_bridge_is_bounded_and_never_applied_to_restoration(self):
        track = SpeakerTrack()
        track.require([host], shape, 0)
        for i in (1, 2):
            self.assertIs(track.require([], shape, i), host)
        with self.assertRaisesRegex(RuntimeError, '0.12 秒.*未找到'):
            track.require([], shape, 3)
        self.assertIsNone(track.select([face(180, 390, 330, 510, .4)], shape))
        self.assertIs(track.select([host], shape), host)
        self.assertIsNone(track.select([], shape))

    def test_latentsync_selector_survives_chunk_boundaries(self):
        class Vendor:
            def __init__(self):
                self.app = SimpleNamespace(get=lambda frame: frame.faces)
        processor = SimpleNamespace(FaceDetector=Vendor)
        detector = track_latentsync(processor)
        sample = SimpleNamespace(shape=shape, faces=[icon, host])
        self.assertEqual(detector().app.get(sample), [host])
        detector.start_index = 96
        sample.faces = [guest, host]
        self.assertEqual(processor.FaceDetector().app.get(sample), [host])
        sample.faces = [guest]
        with self.assertRaisesRegex(RuntimeError, '3.84 秒'):
            processor.FaceDetector().app.get(sample)

    def test_missing_engine_is_advisory(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(check_upload(Path(folder)/'absent', Path(folder), 'unused')['status'], 'unavailable')


def metadata(frames=50):
    return {'streams': [
        {'codec_type': 'video', 'nb_frames': str(frames), 'width': 640, 'height': 480, 'duration': '2'},
        {'codec_type': 'audio', 'duration': '2.01'}]}


class RestorationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.result = self.folder/'result.mp4'
        self.result.write_bytes(b'base')
        self.raw = self.folder/'unrestored.mp4'
        self.candidate = self.folder/'restored-candidate.mp4'

    def run_restore(self, worker=None, cancelled=lambda: False):
        def probe(file):
            return metadata(3 if file.read_bytes() == b'partial' else 50)
        return restore_optional(self.folder, worker or (lambda: self.candidate.write_bytes(b'fixed')),
                                probe, cancelled)

    def test_promote_keeps_original(self):
        self.assertFalse(self.run_restore())
        self.assertEqual(self.raw.read_bytes(), b'base')
        self.assertEqual(self.result.read_bytes(), b'fixed')

    def test_copy_when_no_hardlinks(self):
        with patch('face_pipeline.os.link', side_effect=OSError()):
            self.assertFalse(self.run_restore())
        self.assertEqual(self.raw.read_bytes(), b'base')

    def test_failed_or_short_restore_does_not_lose_video(self):
        def broken():
            raise RuntimeError('simulated engine failure')
        for worker in (broken, lambda: self.candidate.write_bytes(b'partial'), lambda: None):
            self.assertTrue(self.run_restore(worker))
            self.assertEqual(self.result.read_bytes(), b'base')

    def test_cancel_is_not_success(self):
        with self.assertRaises(InterruptedError):
            self.run_restore(cancelled=lambda: True)
        with self.assertRaises(InterruptedError):
            self.run_restore(worker=lambda: (_ for _ in ()).throw(InterruptedError()))
        self.assertEqual(self.result.read_bytes(), b'base')

    def test_broken_source_is_not_success(self):
        self.result.unlink()
        with self.assertRaises(FileNotFoundError):
            self.run_restore()
        with self.assertRaises(ValueError):
            media_signature({'streams': [{'codec_type': 'video'}]})
        with self.assertRaises(ValueError):
            media_signature(metadata(0))


if __name__ == '__main__':
    unittest.main()
