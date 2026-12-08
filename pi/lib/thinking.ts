// pi's thinking levels. pi exports the type only from pi-agent-core, which is
// not a dependency, and has no runtime list of the levels.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** A pi thinking level. */
export type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

/** pi's thinking levels, lowest first. */
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
