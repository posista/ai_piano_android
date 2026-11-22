package app.aipiano.ui

import android.app.Application
import android.net.Uri
import android.os.SystemClock
import android.provider.OpenableColumns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.aipiano.audio.NoteSynth
import app.aipiano.library.LibraryEntry
import app.aipiano.library.LibraryNames
import app.aipiano.library.LibraryRepository
import app.aipiano.library.YouTubeTitle
import app.aipiano.library.Source
import app.aipiano.midi.MidiParser
import app.aipiano.midi.Song
import app.aipiano.score.ScoreImporter
import app.aipiano.score.ScoreReader
import app.aipiano.transcribe.AudioDecoder
import app.aipiano.transcribe.MidiWriter
import app.aipiano.transcribe.SpectralTranscriber
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class ImportPreview(
    val fileName: String,
    val song: Song,
    val source: Source,
    val processedPages: Int? = null,
    val totalPages: Int? = null,
    internal val midi: ByteArray,
) {
    val pageSummary: String?
        get() = totalPages?.let {
            "$processedPages von $it Seiten verarbeitet · ${it - requireNotNull(processedPages)} ausgelassen"
        }
}

/** Verwaltung der Bibliothek: Dateien hinzufügen, YouTube-Links anlegen, MIDI zuordnen, löschen. */
class LibraryViewModel(application: Application) : AndroidViewModel(application) {

    private val repository = LibraryRepository(application)

    private val _entries = MutableStateFlow<List<LibraryEntry>>(emptyList())
    val entries: StateFlow<List<LibraryEntry>> = _entries.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message.asStateFlow()

    private val _preview = MutableStateFlow<ImportPreview?>(null)
    val preview = _preview.asStateFlow()
    private val _importBusy = MutableStateFlow(false)
    val importBusy = _importBusy.asStateFlow()
    private val _previewPlaying = MutableStateFlow(false)
    val previewPlaying = _previewPlaying.asStateFlow()
    private var previewJob: Job? = null
    private var recognitionJob: Job? = null
    private val _canCancelRecognition = MutableStateFlow(false)
    val canCancelRecognition = _canCancelRecognition.asStateFlow()

    init {
        refresh()
    }

    private fun refresh() {
        viewModelScope.launch {
            _entries.value = withContext(Dispatchers.IO) { repository.list() }
        }
    }

    fun importFile(uri: Uri) {
        viewModelScope.launch {
            val name = LibraryNames.cleanFileName(displayName(uri))
            val ok = withContext(Dispatchers.IO) {
                runCatching {
                    val bytes = getApplication<Application>().contentResolver.openInputStream(uri)
                        ?.use { it.readBytes() } ?: error("Datei nicht lesbar")
                    repository.addFile(name, bytes)
                }.isSuccess
            }
            _message.value = if (ok) "„$name“ zur Bibliothek hinzugefügt." else "Die Datei konnte nicht gelesen werden."
            refresh()
        }
    }

    fun convertAudio(uri: Uri) = recognizeImport(uri, Source.CONVERTED)

    fun importScore(uri: Uri) = recognizeImport(uri, Source.SCORE)

