package app.aipiano.review

import android.app.Application
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.aipiano.library.LibraryRepository
import app.aipiano.ui.LibraryViewModel
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PdfImportDeviceTest {
    @Test
    fun nativeRendererProcesses12Of13PagesAndCancelLeavesNoImport() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val app = instrumentation.targetContext.applicationContext as Application
        val file = File.createTempFile("partitur-", ".pdf", app.cacheDir)
        val repository = LibraryRepository(app)
        val before = repository.list()
        val libraryFiles = File(app.filesDir, "library")
        val midiBefore = libraryFiles.listFiles().orEmpty().filter { it.extension == "mid" }.toSet()
        val pdf = PdfDocument()
        try {
            try {
                val ink = Paint().apply { color = Color.BLACK }
                repeat(13) { index ->
                    val page = pdf.startPage(PdfDocument.PageInfo.Builder(800, 320, index + 1).create())
                    page.canvas.drawColor(Color.WHITE)
                    if (index == 0) {
                        repeat(5) { line ->
                            val y = 60f + line * 10
                            page.canvas.drawRect(40f, y - 1, 761f, y + 1, ink)
                        }
                        page.canvas.drawOval(144f, 95.5f, 156f, 104.5f, ink)
                        page.canvas.drawRect(154f, 65f, 156f, 101f, ink)
                    }
                    pdf.finishPage(page)
                }
                file.outputStream().use(pdf::writeTo)
            } finally {
                pdf.close()
            }

            lateinit var vm: LibraryViewModel
            instrumentation.runOnMainSync {
                vm = LibraryViewModel(app)
                vm.importScore(Uri.fromFile(file))
            }
            val deadline = SystemClock.uptimeMillis() + 30_000
            while (vm.importBusy.value && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(25)
            assertFalse("PDF-Erkennung hat das Zeitlimit überschritten", vm.importBusy.value)
            val preview = requireNotNull(vm.preview.value) { vm.message.value.orEmpty() }
            assertEquals("12 von 13 Seiten verarbeitet · 1 ausgelassen", preview.pageSummary)
            assertTrue(preview.song.notes.any { it.midi == 64 })
            instrumentation.runOnMainSync { vm.cancelImport() }
            assertNull(vm.preview.value)
            assertEquals(before, repository.list())
            assertEquals(midiBefore, libraryFiles.listFiles().orEmpty().filter { it.extension == "mid" }.toSet())
        } finally {
            file.delete()
        }
    }
}
