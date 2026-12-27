# AI Piano

Web-App zum Klavierlernen für Android, iPhone/iPad und PC. Du lädst ein Stück, die Noten fallen auf
eine Klaviatur, und im Wartemodus geht es erst weiter, wenn du richtig gespielt hast.

Alles läuft im Browser: kein Server, keine Konten, keine Uploads.

> Dieser Branch (`web-app`) ist ein Neustart. Die frühere Android-App in Kotlin liegt unverändert auf `main`.

## Was geht

- **Laden:** MIDI, oder Klavieraufnahmen als MP3, WAV, M4A, MP4 (werden auf dem Gerät in Noten umgewandelt)
- **Warten:** Das Stück hält an jeder Note, bis alle Töne gespielt sind. „Überspringen“ hilft, wenn man hängt.
- **Video:** Das Stück läuft durch, Tempo 25–125 %
- **Stufen:** „Leicht“ (nur die oberste Stimme) und „Original“
- **Eingabe:** Bildschirmtasten, MIDI-Keyboard oder Mikrofon
- Stücke bleiben im Browser gespeichert, die App startet nach dem ersten Besuch auch offline

## Starten

Voraussetzung: Node.js 22 oder neuer.

```bash
npm ci
npm run dev       # Entwicklung, Adresse steht im Terminal
npm test          # Tests der Logik
npm run build     # fertige Seite in dist/
```

Mikrofon und MIDI erlauben Browser nur über `https://` oder `localhost`.

## Veröffentlichen

Jeder Push auf `web-app` baut die Seite und legt sie in den Branch `gh-pages`. Einmalig nötig:
**Settings → Pages → Deploy from a branch → `gh-pages` / `(root)` → Save**.

## Aufbau

| Datei | Aufgabe |
|---|---|
| `src/song.ts` | Noten, MIDI lesen, Akkorde, Stufe „Leicht“ |
| `src/engine.ts` | Ablauf: Video- und Wartemodus, Treffer (ohne Bildschirm und Ton, gut testbar) |
| `src/roll.ts` | Zeichnet fallende Noten und Klaviatur |
| `src/listener.ts` | Prüft im Mikrofonklang, ob die erwarteten Töne angeschlagen wurden |
| `src/inputs.ts` | Verbindet MIDI-Keyboard und Mikrofon |
| `src/transcribe.ts`, `src/transcribe.worker.ts` | Aufnahme in Noten umwandeln (Basic Pitch) |
| `src/filter.ts` | Entfernt typische Fehlnoten der Umwandlung |
| `src/synth.ts`, `src/store.ts`, `src/main.ts` | Klang, Speicher, Bedienung |

## Messwerte und Grenzen

Alle Werte stammen von **erzeugten Klavierklängen** (SoundFonts), nicht von echten Aufnahmen.

**Umwandlung**, drei Stücke, die beim Einstellen des Filters nicht benutzt wurden:

| | gefunden | davon richtig |
|---|---|---|
| Basic Pitch allein | 92 % | 79 % |
| mit Filter (`src/filter.ts`) | 88 % | 94 % |

Gesang, Schlagzeug und andere Instrumente verschlechtern das Ergebnis deutlich.

**Mikrofon:** 85–100 % der Anschläge werden sofort erkannt, je nach Akkordart, nach etwa 0,1 Sekunden.
Falsche Nachbartasten werden fast nie akzeptiert. Schwach ist die Unterscheidung von Oktaven: Eine
Oktave zu tief gespielte Einzelnoten werden häufig akzeptiert. Nachmessen (braucht `fluidsynth` und einen SoundFont):

```bash
python3 tools/mic-benchmark.py /pfad/zu/FluidR3_GM.sf2 /tmp/mic
node tools/mic-benchmark.mjs /tmp/mic
```

**Browser:** Safari auf iPhone, iPad und Mac unterstützt keine MIDI-Keyboards. Dort bleibt das Mikrofon.
