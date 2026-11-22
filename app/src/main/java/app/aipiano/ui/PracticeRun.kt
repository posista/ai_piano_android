package app.aipiano.ui

import app.aipiano.midi.SongNote
import kotlin.math.abs

enum class NoteTiming { ON_TIME, EARLY, LATE, MISSED }

/** Start inklusive, Ende exklusiv, jeweils in der Zeitachse des Stücks. */
data class PracticeSection(val startMs: Long, val endMs: Long)

data class PracticeResult(
    val timingByNoteId: Map<Int, NoteTiming>,
    val sectionToRepeat: PracticeSection?,
)

internal class PracticeRun(
    notes: List<SongNote>,
    private val range: PracticeSection,
) {
    private val expected = notes.filter { it.startMs >= range.startMs && it.startMs < range.endMs }
    private val byPitch = expected.groupBy { it.midi }
    private val matches = mutableMapOf<Int, NoteTiming>()

    fun record(midi: Int, positionMs: Double, tempoPercent: Int): Int? {
        val note = byPitch[midi].orEmpty()
            .asSequence()
            .filter { it.id !in matches }
            .minByOrNull { abs(positionMs - it.startMs) } ?: return null
        // Wie bisher maximal 350 ms Abstand, gemessen in realer Spielzeit.
        // Innerhalb ±100 ms ist ein Anschlag pünktlich. Bei Gleichstand zählt die frühere Note.
        val offset = (positionMs - note.startMs) * 100 / tempoPercent
        if (abs(offset) > 350) return null
        matches[note.id] = when {
            offset < -100 -> NoteTiming.EARLY
            offset > 100 -> NoteTiming.LATE
            else -> NoteTiming.ON_TIME
        }
        return note.id
    }

    fun result(): PracticeResult {
        val timings = expected.associate { it.id to (matches[it.id] ?: NoteTiming.MISSED) }
        // Das MIDI-Stückmodell enthält Zeitpunkte, aber keine Taktgrenzen.
        val errors = expected.filter { timings[it.id] != NoteTiming.ON_TIME }
        val start = errors.groupingBy { it.startMs / 4000 * 4000 }.eachCount()
            .maxByOrNull { it.value }?.key
        val section = start?.let { PracticeSection(maxOf(it, range.startMs), minOf(it + 4000, range.endMs)) }
        return PracticeResult(timings, section)
    }
}
