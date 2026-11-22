package app.aipiano.ui

import android.app.Application
import android.net.Uri
import android.os.SystemClock
import android.provider.OpenableColumns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.aipiano.audio.NoteSynth
import app.aipiano.audio.hasRecordAudioPermission
import app.aipiano.input.InputDisconnected
import app.aipiano.input.MicrophoneInputSource
import app.aipiano.input.MidiUsbInputSource
import app.aipiano.input.NoteEvent
import app.aipiano.input.NoteInputSource
import app.aipiano.input.VirtualKeyboardInputSource
import app.aipiano.library.LibraryNames
import app.aipiano.library.LibraryRepository
import app.aipiano.midi.MidiParser
import app.aipiano.midi.Song
import app.aipiano.midi.SongNote
import app.aipiano.settings.AppSettings
import app.aipiano.settings.InputSourceType
import app.aipiano.settings.PracticeHands
import app.aipiano.settings.SettingsRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val SAMPLE_ASSET = "samples/ode_an_die_freude.mid"
private const val FRAME_MS = 16L
/** Dauer, wie lange eine falsche Taste rot markiert bleibt. */
private const val WRONG_FLASH_MS = 400L

data class PlayerUiState(
    val song: Song? = null,
    /** Aktuelle Position im Stück in Millisekunden. */
    val positionMs: Double = 0.0,
    val playing: Boolean = false,
    val tempoPercent: Int = 100,
    val practiceHands: PracticeHands = PracticeHands.BOTH,
    val waitMode: Boolean = true,
    val stepMode: Boolean = false,
    val micSensitivity: Float = 0.6f,
    val soundOn: Boolean = true,
    val chordsTogether: Boolean = true,
    val otherHandSound: Boolean = true,
    val inputSource: InputSourceType = InputSourceType.USB_MIDI,
    val inputStatus: String = "",
    /** Ids der Noten, die richtig gespielt wurden (werden grün). */
    val hitNoteIds: Set<Int> = emptySet(),
    /** Noten, auf die im Wartemodus gerade gewartet wird. Solange nicht leer, steht das Stück. */
    val waitingForIds: Set<Int> = emptySet(),
    /** Tasten, die gerade gedrückt sind. */
    val pressedKeys: Set<Int> = emptySet(),
    /** Tasten, die kurz rot markiert sind, weil sie falsch waren. */
    val wrongKeys: Set<Int> = emptySet(),
    val correctCount: Int = 0,
    val wrongCount: Int = 0,
    val error: String? = null,
    val practiceResult: PracticeResult? = null,
)

internal fun Song.hasPracticeChords(hands: PracticeHands, section: PracticeSection? = null): Boolean =
    notes.asSequence()
        .filter { hands.includes(it.hand) && (section == null || it.startMs in section.startMs until section.endMs) }
        .groupBy { it.startMs }
        .values.any { notesAtStart -> notesAtStart.distinctBy { it.midi }.size > 1 }

/**
 * Hält das geladene Stück, die Wiedergabeposition, den Wartemodus, die Tonausgabe und die
 * Auswertung der Eingabe. Die UI beobachtet nur [state] (MVVM).
 */
