package app.aipiano.library

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class LibraryRepositoryTest {

    private lateinit var repository: LibraryRepository

    @Before
    fun setUp() {
        repository = LibraryRepository(ApplicationProvider.getApplicationContext())
        repository.list().forEach { repository.delete(it.id) }
    }

    @Test
    fun renameChangesTitleAndKeepsMidi() {
        val entry = repository.addFile("Alter Name", byteArrayOf(1, 2, 3))

        assertTrue(repository.rename(entry.id, "  Neuer Name  "))

        val updated = repository.list().single()
        assertEquals("Neuer Name", updated.title)
        assertEquals(listOf<Byte>(1, 2, 3), repository.readMidi(entry.id)?.toList())
    }

    @Test
    fun renameRejectsEmptyTitleAndUnknownId() {
        val entry = repository.addFile("Stück", byteArrayOf(1))

        assertFalse(repository.rename(entry.id, "   "))
        assertFalse(repository.rename("gibt-es-nicht", "Egal"))
        assertEquals("Stück", repository.list().single().title)
    }
}
