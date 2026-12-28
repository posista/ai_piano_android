# Arbeitsweise in diesem Projekt

Maßstab ist nicht „gut genug“, sondern „wirklich fertig“. Vom Auftraggeber so festgelegt:

- **Ganze Sache liefern.** Ergebnis ist das fertige Produkt, nicht ein Plan dafür. Nichts auf später
  verschieben, was jetzt lösbar ist, und keine losen Enden liegen lassen.
- **Ursache beheben** statt drumherum zu bauen.
- **Erst suchen, dann bauen:** vorhandenen Code und bewährte Bibliotheken prüfen.
- **Erst testen, dann ausliefern.** Jede Funktion bekommt Tests und steht in der README.
- **Ehrlich berichten:** gemessene Werte nennen, Ungetestetes als ungetestet kennzeichnen.

# Projektregeln

- Web-App ohne Server, Konten und Uploads. Budget 0 €. Alles bleibt auf dem Gerät.
- So wenig Code wie möglich. Neue Abhängigkeiten nur mit freier Lizenz (in `THIRD_PARTY.md` eintragen).
- Oberfläche, Kommentare und Doku auf Deutsch.
- Die alte Android-App liegt auf `main`. Dort nichts ändern.
- Vor jedem Push: `npm test` und `npm run test:browser`.
- Wer `src/listener.ts` oder `src/filter.ts` ändert, misst vorher und nachher (siehe README) und trägt die neuen Werte ein.
- Einstellwerte nie an denselben Stücken prüfen, an denen sie eingestellt wurden.
