import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

/**
 * Extracts a real first-page cover image from uploaded PDF / MOBI / AZW3 / EPUB / FB2 files
 * in the browser right after import so books with a visual cover override the default SVG cover.
 */
export async function extractFirstPageCover(file: File, format: string): Promise<File | null> {
  try {
    const fmt = format.toLowerCase();
    if (fmt === 'pdf') {
      const data = new Uint8Array(await file.arrayBuffer());
      const task = pdfjsLib.getDocument({ data });
      const doc = await task.promise;
      try {
        if (doc.numPages < 1) return null;
        const page = await doc.getPage(1);
        const rawVp = page.getViewport({ scale: 1 });
        const targetWidth = 440;
        const scale = Math.max(0.5, Math.min(2.5, targetWidth / Math.max(1, rawVp.width)));
        const vp = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        // Paint crisp white paper backdrop before rendering transparent PDF page 1
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        if (!blob || blob.size === 0) return null;
        return new File([blob], `${file.name}.cover.jpg`, { type: 'image/jpeg' });
      } finally {
        await doc.destroy().catch(() => undefined);
      }
    }

    if (fmt === 'mobi' || fmt === 'azw3' || fmt === 'epub' || fmt === 'fb2') {
      const mod = (await import('foliate-js/view.js')) as unknown as {
        makeBook?: (f: File) => Promise<{ getCover?: () => Promise<Blob | null> }>;
      };
      if (typeof mod.makeBook !== 'function') return null;
      const book = await mod.makeBook(file);
      const blob = await book.getCover?.();
      if (!blob || blob.size === 0) return null;
      const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : blob.type.includes('svg') ? 'svg' : 'jpg';
      return new File([blob], `${file.name}.cover.${ext}`, { type: blob.type || 'image/jpeg' });
    }
  } catch {
    return null;
  }
  return null;
}
