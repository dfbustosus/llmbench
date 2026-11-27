# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-11-27

### Added

- **Local Evaluation Studio (`@llmbench/web`)**
  - Provider management page and form dialog with CRUD, connection testing (`provider.testConnection`), and secret-safe config persistence
  - Start Evaluation Run dialog, background run controller with concurrency cap (`MAX_ACTIVE_RUNS`), live SSE cancellation events, and active-run abort on delete
  - Run latency percentile summary (`p50` / `p95` / `p99`) on run detail pages
  - Web server test suite (`apps/web/vitest.config.ts`)
- **Statistical Evaluation Rigor (`@llmbench/core`, `@llmbench/types`, `@llmbench/cli`)**
  - **Multi-trial evaluation**: `trials` and `passThreshold` options across `EvalRunConfig`, `LLMBenchConfig.defaults`, SDK `evaluate()` / `evaluateQuick()`, CLI `llmbench run --trials --pass-threshold`, and Web `evalRun.start`
  - **Unbiased `pass@k` & `pass^k` metrics**: exact Chen et al. (2021) unbiased `pass@k` and τ-bench (Yao et al. 2024) hypergeometric `pass^k` estimators (`computePassAtK`, `computePassPowerK`, `computeRunPassAtK`)
  - **Latency & TTFT percentiles**: `computeLatencyPercentiles` (`p50`, `p95`, `p99`, `min`, `max`, `mean`, `count`) surfaced in `EvaluateSummary`, `LatencyComparison` (`p50`/`p95`), CLI run summaries/`--json`, and the web dashboard
  - Schema V5 migration adding `eval_results.trial_index`, 4-column `idx_eval_results_unique(run_id, test_case_id, provider_id, trial_index)`, and `eval_runs` query indexes
- **CLI & Shared Contracts**
  - `llmbench serve --web-dir` / `LLMBENCH_WEB_DIR` option and hardened startup planning
  - `llmbench rescore --db` flag for offline deterministic rescoring without a config file or API keys
  - Runtime const tuples `PROVIDER_TYPES`, `SCORER_TYPES`, `INLINE_SCORER_TYPES`, and `RETRYABLE_STATUS_CODES` (`408`, `429`, `500`, `502`, `503`, `504`, `529`)
  - `closeDB()` and centralized `sanitizeProviderConfig()` exported from `@llmbench/db`
  - Atomic `ScoreRepository.replaceRunScores()` for transactional rescoring

### Security

- **Centralized provider credential sanitization**: `sanitizeProviderConfig()` enforced inside `ProviderRepository` (create, update, and read) as well as CLI, SDK, and Web tRPC responses — strips top-level and nested `extra` secrets (`apiKey`, AWS `accessKeyId`/`secretAccessKey`/`sessionToken`, `headers`, `token`, `password`, etc.) while preserving `tools` schemas
- **Web dashboard SSRF & network hardening**: Next.js `dev`/`start` bound to `127.0.0.1` by default; `validateProviderBaseUrl()` and `assertSafeOutboundProvider()` enforce HTTPS, loopback-only default for `ollama`, full 8-hextet IPv6 & reserved IPv4 blocks, and `LLMBENCH_ALLOWED_BASE_URLS` allowlisting; all provider `fetch()` calls enforce `redirect: "error"`
- **Prompt injection hardening in LLM scorers**: `LLMJudgeScorer`, RAG scorers, and `GoalCompletionScorer` now use `ChatMessage[]` role separation, XML data delimiters (`wrapXmlTag`), and `JUDGE_CALL_OVERRIDES` (clearing evaluated `tools`/`toolChoice`/`systemMessage`/`temperature`)
- **Exporter & CLI hardening**: CSV formula injection neutralization in `csv-exporter.ts`, single-quote (`&#39;`) escaping + strict CSP `<meta>` tag in `html-exporter.ts`, safe `JSON.stringify` escaping in `llmbench init`, URL encoding for Google `model`, and AWS region regex validation in `BedrockProvider`
- **API & SSE hardening**: Strict Zod bounds, `TRPCError` mapping, and stack-redacting `errorFormatter` across tRPC routers; SSE `/api/events/[runId]` validates `runId`/`cursor`, sanitizes CR/LF, terminates on completed runs, caps lifetime, and cleans up on `cancel()`
- Added `*.pem` and `*.key` to `.gitignore` and patched `postcss` via pnpm override

