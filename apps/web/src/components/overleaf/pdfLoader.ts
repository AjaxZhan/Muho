export type PdfJsModule = typeof import('pdfjs-dist');

let cachedModulePromise: Promise<PdfJsModule> | null = null;

/**
 * Lazily loads PDF.js legacy build and wires its Vite-emitted Web Worker URL.
 * Never invoked during SSR or when the PDF pane is not visible.
 */
export async function loadPdfJs(): Promise<PdfJsModule> {
  if (typeof window === 'undefined') {
    throw new Error('PDF.js can only be loaded in a browser environment');
  }
  if (!cachedModulePromise) {
    cachedModulePromise = (async () => {
      const [pdfjs, workerModule] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as Promise<PdfJsModule>,
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url') as Promise<{ default: string }>,
      ]);
      if (pdfjs.GlobalWorkerOptions && workerModule?.default) {
        pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
      }
      return pdfjs;
    })().catch((err) => {
      cachedModulePromise = null;
      throw err;
    });
  }
  return cachedModulePromise;
}
