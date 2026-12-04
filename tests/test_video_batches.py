"""Exercise batch submission and the actual FIFO worker in an isolated workspace."""
import os
import queue
import subprocess
import sys
import tempfile
import unittest
from contextlib import ExitStack, nullcontext
from pathlib import Path
from unittest.mock import patch


class BatchVideoTests(unittest.TestCase):
    def test_submit_retry_recovery_and_worker_order(self):
        backend = Path(__file__).resolve().parent
        if (backend.parent / 'backend/server.py').is_file():
            backend = backend.parent / 'backend'
        with tempfile.TemporaryDirectory() as folder:
            subprocess.run([sys.executable, str(Path(__file__).resolve()), str(backend), folder], check=True)


def exercise(backend, root):
    os.environ['IP_AGENT_WORKSPACE'] = str(root)
    sys.path.insert(0, str(backend))
    import settings
    settings.ROOT = settings.DATA = root
    settings.JOBS, settings.UPLOADS = root/'jobs', root/'uploads'
    for name in ('jobs','uploads','static','models','cache'):
        (root/name).mkdir(exist_ok=True)
    with patch('threading.Thread.start'):
        import server
    from fastapi.testclient import TestClient
    body = {'request_id':'b'*32, 'scripts':['第一篇\n\n第二段', '第二篇', '第三篇'],
            'avatar_id':'a', 'voice_id':'v', 'video_speed':1.15}
    base = server.JobInput(text='模板',video_id='video',audio_id='audio',reference_text='参考').model_dump()
    avatar = {**base, 'id':'a', 'name':'测试形象', 'voice_id':'v', 'beauty':0, 'slim':0, 'revision':1}
    voice = {**base, 'id':'v', 'name':'测试声音', 'revision':1}
    with TestClient(server.app) as client, ExitStack() as stack:
        def mock(obj, **attrs):
            for key,value in attrs.items(): stack.enter_context(patch.object(obj,key,value))
        mock(server, health=lambda:{'ready':True}, model_error=lambda *args:'', get_voice=lambda _:voice,
             get_avatar=lambda _:avatar, upload_info=lambda uid:{'kind':uid,'stored_name':'fixture'},
             gpu_lock=nullcontext())
        mock(server.model_settings, job_values=lambda values, explicit, video:values)
        path='/api/video-batches'
        assert client.post(path,json={**body,'scripts':['good',' ']}).status_code==400
        assert client.post(path,json={**body,'scripts':['x'*8001]}).status_code==422
        assert not server.records and server.pending.empty()
        original=server.persist
        def disk_full(job):
            if job['batch_index']==1: raise OSError('fixture: full disk')
            original(job)
        with patch.object(server,'persist',disk_full), TestClient(server.app,raise_server_exceptions=False) as failing:
            assert failing.post(path,json=body).status_code==500
        assert not server.records and not list(settings.JOBS.glob('*/job.json')) and server.pending.empty()
        ids=client.post(path,json=body).json()['job_ids']
        assert len(ids)==3 and len(set(ids))==3
        assert client.post(path,json=body).json()['job_ids']==ids and server.pending.qsize()==3
        assert client.post(path,json={**body,'scripts':['改了文案']}).status_code==409
        rows=[client.get('/api/jobs/'+jid).json() for jid in ids]
        assert [r['text'] for r in rows]==body['scripts']
        assert all(r['avatar_name']=='测试形象' and r['voice_name']=='测试声音' and r['video_speed']==1.15 for r in rows)
        server.records.clear()
        server.pending=queue.Queue()
        server.load_saved_jobs()
        assert [j for j,_ in server.pending.queue]==ids
        stages=[]
        def worker(jid,stage):
            if stage=='prepare':
                stages.append(jid)
                if jid==ids[0]:raise RuntimeError('fixture: one job failed')
            if stage=='tts':(settings.JOBS/jid/'voice.wav').write_bytes(b'fixture')
            if stage=='lipsync':(settings.JOBS/jid/'result.mp4').write_bytes(b'fixture')
        mock(server,call_worker=worker,probe=lambda _: {'streams':[{'codec_type':'video'}],'format':{'duration':1}})
        if hasattr(server,'output_metadata'):mock(server,output_metadata=lambda _: {})
        pending=server.pending
        original_get=pending.get
        def take():
            if pending.empty():raise StopIteration
            return original_get(block=False)
        with patch.object(pending,'get',take):
            try:server.job_loop()
            except StopIteration:pass
        assert stages==ids,stages
        assert [server.records[j]['status'] for j in ids]==['failed','completed','completed'],[server.records[j].get('error') for j in ids]
        assert client.post(path,json=body).json()['job_ids']==ids and server.pending.empty()


if __name__=='__main__':
    if len(sys.argv)==3:exercise(Path(sys.argv[1]),Path(sys.argv[2]))
    else:unittest.main()
