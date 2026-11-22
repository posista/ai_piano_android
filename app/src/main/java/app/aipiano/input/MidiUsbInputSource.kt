package app.aipiano.input

import android.content.Context
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Liest Note-On/Note-Off von einem USB-MIDI-Keyboard über [MidiManager] (android.media.midi).
 *
 * Berechtigungen: Für USB-MIDI-Geräte über den MIDI-Dienst ist keine Laufzeit-Berechtigung nötig.
 * Android verbindet das Gerät direkt; benötigt wird nur ein USB-Host-fähiges Handy und ein
 * OTG-Adapter. Ist das Gerät beim Start nicht da, wird es automatisch übernommen, sobald es
 * angeschlossen wird.
 */
class MidiUsbInputSource(context: Context) : NoteInputSource {

    private val midiManager = context.getSystemService(Context.MIDI_SERVICE) as? MidiManager
    private val handler = Handler(Looper.getMainLooper())

    private val pendingEvents = Channel<InputEvent>(Channel.UNLIMITED)
    override val events = pendingEvents.receiveAsFlow()

    private val _status = MutableStateFlow("USB-MIDI: nicht gestartet")
    override val status: StateFlow<String> = _status.asStateFlow()

    private var device: MidiDevice? = null
    private var port: MidiOutputPort? = null
    private var connectedId: Int? = null
    private var openingId: Int? = null
    private var openGeneration = 0
    private var receiver: MidiReceiver? = null

    private fun createReceiver(): MidiReceiver = object : MidiReceiver() {
        private var receivedAt = 0L
        private val parser = MidiStreamParser { status, data1, data2 ->
            when (status and 0xF0) {
                0x90 -> pendingEvents.trySend(NoteEvent(data1, data2, data2 > 0, receivedAt))
                0x80 -> pendingEvents.trySend(NoteEvent(data1, data2, false, receivedAt))
            }
        }

        override fun onSend(data: ByteArray, offset: Int, count: Int, timestamp: Long) {
            val now = SystemClock.uptimeMillis()
            val packet = data.copyOfRange(offset, offset + count)
            handler.post {
                if (receiver === this) {
                    receivedAt = now
                    parser.feed(packet, 0, packet.size)
                }
            }
        }
    }

    private val deviceCallback = object : MidiManager.DeviceCallback() {
        override fun onDeviceAdded(info: MidiDeviceInfo) {
            if (device == null) connectFirstAvailable()
        }

        override fun onDeviceRemoved(info: MidiDeviceInfo) {
            if (info.id == connectedId || info.id == openingId) {
                disconnect()
                pendingEvents.trySend(InputDisconnected)
                _status.value = "USB-MIDI: Gerät wurde getrennt"
                connectFirstAvailable()
            }
        }
    }

    override fun start() {
        val manager = midiManager
        if (manager == null) {
            _status.value = "USB-MIDI wird auf diesem Gerät nicht unterstützt"
            return
        }
        manager.registerDeviceCallback(deviceCallback, handler)
        connectFirstAvailable()
    }

    override fun stop() {
        midiManager?.unregisterDeviceCallback(deviceCallback)
        disconnect()
        while (pendingEvents.tryReceive().isSuccess) { /* Alte Ereignisse verwerfen. */ }
        _status.value = "USB-MIDI: gestoppt"
    }

    private fun connectFirstAvailable() {
        val manager = midiManager ?: return
        if (openingId != null || device != null) return
        val info = manager.devices.firstOrNull { it.outputPortCount > 0 }
        if (info == null) {
            _status.value = "USB-MIDI: kein Keyboard angeschlossen"
            return
        }
        openingId = info.id
        val generation = ++openGeneration
        manager.openDevice(info, { opened ->
            if (generation == openGeneration) onDeviceOpened(info, opened) else opened?.close()
        }, handler)
    }

    private fun onDeviceOpened(info: MidiDeviceInfo, opened: MidiDevice?) {
        openingId = null
        if (opened == null) {
            _status.value = "USB-MIDI: Gerät konnte nicht geöffnet werden"
            return
        }
        val outputPort = opened.openOutputPort(0)
        if (outputPort == null) {
            opened.close()
            _status.value = "USB-MIDI: Gerät bietet keinen Ausgang an"
            return
        }
        device = opened
        port = outputPort
        connectedId = info.id
        val inputReceiver = createReceiver()
        receiver = inputReceiver
        outputPort.connect(inputReceiver)
        val name = info.properties.getString(MidiDeviceInfo.PROPERTY_NAME) ?: "MIDI-Gerät"
        _status.value = "USB-MIDI verbunden: $name"
    }

    private fun disconnect() {
        receiver = null
        openingId = null
        openGeneration++
        port?.close()
        device?.close()
        port = null
        device = null
        connectedId = null
    }

}
