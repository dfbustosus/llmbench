import { ErrorCode, ProviderError } from "@llmbench/types";
import { describe, expect, it } from "vitest";
import { parseBedrockEventStream } from "../providers/streaming/bedrock-event-stream-parser.js";
import { parseNDJSON } from "../providers/streaming/ndjson-parser.js";
import { parseSSE } from "../providers/streaming/sse-parser.js";

function toStream(text: string): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			controller.enqueue(encoder.encode(text));
			controller.close();
		},
	});
}

function toChunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			controller.close();
		},
	});
}

describe("SSE Parser", () => {
	it("should parse basic SSE events", async () => {
		const stream = toStream("data: hello\n\ndata: world\n\n");
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toEqual([
			{ event: undefined, data: "hello" },
			{ event: undefined, data: "world" },
		]);
	});

	it("should parse events with event types", async () => {
		const stream = toStream(
			'event: message_start\ndata: {"type":"start"}\n\nevent: content_block_delta\ndata: {"text":"hi"}\n\n',
		);
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(2);
		expect(events[0].event).toBe("message_start");
		expect(events[1].event).toBe("content_block_delta");
	});

	it("should handle [DONE] sentinel", async () => {
		const stream = toStream('data: {"content":"hi"}\n\ndata: [DONE]\n\n');
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(2);
		expect(events[1].data).toBe("[DONE]");
	});

	it("should handle events split across chunk boundaries", async () => {
		const stream = toChunkedStream(["data: hel", "lo\n\ndata: world\n\n"]);
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(2);
		expect(events[0].data).toBe("hello");
		expect(events[1].data).toBe("world");
	});

	it("should handle multi-line data fields", async () => {
		const stream = toStream("data: line1\ndata: line2\n\n");
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(1);
		expect(events[0].data).toBe("line1\nline2");
	});

	it("should skip empty events", async () => {
		const stream = toStream("\n\ndata: hello\n\n\n\n");
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(1);
		expect(events[0].data).toBe("hello");
	});

	it("should parse CRLF event delimiters and line endings", async () => {
		const stream = toStream(
			'event: content_block_delta\r\ndata: {"text":"hi"}\r\n\r\nevent: message_stop\r\ndata: {}\r\n\r\n',
		);
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toEqual([
			{ event: "content_block_delta", data: '{"text":"hi"}' },
			{ event: "message_stop", data: "{}" },
		]);
	});

	it("should handle CRLF delimiters split across chunk boundaries", async () => {
		const stream = toChunkedStream(["data: first\r\n\r", "\ndata: second\r\n\r\n"]);
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toEqual([
			{ event: undefined, data: "first" },
			{ event: undefined, data: "second" },
		]);
	});

	it("should strip at most one leading space after data: per WHATWG SSE spec", async () => {
		const stream = toStream("data:  indented\n\ndata:\ttabbed\n\ndata:no-space\n\n");
		const events = [];
		for await (const event of parseSSE(stream)) {
			events.push(event);
		}
		expect(events).toEqual([
			{ event: undefined, data: " indented" },
			{ event: undefined, data: "\ttabbed" },
			{ event: undefined, data: "no-space" },
		]);
	});
});

describe("NDJSON Parser", () => {
	it("should parse newline-delimited JSON", async () => {
		const stream = toStream('{"a":1}\n{"b":2}\n');
		const results = [];
		for await (const item of parseNDJSON(stream)) {
			results.push(item);
		}
		expect(results).toEqual([{ a: 1 }, { b: 2 }]);
	});

	it("should skip empty lines", async () => {
		const stream = toStream('{"a":1}\n\n{"b":2}\n');
		const results = [];
		for await (const item of parseNDJSON(stream)) {
			results.push(item);
		}
		expect(results).toEqual([{ a: 1 }, { b: 2 }]);
	});

	it("should handle lines split across chunks", async () => {
		const stream = toChunkedStream(['{"a":', "1}\n", '{"b":2}\n']);
		const results = [];
		for await (const item of parseNDJSON(stream)) {
			results.push(item);
		}
		expect(results).toEqual([{ a: 1 }, { b: 2 }]);
	});

	it("should handle trailing data without newline", async () => {
		const stream = toStream('{"a":1}');
		const results = [];
		for await (const item of parseNDJSON(stream)) {
			results.push(item);
		}
		expect(results).toEqual([{ a: 1 }]);
	});
});

