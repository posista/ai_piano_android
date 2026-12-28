#!/usr/bin/env python3
"""Erzeugt Klavierklänge aus einem SoundFont für tools/mic-benchmark.mjs.
Aufruf: python3 tools/mic-benchmark.py SOUNDFONT.sf2 AUSGABEORDNER [STARTZAHL]   (braucht fluidsynth)"""
import random, struct, subprocess, sys, wave, json, os

sf, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)
random.seed(int(sys.argv[3]) if len(sys.argv) > 3 else 3)
SHAPES = {"Einzelton": [0], "Oktave": [0, 12], "Terz": [0, 4], "Dreiklang": [0, 4, 7], "Moll": [0, 3, 7], "Vierklang": [0, 4, 7, 10]}
events, chords, t = [], [], 1.0
for i in range(240):
    kind = list(SHAPES)[i % len(SHAPES)]
    root = random.randint(36, 84)
    keys = [root + s for s in SHAPES[kind]]
    chords.append({"kind": kind, "t": t, "keys": keys})
    for k in keys:
        v = random.randint(50, 100)
        dt = random.uniform(0, 0.02)
        events += [(t + dt, 0x90, k, v), (t + random.uniform(0.35, 0.75), 0x80, k, 0)]
    t += random.choice([0.4, 0.6, 0.8])
events.sort()
def var(n):
    b = [n & 127]
    while n := n >> 7: b.insert(0, (n & 127) | 128)
    return bytes(b)
trk, last = b"", 0
for s, st, k, v in events:
    tick = round(s * 960); trk += var(tick - last) + bytes([st, k, v]); last = tick
trk += b"\x00\xff\x2f\x00"
mid = f"{out}/mic.mid"
open(mid, "wb").write(b"MThd" + struct.pack(">IHHH", 6, 0, 1, 480) + b"MTrk" + struct.pack(">I", len(trk)) + trk)
subprocess.run(["fluidsynth", "-ni", "-g", "0.6", "-r", "44100", "-F", f"{out}/mic.wav", sf, mid], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
json.dump(chords, open(f"{out}/mic.json", "w"))
