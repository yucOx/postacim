"""Rebuild Postacım's mono PCM cues with Python 3 (standard library only)."""
from array import array
from math import exp, pi, sin
from pathlib import Path
import wave

RATE = 32000
OUT = Path(__file__).resolve().parents[1] / "web/public/sounds"
# Second partial, woody overtone, pitch transient, attack in ms.
TONE = {
    "felt": (.16, .055, .018, 6),
    "drop": (.11, .070, .19, 3),
    "wood": (.24, .16, .07, 2),
    "glass": (.09, .12, .005, 9),
}
# Timbre, peak, (start ms, MIDI note, length ms, relative velocity).
SCORES = {
    "message": ("drop", .135, [(0, 76, 195, 1), (64, 81, 225, .53)]),
    "mention": ("glass", .19, [(0, 74, 255, .86), (86, 81, 320, 1), (198, 83, 370, .62)]),
    "invite": ("felt", .17, [(0, 62, 380, .85), (100, 69, 330, 1), (216, 76, 440, .8)]),
    "friend": ("drop", .16, [(0, 71, 240, .85), (110, 78, 260, 1), (215, 76, 365, .72)]),
    "call": ("felt", .225, [(0, 62, 790, .6), (0, 74, 480, .87), (158, 78, 560, .94),
                           (339, 81, 690, 1), (683, 69, 660, .49), (683, 76, 680, .89),
                           (865, 78, 780, .75)]),
    "join": ("felt", .14, [(0, 64, 210, .86), (78, 71, 290, 1)]),
    "leave": ("felt", .125, [(0, 71, 200, .86), (92, 64, 285, 1)]),
    "mute": ("wood", .11, [(0, 64, 77, .7), (35, 57, 118, 1)]),
    "unmute": ("wood", .11, [(0, 57, 85, .75), (37, 64, 135, 1)]),
    "deafen": ("felt", .145, [(0, 66, 160, 1), (78, 59, 186, .9), (130, 54, 220, .6)]),
    "undeafen": ("felt", .145, [(0, 54, 165, .7), (60, 59, 175, .84), (118, 66, 218, 1)]),
    "pttStart": ("wood", .075, [(0, 72, 58, 1)]),
    "pttStop": ("wood", .07, [(0, 62, 64, 1)]),
    "camOn": ("drop", .115, [(0, 69, 110, 1), (51, 73, 155, .72)]),
    "camOff": ("drop", .115, [(0, 73, 100, .75), (51, 69, 143, 1)]),
    "streamOn": ("glass", .155, [(0, 62, 270, .9), (79, 69, 320, 1), (172, 74, 380, .84)]),
    "streamOff": ("glass", .145, [(0, 74, 235, .81), (79, 69, 280, 1), (172, 62, 320, .9)]),
    "stream": ("glass", .128, [(0, 67, 270, 1), (124, 74, 340, .8)]),
    "streamEnd": ("glass", .12, [(0, 74, 240, .78), (124, 67, 320, 1)]),
}


def render(tone, peak, notes):
    second, overtone, bend, attack = TONE[tone]
    mix = [0.] * (max(at + length for at, _, length, _ in notes) * RATE // 1000)
    for at, midi, length, velocity in notes:
        hz = 440 * 2 ** ((midi - 69) / 12)
        for i in range(length * RATE // 1000):
            t = i / RATE
            u = t * 1000 / length
            # A brief pitch settling and fast-decaying upper partials soften the tail.
            phase = 2 * pi * hz * (t + bend * .015 * (1 - exp(-t / .015)))
            env = sin(min(1, t * 1000 / attack) * pi / 2) ** 2 * exp(-4 * u) * (1 - u*u)
            partials = second * sin(phase * 2.003) + overtone * sin(phase * 3.987)
            mix[at * RATE // 1000 + i] += velocity * env * (sin(phase) + exp(-9*u) * partials)
    scale = peak * 32767 / max(map(abs, mix))
    return array("h", (round(x * scale) for x in mix))


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True, parents=True)
    for name, score in SCORES.items():
        pcm = render(*score)
        with wave.open(str(OUT / (name + ".wav")), "wb") as out:
            out.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            out.writeframes(pcm.tobytes())