describe("Bedrock Event Stream Parser", () => {
	function buildBedrockMessage(eventType: string, payload: unknown): Uint8Array {
		const encoder = new TextEncoder();
		const payloadBytes = encoder.encode(JSON.stringify(payload));

		// Build header: :event-type string
		const eventTypeBytes = encoder.encode(eventType);
		const headerName = encoder.encode(":event-type");
		// Header format: nameLen(1) + name + type(1:7=string) + valueLen(2) + value
		const headerLen = 1 + headerName.length + 1 + 2 + eventTypeBytes.length;

		const totalLen = 12 + headerLen + payloadBytes.length + 4; // prelude(12) + headers + payload + msgCRC(4)
		const msg = new Uint8Array(totalLen);
		const view = new DataView(msg.buffer);

		// Prelude: totalLen(4) + headersLen(4) + preludeCRC(4)
		view.setUint32(0, totalLen);
		view.setUint32(4, headerLen);
		view.setUint32(8, 0); // CRC placeholder

		let pos = 12;
		// Header: nameLen
		msg[pos++] = headerName.length;
		msg.set(headerName, pos);
		pos += headerName.length;
		// Header type: 7 = string
		msg[pos++] = 7;
		// Value length (2 bytes big-endian)
		view.setUint16(pos, eventTypeBytes.length);
		pos += 2;
		msg.set(eventTypeBytes, pos);
		pos += eventTypeBytes.length;

		// Payload
		msg.set(payloadBytes, pos);
		pos += payloadBytes.length;

		// Message CRC placeholder
		view.setUint32(pos, 0);

		return msg;
	}

	it("should parse a single Bedrock event", async () => {
		const msg = buildBedrockMessage("contentBlockDelta", {
			delta: { text: "Hello" },
		});
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(msg);
				controller.close();
			},
		});

		const events = [];
		for await (const event of parseBedrockEventStream(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(1);
		expect(events[0].type).toBe("contentBlockDelta");
		expect(events[0].payload).toEqual({ delta: { text: "Hello" } });
	});

	it("should parse multiple Bedrock events", async () => {
		const msg1 = buildBedrockMessage("contentBlockDelta", { delta: { text: "Hi" } });
		const msg2 = buildBedrockMessage("metadata", { usage: { inputTokens: 5 } });
		const combined = new Uint8Array(msg1.length + msg2.length);
		combined.set(msg1);
		combined.set(msg2, msg1.length);

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(combined);
				controller.close();
			},
		});

		const events = [];
		for await (const event of parseBedrockEventStream(stream)) {
			events.push(event);
		}
		expect(events).toHaveLength(2);
		expect(events[0].type).toBe("contentBlockDelta");
		expect(events[1].type).toBe("metadata");
	});

	function buildRawHeader(
		name: string,
		type: number,
		valueBytes: Uint8Array,
		includeLengthPrefix = false,
	): Uint8Array {
		const encoder = new TextEncoder();
		const nameBytes = encoder.encode(name);
		const total = 1 + nameBytes.length + 1 + (includeLengthPrefix ? 2 : 0) + valueBytes.length;
		const buf = new Uint8Array(total);
		const view = new DataView(buf.buffer);
		let pos = 0;
		buf[pos++] = nameBytes.length;
		buf.set(nameBytes, pos);
		pos += nameBytes.length;
		buf[pos++] = type;
		if (includeLengthPrefix) {
			view.setUint16(pos, valueBytes.length);
			pos += 2;
		}
		buf.set(valueBytes, pos);
		return buf;
	}

	function buildCustomBedrockFrame(headers: Uint8Array[], payload: unknown): Uint8Array {
		const encoder = new TextEncoder();
		const payloadBytes = encoder.encode(JSON.stringify(payload));
		const headersLen = headers.reduce((sum, h) => sum + h.length, 0);
		const totalLen = 12 + headersLen + payloadBytes.length + 4;
		const msg = new Uint8Array(totalLen);
		const view = new DataView(msg.buffer);
		view.setUint32(0, totalLen);
		view.setUint32(4, headersLen);
		view.setUint32(8, 0);
		let pos = 12;
		for (const h of headers) {
			msg.set(h, pos);
			pos += h.length;
		}
		msg.set(payloadBytes, pos);
		pos += payloadBytes.length;
		view.setUint32(pos, 0);
		return msg;
	}

	it("should skip non-string headers cleanly and still read :event-type", async () => {
		const encoder = new TextEncoder();
		const headers = [
			buildRawHeader(":bool-flag", 0, new Uint8Array(0)), // BOOL_TRUE
			buildRawHeader(":int-header", 4, new Uint8Array([0, 0, 0, 42])), // INTEGER
			buildRawHeader(":timestamp", 8, new Uint8Array(8)), // TIMESTAMP
			buildRawHeader(":bytes", 6, new Uint8Array([1, 2, 3]), true), // BYTE_ARRAY
			buildRawHeader(":event-type", 7, encoder.encode("contentBlockDelta"), true),
		];
		const frame = buildCustomBedrockFrame(headers, { delta: { text: "ok" } });
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(frame);
				controller.close();
			},
		});

		const events = [];
		for await (const event of parseBedrockEventStream(stream)) {
			events.push(event);
		}
		expect(events).toEqual([{ type: "contentBlockDelta", payload: { delta: { text: "ok" } } }]);
	});

	it("should throw ProviderError when totalLength < 16", async () => {
		const badFrame = new Uint8Array(16);
		const view = new DataView(badFrame.buffer);
		view.setUint32(0, 0); // totalLength = 0 (would previously cause an infinite loop)
		view.setUint32(4, 0);
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(badFrame);
				controller.close();
			},
		});

		await expect(async () => {
			for await (const _ of parseBedrockEventStream(stream)) {
				// consume
			}
		}).rejects.toThrow(ProviderError);
	});

	it("should throw ProviderError when totalLength exceeds 16 MiB cap", async () => {
		const badFrame = new Uint8Array(16);
		const view = new DataView(badFrame.buffer);
		view.setUint32(0, 16 * 1024 * 1024 + 1);
		view.setUint32(4, 0);
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(badFrame);
				controller.close();
			},
		});

		await expect(async () => {
			for await (const _ of parseBedrockEventStream(stream)) {
				// consume
			}
		}).rejects.toThrow(ProviderError);
	});

	it("should throw ProviderError when headersEnd exceeds payloadEnd", async () => {
		const badFrame = new Uint8Array(20);
		const view = new DataView(badFrame.buffer);
		view.setUint32(0, 20);
		view.setUint32(4, 100); // headersLength > totalLength - 16
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(badFrame);
				controller.close();
			},
		});

		await expect(async () => {
			for await (const _ of parseBedrockEventStream(stream)) {
				// consume
			}
		}).rejects.toThrow(ProviderError);
	});

	it("should throw retryable ProviderError on Bedrock :exception-type throttling frame", async () => {
		const encoder = new TextEncoder();
		const headers = [
			buildRawHeader(":message-type", 7, encoder.encode("exception"), true),
			buildRawHeader(":exception-type", 7, encoder.encode("throttlingException"), true),
		];
		const frame = buildCustomBedrockFrame(headers, { message: "Rate exceeded" });
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(frame);
				controller.close();
			},
		});

		try {
			for await (const _ of parseBedrockEventStream(stream)) {
				// consume
			}
			expect.unreachable("Expected ProviderError");
		} catch (err) {
			expect(err).toBeInstanceOf(ProviderError);
			const providerErr = err as ProviderError;
			expect(providerErr.code).toBe(ErrorCode.PROVIDER_RATE_LIMIT);
			expect(providerErr.statusCode).toBe(429);
			expect(providerErr.isRetryable).toBe(true);
			expect(providerErr.message).toContain("Rate exceeded");
		}
	});

	it("should throw ProviderError on truncated Bedrock frame at EOF", async () => {
		// Case 1: Frame header declares full length, but stream ends mid-payload
		const validMsg = buildBedrockMessage("contentBlockDelta", {
			delta: { text: "Hello" },
		});
		const truncatedFrame = validMsg.subarray(0, validMsg.length - 5);
		const truncatedStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(truncatedFrame);
				controller.close();
			},
		});

		await expect(async () => {
			for await (const _ of parseBedrockEventStream(truncatedStream)) {
				// consume
			}
		}).rejects.toThrow(ProviderError);

		// Case 2: Valid frame followed by trailing partial prelude (< 12 bytes) at EOF
		const trailingPrelude = new Uint8Array([0, 0, 0, 20, 0]);
		const combined = new Uint8Array(validMsg.length + trailingPrelude.length);
		combined.set(validMsg);
		combined.set(trailingPrelude, validMsg.length);
		const trailingStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(combined);
				controller.close();
			},
		});

		const yielded: unknown[] = [];
		await expect(async () => {
			for await (const event of parseBedrockEventStream(trailingStream)) {
				yielded.push(event);
			}
		}).rejects.toThrow(ProviderError);
		expect(yielded).toHaveLength(1);
	});
});
