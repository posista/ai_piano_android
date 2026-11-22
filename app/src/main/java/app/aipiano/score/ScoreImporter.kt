package app.aipiano.score

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor

/**
 * Lädt Noten aus einer PDF- oder Bilddatei als Liste von Schwarz-Weiß-Seiten.
 * PDF-Seiten werden mit [PdfRenderer] gerendert. Bilder werden über [BitmapFactory] geladen.
 */
object ScoreImporter {

    data class LoadedScore(val pages: List<BinaryImage>, val pdfPageCount: Int? = null)

    /** Breite, auf die jede Seite gerendert wird. Höhere Werte sind genauer, aber langsamer. */
    private const val TARGET_WIDTH = 2000
    private const val MAX_PAGES = 12
    private const val DARK_LEVEL = 140

    fun load(
        context: Context, uri: Uri, mime: String?, name: String, checkCancelled: () -> Unit = {},
    ): LoadedScore {
        checkCancelled()
        val isPdf = mime == "application/pdf" || name.endsWith(".pdf", ignoreCase = true)
        return if (isPdf) renderPdf(context, uri, checkCancelled) else LoadedScore(listOf(loadImage(context, uri, checkCancelled)))
    }

    private fun renderPdf(context: Context, uri: Uri, checkCancelled: () -> Unit): LoadedScore {
        val descriptor: ParcelFileDescriptor = context.contentResolver.openFileDescriptor(uri, "r")
            ?: error("PDF nicht lesbar")
        descriptor.use {
            val renderer = PdfRenderer(it)
            try {
                return loadPdfPages(renderer.pageCount) { index ->
                    checkCancelled()
                    val page = renderer.openPage(index)
                    try {
                        val height = (page.height * TARGET_WIDTH.toFloat() / page.width).toInt()
                        val bitmap = Bitmap.createBitmap(TARGET_WIDTH, height, Bitmap.Config.ARGB_8888)
                        try {
                            bitmap.eraseColor(0xFFFFFFFF.toInt())
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            toBinary(bitmap, checkCancelled)
                        } finally {
                            bitmap.recycle()
                        }
                    } finally {
                        page.close()
                    }
                }
            } finally {
                renderer.close()
            }
        }
    }

    internal fun loadPdfPages(pageCount: Int, renderPage: (Int) -> BinaryImage): LoadedScore =
        LoadedScore(List(minOf(pageCount, MAX_PAGES), renderPage), pageCount)

    private fun loadImage(context: Context, uri: Uri, checkCancelled: () -> Unit): BinaryImage {
        val bitmap = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
            ?: error("Bild nicht lesbar")
        return try {
            toBinary(bitmap, checkCancelled)
        } finally {
            bitmap.recycle()
        }
    }

    private fun toBinary(bitmap: Bitmap, checkCancelled: () -> Unit): BinaryImage {
        checkCancelled()
        val width = bitmap.width
        val height = bitmap.height
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        val dark = BooleanArray(pixels.size) { i ->
            if (i % 16384 == 0) checkCancelled()
            val c = pixels[i]
            val r = (c shr 16) and 0xFF
            val g = (c shr 8) and 0xFF
            val b = c and 0xFF
            (r * 0.3 + g * 0.59 + b * 0.11) < DARK_LEVEL
        }
        return BinaryImage(width, height, dark)
    }
}
