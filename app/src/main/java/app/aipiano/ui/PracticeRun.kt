package app.aipiano.ui

import app.aipiano.midi.Measure
import app.aipiano.midi.SongNote
import kotlin.math.abs

private const val HIT_WINDOW_MS = 350
private const val ON_TIME_WINDOW_MS = 100

enum class NoteTiming { ON_TIME, EARLY, LATE, MISSED }

/** Start inklusive, Ende exklusiv, jeweils in der Zeitachse des Stücks. */
data class PracticeSection(val startMs: Long, val endMs: Long, val measureNumber: Long? = null)

data class PracticeResult(
    val timingByNoteId: Map<Int, NoteTiming>,
    val sectionToRepeat: PracticeSection?,
    val unmatchedAttacks: Int = 0,
)

internal class PracticeRun(
    notes: List<SongNote>,
    private val range: PracticeSection,
    private val measures: List<Measure> = emptyList(),
) {
    private data class Anchor(val uptime: Long, val elapsed: Double, val position: Double, val rate: Double) {
        fun positionAt(uptimeMs: Long): Double = position + (uptimeMs - uptime) * rate
        fun elapsedAt(positionMs: Long): Double = elapsed + (positionMs - position) / rate
    }

    private data class Attack(val midi: Int, val elapsed: Double)

    private val expected = notes.filter { it.startMs >= range.startMs && it.startMs < range.endMs }
    private val byPitch = expected.groupBy { it.midi }
    private val provisionalHits = mutableSetOf<Int>()
    private val attacks = mutableListOf<Attack>()
    private val anchors = mutableListOf<Anchor>()
    private var elapsedBeforeResume = 0.0
    private var resumedAt: Long? = null

    fun resume(uptime: Long, position: Double, tempoPercent: Int) {
        if (resumedAt != null) return
        resumedAt = uptime
        anchors += Anchor(uptime, elapsedBeforeResume, position, tempoPercent / 100.0)
    }

    fun pause(uptime: Long) {
        if (resumedAt == null) return
        elapsedBeforeResume = elapsedAt(uptime)
        resumedAt = null
    }

    fun changeTempo(uptime: Long, tempoPercent: Int) {
        if (resumedAt == null) return
        anchors += Anchor(uptime, elapsedAt(uptime), positionAt(uptime), tempoPercent / 100.0)
    }

    fun positionAt(uptime: Long): Double = anchors.last().positionAt(uptime)

    private fun anchorAt(uptime: Long): Anchor = anchors.last { it.uptime <= uptime }

    private fun elapsedAt(uptime: Long): Double = anchorAt(uptime).let { it.elapsed + (uptime - it.uptime) }

    private fun expectedAt(note: SongNote): Double {
        val anchor = anchors.lastOrNull { it.position <= note.startMs } ?: anchors.first()
        return anchor.elapsedAt(note.startMs)
    }

    fun accepts(uptime: Long): Boolean =
        resumedAt?.let { uptime >= it } == true && anchorAt(uptime).positionAt(uptime) < range.endMs

    fun record(midi: Int, uptime: Long): Int? {
        val attack = Attack(midi, elapsedAt(uptime))
        attacks += attack
        // Sofortige Markierung. Die Auswertung prüft überlappende Fenster gemeinsam.
        val candidates = byPitch[midi].orEmpty()
        val note = candidates.asSequence()
            .filter { it.id !in provisionalHits }
            .minByOrNull { abs(attack.elapsed - expectedAt(it)) } ?: return null
        if (abs(attack.elapsed - expectedAt(note)) > HIT_WINDOW_MS) return null
        provisionalHits += note.id
        return note.id
    }

    fun result(): PracticeResult {
        val timings = expected.associate { it.id to NoteTiming.MISSED }.toMutableMap()
        var matched = 0
        for ((pitch, played) in attacks.groupBy { it.midi }) {
            val notes = byPitch[pitch] ?: continue
            val times = notes.map(::expectedAt)
            var best = bestAlignment(played.map { it.elapsed }.sorted(), times)
            while (best != null) {
                timings[notes[best.noteIndex].id] = when {
                    best.offset < -ON_TIME_WINDOW_MS -> NoteTiming.EARLY
                    best.offset > ON_TIME_WINDOW_MS -> NoteTiming.LATE
                    else -> NoteTiming.ON_TIME
                }
                matched++
                best = best.previous
            }
        }

        val errors = expected.filter { timings[it.id] != NoteTiming.ON_TIME }
        return PracticeResult(timings, recommend(errors), attacks.size - matched)
    }

    private fun recommend(errors: List<SongNote>): PracticeSection? {
        if (errors.isEmpty()) return null
        val byMeasure = errors.map { note ->
            val index = measures.binarySearchBy(note.startMs) { it.startMs }
            val measure = measures.getOrNull(if (index >= 0) index else -index - 2)
                ?.takeIf { note.startMs < it.endMs }
            measure ?: return recommendByTime(errors)
        }
        val measure = byMeasure.groupingBy { it }.eachCount().maxByOrNull { it.value }!!.key
        val start = maxOf(range.startMs, measure.startMs)
        val end = minOf(range.endMs, measure.endMs)
        val number = measure.number.takeIf { start == measure.startMs && end == measure.endMs }
        return PracticeSection(start, end, number)
    }

    private fun recommendByTime(errors: List<SongNote>): PracticeSection {
        val starts = mutableListOf(expected.first().startMs)
        for (note in expected) {
            if (note.startMs >= starts.last() + 4000) starts += note.startMs
        }
        val counts = errors.groupingBy { note ->
            val index = starts.binarySearch(note.startMs)
            if (index >= 0) index else -index - 2
        }.eachCount()
        val index = counts.maxByOrNull { it.value }!!.key
        val start = starts[index]
        val nextStart = starts.getOrElse(index + 1) { range.endMs }
        val lastNoteEnd = expected.asSequence().filter { it.startMs in start until nextStart }.maxOf { it.endMs }
        return PracticeSection(start, minOf(nextStart, maxOf(start + 4000, lastNoteEnd)))
    }

    private data class Match(
        val noteIndex: Int,
        val offset: Double,
        val previous: Match?,
    ) {
        val count: Int = 1 + (previous?.count ?: 0)
        val error: Double = abs(offset) + (previous?.error ?: 0.0)
    }

    /** Ordnet Anschläge je Tonhöhe in zeitlicher Reihenfolge zu. Maximiert erst Treffer, dann Timinggenauigkeit. */
    private fun bestAlignment(played: List<Double>, expected: List<Double>): Match? {
        // Fenwick-Baum für die beste Zuordnung vor einem gegebenen Notenindex.
        val prefixes = arrayOfNulls<Match>(expected.size + 1)
        fun better(candidate: Match, current: Match?): Boolean =
            current == null || candidate.count > current.count ||
                (candidate.count == current.count &&
                    (candidate.error < current.error ||
                        (candidate.error == current.error && candidate.noteIndex < current.noteIndex)))

        fun bestBefore(endExclusive: Int): Match? {
            var result: Match? = null
            var i = endExclusive
            while (i > 0) {
                val match = prefixes[i]
                if (match != null && better(match, result)) result = match
                i -= i and -i
            }
            return result
        }

        var first = 0
        var end = 0
        for (attack in played) {
            while (first < expected.size && expected[first] < attack - HIT_WINDOW_MS) first++
            end = maxOf(end, first)
            while (end < expected.size && expected[end] <= attack + HIT_WINDOW_MS) end++
            // Rückwärts, damit derselbe Anschlag nicht in seinem eigenen Präfix auftaucht.
            for (index in end - 1 downTo first) {
                val match = Match(index, attack - expected[index], bestBefore(index))
                var i = index + 1
                while (i < prefixes.size) {
                    if (better(match, prefixes[i])) prefixes[i] = match
                    i += i and -i
                }
            }
        }
        return bestBefore(expected.size)
    }
}