### Fixed

- **Provider retries & streaming**: All HTTP providers (`openai-compatible`, `anthropic`, `google`, `bedrock`, `ollama`) now check `!response.ok` before parsing JSON, throw typed `ProviderError` / `TimeoutError` / `CancellationError` with `Retry-After` and `AbortSignal.any()`, and handle Anthropic SSE `event: error` frames, Google multi-part text chunks, CRLF SSE delimiters, and Bedrock frame bounds + truncated EOF errors
- **Caching & accounting**: `CacheRepository.create()` upserts on conflict so expired TTL entries refresh; `EvaluationEngine` hashes full `provider.generationConfig` and `trialIndex` into cache keys, skips cost/latency inflation on cache hits, emits real `avgScore` on `run:completed`, handles empty datasets cleanly, and avoids duplicate inserts on scorer failure
- **Scorers & templates**: Propagated `config.id`/`config.name` through `createScorer()` and disambiguated duplicate inline assertions (`createScorersFromAssertions`) to prevent SQLite `UNIQUE` crashes; fixed `is-valid-function-call` for provider tool-call arrays, `dataset-loader.ts` assertion allowlist sync, `parseJsonResponse` + `parseStrictBoolean` + `clampUnitScore`, `JsonSchemaScorer` validator caching, `JsonMatchScorer` array check, `ToolCallAccuracyScorer` malformed-JSON guard, Unicode `tokenizer.ts`, `BleuScorer` weight normalization, `EmbeddingSimilarityScorer` error handling, and `template-engine.ts` `Object.hasOwn` lookup
- **Comparison & rescoring**: Fixed `RunComparator` multi-provider & multi-trial regression grouping and eliminated N+1 score queries; made `RescoringEngine` concurrent and transactional (preserving existing scores on cancellation or total failure); fixed CLI `serve` `.next/BUILD_ID` detection, dynamic CLI version reading, `eval --no-save` error handling & reference-free scorers, and Web Studio provider `update` config preservation, accurate cascade-delete warning, and live failed-case count

### Changed

- **Performance**: Added SQLite `synchronous = NORMAL` and `busy_timeout = 5000`, skipped redundant startup dedup scans on up-to-date DBs, parallelized per-case scoring with `Promise.all`, memoized `outputIndependent` RAG scorers (`context-precision`, `context-recall`) across providers/trials, switched `ScoreRepository.deleteByRunId()` to a SQL subquery, added `RetryHandler` equal jitter + `Retry-After`, and upgraded `ConcurrencyManager` to an O(1) slot-handoff queue
- **Packaging & CI**: Narrowed published `"files"` allowlists, updated `@llmbench/ui` `"sideEffects": ["*.css"]`, migrated `vitest.workspace.ts` to Vitest 4 `vitest.config.ts`, updated `biome.json` schema (`2.5.0`) and `turbo.json` cache outputs, upgraded CI/release actions to Node 24 runtime, and added release tag-version verification + `pnpm audit --audit-level=high` to `release.yml`

## [1.0.4] - 2026-03-27

### Added

- **Format validation scorers** — 4 deterministic scorers for output format assertions
  - `is-json` — validates output is parseable JSON, optional strict mode rejects primitives
  - `is-sql` — heuristic SQL validation (keyword, balanced parentheses, closed string literals)
  - `is-xml` — stack-based XML tag matching with declaration/comment stripping
  - `is-valid-function-call` — validates JSON with `function.name` + `function.arguments` structure
  - All 4 can be used as inline per-test-case assertions (deterministic, no provider needed)
