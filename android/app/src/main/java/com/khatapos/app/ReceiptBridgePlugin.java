package com.khatapos.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.print.pdf.PrintedPdfDocument;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "ReceiptBridge")
public class ReceiptBridgePlugin extends Plugin {

    private static final int MAX_DECODED_BYTES = 12 * 1024 * 1024;
    private static final long CACHE_TTL_MS = 24L * 60L * 60L * 1000L;

    private static byte[] decodeBase64Payload(String rawInput) {
        if (rawInput == null || rawInput.trim().isEmpty()) {
            return null;
        }
        String payload = rawInput.trim();
        int commaIdx = payload.indexOf(',');
        if (payload.startsWith("data:") && commaIdx > 0) {
            payload = payload.substring(commaIdx + 1);
        }
        try {
            byte[] decoded = Base64.decode(payload, Base64.DEFAULT);
            if (decoded == null || decoded.length == 0 || decoded.length > MAX_DECODED_BYTES) {
                return null;
            }
            return decoded;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private static String sanitizeFileName(String rawName, String fallback) {
        if (rawName == null || rawName.trim().isEmpty()) {
            return fallback;
        }
        String cleaned = rawName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (cleaned.startsWith(".")) {
            cleaned = cleaned.substring(1);
        }
        if (cleaned.isEmpty()) {
            return fallback;
        }
        return cleaned;
    }

    private static void pruneOldSharedFiles(File shareDir) {
        File[] files = shareDir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - CACHE_TTL_MS;
        for (File file : files) {
            if (file.isFile() && file.lastModified() < cutoff) {
                // Best-effort cleanup of expired cache artifacts
                file.delete();
            }
        }
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawFileName = call.getString("fileName", "KhataPOS_Receipt.png");
        String mimeType = call.getString("mimeType", "image/png");
        String title = call.getString("title", "Share Receipt");
        String text = call.getString("text", "");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        byte[] bytes = decodeBase64Payload(rawBase64);
        if (bytes == null) {
            call.reject("Invalid receipt data payload");
            return;
        }

        String safeName = sanitizeFileName(rawFileName, "KhataPOS_Receipt.png");
        String safeMime = (mimeType == null || mimeType.trim().isEmpty()) ? "image/png" : mimeType.trim();

        try {
            File shareDir = new File(getContext().getCacheDir(), "shared_receipts");
            if (!shareDir.exists() && !shareDir.mkdirs()) {
                call.reject("Unable to prepare temporary share directory");
                return;
            }
            pruneOldSharedFiles(shareDir);

            File targetFile = new File(shareDir, safeName);
            String canonicalDir = shareDir.getCanonicalPath();
            String canonicalTarget = targetFile.getCanonicalPath();
            if (!canonicalTarget.startsWith(canonicalDir + File.separator)) {
                call.reject("Invalid file path");
                return;
            }

            try (FileOutputStream fos = new FileOutputStream(targetFile)) {
                fos.write(bytes);
                fos.flush();
            }

            Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                targetFile
            );

            getActivity().runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType(safeMime);
                    sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                    if (text != null && !text.trim().isEmpty()) {
                        sendIntent.putExtra(Intent.EXTRA_TEXT, text.trim());
                    }
                    sendIntent.setClipData(ClipData.newUri(
                        getContext().getContentResolver(),
                        safeName,
                        contentUri
                    ));
                    sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                    Intent chooser = Intent.createChooser(
                        sendIntent,
                        (title != null && !title.trim().isEmpty()) ? title : "Share Receipt"
                    );
                    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(chooser);

                    JSObject ret = new JSObject();
                    ret.put("shared", true);
                    call.resolve(ret);
                } catch (Exception ex) {
                    call.reject("Unable to open share sheet: " + ex.getMessage());
                }
            });
        } catch (IOException ex) {
            call.reject("Failed to write share file: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void printReceipt(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawJobName = call.getString("jobName", "KhataPOS Receipt");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        byte[] bytes = decodeBase64Payload(rawBase64);
        if (bytes == null) {
            call.reject("Invalid receipt image payload");
            return;
        }

        final Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        if (bitmap == null) {
            call.reject("Unable to decode receipt bitmap");
            return;
        }

        final String safeJobName = (rawJobName != null && !rawJobName.trim().isEmpty())
            ? rawJobName.trim()
            : "KhataPOS Receipt";

        getActivity().runOnUiThread(() -> {
            try {
                PrintManager printManager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                if (printManager == null) {
                    bitmap.recycle();
                    call.reject("Android Print service unavailable");
                    return;
                }

                PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                    private PrintAttributes currentAttributes;

                    @Override
                    public void onLayout(
                        PrintAttributes oldAttributes,
                        PrintAttributes newAttributes,
                        CancellationSignal cancellationSignal,
                        LayoutResultCallback callback,
                        Bundle extras
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onLayoutCancelled();
                            return;
                        }
                        currentAttributes = newAttributes;
                        PrintDocumentInfo info = new PrintDocumentInfo.Builder(safeJobName)
                            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                            .setPageCount(1)
                            .build();
                        callback.onLayoutFinished(info, true);
                    }

                    @Override
                    public void onWrite(
                        PageRange[] pages,
                        ParcelFileDescriptor destination,
                        CancellationSignal cancellationSignal,
                        WriteResultCallback callback
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onWriteCancelled();
                            return;
                        }

                        PrintedPdfDocument pdfDocument = new PrintedPdfDocument(
                            getContext(),
                            currentAttributes != null ? currentAttributes : new PrintAttributes.Builder().build()
                        );
                        try {
                            PdfDocument.Page page = pdfDocument.startPage(0);
                            Canvas canvas = page.getCanvas();
                            canvas.drawColor(Color.WHITE);

                            float margin = 18f;
                            float availW = Math.max(40f, canvas.getWidth() - margin * 2f);
                            float availH = Math.max(40f, canvas.getHeight() - margin * 2f);
                            float scale = Math.min(availW / bitmap.getWidth(), availH / bitmap.getHeight());
                            float drawW = bitmap.getWidth() * scale;
                            float drawH = bitmap.getHeight() * scale;
                            float left = (canvas.getWidth() - drawW) / 2f;
                            float top = margin;

                            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                            canvas.drawBitmap(
                                bitmap,
                                null,
                                new RectF(left, top, left + drawW, top + drawH),
                                paint
                            );
                            pdfDocument.finishPage(page);

                            try (FileOutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
                                pdfDocument.writeTo(out);
                            }
                            callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
                        } catch (Exception ex) {
                            callback.onWriteFailed(ex.getMessage());
                        } finally {
                            pdfDocument.close();
                        }
                    }

                    @Override
                    public void onFinish() {
                        super.onFinish();
                        if (!bitmap.isRecycled()) {
                            bitmap.recycle();
                        }
                    }
                };

                printManager.print(safeJobName, adapter, null);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception ex) {
                if (!bitmap.isRecycled()) {
                    bitmap.recycle();
                }
                call.reject("Unable to start print dialog: " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void printPdf(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawJobName = call.getString("jobName", "KhataPOS Rate List");
        Integer requestedPages = call.getInt("pageCount", 1);

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        final byte[] pdfBytes = decodeBase64Payload(rawBase64);
        if (pdfBytes == null) {
            call.reject("Invalid PDF payload");
            return;
        }

        final int safePageCount = (requestedPages != null && requestedPages > 0) ? requestedPages : 1;
        final String safeJobName = (rawJobName != null && !rawJobName.trim().isEmpty())
            ? rawJobName.trim()
            : "KhataPOS Rate List";

        getActivity().runOnUiThread(() -> {
            try {
                PrintManager printManager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                if (printManager == null) {
                    call.reject("Android Print service unavailable");
                    return;
                }

                PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                    @Override
                    public void onLayout(
                        PrintAttributes oldAttributes,
                        PrintAttributes newAttributes,
                        CancellationSignal cancellationSignal,
                        LayoutResultCallback callback,
                        Bundle extras
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onLayoutCancelled();
                            return;
                        }
                        PrintDocumentInfo info = new PrintDocumentInfo.Builder(safeJobName)
                            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                            .setPageCount(safePageCount)
                            .build();
                        callback.onLayoutFinished(info, true);
                    }

                    @Override
                    public void onWrite(
                        PageRange[] pages,
                        ParcelFileDescriptor destination,
                        CancellationSignal cancellationSignal,
                        WriteResultCallback callback
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onWriteCancelled();
                            return;
                        }
                        try (FileOutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
                            out.write(pdfBytes);
                            out.flush();
                            callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
                        } catch (Exception ex) {
                            callback.onWriteFailed(ex.getMessage());
                        }
                    }
                };

                printManager.print(safeJobName, adapter, null);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to start PDF print dialog: " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void saveBackupFile(PluginCall call) {
        String rawFileName = call.getString("fileName", "khatapos-backup.json");
        String jsonContent = call.getString("jsonContent");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        if (jsonContent == null || jsonContent.trim().isEmpty()) {
            call.reject("Empty backup payload");
            return;
        }

        String safeName = sanitizeFileName(rawFileName, "khatapos-backup.json");
        if (!safeName.toLowerCase().endsWith(".json")) {
            safeName = safeName + ".json";
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, safeName);

        try {
            startActivityForResult(call, intent, "handleSaveBackupResult");
        } catch (Exception ex) {
            call.reject("Unable to open folder picker: " + ex.getMessage());
        }
    }

    @ActivityCallback
    private void handleSaveBackupResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }

        Uri uri = result.getData().getData();
        String jsonContent = call.getString("jsonContent", "");
        try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (out == null) {
                call.reject("Unable to open selected backup destination");
                return;
            }
            out.write(jsonContent.getBytes(StandardCharsets.UTF_8));
            out.flush();

            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (IOException | SecurityException ex) {
            call.reject("Failed to write backup file: " + ex.getMessage());
        }
    }
}
