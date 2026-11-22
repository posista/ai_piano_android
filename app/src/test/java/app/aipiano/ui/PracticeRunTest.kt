package app.aipiano.ui

import app.aipiano.midi.Hand
import app.aipiano.midi.SongNote
import org.junit.Assert.assertEquals
import org.junit.Test

class PracticeRunTest {
    private fun note(id: Int, at: Long) = SongNote(id, 60, at, at + 100, 90, 0, Hand.RIGHT)

    @Test
    fun alignsRapidRepeatedNotesWithoutLosingTheSecondAttack() {
        val run = PracticeRun(listOf(note(1, 1000), note(2, 1200)), PracticeSection(0, 2000))
        run.resume(1000, 0.0, 100)
        run.record(60, 2110)
        run.record(60, 2400)
        val result = run.result()
        assertEquals(mapOf(1 to NoteTiming.LATE, 2 to NoteTiming.LATE), result.timingByNoteId)
        assertEquals(0, result.unmatchedAttacks)
    }

    @Test
    fun delayedAttackUsesCaptureTimeAcrossTempoChange() {
        val run = PracticeRun(listOf(note(1, 950), note(2, 1050)), PracticeSection(0, 2000))
        run.resume(1000, 0.0, 100)
        run.changeTempo(2000, 50)
        // Erfasst vor dem Tempowechsel, zugestellt erst danach.
        run.record(60, 1950)
        run.record(60, 2100)
        assertEquals(mapOf(1 to NoteTiming.ON_TIME, 2 to NoteTiming.ON_TIME), run.result().timingByNoteId)
    }

    @Test
    fun pauseDoesNotCountAsPlayingTime() {
        val run = PracticeRun(listOf(note(1, 1000)), PracticeSection(0, 2000))
        run.resume(1000, 0.0, 100)
        run.pause(1500)
        run.resume(5000, 500.0, 100)
        run.record(60, 5500)
        assertEquals(NoteTiming.ON_TIME, run.result().timingByNoteId[1])
    }
}
