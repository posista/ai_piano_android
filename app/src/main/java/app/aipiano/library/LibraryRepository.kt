package app.aipiano.library

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/** Was in der Bibliothek liegt: eine MIDI-Datei oder nur ein YouTube-Link (mit optional zugeordneter MIDI). */
data class LibraryEntry(
    val id: String,
    val title: String,
    val source: Source,
    val youtubeUrl: String?,
    val hasMidi: Boolean,
    val addedAt: Long,
)

enum class Source { FILE, YOUTUBE, CONVERTED, SCORE }

/**
 * Speichert Stücke dauerhaft im App-Speicher: eine Indexdatei (JSON) und je Stück eine .mid-Datei.
 * Es wird nur Material gespeichert, das der Nutzer selbst hinzufügt.
 */
class LibraryRepository(context: Context) {

    private val dir = File(context.filesDir, "library").apply { mkdirs() }
    private val index = AtomicFile(File(dir, "index.json"))

    fun list(): List<LibraryEntry> = synchronized(storageLock) {
        readAll().sortedByDescending { it.addedAt }
    }

    fun addFile(title: String, midi: ByteArray): LibraryEntry = synchronized(storageLock) {
        add(LibraryEntry(newId(), title, Source.FILE, null, hasMidi = true, addedAt = now()), midi)
    }

    /** Ergebnis einer Umwandlung aus einer Audio- oder Videodatei. */
    fun addConverted(title: String, midi: ByteArray): LibraryEntry = synchronized(storageLock) {
        add(LibraryEntry(newId(), title, Source.CONVERTED, null, hasMidi = true, addedAt = now()), midi)
    }

    /** Ergebnis der Notenerkennung aus einem PDF oder Bild. */
    fun addScore(title: String, midi: ByteArray): LibraryEntry = synchronized(storageLock) {
        add(LibraryEntry(newId(), title, Source.SCORE, null, hasMidi = true, addedAt = now()), midi)
    }

    fun addYouTube(title: String, url: String): LibraryEntry = synchronized(storageLock) {
        add(LibraryEntry(newId(), title, Source.YOUTUBE, url, hasMidi = false, addedAt = now()), null)
    }

    /** Ordnet einem Eintrag (z. B. einem YouTube-Link) eine MIDI-Datei zu. */
    fun attachMidi(id: String, midi: ByteArray): Boolean = synchronized(storageLock) {
        val all = readAll()
        val position = all.indexOfFirst { it.id == id }
        if (position < 0) return@synchronized false
        File(dir, "$id.mid").writeBytes(midi)
        all[position] = all[position].copy(hasMidi = true)
        writeAll(all)
        true
    }

    fun readMidi(id: String): ByteArray? = synchronized(storageLock) {
        File(dir, "$id.mid").takeIf { it.exists() }?.readBytes()
    }

    fun delete(id: String) = synchronized(storageLock) {
        File(dir, "$id.mid").delete()
        writeAll(readAll().filterNot { it.id == id })
    }

    private fun add(entry: LibraryEntry, midi: ByteArray?): LibraryEntry {
        val file = File(dir, "${entry.id}.mid")
        try {
            midi?.let(file::writeBytes)
            writeAll(readAll() + entry)
            return entry
        } catch (error: Exception) {
            file.delete()
            throw error
        }
    }

    private fun readAll(): MutableList<LibraryEntry> {
        val text = try {
            index.readFully().decodeToString()
        } catch (_: FileNotFoundException) {
            return mutableListOf()
        }
        val array = JSONArray(text)
        return MutableList(array.length()) { i -> array.getJSONObject(i).toEntry() }
    }

    private fun writeAll(entries: List<LibraryEntry>) {
        val array = JSONArray()
        entries.forEach { array.put(it.toJson()) }
        val output = index.startWrite()
        try {
            output.write(array.toString().encodeToByteArray())
            index.finishWrite(output)
        } catch (error: Exception) {
            index.failWrite(output)
            throw error
        }
    }

    private fun LibraryEntry.toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("source", source.name)
        .put("url", youtubeUrl ?: "")
        .put("hasMidi", hasMidi)
        .put("addedAt", addedAt)

    private fun JSONObject.toEntry(): LibraryEntry = LibraryEntry(
        id = getString("id"),
        title = getString("title"),
        source = runCatching { Source.valueOf(getString("source")) }.getOrDefault(Source.FILE),
        youtubeUrl = getString("url").ifBlank { null },
        hasMidi = getBoolean("hasMidi"),
        addedAt = getLong("addedAt"),
    )

    private fun newId(): String = UUID.randomUUID().toString()

    private fun now(): Long = System.currentTimeMillis()

    private companion object {
        // Player und Bibliothek verwenden verschiedene Repository-Instanzen für dieselben Dateien.
        val storageLock = Any()
    }
}
