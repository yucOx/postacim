"""Local WebRTC media check. Run from repo root after npm ci with Python Playwright + Chromium.
docker run --rm -d --name pg-local-rtc-check -p 127.0.0.1:17880:7880 livekit/livekit-server:v1.13.1 --dev --bind 0.0.0.0 --udp-port 17882
python3 scripts/check-livekit.py 6
docker stop pg-local-rtc-check
Uses generated media and a local development server on Linux with Docker bridge access.
"""
import json
import os
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

count = int(sys.argv[1]) if len(sys.argv) > 1 else 6
if not 2 <= count <= 24:
    raise ValueError("Expected 2–24 participants")
tokens = json.loads(subprocess.check_output(["node", "-e", """
const { AccessToken } = require('livekit-server-sdk');
const room = 'local-' + crypto.randomUUID();
Promise.all(Array.from({length:Number(process.argv[1])}, (_,i)=>{
  const t = new AccessToken('devkey','secret',{identity:'client-'+i, ttl:300});
  t.addGrant({room,roomJoin:true});
  return t.toJwt();
})).then(x=>console.log(JSON.stringify(x)));
""", str(count)]))

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"), args=[
        "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
        "--autoplay-policy=no-user-gesture-required"])
    pages = []
    try:
        for token in tokens:
            page = browser.new_page()
            pages.append(page)
            page.goto("http://127.0.0.1:17880/")
            page.add_script_tag(path="node_modules/livekit-client/dist/livekit-client.umd.js")
            page.evaluate("""async token=>{
              const room=window.room=new LivekitClient.Room({adaptiveStream:false,dynacast:false});
              room.on('trackSubscribed',track=>{
                const el=track.attach(); el.muted=true; document.body.append(el);
              });
              await room.connect('ws://127.0.0.1:17880',token);
              const canvas=document.createElement('canvas');
              canvas.width=320;canvas.height=180;
              const ctx=canvas.getContext('2d');
              setInterval(()=>{ctx.fillStyle='hsl('+Math.floor(Date.now()/20)%360+' 55% 40%)';ctx.fillRect(0,0,320,180);},100);
              const audio=window.audio=new AudioContext(), oscillator=audio.createOscillator();
              const output=audio.createMediaStreamDestination();
              oscillator.connect(output);oscillator.start();await audio.resume();
              await room.localParticipant.publishTrack(canvas.captureStream(10).getVideoTracks()[0],{source:'camera',simulcast:false});
              await room.localParticipant.publishTrack(output.stream.getAudioTracks()[0],{source:'microphone'});
            }""", token)
        time.sleep(6)
        for page in pages:
            result = page.evaluate("""async ()=>{
              const incoming=[];
              for (const p of room.remoteParticipants.values()) for (const pub of p.trackPublications.values()){
                const report=await pub.track?.getRTCStatsReport();
                report?.forEach(r=>{if(r.type==='inbound-rtp' && r.bytesReceived>0 &&
                  (r.kind==='audio'||r.framesDecoded>0)) incoming.push(r.kind)});
              }
              return [room.remoteParticipants.size,...['audio','video'].map(k=>incoming.filter(t=>t===k).length)];
            }""")
            print("peers / incoming audio / decoded video", result, flush=True)
            if result != [count - 1] * 3:
                raise RuntimeError("Missing WebRTC streams")
    finally:
        browser.close()
