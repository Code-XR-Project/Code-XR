/**
 * O22 (#524): the live analysis state the IDE writes for its MCP server, the
 * per-function snapshot beside it and the answer preamble. Shared with the
 * VS Code extension (#641): the implementation is `@codexr/core/agent-context/analysisState`
 * (same file format; the IDE may omit `targetRoot`, the analysed folder is
 * then derived from data.json).
 */
export * from '@codexr/core/agent-context/analysisState';
