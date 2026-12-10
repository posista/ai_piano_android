package app.aipiano.review

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.aipiano.library.LibraryRepository
import app.aipiano.ui.LibraryScreen
import app.aipiano.ui.LibraryViewModel
import app.aipiano.ui.PlayerScreen
import app.aipiano.ui.PlayerViewModel
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import android.os.Looper
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Bilder der einzelnen Bereiche für die Funktionsübersicht: Bibliothek, Schritt-Modus. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w360dp-h780dp-xxhdpi")
class AreaShotsTest {

    @get:Rule
    val compose = createComposeRule()

    private val ode: ByteArray by lazy { File("src/main/assets/samples/ode_an_die_freude.mid").readBytes() }

    @Test
    fun libraryScreen() {
        val repository = LibraryRepository(ApplicationProvider.getApplicationContext())
        repository.list().forEach { repository.delete(it.id) }
        repository.addFile("Ode an die Freude", ode)
        repository.addScore("Hymne aus Notenbild", ode)
        repository.addConverted("Aufnahme vom Handy", ode)

        val viewModel = LibraryViewModel(ApplicationProvider.getApplicationContext())
        compose.setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(Modifier.fillMaxSize()) { LibraryScreen(onBack = {}, onPlay = {}, viewModel = viewModel) }
            }
        }
        // Die Einträge werden im Hintergrund geladen, daher warten, bis sie da sind
        waitUntil { viewModel.entries.value.isNotEmpty() }
        settle()
        compose.onRoot().captureRoboImage("build/review/area_library.png")

        // Hintergrundarbeit der Bibliothek abwarten, dann die Hauptschleife leeren
        repeat(50) {
            Thread.sleep(20)
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    @Test
    fun stepModeScreen() {
        lateinit var vm: PlayerViewModel
        compose.setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(Modifier.fillMaxSize()) {
                    vm = viewModel()
                    PlayerScreen(onOpenSettings = {}, viewModel = vm)
                }
            }
        }
        compose.runOnIdle { vm.loadSample() }
        waitUntil { vm.state.value.song != null }
        // Abspielen -> Warten -> Schritt, jeweils warten, bis der Zustand übernommen ist
        compose.runOnIdle { vm.cycleMode() }
        waitUntil { vm.state.value.waitMode }
        compose.runOnIdle { vm.cycleMode() }
        waitUntil { vm.state.value.stepMode }
        settle()
        compose.onRoot().captureRoboImage("build/review/area_step_mode.png")
    }

    /** Hauptschleife leerlaufen lassen, ohne die Compose-Idle-Prüfung (die hier nicht zum Ende kommt). */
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