- **Typed error hierarchy** — `LLMBenchError` base class with string error codes
  - `ConfigError` — config validation, missing files (`CONFIG_NOT_FOUND`, `CONFIG_VALIDATION`)
  - `ProviderError` — API failures with `statusCode`, `providerName`, and `isRetryable` getter (`PROVIDER_API_ERROR`, `PROVIDER_AUTH_ERROR`, `PROVIDER_RATE_LIMIT`)
  - `ScorerError` — missing dependencies, unknown types (`SCORER_NOT_FOUND`, `SCORER_INVALID_CONFIG`, `SCORER_UNSUPPORTED_INLINE`)
  - `TimeoutError` — operation exceeded time limit (`TIMEOUT`)
  - `ErrorCode` const object with 12 string codes for programmatic `switch`/`if` handling
  - All classes exported from `@llmbench/types` and `@llmbench/types/errors` subpath

### Fixed

- `RetryHandler` now bails immediately on non-retryable errors instead of wasting time on exponential backoff. `ConfigError`, `ScorerError`, and `ProviderError(401/403)` are never retried. Previously ALL errors were retried 3x with backoff — wasting 7+ seconds on errors that could never succeed.
- SQL scorer handles SQL-escaped quotes (`'O''Brien'`) correctly
- SQL scorer ignores parentheses inside string literals

### Changed

- Scorer count increased from 19 to 23 (4 format validators)
- 61 `throw new Error()` calls migrated to typed errors across providers, config-loader, and scorer factory
- `RetryHandler` uses `shouldRetry()` method with `instanceof` checks instead of retrying all errors
- Provider API error throws now carry HTTP status code for programmatic retry decisions

## [1.0.3] - 2026-03-26

### Added

- **RAG evaluation scorers** — 4 Ragas-style metrics for retrieval-augmented generation evaluation
  - `context-precision` — Average Precision over LLM-judged chunk relevance (1 LLM call)
  - `context-recall` — Fraction of ground truth claims inferable from retrieved context (2 LLM calls)
  - `faithfulness` — Fraction of answer claims supported by context, quantifies hallucination (2 LLM calls)
  - `answer-relevancy` — Reverse-question similarity to original question (1 LLM call)
  - Shared utilities: `extractClaims`, `classifyClaims`, `parseJsonResponse` for DRY LLM-based scoring
  - Convention: users store retrieved documents as `context.contexts: string[]` in test case context
- **Agent/tool-use evaluation scorers** — 3 metrics for evaluating agent behavior
  - `tool-call-accuracy` — Deterministic: compares actual vs expected tool calls (name + deep-equal arguments, key-order insensitive)
  - `trajectory-validation` — Deterministic: validates tool call ordering via Longest Common Subsequence (extra calls allowed)
  - `goal-completion` — LLM-based: judges whether the agent achieved its stated goal (1 LLM call)
  - Engine injects `response.toolCalls` into scorer context so agent scorers access actual tool calls
  - Users provide expected calls via `context.expectedToolCalls` in test case context
- `IScorer.score()` extended with optional 4th parameter `context?: Record<string, unknown>` for passing test case context to scorers (backward-compatible)
- `scorerOptions` field on `EvaluateOptions` and `EvaluateQuickOptions` — enables LLM-based scorers (RAG, agent, llm-judge) via the programmatic SDK
- CLI commands (`run`, `eval`, `rescore`) now resolve `options.provider` from configured providers, enabling LLM-based scorers via config
- `tool-call-accuracy` and `trajectory-validation` can be used as inline per-test-case assertions (deterministic, no provider needed)

### Fixed

- `picomatch` ReDoS vulnerability (GHSA-c2c7-rcm5-vvqj) patched via pnpm override to `>=4.0.4`
- Context Precision scorer pads verdicts with `false` when LLM returns fewer than expected, preventing inflated AP scores
- `extractContexts` now filters empty and whitespace-only strings from context arrays
- `evaluate()` SDK previously could not create LLM-based scorers (llm-judge, embedding-similarity) — now accepts `scorerOptions`

### Changed

