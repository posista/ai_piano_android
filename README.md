# AI Piano

Web-App zum Klavierlernen für Android, iPhone/iPad und PC. Du lädst ein Stück, die Noten fallen auf
eine Klaviatur oder laufen als Notenblatt mit, und im Wartemodus geht es erst weiter, wenn du richtig
gespielt hast.

Alles läuft im Browser: kein Server, keine Konten, keine Uploads.

> Dieser Branch (`web-app`) ist ein Neustart. Die frühere Android-App in Kotlin liegt unverändert auf `main`.

## Was geht

**Stücke**
- Noten laden: MIDI und MusicXML (`.musicxml`, `.xml`, `.mxl`), z. B. aus MuseScore
- Aufnahmen laden: MP3, WAV, M4A, MP4. Sie werden auf dem Gerät in Noten umgewandelt, Schlagzeug lässt sich vorher herausfiltern.
- Selbst aufnehmen: über das Mikrofon oder notengenau vom MIDI-Keyboard
- Stücke bleiben im Browser gespeichert, die App startet nach dem ersten Besuch auch offline

**Üben**
- **Warten:** Das Stück hält an jeder Note, bis alle Töne gespielt sind. „Überspringen“ hilft, wenn man hängt.
- **Video:** Das Stück läuft durch, Tempo 25–125 %
- **Stufen:** Leicht (einzelne Noten), Mittel (Melodie und ruhige Bassnoten in Oktaven), Original
- **Hände:** links, rechts oder beide. Die andere Hand spielt die App mit.
- **Ansicht:** fallende Noten oder klassisches Notenblatt
- **Eingabe:** Bildschirmtasten, MIDI-Keyboard oder Mikrofon

## Keyboard per Kabel anschließen

1. **USB-Buchse am Keyboard:** mit einem USB-Kabel an den PC oder per OTG-Adapter ans Android-Handy.
   **Runde MIDI-Buchsen (5-polig):** mit einem MIDI-auf-USB-Kabel. Der Stecker „IN“ gehört an die Buchse „OUT“ des Keyboards.
2. App in Chrome oder Edge öffnen, bei „Eingabe“ **MIDI-Keyboard** wählen und die Browserfrage erlauben.
3. Zum Test eine Taste drücken: Sie leuchtet auf der Klaviatur auf.

Wird nichts gefunden: Kabel „IN“ und „OUT“ tauschen, andere Programme schließen, die das Keyboard benutzen.
Safari auf iPhone, iPad und Mac unterstützt keine MIDI-Keyboards. Dort bleibt das Mikrofon.

## Starten

Voraussetzung: Node.js 22 oder neuer.

```bash
npm ci
npm run dev           # Entwicklung, Adresse steht im Terminal
npm test              # Tests der Logik
npm run test:browser  # baut die App und prüft sie in Chrome (einmalig: npx playwright install chromium)
npm run build         # fertige Seite in dist/
```

Mikrofon und MIDI erlauben Browser nur über `https://` oder `localhost`.

## Veröffentlichen

Jeder Push auf `web-app` testet, baut und legt die Seite in den Branch `gh-pages`. Schlägt ein Test fehl,
bleibt die alte Fassung online. Einmalig nötig:
**Settings → Pages → Deploy from a branch → `gh-pages` / `(root)` → Save**.

## Aufbau

| Datei | Aufgabe |
|---|---|
| `src/song.ts` | Noten, MIDI lesen, Hände verteilen, Stufen |
| `src/musicxml.ts` | MusicXML lesen, mit Wiederholungen und Tempowechseln |
| `src/engine.ts` | Ablauf: Video- und Wartemodus, Treffer, Begleitung (ohne Bildschirm und Ton) |
| `src/roll.ts` | Fallende Noten und Klaviatur |
| `src/notation.ts`, `src/score.ts` | Notensatz berechnen, Notenblatt zeichnen (VexFlow) |
| `src/listener.ts` | Prüft im Mikrofonklang, ob die erwarteten Töne angeschlagen wurden |
| `src/inputs.ts`, `src/record.ts` | MIDI-Keyboard und Mikrofon verbinden, Aufnahme |
| `src/transcribe.ts`, `src/transcribe.worker.ts` | Aufnahme in Noten umwandeln (Basic Pitch) |
| `src/percussion.ts`, `src/filter.ts` | Schlagzeug vorher, Fehlnoten nachher entfernen |
| `src/main.ts`, `src/home.ts` | Bedienung: Spielansicht und Übersicht |
| `src/synth.ts`, `src/store.ts`, `src/sw.js` | Klang, Speicher, Offline-Betrieb |

## Messwerte

Alle Werte stammen von **erzeugten Klavierklängen** (zwei SoundFonts), nicht von echten Aufnahmen.

**Umwandlung** (`tools/import-benchmark.mjs`, drei Stücke, die beim Einstellen nicht benutzt wurden)

| | gefunden | davon richtig |
|---|---|---|
| nur Klavier | 89 % | 93 % |
| mit Schlagzeug | 86 % | 75 % |
| mit Schlagzeug, herausgefiltert | 82 % | 89 % |

**Mikrofon** (`tools/mic-benchmark.*`, je 237 zufällige Anschläge je Klavierklang, Startzahlen 77 und 78)

| | FluidR3 | TimGM6mb |
|---|---|---|
| richtiger Anschlag erkannt | 88 % | 100 % |
| Halbton daneben akzeptiert | 0 % | 0 % |
| Einzelton eine Oktave zu tief akzeptiert | 5 % | 5 % |
| fehlender Akkordton nicht bemerkt | 5 % | 2 % |
| Verzögerung | 0,17 s | 0,17 s |

```bash
python3 tools/mic-benchmark.py FluidR3_GM.sf2 /tmp/mic 77 && node tools/mic-benchmark.mjs /tmp/mic
node tools/import-benchmark.mjs TimGM6mb.sf2 FluidR3_GM.sf2
```

## Grenzen

- **Gesang und andere Melodieinstrumente** landen bei der Umwandlung mit in den Noten. Sie zu trennen bräuchte
  ein weiteres, sehr großes KI-Modell, das auf Handys nicht sinnvoll läuft.
- **Fotos und PDFs von Noten** kann die App nicht lesen.
- **Notenblatt:** eine Stimme je Hand. Bei Aufnahmen werden Takt und Tonart geschätzt (4/4), das steht dann dabei.
- **MusicXML:** Wiederholungen und Klammern werden gespielt, Sprünge wie „D. C.“ oder „D. S.“ nicht.
