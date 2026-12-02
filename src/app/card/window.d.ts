export {};

declare global {
	interface Window {
		BarcodeDetector: typeof import('./BarcodeDetector.d.ts').default;
	}
}