- Scorer count increased from 12 to 19 (4 RAG + 3 agent)
- `WeightedAverageScorer` forwards the `context` parameter to child scorers
- `EvaluationEngine` merges `response.toolCalls` into scorer context before scoring
- `RescoringEngine` merges stored `result.toolCalls` into scorer context when rescoring

## [1.0.2] - 2026-03-22

### Added

- **Structured output / JSON mode** — `responseFormat: { type: "json_object" }` on `ProviderConfig`
  - Native support for OpenAI, Azure OpenAI, Mistral, Together (`response_format`), Google (`responseMimeType`), Ollama (`format: "json"`)
  - System prompt fallback with warning for Anthropic and Bedrock (no native JSON mode)
  - `--json-mode` CLI flag for `eval` command
  - Config validation rejects invalid `responseFormat` values
  - Cache key includes `responseFormat` for correct differentiation
- **Tool/function calling support** — `tools` and `toolChoice` on `ProviderConfig`, `toolCalls` on `ProviderResponse`
  - Canonical `ToolDefinition` type (OpenAI format) mapped per-provider to native APIs
  - `ToolCall` normalized output from all providers (Anthropic `tool_use`, Google `functionCall`, Bedrock `toolUse`)
  - `toolChoice` support: `"auto"`, `"required"`, `"none"`, or specific function targeting
  - `tool_calls` column added to `eval_results` and `cache_entries` (schema V3 migration)
  - `toolCalls` persisted in evaluation results and cached responses
  - Cache key includes `tools` and `toolChoice`
  - Config validation for tool definitions and tool choice values
- **Streaming responses with TTFT measurement** — `stream: true` on `ProviderConfig`, `timeToFirstTokenMs` on `ProviderResponse`
  - Internal streaming for all providers: OpenAI-compatible (SSE), Anthropic (SSE), Google (SSE), Ollama (NDJSON), Bedrock (binary event stream)
  - Reusable streaming parsers: `parseSSE`, `parseNDJSON`, `parseBedrockEventStream`
  - Time-to-first-token (TTFT) measured when first content token arrives
  - `time_to_first_token_ms` column added to `eval_results` (schema V4 migration)
  - TTFT displayed in CLI results table when available
  - Cached responses return `timeToFirstTokenMs: 0`
  - Silent fallback to non-streaming when tools are configured
- `ResponseFormat`, `ToolDefinition`, `ToolCall`, `ToolChoice`, `ToolFunction` types exported from `@llmbench/types`
- `tools`, `toolChoice`, `responseFormat` exposed as readonly properties on `IProvider` and `BaseProvider`
- `responseFormat`, `tools`, `toolChoice` propagated to cache key via engine `configOverrides`

### Changed

- Schema version bumped from 2 to 4 (V3: tool_calls columns, V4: time_to_first_token_ms)
- `ProviderResponse.output` set to `JSON.stringify(toolCalls)` when model returns only tool calls (no text)
- `eval_results` table now includes `tool_calls TEXT` and `time_to_first_token_ms REAL` columns
- `cache_entries` table now includes `tool_calls TEXT` column

## [1.0.1] - 2026-03-21

### Added

- UNIQUE constraint on `providers(project_id, name)` — prevents duplicate provider names per project
- UNIQUE constraint on `datasets(project_id, name, version)` — prevents duplicate dataset versions
- Schema migration V2 with deduplication of pre-existing duplicate rows
- `columnExists()` helper for safe schema introspection during migrations
- `ProviderRepository.findByProjectAndName()` — efficient O(1) lookup leveraging unique index
- `ProviderRepository.update()` — update provider type, model, or config after creation
- Pagination (`limit`/`offset`) on `CostRecordRepository.findByRunId()` and `ScoreRepository.findByRunId()`
- `DEFAULT_LIMITS` and `BATCH_CHUNK_SIZE` shared constants — single source of truth for pagination defaults
- Dependabot configuration for automated dependency updates
- CODE_OF_CONDUCT.md (Contributor Covenant v2.1)
- GitHub issue templates (bug report, feature request) and PR template
- `apps/web/README.md` with architecture, tech stack, and development setup

