import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

import ScanBarcode from '@tabler/icons/outline/barcode.svg';

import { hasBarcodeDetector } from '../Prerequisites/checks.ts';
import { getMobileOS } from '../Prerequisites/getMobileOS.ts';
import type { CardData } from '../storage/cards.ts';
import { useToaster } from '../toaster/context.tsx';

import styles from './BarcodeScanner.module.css';
import type { PropsWithChildren } from 'preact/compat';
import { FLAG_KEYS, settings } from '../storage/settings.ts';
import type BarcodeDetector from './BarcodeDetector.d.ts';


type BarcodeProps = {
	card: CardData,
	setBarcode: (barcode: CardData['barcode']) => void,
	src: URL['href'],
};

export default function Barcode({
	card,
	setBarcode,
	src,
}: BarcodeProps) {
	const { push } = useToaster();
	const ac = useRef(new AbortController());
	const video = useRef<HTMLVideoElement>(null);
	const [isScanning, setIsScanning] = useState(false);

	if (card.barcode) return (
		<img
			alt={card.barcode}
			src={src}
		/>
	);

	useEffect(() => {
		if (!hasBarcodeDetector && !settings.get(FLAG_KEYS.NO_SCANNER, 'temp')) {
			let Message = DefaultMessage;
			if (getMobileOS(navigator, window) === 'iOS') Message = ISOMessage;
			else if (isFirefox(navigator)) Message = FirefoxMessage;

			push({
				dismissable: true,
				duration: -1,
				heading: 'Barcode scanner disabled',
				kind: 'warning',
				message: <Message>You’ll have to enter the barcode manually.</Message>,
			});

			settings.set(FLAG_KEYS.NO_SCANNER, true, 'temp');
		}
	}, []);

	/** Clean up any active scanner on unmount to avoid memory leaks */
	const stopScanner = useCallback(function stopScanner(stream = video.current?.srcObject) {
		// @ts-expect-error https://github.com/microsoft/TypeScript/issues/51671
		const tracks = stream?.getTracks();

		if (!tracks) return;

		for (const track of tracks) track.stop();
		ac.current.abort();
		if (video.current) video.current.srcObject = null;
		setIsScanning(false);
	}, []);

	/**
	 * This ref setter is necessary to avoid an orphaned camera stream (MeCards/MeCards#77):
	 * `useEffect`’s unmount runs _after_ the `<video>` element has been removed from the DOM, so its
	 * `ref` would otherwise already be voided, losing the connection needed to stop the camera.
	 *
	 * https://github.com/MeCards/MeCards/issues/77
	 */
	const setVideoRef = useCallback(function setVideoRef(ref: HTMLVideoElement | null) {
		if (!ref) stopScanner();
		video.current = ref;
	}, [stopScanner]);

	const nextFrame = (video: HTMLVideoElement) => new Promise<void>(
		(r) => 'requestVideoFrameCallback' in video
			? video.requestVideoFrameCallback(() => r())
			: requestAnimationFrame(() => r())
  );

	async function scan(
		video: HTMLVideoElement,
		{
			signal,
			deadline = Infinity,
		}: Partial<{
			signal: AbortSignal,
			/** milliseconds */
			deadline: number,
		}> = {}
	) {
		const giveUpAt = performance.now() + deadline;

		while (!signal?.aborted && performance.now() < giveUpAt) {
			await nextFrame(video);
			if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) continue;

			// Fresh detector per attempt: each instance is used exactly once,
			// so we never hit the "second detect() hangs" bug.
			const detector = new window.BarcodeDetector();
			const codes = await detector.detect(video);
			if (codes.length) return codes;
		}

		push({
			dismissable: true,
			duration: -1,
			heading: 'Barcode scanning failed',
			kind: 'warning',
			message: 'No barcode detected in the camera’s frame.',
		});

		return []; // cancelled or timed out
	}

	const startScanner = () => {
		const elm = video.current
		if (!elm) return;
		if (ac.current.signal.aborted) ac.current = new AbortController();

		navigator.mediaDevices.getUserMedia({
			audio: false,
			video: { facingMode: 'environment' },
		})
			.then((stream) => {
				if (video.current !== elm) return stopScanner(stream);

				if (video.current) video.current.srcObject = stream;
				setIsScanning(true);
			});

		//! This MUST be called **directly** (and synchronously) in the user-triggered event handler
		//! NOT inside `getUserMedia`
		// Can be called after getUserMedia is started though, so it can already run in the background.
		video.current!.play();
	};

	/**
	 * `BarcodeDetector.detect` checks the _current_ frame of the video feed, and then stops 😪 so it
	 * has to be called continuously, effectively on every frame.
	 */
	const captureBarcode = () => {
		if (!video.current) return;

		scan(video.current, { signal: ac.current.signal, deadline: 60_000 }).then(handleScanEnded);
	};

	/** The scan result of the current frame. */
	const handleScanEnded = ([barcode]: Awaited<ReturnType<BarcodeDetector['detect']>>) => {
		if (!barcode) return void captureBarcode(); // Nothing in this frame; try again.

		setBarcode(barcode.rawValue);
		stopScanner();
	};

	if (!hasBarcodeDetector) return;

	return (
		<div className={styles.Container}>
			{!isScanning && (
				<button
					aria-label="start barcode scanner"
					className="aspect-ratio-16x9 container justify-center plain primary"
					id={styles.ScanActivator}
					onClick={startScanner}
				>
					<ScanBarcode className="size-6xl" />
				</button>
			)}

			<video
				autoPlay
				className="aspect-ratio-16x9"
				onCanPlay={captureBarcode}
				playsInline
				preload="auto"
				ref={setVideoRef}
			/>
		</div>
	);
}

const DefaultMessage = ({ children }: PropsWithChildren) => (
	<>
		<p>Your device or browser does not support barcode detection.</p>

		<p>{children}</p>
	</>
);

const ISOMessage = ({ children }: PropsWithChildren) => (
	<>
		<p>
			iOS's barcode detection is broken (see <a href="https://bugs.webkit.org/show_bug.cgi?id=281848">WebKit <code>281848</code></a>).
		</p>

		<p>{children}</p>
	</>
);

const FirefoxMessage = ({ children }: PropsWithChildren) => (
	<>
		<p>Firefox does not support barcode detection (see <a href="https://bugzilla.mozilla.org/show_bug.cgi?id=1553738">Bugzilla <code>1553738</code></a>).</p>

		<p>{children}</p>
	</>
);

const isFirefox = (navigator: Navigator) => navigator.userAgent.includes('Firefox');
