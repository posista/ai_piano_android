#!/usr/bin/env python3
"""Wandelt eine Notenseite (PNG, JPG oder PDF-Seite als Bild) in eine MIDI-Datei um.

Ablauf:
  1. Erkennung mit oemer (MIT-Lizenz, https://github.com/BreezeWhite/oemer): Bild -> MusicXML
  2. Umwandlung mit music21: MusicXML -> MIDI

Die MIDI-Datei lässt sich danach in der App über "MIDI öffnen" oder die Bibliothek laden.

Voraussetzungen (auf dem Rechner):
  python3 -m venv venv
  ./venv/bin/pip install oemer onnxruntime music21

Aufruf:
  ./venv/bin/python tools/score_to_midi.py seite.png seite.mid

Hinweis: Die Erkennung ist eine Näherung. Balken, Pausen und Vorzeichen können falsch gelesen werden.
Das Ergebnis immer mit der Vorlage vergleichen.
"""
import argparse
import pathlib
import shutil
import subprocess
import sys
import tempfile


def recognise(image: pathlib.Path, work_dir: pathlib.Path) -> pathlib.Path:
    """Startet oemer und liefert den Pfad der erzeugten MusicXML-Datei."""
    oemer = shutil.which("oemer")
    if oemer is None:
        raise SystemExit("oemer nicht gefunden. Bitte mit pip install oemer installieren.")
    local = work_dir / image.name
    shutil.copy(image, local)
    result = subprocess.run([oemer, str(local)], cwd=work_dir, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"oemer ist fehlgeschlagen:\n{result.stderr[-2000:]}")
    candidates = sorted(work_dir.glob("*.musicxml")) + sorted(work_dir.glob("*.xml"))
    if not candidates:
        raise SystemExit("oemer hat keine MusicXML-Datei erzeugt.")
    return candidates[0]


def to_midi(musicxml: pathlib.Path, midi_path: pathlib.Path) -> int:
    """Schreibt die Noten als MIDI und gibt die Anzahl der Noten zurück."""
    from music21 import converter, note, chord

    score = converter.parse(str(musicxml))
    count = sum(
        len(el.pitches) if isinstance(el, chord.Chord) else 1
        for el in score.recurse().notes
    )
    score.write("midi", fp=str(midi_path))
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description="Notenbild in MIDI umwandeln")
    parser.add_argument("image", type=pathlib.Path, help="Bild der Notenseite (PNG oder JPG)")
    parser.add_argument("midi", type=pathlib.Path, help="Ziel-Datei für die MIDI-Datei")
    args = parser.parse_args()

    if not args.image.exists():
        print(f"Datei nicht gefunden: {args.image}", file=sys.stderr)
        return 1

    with tempfile.TemporaryDirectory() as tmp:
        work = pathlib.Path(tmp)
        xml = recognise(args.image, work)
        count = to_midi(xml, args.midi)
    print(f"{count} Noten erkannt, geschrieben nach {args.midi}")
    print("Bitte das Ergebnis mit der Vorlage vergleichen.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