### Fixed

- Migration system no longer swallows real errors — replaced `try/catch ALTER TABLE` with `columnExists()` checks
- `TestCaseRepository.createMany()` and `ScoreRepository.createMany()` now wrapped in transactions for atomicity across chunks
- SDK `evaluate()` now uses find-or-create for providers — prevents unique constraint crash on repeated calls
- Provider lookup in CLI commands uses `findByProjectAndName()` — O(1) indexed query instead of fetch-all + filter
- Dataset creation in `eval` command and web dashboard uses auto-versioning to prevent constraint violations
- Pagination defaults extracted from magic numbers to named `DEFAULT_LIMITS` constants (DRY)
- `@llmbench/db` README rewritten — fixed 31 inaccuracies including wrong method names, missing methods, incorrect API signatures, and undocumented pagination
- `apps/cli/README.md` — fixed scorer count (7 → 12), added 4 missing providers, fixed Claude Haiku pricing
- All documentation updated to reflect correct 1.0.0 versioning (was 0.1.x)
- Removed phantom "openai-compatible" provider type from docs (it's a base class, not a standalone type)

### Changed

- Schema version bumped to 2
- CI security audit now fails on critical/high advisories (previously `continue-on-error`)

## [1.0.0] - 2026-03-15

### Added

- YAML config support — `llmbench.config.yaml` and `.yml` alongside TypeScript/JavaScript configs
- YAML dataset support — `--dataset` flag now accepts `.yaml` and `.yml` files
- Per-test-case assertions — `assert` field on test cases overrides global scorers with inline rules
- `TestCaseAssertion` type with `type`, `value`, `weight`, and `options` fields
- Dataset loader (`loadDataset()`) for JSON and YAML with full assertion validation
- `--format yaml` option for `llmbench init` — generates YAML config + dataset with assertion examples
- `llmbench eval` command — quick inline evaluation without dataset files
  - Provider shorthand: `-p openai:gpt-4o`
  - Expected output scoring: `-e "expected" -s exact-match`
  - System message, temperature, max-tokens controls
  - Stdin piping support
  - `--no-save` fast path (skip DB)
- Export system — `-o` flag on `run`, `eval`, and `compare` commands
  - JSON export with full result metadata
  - CSV export with scorer columns and summary sections
  - HTML export with self-contained styled reports
- `--json` flag for CI pipeline output on `run`, `eval`, and `compare`
- `--no-cache` and `--clear-cache` flags for `run` command
- `--threshold` and `--max-failure-rate` CI gate flags for `run` command
- `--fail-on-regression` and `--min-severity` flags for `compare` command
- SDK functions: `evaluate()` and `evaluateQuick()` for programmatic usage
- Response caching with SHA-256 keys and optional TTL expiry
- Dataset versioning with content hash tracking
- CI gate system with threshold-based pass/fail for `run` and `compare` commands
- Per-provider score breakdown in the web dashboard
- Batch score fetching via `ScoreRepository.findByRunId()`
- Prompt template engine with variable interpolation
- Multi-turn conversation support (`ChatMessage[]`) for all providers
- Graceful cancellation with `AbortSignal` support
- Run comparison with regression detection (`llmbench compare`)
- Cost tracking and pricing table for major LLM providers
- Web dashboard with project, dataset, and run views
- Multi-provider evaluation support
- 12 built-in scorers across deterministic, semantic, LLM-judge, and composite categories
- 9 provider integrations: OpenAI, Anthropic, Google AI, Mistral, Together AI, AWS Bedrock, Azure OpenAI, Ollama, custom
- CLI with `init`, `run`, `eval`, `list`, `compare`, and `serve` commands
- SQLite storage with repository pattern and WAL mode
- SECURITY.md, CONTRIBUTING.md, CHANGELOG.md
- Comprehensive READMEs for all packages
- npm provenance attestation in release pipeline