class PlayerViewModel internal constructor(
    application: Application,
    private val usbSource: NoteInputSource,
) : AndroidViewModel(application) {
    constructor(application: Application) : this(application, MidiUsbInputSource(application))

    private val settingsRepository = SettingsRepository(application)
    private val libraryRepository = LibraryRepository(application)
    private val virtualSource = VirtualKeyboardInputSource()
    private val micSource = MicrophoneInputSource { _state.value.micSensitivity }
    private val synth = NoteSynth()

    private var activeSource: NoteInputSource? = null
    private var activeType: InputSourceType? = null
    private val sourceJobs = mutableListOf<Job>()
    private var clockJob: Job? = null
    private var practiceRun: PracticeRun? = null
    private var repeatSection: PracticeSection? = null

    /** Zeitpunkte (ms), an denen geübte Noten beginnen. Der Wartemodus hält dort an. */
    private var checkpoints = LongArray(0)
    /** Letzter Haltepunkt, der bereits behandelt wurde (-1 = noch keiner). */
    private var consumedMs = -1L
    private var heldBeforeCheckpoint = emptySet<Int>()
    /** Index der nächsten Note des Stücks, die klingen kann (Noten sind nach Startzeit sortiert). */
    private var nextSoundIndex = 0
    /** Noten des Stücks, die gerade vom Synthesizer klingen. */
    private val songSounding = mutableListOf<SongNote>()

    private val _state = MutableStateFlow(PlayerUiState())
    val state: StateFlow<PlayerUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            settingsRepository.settings.collect { applySettings(it) }
        }
    }

    private fun applySettings(settings: AppSettings) {
        val previous = _state.value
        val modeChanged = previous.waitMode != settings.waitMode || previous.stepMode != settings.stepMode
        val handsChanged = previous.practiceHands != settings.practiceHands
        if (!modeChanged && !handsChanged && previous.tempoPercent != settings.tempoPercent) {
            practiceRun?.changeTempo(SystemClock.uptimeMillis(), settings.tempoPercent)
        }
        _state.update {
            it.copy(
                tempoPercent = settings.tempoPercent,
                practiceHands = settings.practiceHands,
                waitMode = settings.waitMode,
                stepMode = settings.stepMode,
                micSensitivity = settings.micSensitivity,
                soundOn = settings.soundOn,
                chordsTogether = settings.chordsTogether,
                otherHandSound = settings.otherHandSound,
                inputSource = settings.inputSource,
            )
        }
        refreshCheckpoints(_state.value.song, settings.practiceHands)

        if (modeChanged || (handsChanged && !settings.waitMode)) {
            practiceRun = null
            repeatSection = null
            consumedMs = -1L
            _state.update {
                it.copy(
                    waitingForIds = emptySet(),
                    hitNoteIds = emptySet(),
                    correctCount = 0,
                    wrongCount = 0,
                    wrongKeys = emptySet(),
                    practiceResult = null,
                )
            }
            if (previous.playing) play()
        }

        // Wartet das Stück auf Noten, die nach einem Handwechsel nicht mehr geübt werden, gibt es sie frei.
        val song = _state.value.song
        val waiting = _state.value.waitingForIds
        if (song != null && waiting.isNotEmpty()) {
            val stillPracticed = song.notes
                .filter { it.id in waiting && settings.practiceHands.includes(it.hand) }
                .map { it.id }
                .toSet()
            if (stillPracticed.size != waiting.size) {
                _state.update { it.copy(waitingForIds = stillPracticed) }
            }
        }

        if (settings.inputSource != activeType) switchSource(settings.inputSource)
        updateSynth(settings.soundOn && settings.inputSource != InputSourceType.MICROPHONE)
    }

    /**
     * Schaltet den Synthesizer ein oder aus. Mit dem Mikrofon bleibt er aus, weil das Mikrofon
     * sonst die eigene Ausgabe der App hören und falsch auswerten würde.
     */
    private fun updateSynth(on: Boolean) {
        if (on) {
            synth.start()
        } else {
            stopSongSound()
            synth.stop()
        }
    }

    private fun refreshCheckpoints(song: Song?, hands: PracticeHands) {
        checkpoints = song?.notes
            ?.filter { hands.includes(it.hand) }
            ?.map { it.startMs }
            ?.distinct()
            ?.sorted()
            ?.toLongArray()
            ?: LongArray(0)
    }

    /** Erster Haltepunkt, der nach [afterMs] liegt. */
    private fun nextCheckpointAfter(afterMs: Long): Long? {
        var low = 0
        var high = checkpoints.size
        while (low < high) {
            val mid = (low + high) ushr 1
            if (checkpoints[mid] <= afterMs) low = mid + 1 else high = mid
        }
        return checkpoints.getOrNull(low)
    }

    private fun switchSource(type: InputSourceType) {
        activeSource?.stop()
        sourceJobs.forEach { it.cancel() }
        sourceJobs.clear()
        releaseInputKeys()
        activeType = type

        val source = when (type) {
            InputSourceType.USB_MIDI -> usbSource
            InputSourceType.VIRTUAL -> virtualSource
            // Ohne Berechtigung wird nie aufgenommen
            InputSourceType.MICROPHONE ->
                if (getApplication<Application>().hasRecordAudioPermission()) micSource else null
        }
        activeSource = source
        if (source == null) {
            val message = if (type == InputSourceType.MICROPHONE) {
                "Mikrofon: keine Berechtigung. In den Einstellungen erlauben."
            } else {
                "Keine Eingabequelle aktiv"
            }
            _state.update { it.copy(inputStatus = message) }
            return
        }

        source.start()
        sourceJobs += viewModelScope.launch {
            source.status.collect { text -> _state.update { it.copy(inputStatus = text) } }
        }
        sourceJobs += viewModelScope.launch {
            source.events.collect { event ->
                when (event) {
                    InputDisconnected -> releaseInputKeys()
                    is NoteEvent -> handleNote(event)
                }
            }
        }
    }

    /** Wird von der Bildschirmtastatur aufgerufen (nur wirksam, wenn diese Quelle aktiv ist). */
    fun onVirtualKey(midi: Int, down: Boolean) {
        if (activeType == InputSourceType.VIRTUAL) virtualSource.press(midi, down)
    }

    private fun releaseInputKeys() {
        _state.value.pressedKeys.forEach { synth.noteOff("user-$it") }
        heldBeforeCheckpoint = emptySet()
        _state.update { it.copy(pressedKeys = emptySet()) }
    }

    private fun handleNote(event: NoteEvent) {
        if (event.isOn && event.midi in _state.value.pressedKeys) return

        // Gespielte Taste sofort hörbar machen, unabhängig von der Auswertung
        val soundKey = "user-${event.midi}"
        if (event.isOn) synth.noteOn(soundKey, event.midi, event.velocity) else synth.noteOff(soundKey)

        val current = _state.value
        if (!event.isOn) {
            heldBeforeCheckpoint -= event.midi
            _state.update { it.copy(pressedKeys = it.pressedKeys - event.midi) }
            return
        }
        val heldAfter = current.pressedKeys + event.midi
        val song = current.song
        if (song == null || (!current.waitMode && practiceRun?.accepts(event.timestampMs) != true)) {
            _state.update { it.copy(pressedKeys = heldAfter) }
            return
        }

        // Akkordtöne gleichzeitig: nur mit USB-MIDI oder Bildschirmtasten (Mikrofon hört nur einen Ton)
        val strictChords = current.chordsTogether && current.inputSource != InputSourceType.MICROPHONE
        if (strictChords && current.waitingForIds.isNotEmpty()) {
            handleChordKey(song, current, event.midi, heldAfter)
            return
        }

        val match = if (current.waitMode) {
            song.notes.firstOrNull { it.id in current.waitingForIds && it.midi == event.midi }?.id
        } else {
            practiceRun?.record(event.midi, event.timestampMs)
        }
        if (match != null) {
            _state.update {
                it.copy(
                    hitNoteIds = it.hitNoteIds + match,
                    waitingForIds = it.waitingForIds - match,
                    pressedKeys = heldAfter,
                    correctCount = it.correctCount + 1,
                )
            }
        } else {
            flashWrong(event.midi, heldAfter)
        }
    }

    /**
     * Wartet auf einen Akkord: Erst wenn alle geforderten Tasten gleichzeitig gehalten werden,
     * gilt der Anschlag als richtig. Einzelne Töne werden nicht gezählt.
     */
    private fun handleChordKey(song: Song, current: PlayerUiState, midi: Int, heldAfter: Set<Int>) {
        val pending = song.notes.filter { it.id in current.waitingForIds }
        val pendingKeys = pending.map { it.midi }.toSet()
        if (midi !in pendingKeys) {
            flashWrong(midi, heldAfter)
            return
        }
        if ((heldAfter - heldBeforeCheckpoint).containsAll(pendingKeys)) {
            val hits = pending.distinctBy { it.midi }.map { it.id }.toSet()
            // Bei überlappenden Stimmen mit gleicher Tonhöhe ist ein weiterer Anschlag nötig.
            heldBeforeCheckpoint = heldAfter
            _state.update {
                it.copy(
                    hitNoteIds = it.hitNoteIds + hits,
                    waitingForIds = it.waitingForIds - hits,
                    pressedKeys = heldAfter,
                    correctCount = it.correctCount + hits.size,
                )
            }
        } else {
            // Richtiger Ton, aber noch nicht alle gleichzeitig: nur als gedrückt anzeigen
            _state.update { it.copy(pressedKeys = heldAfter) }
        }
    }

    private fun flashWrong(midi: Int, pressedAfter: Set<Int>) {
        _state.update {
            it.copy(
                wrongKeys = it.wrongKeys + midi,
                pressedKeys = pressedAfter,
                wrongCount = it.wrongCount + 1,
            )
        }
        viewModelScope.launch {
            delay(WRONG_FLASH_MS)
            _state.update { it.copy(wrongKeys = it.wrongKeys - midi) }
        }
    }

    /** Öffnet eine Datei und legt sie zusätzlich in der Bibliothek ab. */
    fun loadSong(uri: Uri) {
        val name = LibraryNames.cleanFileName(displayName(uri))
        loadFrom(name, persist = true) {
            getApplication<Application>().contentResolver.openInputStream(uri)?.use { it.readBytes() }
                ?: throw IllegalArgumentException("Die Datei konnte nicht geöffnet werden.")
        }
    }

    /** Lädt ein Stück aus der Bibliothek. */
    fun loadLibraryEntry(id: String) {
        val title = libraryRepository.list().firstOrNull { it.id == id }?.title ?: LibraryNames.DEFAULT_TITLE
        loadFrom(title, persist = false) {
            libraryRepository.readMidi(id)
                ?: throw IllegalArgumentException("Für dieses Stück ist noch keine MIDI-Datei hinterlegt.")
        }
    }

    /** Anzeigename der Datei laut Speicher-Anbieter (z. B. "Ode an die Freude.mid"). */
    private fun displayName(uri: Uri): String? {
        val cursor = getApplication<Application>().contentResolver
            .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        cursor?.use {
            if (it.moveToFirst()) return it.getString(0)
        }
        return uri.lastPathSegment
    }

    fun loadSample() {
        loadFrom("Ode an die Freude", persist = false) {
            getApplication<Application>().assets.open(SAMPLE_ASSET).use { it.readBytes() }
        }
    }

    private fun loadFrom(name: String, persist: Boolean, read: () -> ByteArray) {
        viewModelScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val bytes = read()
                    MidiParser.parse(bytes, name) to bytes
                }
            }
            result.getOrNull()?.let { (_, bytes) ->
                if (persist) withContext(Dispatchers.IO) { libraryRepository.addFile(name, bytes) }
            }
            result.map { it.first }
                .onSuccess { song ->
                    restart()
                    refreshCheckpoints(song, _state.value.practiceHands)
                    resetSoundTo(song, 0.0)
                    _state.update { it.copy(song = song, error = null) }
                }
                .onFailure { error ->
                    _state.update { it.copy(error = error.message ?: "Die Datei konnte nicht geladen werden.") }
                }
        }
    }

    fun togglePlay() {
        if (_state.value.playing) pause() else play()
    }

    fun play() {
        val song = _state.value.song ?: return
        if (_state.value.positionMs >= (repeatSection?.endMs ?: song.durationMs)) restart()
        val current = _state.value
        if (!current.waitMode && practiceRun == null) {
            val range = repeatSection ?: PracticeSection(current.positionMs.toLong(), song.durationMs)
            practiceRun = PracticeRun(song.notes.filter { current.practiceHands.includes(it.hand) }, range, song.measures)
            _state.update { it.copy(practiceResult = null) }
        }
        val startedAt = SystemClock.uptimeMillis()
        practiceRun?.resume(startedAt, current.positionMs, current.tempoPercent)
        _state.update { it.copy(playing = true) }
        clockJob?.cancel()
        advance(0.0, startedAt)
        if (!_state.value.playing) return
        clockJob = viewModelScope.launch {
            var last = SystemClock.uptimeMillis()
            while (isActive) {
                delay(FRAME_MS)
                val now = SystemClock.uptimeMillis()
                val deltaMs = (now - last).toDouble()
                last = now
                advance(deltaMs, now)
            }
        }
    }

    fun pause() {
        val now = SystemClock.uptimeMillis()
        val current = _state.value
        val position = if (current.playing) practiceRun?.positionAt(now) else null
        practiceRun?.pause(now)
        clockJob?.cancel()
        clockJob = null
        stopSongSound()
        _state.update {
            it.copy(playing = false, positionMs = position?.coerceAtMost(
                (repeatSection?.endMs ?: it.song?.durationMs ?: Long.MAX_VALUE).toDouble(),
            ) ?: it.positionMs)
        }
    }

    fun restart() {
        pause()
        practiceRun = null
        repeatSection = null
        val song = _state.value.song
        consumedMs = -1L
        resetSoundTo(song, 0.0)
        _state.update {
            it.copy(
                positionMs = 0.0,
                practiceResult = null,
                wrongKeys = emptySet(),
                hitNoteIds = emptySet(),
                waitingForIds = emptySet(),
                correctCount = 0,
                wrongCount = 0,
            )
        }
    }

    fun dismissPracticeResult() {
        _state.update { it.copy(practiceResult = null) }
    }

    fun repeatPracticeSection() {
        val section = _state.value.practiceResult?.sectionToRepeat ?: return
        restart()
        repeatSection = section
        val start = section.startMs.toDouble()
        resetSoundTo(_state.value.song, start)
        _state.update { it.copy(positionMs = start) }
        play()
    }

    /**
     * Tempo in Prozent (50 bis 150). Während des Ziehens nur im Zustand, gespeichert wird
     * erst beim Loslassen über [saveTempo]. So schreibt der Regler nicht bei jeder Bewegung.
     */
    fun setTempo(percent: Int) {
        val tempo = percent.coerceIn(50, 150)
        if (tempo == _state.value.tempoPercent) return
        practiceRun?.changeTempo(SystemClock.uptimeMillis(), tempo)
        _state.update { it.copy(tempoPercent = tempo) }
    }

    fun saveTempo() {
        val value = _state.value.tempoPercent
        viewModelScope.launch {
            settingsRepository.save(settingsRepository.settings.first().copy(tempoPercent = value))
        }
    }

    /** Schaltet die Modi der Reihe nach durch: Abspielen → Warten → Schritt → Abspielen. */
    fun cycleMode() {
        viewModelScope.launch {
            val current = settingsRepository.settings.first()
            val next = when {
                !current.waitMode -> current.copy(waitMode = true, stepMode = false)
                !current.stepMode -> current.copy(stepMode = true)
                else -> current.copy(waitMode = false, stepMode = false)
            }
            settingsRepository.save(next)
        }
    }

    /** Übungsmodus wählen: beide Hände, nur links oder nur rechts. Wird gespeichert. */
    fun setPracticeHands(hands: PracticeHands) {
        viewModelScope.launch {
            settingsRepository.save(settingsRepository.settings.first().copy(practiceHands = hands))
        }
    }

    /** Schaltet die Hörbarkeit der nicht geübten Hand an oder aus und speichert die Wahl. */
    fun toggleOtherHandSound() {
        viewModelScope.launch {
            val current = settingsRepository.settings.first()
            settingsRepository.save(current.copy(otherHandSound = !current.otherHandSound))
        }
    }

    /** Schaltet die Tonausgabe an oder aus und speichert die Wahl. */
    fun toggleSound() {
        viewModelScope.launch {
            val current = settingsRepository.settings.first()
            settingsRepository.save(current.copy(soundOn = !current.soundOn))
        }
    }

    /**
     * App verlässt den Vordergrund: Wiedergabe anhalten, Ton aus, Mikrofon freigeben,
     * damit keine Aufnahme im Hintergrund weiterläuft.
     */
    fun onAppStopped() {
        pause()
        if (activeType == InputSourceType.MICROPHONE) {
            micSource.stop()
            releaseInputKeys()
        }
        updateSynth(false)
    }

    /** App kommt zurück in den Vordergrund: Ton und Mikrofon wieder einschalten, falls gewählt. */
    fun onAppStarted() {
        val current = _state.value
        updateSynth(current.soundOn && current.inputSource != InputSourceType.MICROPHONE)
        if (activeType == InputSourceType.MICROPHONE && getApplication<Application>().hasRecordAudioPermission()) {
            micSource.start()
        }
    }

    private fun advance(deltaMs: Double, uptime: Long) {
        val current = _state.value
        val song = current.song ?: return
        // Im Wartemodus steht das Stück, bis alle Töne des aktuellen Anschlags gespielt sind
        if (current.waitingForIds.isNotEmpty()) return

        val next = practiceRun?.positionAt(uptime) ?: (current.positionMs + deltaMs * current.tempoPercent / 100.0)

        if (current.waitMode) {
            var checkpoint = nextCheckpointAfter(consumedMs)
            // Haltepunkte, die schon vorbei sind (z. B. nach Wechsel in den Wartemodus), nicht nachholen
            while (checkpoint != null && checkpoint < current.positionMs - 1.0) {
                consumedMs = checkpoint
                checkpoint = nextCheckpointAfter(consumedMs)
            }
            // Schritt-Modus: keine Wartezeit, nach dem letzten Haltepunkt ist das Stück zu Ende
            if (checkpoint == null && current.stepMode) {
                pause()
                return
            }
            if (checkpoint != null && (current.stepMode || next >= checkpoint)) {
                consumedMs = checkpoint
                val notes = song.notes.filter {
                    it.startMs == checkpoint && current.practiceHands.includes(it.hand) && it.id !in current.hitNoteIds
                }
                val pendingIds = notes.map { it.id }.toSet()
                heldBeforeCheckpoint = current.pressedKeys
                _state.update {
                    it.copy(positionMs = checkpoint.toDouble(), waitingForIds = pendingIds)
                }
                updateSongSound(song, checkpoint.toDouble(), current)
                return
            }
        }

        val end = repeatSection?.endMs ?: song.durationMs
        if (next >= end) {
            val result = practiceRun?.result()
            pause()
            practiceRun = null
            _state.update {
                if (result == null) it.copy(positionMs = end.toDouble())
                else {
                    val hits = result.timingByNoteId.filterValues { timing -> timing != NoteTiming.MISSED }.keys
                    it.copy(
                        positionMs = end.toDouble(), practiceResult = result, hitNoteIds = hits,
                        correctCount = hits.size, wrongCount = result.unmatchedAttacks,
                    )
                }
            }
        } else {
            _state.update { it.copy(positionMs = next) }
            updateSongSound(song, next, current)
        }
    }

    /**
     * Lässt die Noten des Stücks klingen, die das Programm selbst spielt: im Abspielmodus alle,
     * im Wartemodus nur die nicht geübte Hand.
     */
    private fun updateSongSound(song: Song, positionMs: Double, current: PlayerUiState) {
        while (nextSoundIndex < song.notes.size && song.notes[nextSoundIndex].startMs <= positionMs) {
            val note = song.notes[nextSoundIndex]
            nextSoundIndex++
            // Geübte Noten klingen nur im Abspielmodus, die andere Hand nur wenn "andere Hand hörbar" an ist
            val audible = if (current.practiceHands.includes(note.hand)) {
                !current.waitMode
            } else {
                current.otherHandSound
            }
            if (audible) {
                synth.noteOn("song-${note.id}", note.midi, note.velocity)
                songSounding += note
            }
        }
        val iterator = songSounding.iterator()
        while (iterator.hasNext()) {
            val note = iterator.next()
            if (note.endMs <= positionMs) {
                synth.noteOff("song-${note.id}")
                iterator.remove()
            }
        }
    }

    private fun stopSongSound() {
        songSounding.forEach { synth.noteOff("song-${it.id}") }
        songSounding.clear()
    }

    private fun resetSoundTo(song: Song?, positionMs: Double) {
        stopSongSound()
        nextSoundIndex = song?.notes?.indexOfFirst { it.startMs >= positionMs }
            ?.takeIf { it >= 0 }
            ?: (song?.notes?.size ?: 0)
    }

    override fun onCleared() {
        activeSource?.stop()
        synth.stop()
        super.onCleared()
    }
}
