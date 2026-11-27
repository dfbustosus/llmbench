import { getRepos } from "@/trpc/server";

const POLL_INTERVAL_MS = 500;
const KEEPALIVE_INTERVAL_MS = 15_000;
const MAX_STREAM_LIFETIME_MS = 30 * 60 * 1000;
const MAX_RUN_ID_LENGTH = 64;
const EVENT_BATCH_LIMIT = 100;

const TERMINAL_EVENTS = new Set([
	"run:completed",
	"run:failed",
	"run:cancelled",
	"rescore:completed",
]);

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

function parseCursor(raw: string | null): number {
	if (raw === null || raw.trim().length === 0) {
		return 0;
	}
	const parsed = Number(raw);
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function sanitizeSseEventType(eventType: string): string {
	return eventType.replace(/[\r\n]+/g, "");
}

function sanitizeSseData(payload: string): string {
	return payload.replace(/[\r\n]+/g, " ");
}

export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
	const { runId } = await params;
	if (!runId || runId.trim().length === 0 || runId.length > MAX_RUN_ID_LENGTH) {
		return new Response("Invalid run ID", { status: 400 });
	}

	const repos = getRepos();
	const existingRun = await repos.evalRun.findById(runId);
	if (!existingRun) {
		return new Response("Run not found", { status: 404 });
	}

	// Read cursor from Last-Event-ID header (SSE reconnect) or query param (initial)
	const lastEventId = req.headers.get("Last-Event-ID");
	const url = new URL(req.url);
	const rawCursor =
		lastEventId && lastEventId.trim().length > 0 ? lastEventId : url.searchParams.get("cursor");
	const cursor = parseCursor(rawCursor);

	let closeStreamRef: (() => void) | undefined;

	const stream = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();
			let currentCursor = cursor;
			let closed = false;
			let polling = false;
			let pollTimer: ReturnType<typeof setInterval> | undefined;
			let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
			let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;

			const onAbort = () => {
				closeStream();
			};

			function cleanup() {
				if (pollTimer) clearInterval(pollTimer);
				if (keepaliveTimer) clearInterval(keepaliveTimer);
				if (lifetimeTimer) clearTimeout(lifetimeTimer);
				pollTimer = undefined;
				keepaliveTimer = undefined;
				lifetimeTimer = undefined;
				req.signal.removeEventListener("abort", onAbort);
			}

			function send(text: string) {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(text));
				} catch {
					closed = true;
					cleanup();
				}
			}

			function closeStream() {
				if (closed) return;
				closed = true;
				cleanup();
				try {
					controller.close();
				} catch {
					// Already closed
				}
			}

			closeStreamRef = closeStream;

			async function poll() {
				if (closed || polling) return;
				polling = true;
				try {
					let foundTerminal = false;

					while (!closed) {
						const events = repos.event.findAfterCursor(runId, currentCursor, EVENT_BATCH_LIMIT);
						if (events.length === 0) break;

						for (const event of events) {
							const safeType = sanitizeSseEventType(event.eventType);
							const safePayload = sanitizeSseData(event.payload);
							send(`event: ${safeType}\nid: ${event.seq}\ndata: ${safePayload}\n\n`);
							currentCursor = event.seq;
							if (TERMINAL_EVENTS.has(event.eventType)) {
								foundTerminal = true;
							}
						}

						if (events.length < EVENT_BATCH_LIMIT) break;
					}

					if (closed) return;

					if (foundTerminal) {
						send("event: stream:end\ndata: {}\n\n");
						closeStream();
						return;
					}

					const currentRun = await repos.evalRun.findById(runId);
					if (!currentRun || TERMINAL_STATUSES.has(currentRun.status)) {
						send("event: stream:end\ndata: {}\n\n");
						closeStream();
					}
				} catch {
					closeStream();
				} finally {
					polling = false;
				}
			}

			// Handle client disconnect
			req.signal.addEventListener("abort", onAbort, { once: true });

			// Initial poll (catch up on past events)
			await poll();

			// Don't start interval polling if stream was already closed
			if (closed || req.signal.aborted) return;

			pollTimer = setInterval(() => {
				void poll();
			}, POLL_INTERVAL_MS);
			keepaliveTimer = setInterval(() => {
				send(": keepalive\n\n");
			}, KEEPALIVE_INTERVAL_MS);
			lifetimeTimer = setTimeout(() => {
				closeStream();
			}, MAX_STREAM_LIFETIME_MS);
		},
		cancel() {
			closeStreamRef?.();
		},
	});

	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			Connection: "keep-alive",
		},
	});
}
