package app.aipiano.review

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import app.aipiano.input.InputDisconnected
import app.aipiano.input.InputEvent
import app.aipiano.input.NoteEvent
import app.aipiano.input.NoteInputSource
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.aipiano.library.LibraryRepository
import app.aipiano.midi.Hand
import app.aipiano.settings.AppSettings
import app.aipiano.settings.InputSourceType
import app.aipiano.settings.PracticeHands
import app.aipiano.settings.SettingsRepository
import app.aipiano.transcribe.DetectedNote
import app.aipiano.transcribe.MidiWriter
import app.aipiano.ui.NoteTiming
import app.aipiano.ui.PlayerViewModel
import java.time.Duration
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

/**
 * Prüft Abspiel- und Wartemodus mit dem Beispielstück und simulierter Zeit.
 * Beispielstück: rechte Hand ab 0 ms alle 500 ms (E4 E4 F4 G4 | G4 F4 E4 D4 ...),
 * linke Hand je Takt ein Akkord (0 ms: C3 E3 G3, 2000 ms: G2 B2 D3, ...).
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
@LooperMode(LooperMode.Mode.PAUSED)
class PlayerViewModelReviewTest {

    private val app: Application = ApplicationProvider.getApplicationContext()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, condition: () -> Boolean) {
        repeat(600) {
            idle()
            if (condition()) return
            Thread.sleep(10)
        }
        fail("Zustand nicht erreicht: $what")
    }

    private fun advance(ms: Long) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
    }

    private fun createVm(settings: AppSettings, usb: NoteInputSource? = null): PlayerViewModel {
        runBlocking { SettingsRepository(app).save(settings) }
        val vm = if (usb == null) PlayerViewModel(app) else PlayerViewModel(app, usb)
        settle("Einstellungen übernommen") {
            val s = vm.state.value
            s.inputSource == settings.inputSource && s.waitMode == settings.waitMode &&
                s.chordsTogether == settings.chordsTogether && s.practiceHands == settings.practiceHands &&
                s.soundOn == settings.soundOn
        }
        vm.loadSample()
        settle("Beispiel geladen") { vm.state.value.song != null }
        return vm
    }

    private fun PlayerViewModel.tap(midi: Int) {
        onVirtualKey(midi, true); idle()
        onVirtualKey(midi, false); idle()
    }

    private fun PlayerViewModel.advanceUntilWaiting(maxMs: Long = 5000) {
        var t = 0L
        while (state.value.waitingForIds.isEmpty() && t < maxMs) {
            advance(16); t += 16
        }
        assertTrue("Stück hätte anhalten müssen, Position=${state.value.positionMs}", state.value.waitingForIds.isNotEmpty())
    }

    private fun PlayerViewModel.waitingKeys(): Set<Int> {
        val s = state.value
        return s.song!!.notes.filter { it.id in s.waitingForIds }.map { it.midi }.toSet()
    }

    private val base = AppSettings(
        inputSource = InputSourceType.VIRTUAL,
        waitMode = true,
        soundOn = false,
        chordsTogether = false,
        practiceHands = PracticeHands.BOTH,
    )

    @Test
    fun clockAdvancesWithSimulatedTime() {
        val vm = createVm(base.copy(waitMode = false))
        vm.play(); advance(1000)
        val pos = vm.state.value.positionMs
        assertTrue("Position nach 1 s: $pos", pos in 900.0..1100.0)
    }

    @Test
    fun waitModeHoldsAtFirstNoteOfSong() {
        val vm = createVm(base)
        vm.play(); advance(300)
        val s = vm.state.value
        assertTrue(
            "Erster Anschlag bei 0 ms (E4 + C-Dur-Akkord) wurde übersprungen: Position=${s.positionMs}, " +
                "wartet auf=${vm.waitingKeys()}",
            s.positionMs == 0.0 && s.waitingForIds.isNotEmpty(),
        )
    }

    @Test
    fun waitModeContinuesAfterCorrectNote() {
        val vm = createVm(base)
        vm.play()
        vm.advanceUntilWaiting()
        val waitingAt = vm.state.value.positionMs
        val keys = vm.waitingKeys()
        keys.forEach { vm.tap(it) }
        assertTrue("nach richtigem Ton noch wartend: ${vm.waitingKeys()}", vm.state.value.waitingForIds.isEmpty())
        advance(200)
        assertTrue("läuft nicht weiter", vm.state.value.positionMs > waitingAt)
        assertEquals(keys.size, vm.state.value.correctCount)
    }

    @Test
    fun heldKeyCannotCountForRepeatedNote() {
        for (hands in listOf(PracticeHands.RIGHT, PracticeHands.BOTH)) {
            val vm = createVm(base.copy(chordsTogether = true, practiceHands = hands))
            vm.play()
            vm.advanceUntilWaiting()
            val first = vm.waitingKeys()
            first.forEach { vm.onVirtualKey(it, true); idle() }
            assertEquals(first.size, vm.state.value.correctCount)
            assertTrue(vm.waitingKeys().isEmpty())

            vm.advanceUntilWaiting()
            assertEquals(setOf(64), vm.waitingKeys())
            vm.onVirtualKey(64, true); idle()
            assertEquals(first.size, vm.state.value.correctCount)
            assertEquals(setOf(64), vm.waitingKeys())
            vm.onVirtualKey(64, false); idle()
            vm.tap(64)
            assertEquals(first.size + 1, vm.state.value.correctCount)
            assertTrue(vm.waitingKeys().isEmpty())
            vm.pause()
        }
    }

    @Test
    fun consecutiveChordsRequireAnotherAttackOnTheirSharedKey() {
        val vm = createVm(base.copy(chordsTogether = true))
        val notes = listOf(
            DetectedNote(60, 0.0, 0.5, 90), DetectedNote(64, 0.0, 0.5, 90),
            DetectedNote(60, 0.5, 1.0, 90), DetectedNote(67, 0.5, 1.0, 90),
        )
        val example = LibraryRepository(app).addFile("Akkordfolge", MidiWriter.write(notes, "Akkordfolge"))
        vm.loadLibraryEntry(example.id)
        settle("Akkordfolge geladen") { vm.state.value.song?.name == "Akkordfolge" }
        vm.play()
        vm.advanceUntilWaiting()
        vm.onVirtualKey(60, true); idle()
        vm.onVirtualKey(64, true); idle()
        assertEquals(2, vm.state.value.correctCount)

        vm.advanceUntilWaiting()
        vm.onVirtualKey(67, true); idle()
        assertEquals(setOf(60, 67), vm.waitingKeys())
        assertEquals(2, vm.state.value.correctCount)
        vm.tap(70)
        assertEquals(2, vm.state.value.correctCount)
        vm.tap(60) // Ein doppeltes Note-On kann einen gehaltenen Ton nicht erneut zählen.
        assertEquals(2, vm.state.value.correctCount)
        vm.onVirtualKey(60, true); idle()
        assertTrue(vm.waitingKeys().isEmpty())
        assertEquals(4, vm.state.value.correctCount)
        vm.pause()
    }

    @Test
    fun wrongKeyIsCountedAndDoesNotRelease() {
        val vm = createVm(base)
        vm.play()
        vm.advanceUntilWaiting()
        vm.tap(30) // A1, kommt im Stück nicht vor
        assertEquals(1, vm.state.value.wrongCount)
        assertTrue(vm.state.value.waitingForIds.isNotEmpty())
    }

    @Test
    fun strictChordNeedsAllKeysHeldTogether() {
        val vm = createVm(base.copy(chordsTogether = true))
        vm.play()
        // bis zum G-Dur-Akkord bei 2000 ms (G2 B2 D3 + G4) vorspielen
        while (true) {
            vm.advanceUntilWaiting()
            if (vm.state.value.positionMs >= 2000.0) break
            vm.waitingKeys().forEach { vm.onVirtualKey(it, true) }
            idle()
            vm.waitingKeys().ifEmpty { null }
            vm.state.value.pressedKeys.forEach { vm.onVirtualKey(it, false) }
            idle()
        }
        val chord = vm.waitingKeys()
        assertEquals(setOf(43, 47, 50, 67), chord)

        // nacheinander drücken und loslassen: darf nicht reichen
        chord.forEach { vm.tap(it) }
        assertTrue("Akkord wurde ohne gleichzeitiges Halten akzeptiert", vm.state.value.waitingForIds.isNotEmpty())

        // alle gleichzeitig halten
        chord.forEach { vm.onVirtualKey(it, true); idle() }
        assertTrue("Akkord trotz Halten nicht akzeptiert", vm.state.value.waitingForIds.isEmpty())
    }

    @Test
    fun switchingHandsWhileWaitingDoesNotDeadlock() {
        val vm = createVm(base)
        vm.play()
        vm.advanceUntilWaiting() // Anfangsakkord bei 0 ms (C3 E3 G3 + E4)
        vm.waitingKeys().forEach { vm.tap(it) }
        vm.advanceUntilWaiting() // wartet auf E4 (rechte Hand) bei 500 ms
        assertEquals(setOf(64), vm.waitingKeys())

        runBlocking { SettingsRepository(app).save(base.copy(practiceHands = PracticeHands.LEFT)) }
        settle("Hand gewechselt") { vm.state.value.practiceHands == PracticeHands.LEFT }
        vm.tap(64) // genau die Taste, auf die gewartet wird
        advance(500)
        assertTrue(
            "Nach Wechsel auf 'nur links' hängt das Stück bei ${vm.state.value.positionMs} ms und " +
                "wartet weiter auf rechte Hand ${vm.waitingKeys()}",
            vm.state.value.waitingForIds.isEmpty(),
        )
    }

    @Test
    fun leavingWaitStartsScoringAtCurrentPosition() {
        val vm = createVm(base.copy(practiceHands = PracticeHands.RIGHT))
        vm.play()
        vm.tap(64)
        vm.advanceUntilWaiting()
        assertEquals(500.0, vm.state.value.positionMs, 0.0)
        runBlocking { SettingsRepository(app).save(base.copy(waitMode = false, practiceHands = PracticeHands.RIGHT)) }
        settle("Abspielmodus") { !vm.state.value.waitMode }
        assertTrue(vm.state.value.waitingForIds.isEmpty())
        vm.tap(64)
        advance(vm.state.value.song!!.durationMs)
        val right = vm.state.value.song!!.notes.filter { it.hand == Hand.RIGHT }
        val result = vm.state.value.practiceResult!!
        assertFalse(right[0].id in result.timingByNoteId)
        assertEquals(NoteTiming.ON_TIME, result.timingByNoteId[right[1].id])
    }

    @Test
    fun usbDisconnectReleasesHeldKeyAndNextAttackCounts() {
        val usb = object : NoteInputSource {
            override val events = MutableSharedFlow<InputEvent>(extraBufferCapacity = 8)
            override val status = MutableStateFlow("Test-Keyboard")
            override fun start() = Unit
            override fun stop() = Unit
        }
        val vm = createVm(base.copy(
            inputSource = InputSourceType.USB_MIDI, practiceHands = PracticeHands.RIGHT, chordsTogether = true,
        ), usb)
        settle("USB-Eingabe") { vm.state.value.inputStatus == "Test-Keyboard" }
        vm.play()
        fun send(event: InputEvent) { assertTrue(usb.events.tryEmit(event)); idle() }
        send(NoteEvent(64, 100, true, SystemClock.uptimeMillis()))
        vm.advanceUntilWaiting()
        assertEquals(1, vm.state.value.correctCount)
        send(InputDisconnected)
        assertTrue(vm.state.value.pressedKeys.isEmpty())
        send(NoteEvent(64, 100, true, SystemClock.uptimeMillis()))
        assertEquals(2, vm.state.value.correctCount)
        assertTrue(vm.state.value.waitingForIds.isEmpty())
        vm.pause()
    }

    @Test
    fun playModeRunsToEndAndStops() {
        val vm = createVm(base.copy(waitMode = false))
        vm.play(); advance(17_000)
        val s = vm.state.value
        assertFalse(s.playing)
        assertEquals(s.song!!.durationMs.toDouble(), s.positionMs, 0.5)
    }

    @Test
    fun halfTempoHalvesSpeed() {
        val vm = createVm(base.copy(waitMode = false, tempoPercent = 50))
        vm.play(); advance(1000)
        val pos = vm.state.value.positionMs
        assertTrue("Position bei 50 % nach 1 s: $pos", pos in 400.0..600.0)
    }

    @Test
    fun playModeCountsHitsInTime() {
        val vm = createVm(base.copy(waitMode = false))
        vm.play(); advance(500) // E4 bei 500 ms
        vm.tap(64)
        assertEquals(1, vm.state.value.correctCount)
        assertEquals(0, vm.state.value.wrongCount)
    }

    @Test
    fun oneAttackMatchesOnlyTheNearestOfTwoNotesInsideTheTimingWindow() {
        val vm = createVm(base.copy(waitMode = false, practiceHands = PracticeHands.RIGHT))
        val twoNotes = vm.state.value.song!!.notes.filter { it.hand == Hand.RIGHT }.take(2)
        assertEquals(twoNotes[0].midi, twoNotes[1].midi)
        vm.play()
        advance(240)
        vm.tap(twoNotes[0].midi)
        assertEquals(setOf(twoNotes[0].id), vm.state.value.hitNoteIds)
        advance(vm.state.value.song!!.durationMs)
        val timings = vm.state.value.practiceResult!!.timingByNoteId
        assertEquals(NoteTiming.LATE, timings[twoNotes[0].id])
        assertEquals(NoteTiming.MISSED, timings[twoNotes[1].id])
    }

    @Test
    fun playbackRatesTimingForSelectedHandAndRepeatsOnlyRecommendedSection() {
        val vm = createVm(base.copy(waitMode = false, practiceHands = PracticeHands.RIGHT, tempoPercent = 50))
        val song = vm.state.value.song!!
        val right = song.notes.filter { it.hand == Hand.RIGHT }
        vm.play()
        vm.tap(right[0].midi)
        advance(800) // Position 400 ms: 200 ms echte Spielzeit zu früh
        vm.tap(right[1].midi)
        advance(1408) // Position 1104 ms: 208 ms echte Spielzeit zu spät
        vm.tap(right[2].midi)
        advance(song.durationMs * 2)

        val result = vm.state.value.practiceResult!!
        assertEquals(right.map { it.id }.toSet(), result.timingByNoteId.keys)
        assertEquals(NoteTiming.ON_TIME, result.timingByNoteId[right[0].id])
        assertEquals(NoteTiming.EARLY, result.timingByNoteId[right[1].id])
        assertEquals(NoteTiming.LATE, result.timingByNoteId[right[2].id])
        assertEquals(NoteTiming.MISSED, result.timingByNoteId[right[3].id])
        assertEquals(3, vm.state.value.correctCount)

        val section = result.sectionToRepeat!!
        assertTrue(section.startMs > 0)
        vm.repeatPracticeSection()
        assertEquals(section.startMs.toDouble(), vm.state.value.positionMs, 0.0)
        assertEquals(PracticeHands.RIGHT, vm.state.value.practiceHands)
        assertEquals(50, vm.state.value.tempoPercent)
        assertEquals(0, vm.state.value.correctCount)
        assertEquals(0, vm.state.value.wrongCount)
        advance((section.endMs - section.startMs) * 2 + 16)
        val repeated = vm.state.value
        assertFalse(repeated.playing)
        assertEquals(section.endMs.toDouble(), repeated.positionMs, 0.0)
        assertEquals(
            right.filter { it.startMs in section.startMs until section.endMs }.map { it.id }.toSet(),
            repeated.practiceResult!!.timingByNoteId.keys,
        )
        assertTrue(repeated.practiceResult.timingByNoteId.values.all { it == NoteTiming.MISSED })
        vm.play()
        assertEquals(0.0, vm.state.value.positionMs, 0.0)
        assertTrue(vm.state.value.hitNoteIds.isEmpty())
        vm.pause()
    }

    /** Übungsmodus "nur links": das Stück wartet nur auf linke Töne, rechte Töne laufen mit. */
    @Test
    fun practiceLeftHandWaitsOnlyForLeftHand() {
        val vm = createVm(base.copy(practiceHands = PracticeHands.LEFT))
        vm.play()
        vm.advanceUntilWaiting() // Anfangsakkord C3 E3 G3, E4 der rechten Hand wird nicht verlangt
        assertEquals(setOf(48, 52, 55), vm.waitingKeys())
        vm.waitingKeys().forEach { vm.tap(it) }
        vm.advanceUntilWaiting() // nächster linker Akkord bei 2000 ms
        assertEquals(setOf(43, 47, 50), vm.waitingKeys())
    }

    /** Schritt-Modus: Die Zeit geht nur mit richtigen Anschlägen weiter, falsche Tasten bewegen nichts. */
    @Test
    fun stepModeAdvancesOnlyOnCorrectKeys() {
        val vm = createVm(base.copy(waitMode = true, stepMode = true, chordsTogether = false))
        vm.play()
        advance(200)
        assertEquals(0.0, vm.state.value.positionMs, 0.0)
        assertEquals(setOf(48, 52, 55, 64), vm.waitingKeys())

        vm.tap(30) // A1, kommt nicht vor
        advance(200)
        assertEquals("falsche Taste darf nichts bewegen", 0.0, vm.state.value.positionMs, 0.0)

        vm.waitingKeys().forEach { vm.tap(it) }
        advance(100)
        assertEquals("nach richtigen Tasten zur nächsten Note (500 ms)", 500.0, vm.state.value.positionMs, 0.0)
        assertEquals(setOf(64), vm.waitingKeys())
    }
}
