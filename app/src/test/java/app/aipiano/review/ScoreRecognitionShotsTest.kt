package app.aipiano.review

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.aipiano.library.LibraryRepository
import app.aipiano.score.BinaryImage
import app.aipiano.score.ScoreReader
import app.aipiano.transcribe.MidiWriter
import app.aipiano.ui.PlayerScreen
import app.aipiano.ui.PlayerViewModel
import android.graphics.BitmapFactory
import android.os.Looper
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Bild des Ergebnisses der Notenerkennung: Notenbild wird in MIDI umgewandelt und geladen. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w360dp-h780dp-xxhdpi")
class ScoreRecognitionShotsTest {

    @get:Rule
    val compose = createComposeRule()

    /** Notenbild (Ode an die Freude) durch die eingebaute Erkennung in MIDI umwandeln und abspielen. */
    @Test
    fun scoreRecognitionScreen() {
        val bitmap = BitmapFactory.decodeFile("src/test/resources/ode_joy_public_domain.png")
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        // Gleiche Schwelle wie beim Import in der App (ScoreImporter)
        val dark = BooleanArray(pixels.size) { i ->
            val c = pixels[i]
            val r = (c shr 16) and 0xFF
            val g = (c shr 8) and 0xFF
            val b = c and 0xFF
            (r * 0.3 + g * 0.59 + b * 0.11) < 140
        }
        val notes = ScoreReader.read(listOf(BinaryImage(bitmap.width, bitmap.height, dark)))
        bitmap.recycle()
        println("ERKANNT: ${notes.size} Noten aus dem Notenbild")

        val repository = LibraryRepository(ApplicationProvider.getApplicationContext())
        repository.list().forEach { repository.delete(it.id) }
        val title = "Ode aus Notenbild erkannt"
        val entry = repository.addScore(title, MidiWriter.write(notes, title))

        // Eigenes ViewModel mit dem Kontext dieses Tests (sonst bleibt ein Kontext aus einem früheren Test)
        val vm = PlayerViewModel(ApplicationProvider.getApplicationContext())
        compose.setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(Modifier.fillMaxSize()) {
                    PlayerScreen(onOpenSettings = {}, viewModel = vm)
                }
            }
        }
        compose.runOnIdle { vm.loadLibraryEntry(entry.id) }
        waitUntil { vm.state.value.song != null || vm.state.value.error != null }
        check(vm.state.value.song != null) { "Laden fehlgeschlagen: ${vm.state.value.error}" }
        settle()
        compose.onRoot().captureRoboImage("build/review/area_score_recognition.png")
    }
    private fun settle() {
        repeat(20) {
            Thread.sleep(20)
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    private fun waitUntil(condition: () -> Boolean) {
        var tries = 0
        while (!condition() && tries++ < 1000) {
            Thread.sleep(16)
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(16))
        }
        check(condition()) { "Bedingung nicht erreicht" }
    }
}
