package app.aipiano.review

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.aipiano.library.LibraryRepository
import app.aipiano.library.Source
import app.aipiano.ui.LibraryViewModel
import app.aipiano.ui.PlayerViewModel
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.LooperMode

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@LooperMode(LooperMode.Mode.PAUSED)
class LibraryImportReviewTest {
    private val app: Application = ApplicationProvider.getApplicationContext()
    private val midiDirectory = File(app.filesDir, "library")

    private fun settle(condition: () -> Boolean) {
        repeat(1000) {
            shadowOf(Looper.getMainLooper()).idle()
            if (condition()) return
            Thread.sleep(10)
        }
        error("Importzustand nicht erreicht")
    }

    private fun midiFiles() = midiDirectory.listFiles().orEmpty().filter { it.extension == "mid" }.toSet()

    private fun scorePage(canvas: Canvas) {
        canvas.drawColor(Color.WHITE)
        val ink = Paint().apply { color = Color.BLACK }
        repeat(5) {
            val y = 60f + it * 10
            canvas.drawRect(40f, y - 1, 761f, y + 1, ink)
        }
        canvas.drawOval(144f, 95.5f, 156f, 104.5f, ink)
        canvas.drawRect(154f, 65f, 156f, 101f, ink)
    }

    @Test
    fun pdfReportsActualPagesAndCancelLeavesNoEntryOrMidi() {
        val file = File(app.cacheDir, "partitur.pdf")
        val pdf = PdfDocument()
        try {
            repeat(13) { index ->
                val page = pdf.startPage(PdfDocument.PageInfo.Builder(800, 320, index + 1).create())
                scorePage(page.canvas)
                pdf.finishPage(page)
            }
            file.outputStream().use(pdf::writeTo)
        } finally {
            pdf.close()
        }

        val repository = LibraryRepository(app)
        val before = repository.list()
        val files = midiFiles()
        val vm = LibraryViewModel(app)
        vm.importScore(Uri.fromFile(file))
        settle { !vm.importBusy.value }
        val pending = requireNotNull(vm.preview.value) { vm.message.value.orEmpty() }
        assertEquals("12 von 13 Seiten verarbeitet · 1 ausgelassen", pending.pageSummary)
        assertEquals("partitur.pdf", pending.fileName)
        assertTrue(pending.song.notes.any { it.midi == 64 })
        vm.cancelImport()
        assertNull(vm.preview.value)
        assertEquals(before, repository.list())
        assertEquals(files, midiFiles())
    }

    @Test
    fun imageConfirmSavesOnceAndCanBeOpened() {
        val file = File(app.cacheDir, "noten.png")
        val bitmap = Bitmap.createBitmap(800, 320, Bitmap.Config.ARGB_8888)
        scorePage(Canvas(bitmap))
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()

        val repo = LibraryRepository(app)
        val before = repo.list().map { it.id }.toSet()
        val vm = LibraryViewModel(app)
        vm.importScore(Uri.fromFile(file))
        settle { !vm.importBusy.value }
        val preview = requireNotNull(vm.preview.value) { vm.message.value.orEmpty() }
        assertEquals(listOf(64), preview.song.notes.map { it.midi })
        assertEquals(before, repo.list().map { it.id }.toSet())

        vm.confirmImport()
        vm.confirmImport()
        settle { !vm.importBusy.value }
        assertNull(vm.preview.value)
        val saved = repo.list().single { it.id !in before }
        assertEquals(Source.SCORE, saved.source)
        val player = PlayerViewModel(app)
        player.loadLibraryEntry(saved.id)
        settle { player.state.value.song != null }
        assertEquals(preview.song, player.state.value.song)
        player.onAppStopped()
    }

    @Test
    fun wavShowsRecognizedPitchAndFailedRecognitionCannotBeSaved() {
        val vm = LibraryViewModel(app)
        val repository = LibraryRepository(app)
        val before = repository.list()
        val files = midiFiles()
        vm.convertAudio(Uri.fromFile(wave("a4.wav", 440.0)))
        settle { !vm.importBusy.value }
        val preview = requireNotNull(vm.preview.value) { vm.message.value.orEmpty() }
        assertEquals("a4.wav", preview.fileName)
        assertTrue(preview.song.notes.any { it.midi == 69 })
        vm.cancelImport()

        vm.convertAudio(Uri.fromFile(wave("stille.wav", 0.0)))
        settle { !vm.importBusy.value }
        assertNull(vm.preview.value)
        assertTrue(vm.message.value.orEmpty().contains("keine Noten erkannt"))
        val unreadable = File(app.cacheDir, "kaputt.png").apply { writeText("kein Bild") }
        vm.importScore(Uri.fromFile(unreadable))
        settle { !vm.importBusy.value }
        vm.confirmImport()
        assertNull(vm.preview.value)
        assertTrue(vm.message.value.orEmpty().contains("Bild nicht lesbar"))
        assertEquals(before, repository.list())
        assertEquals(files, midiFiles())
    }

    private fun wave(name: String, frequency: Double): File {
        val rate = 22_050
        val size = rate * 2
        val bytes = ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN)
        bytes.put("RIFF".toByteArray()).putInt(36 + size).put("WAVEfmt ".toByteArray())
        bytes.putInt(16).putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
        bytes.put("data".toByteArray()).putInt(size)
        repeat(rate) { bytes.putShort((14_000 * sin(2 * PI * frequency * it / rate)).toInt().toShort()) }
        return File(app.cacheDir, name).apply { writeBytes(bytes.array()) }
    }
}