    private fun recognizeImport(uri: Uri, source: Source) {
        if (_importBusy.value || _preview.value != null) return
        _importBusy.value = true
        _message.value = "Erkennung läuft … Das kann bei langen Dateien dauern."
        _canCancelRecognition.value = true
        recognitionJob = viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val pending = withContext(Dispatchers.Default) {
                    val checkCancelled: () -> Unit = { ensureActive() }
                    val fileName = displayName(uri) ?: LibraryNames.DEFAULT_TITLE
                    val title = LibraryNames.stripAnyExtension(LibraryNames.cleanFileName(fileName))
                    val loaded = if (source == Source.SCORE) {
                        val app = getApplication<Application>()
                        ScoreImporter.load(app, uri, app.contentResolver.getType(uri), fileName, checkCancelled)
                    } else null
                    val notes = if (loaded != null) {
                        ScoreReader.read(loaded.pages, checkCancelled)
                    } else {
                        val audio = AudioDecoder.decode(getApplication(), uri, checkCancelled)
                        SpectralTranscriber().transcribe(audio.samples, audio.sampleRate, checkCancelled)
                    }
                    checkCancelled()
                    check(notes.isNotEmpty()) { "Es wurden keine Noten erkannt." }
                    val midi = MidiWriter.write(notes, title)
                    ImportPreview(
                        fileName, MidiParser.parse(midi, title), source,
                        loaded?.pages?.size, loaded?.pdfPageCount, midi,
                    )
                }
                _message.value = null
                _preview.value = pending
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                _message.value = "Erkennung fehlgeschlagen: ${error.message ?: "Datei konnte nicht gelesen werden."}"
            } finally {
                _canCancelRecognition.value = false
                _importBusy.value = false
                recognitionJob = null
            }
        }
    }

    fun cancelRecognition() {
        if (!_canCancelRecognition.value) return
        _canCancelRecognition.value = false
        _message.value = "Erkennung abgebrochen."
        recognitionJob?.cancel()
    }

    fun cancelImport() {
        if (_importBusy.value) return
        stopPreview()
        _preview.value = null
    }

    fun confirmImport() {
        val pending = _preview.value ?: return
        if (_importBusy.value) return
        _importBusy.value = true
        stopPreview()
        viewModelScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    runCatching {
                        if (pending.source == Source.SCORE) repository.addScore(pending.song.name, pending.midi)
                        else repository.addConverted(pending.song.name, pending.midi)
                    }
                }
                result.onSuccess {
                    _preview.value = null
                    _message.value = "„${it.title}“ zur Bibliothek hinzugefügt."
                    refresh()
                }.onFailure {
                    _message.value = "Die Übung konnte nicht gespeichert werden."
                }
            } finally {
                _importBusy.value = false
            }
        }
    }

    fun togglePreview() {
        if (_previewPlaying.value) {
            stopPreview()
            return
        }
        val song = _preview.value?.song ?: return
        if (_importBusy.value) return
        _previewPlaying.value = true
        previewJob = viewModelScope.launch {
            val synth = NoteSynth()
            try {
                synth.start()
                val starts = song.notes.groupBy { it.startMs }
                val ends = song.notes.groupBy { it.endMs }
                val start = SystemClock.uptimeMillis()
                for (time in (starts.keys + ends.keys).sorted()) {
                    delay(time - (SystemClock.uptimeMillis() - start))
                    ends[time].orEmpty().forEach { synth.noteOff("preview-${it.id}") }
                    starts[time].orEmpty().forEach { synth.noteOn("preview-${it.id}", it.midi, it.velocity) }
                }
            } catch (error: IllegalStateException) {
                _message.value = "Die Vorschau konnte nicht abgespielt werden."
            } finally {
                synth.stop()
                _previewPlaying.value = false
            }
        }
    }

    fun stopPreview() {
        previewJob?.cancel()
        previewJob = null
    }

    /** Legt einen YouTube-Link an. Der Titel kommt von YouTube (oEmbed). Die Tonspur wird nicht geladen. */
    fun addYouTubeLink(raw: String) {
        val id = LibraryNames.youtubeVideoId(raw)
        if (id == null) {
            _message.value = "Das ist kein gültiger YouTube-Link."
            return
        }
        val url = LibraryNames.canonicalYouTubeUrl(id)
        viewModelScope.launch {
            val title = withContext(Dispatchers.IO) {
                runCatching { YouTubeTitle.fetch(url) }.getOrNull()
            } ?: "YouTube-Video $id"
            withContext(Dispatchers.IO) { repository.addYouTube(title, url) }
            _message.value = "„$title“ gespeichert. Ordne jetzt eine MIDI-Datei zu, um es zu spielen."
            refresh()
        }
    }

    /** Ordnet einem Eintrag eine MIDI-Datei zu, z. B. einem YouTube-Link. */
    fun attachMidi(entryId: String, uri: Uri) {
        viewModelScope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching {
                    val bytes = getApplication<Application>().contentResolver.openInputStream(uri)
                        ?.use { it.readBytes() } ?: error("Datei nicht lesbar")
                    repository.attachMidi(entryId, bytes)
                }.getOrDefault(false)
            }
            _message.value = if (ok) "MIDI-Datei zugeordnet." else "Die MIDI-Datei konnte nicht zugeordnet werden."
            refresh()
        }
    }

    fun delete(entryId: String) {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { repository.delete(entryId) }
            _message.value = "Eintrag gelöscht."
            refresh()
        }
    }

    fun clearMessage() {
        _message.value = null
    }

    private fun displayName(uri: Uri): String? {
        val cursor = getApplication<Application>().contentResolver
            .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        cursor?.use {
            if (it.moveToFirst()) return it.getString(0)
        }
        return uri.lastPathSegment
    }
}
