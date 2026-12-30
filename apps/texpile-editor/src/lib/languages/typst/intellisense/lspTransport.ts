import { LSPClient, type Transport } from '@codemirror/lsp-client';
import { normalizeCompletionJson } from './completion/completionNormalize';

export function missingExecutable(error: unknown): boolean {
	if (error && typeof error === 'object') {
		const detail = error as { code?: string; error?: string; message?: string };
		return detail.code === 'ENOENT' || missingExecutable(detail.error ?? detail.message);
	}
	if (typeof error !== 'string') return false;
	if (/\bENOENT\b|^\s*(?:missing|not found)\s*$/i.test(error)) return true;
	// An error about a missing package or source file should leave a running server alone.
	return /\b(?:tinymist|executable|binary)\b/i.test(error) && /\b(?:not found|missing|no such file)\b/i.test(error);
}

// CodeMirror queues notifications with a success-only .then() on initializing. A failed
// handshake must discard those notifications without leaving a rejected promise per document.
export class TypstLspClient extends LSPClient {
	private closed = false;

	override disconnect(): void {
		this.closed = true;
		super.disconnect();
	}

	override notification<Params>(method: string, params: Params): void {
		if (this.closed) return;
		if (!this.connected || this.serverCapabilities) return super.notification(method, params);
		void this.initializing.then(
			() => {
				if (!this.closed) super.notification(method, params);
			},
			() => {}
		);
	}

	override request<Params, Result>(method: string, params: Params): Promise<Result> {
		const send = () => (this.closed ? Promise.reject(new Error('tinymist disconnected')) : super.request<Params, Result>(method, params));
		// Keep requests ordered behind notifications queued during the handshake.
		const request = !this.closed && this.connected && !this.serverCapabilities ? this.initializing.then(send) : send();
		// A view can disappear with a request in flight. Callers awaiting it still get the error.
		void request.catch(() => {});
		return request;
	}
}

export function createTransport(b: TexpileTypstBridge, settings: object, observeDiagnostics: (raw: string) => void): Transport {
	const pending = new Set<number>();
	let unsubscribe: (() => void) | undefined;
	let closed = false;
	return {
		send(message: string) {
			if (closed) return;
			if (message.includes('"id"')) {
				const { id, method } = JSON.parse(message);
				if (method && typeof id === 'number') pending.add(id);
			}
			b.send(withInitializationOptions(message, settings));
		},
		subscribe(handler: (value: string) => void) {
			unsubscribe = b.onMessage((raw) => {
				if (closed || handleServerMessage(raw, b, pending)) return;
				observeDiagnostics(raw);
				handler(normalizeCompletionJson(raw));
			});
		},
		unsubscribe(handler: (value: string) => void) {
			closed = true;
			unsubscribe?.();
			// disconnect() alone leaves even initialize waiting for its full request timeout.
			const error = { code: -32800, message: 'tinymist disconnected' };
			for (const id of pending) handler(JSON.stringify({ jsonrpc: '2.0', id, error }));
			pending.clear();
		}
	};
}

/**
 * The settings, on the `initialize` request itself.
 *
 * tinymist reads some settings only when it builds the project, and a later didChangeConfiguration
 * does not rebuild it for them - the lint switch is one, so pushed after the handshake it never took
 * effect. @codemirror/lsp-client has no initializationOptions of its own, so they are added here, on
 * the way out.
 */
function withInitializationOptions(message: string, settings: object): string {
	if (!message.includes('"initialize"')) return message;
	const msg = JSON.parse(message) as { method?: string; params?: Record<string, unknown> };
	if (msg.method !== 'initialize') return message;
	return JSON.stringify({ ...msg, params: { ...msg.params, initializationOptions: settings } });
}

/**
 * Subscribe to "the user clicked somewhere in the preview; put the caret there".
 *
 * The framed page cannot reach us directly and does not need to: it sends the span it was clicked
 * on over the data plane, tinymist resolves it, and the answer arrives here as a plain LSP
 * notification. This is exactly how tinymist's own VS Code extension implements click-to-jump.
 *
 * Positions are ZERO-based `[line, character]`, and either end may be null when the span could not
 * be resolved to a range.
 */
export type PreviewJumpInfo = {
	filepath: string;
	start: [number, number] | null;
	end: [number, number] | null;
};

/**
 * Where a preview jump goes. Held at module scope rather than passed to typstClient because the
 * handler is fixed at CONSTRUCTION - LSPClient takes notificationHandlers as config, and the pane
 * that wants the jumps mounts long after the client exists.
 */
let jumpHandler: ((jump: PreviewJumpInfo) => void) | null = null;

export function handlePreviewJump(_client: LSPClient, params: PreviewJumpInfo): boolean {
	jumpHandler?.(params);
	return true;
}

/** Route preview clicks to `handler`, or pass null to stop. */
export function setPreviewJumpHandler(handler: ((jump: PreviewJumpInfo) => void) | null): void {
	jumpHandler = handler;
}

/** file:// URI back to a plain path, undoing fileUri() */
export function pathFromUri(uri: string): string {
	try {
		const p = decodeURIComponent(new URL(uri).pathname);
		return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;
	} catch {
		return uri;
	}
}

/**
 * Retire answered requests and handle `window/showDocument` for preview clicks.
 *
 * Intercepted at the TRANSPORT rather than through the client's notificationHandlers, because this
 * is a REQUEST and not a notification - the server waits for a reply, and an unanswered one would
 * leave it hanging. The client has no hook for server-initiated requests, but the transport is ours.
 *
 * tinymist has a `customizedShowDocument` mode that sends a bespoke notification instead. We
 * deliberately do not turn it on: showDocument is the standard LSP method, so this keeps working if
 * that option ever goes away.
 *
 * Returns true when the message was ours to answer and should not be forwarded on.
 */
function handleServerMessage(json: string, b: TexpileTypstBridge, pending: Set<number>): boolean {
	let msg: {
		id?: number | string;
		method?: string;
		params?: { uri?: string; selection?: { start?: { line?: number; character?: number } } };
	};
	try {
		msg = JSON.parse(json);
	} catch {
		return false;
	}
	if (!msg.method && typeof msg.id === 'number') pending.delete(msg.id);
	if (msg.method !== 'window/showDocument' || msg.id === undefined) return false;

	const uri = msg.params?.uri;
	if (uri && jumpHandler) {
		const start = msg.params?.selection?.start;
		jumpHandler({
			filepath: pathFromUri(uri),
			start: start ? [start.line ?? 0, start.character ?? 0] : null,
			end: null
		});
	}
	// the server blocks on this reply
	b.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { success: !!(uri && jumpHandler) } }));
	return true;
}
