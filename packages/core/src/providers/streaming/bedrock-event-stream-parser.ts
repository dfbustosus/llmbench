import { ErrorCode, ProviderError } from "@llmbench/types";

export interface BedrockEvent {
	type: string;
	payload: unknown;
}

const MIN_FRAME_BYTES = 16; // 12-byte prelude + 4-byte message CRC
const MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap
const SHARED_DECODER = new TextDecoder();

function malformedFrameError(reason: string): ProviderError {
	return new ProviderError(
		ErrorCode.PROVIDER_API_ERROR,
		`Malformed Bedrock event stream: ${reason}`,
		{
			providerName: "bedrock",
			providerType: "bedrock",
		},
	);
}

function createBedrockStreamExceptionError(exceptionType: string, payload: unknown): ProviderError {
	const payloadObj =
		payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined;
	const errMsg =
		(typeof payloadObj?.message === "string" && payloadObj.message) ||
		(typeof payload === "string" && payload) ||
		exceptionType ||
		"Bedrock stream exception";
	const normalized = exceptionType.toLowerCase();
	const isThrottle = normalized === "throttlingexception";
	const isTransient =
		isThrottle ||
		normalized === "internalserverexception" ||
		normalized === "serviceunavailableexception" ||
		normalized === "modelstreamerrorexception";

	return new ProviderError(
		isThrottle ? ErrorCode.PROVIDER_RATE_LIMIT : ErrorCode.PROVIDER_API_ERROR,
		`Bedrock stream exception (${exceptionType || "unknown"}): ${errMsg}`,
		{
			providerName: "bedrock",
			providerType: "bedrock",
			statusCode: isThrottle ? 429 : isTransient ? 503 : undefined,
		},
	);
}

/**
 * Parse AWS Bedrock's binary event stream format from a ReadableStream<Uint8Array>.
 * The format uses: 4-byte total length, 4-byte headers length, 4-byte prelude CRC,
 * headers section, payload, 4-byte message CRC.
 *
 * We extract the :event-type and :exception-type headers and parse the JSON payload
 * for each message. Throws ProviderError on malformed frames or stream exceptions.
 */
export async function* parseBedrockEventStream(
	body: ReadableStream<Uint8Array>,
): AsyncGenerator<BedrockEvent> {
	const reader = body.getReader();
	let buffer: Uint8Array = new Uint8Array(0);

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			// Append new data to buffer
			if (buffer.length === 0) {
				buffer = value;
			} else {
				const newBuffer = new Uint8Array(buffer.length + value.length);
				newBuffer.set(buffer);
				newBuffer.set(value, buffer.length);
				buffer = newBuffer;
			}

			let offset = 0;
			const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

			// Parse complete messages using a moving cursor (avoids O(K^2) buffer.slice copies)
			while (buffer.length - offset >= 12) {
				const totalLength = view.getUint32(offset);
				if (totalLength < MIN_FRAME_BYTES || totalLength > MAX_FRAME_BYTES) {
					throw malformedFrameError(
						`invalid totalLength ${totalLength} (must be between ${MIN_FRAME_BYTES} and ${MAX_FRAME_BYTES})`,
					);
				}

				const headersLength = view.getUint32(offset + 4);
				// Prelude is 12 bytes, message CRC is 4 bytes
				const headersStart = offset + 12;
				const headersEnd = headersStart + headersLength;
				const payloadEnd = offset + totalLength - 4;
				if (headersEnd > payloadEnd) {
					throw malformedFrameError(
						`headersEnd (${headersEnd - offset}) exceeds payloadEnd (${payloadEnd - offset})`,
					);
				}

				// Wait for full message before reading headers/payload
				if (buffer.length - offset < totalLength) break;

				const payloadStart = headersEnd;

				// Parse headers to find :event-type / :exception-type / :message-type
				let eventType = "";
				let exceptionType = "";
				let messageType = "";
				let pos = headersStart;

				while (pos < headersEnd) {
					const nameLength = buffer[pos++];
					if (pos + nameLength + 1 > headersEnd) {
						throw malformedFrameError("header name exceeds headers length");
					}
					const name = SHARED_DECODER.decode(buffer.subarray(pos, pos + nameLength));
					pos += nameLength;
					const headerType = buffer[pos++];

					switch (headerType) {
						case 0: // BOOL_TRUE
						case 1: // BOOL_FALSE
							break;
						case 2: // BYTE
							pos += 1;
							break;
						case 3: // SHORT
							pos += 2;
							break;
						case 4: // INTEGER
							pos += 4;
							break;
						case 5: // LONG
						case 8: // TIMESTAMP
							pos += 8;
							break;
						case 9: // UUID
							pos += 16;
							break;
						case 6: {
							// BYTE_ARRAY
							if (pos + 2 > headersEnd) {
								throw malformedFrameError("truncated byte array header length");
							}
							const valueLength = view.getUint16(pos);
							pos += 2 + valueLength;
							break;
						}
						case 7: {
							// STRING
							if (pos + 2 > headersEnd) {
								throw malformedFrameError("truncated string header length");
							}
							const valueLength = view.getUint16(pos);
							pos += 2;
							if (pos + valueLength > headersEnd) {
								throw malformedFrameError("string header value exceeds headers length");
							}
							const headerValue = SHARED_DECODER.decode(buffer.subarray(pos, pos + valueLength));
							pos += valueLength;

							if (name === ":event-type") {
								eventType = headerValue;
							} else if (name === ":exception-type") {
								exceptionType = headerValue;
							} else if (name === ":message-type") {
								messageType = headerValue;
							}
							break;
						}
						default:
							throw malformedFrameError(`unknown header type ${headerType}`);
					}

					if (pos > headersEnd) {
						throw malformedFrameError("header value exceeds headers length");
					}
				}

				// Extract and parse payload without copying bytes
				const payloadBytes = buffer.subarray(payloadStart, payloadEnd);
				let payload: unknown = {};
				if (payloadBytes.length > 0) {
					const payloadText = SHARED_DECODER.decode(payloadBytes);
					try {
						payload = JSON.parse(payloadText);
					} catch {
						// Non-JSON payload, store as string
						payload = payloadText;
					}
				}

				// Advance cursor past this message
				offset += totalLength;

				if (exceptionType || messageType === "exception") {
					throw createBedrockStreamExceptionError(exceptionType, payload);
				}

				if (eventType) {
					yield { type: eventType, payload };
				}
			}

			// Retain only unparsed trailing bytes
			if (offset > 0) {
				buffer = offset < buffer.length ? buffer.subarray(offset) : new Uint8Array(0);
			}
		}

		if (buffer.length > 0) {
			throw malformedFrameError(
				`unexpected EOF with ${buffer.length} trailing byte(s) in incomplete frame`,
			);
		}
	} finally {
		reader.releaseLock();
	}
}
