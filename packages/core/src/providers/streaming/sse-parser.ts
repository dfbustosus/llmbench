export interface SSEEvent {
	event?: string;
	data: string;
}

function parseSSEBlock(block: string): SSEEvent | undefined {
	if (!block.trim()) return undefined;

	let event: string | undefined;
	const dataLines: string[] = [];

	for (const line of block.split(/\r?\n/)) {
		if (line.startsWith("event:")) {
			const raw = line.slice(6);
			event = (raw.startsWith(" ") ? raw.slice(1) : raw).trim();
		} else if (line.startsWith("data:")) {
			const raw = line.slice(5);
			// Per WHATWG SSE spec, strip at most one leading U+0020 SPACE
			dataLines.push(raw.startsWith(" ") ? raw.slice(1) : raw);
		}
		// Ignore comment lines (starting with :) and other fields
	}

	if (dataLines.length > 0) {
		return { event, data: dataLines.join("\n") };
	}
	return undefined;
}

/**
 * Parse a Server-Sent Events stream from a ReadableStream<Uint8Array>.
 * Handles chunk boundaries, CRLF and LF line endings, multi-line data fields,
 * and event types per the WHATWG SSE specification.
 * Yields each complete SSE event as { event?, data }.
 */
export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });

			// SSE events are separated by blank lines (\n\n or \r\n\r\n)
			const parts = buffer.split(/\r?\n\r?\n/);
			// Last part may be incomplete — keep it in buffer
			buffer = parts.pop() ?? "";

			for (const part of parts) {
				const parsed = parseSSEBlock(part);
				if (parsed) yield parsed;
			}
		}

		// Flush any trailing multi-byte sequence and remaining buffered event(s)
		buffer += decoder.decode();
		if (buffer.trim()) {
			for (const part of buffer.split(/\r?\n\r?\n/)) {
				const parsed = parseSSEBlock(part);
				if (parsed) yield parsed;
			}
		}
	} finally {
		reader.releaseLock();
	}
}
