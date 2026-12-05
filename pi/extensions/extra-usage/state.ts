// The Extra Usage block, shared by all pi processes through one file. Reads
// are synchronous, so a caller can read the block without await.
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeAtomic } from "../../lib/write-atomic.ts";

/** A block of model requests. */
export type Block = {
  /** The end of the block, in ms since the Unix epoch. */
  untilMs: number;
  /** The user allowed Extra Usage until this time, in ms since the Unix epoch. */
  allowedUntilMs?: number;
};

/** Returns the block file, `$XDG_STATE_HOME/pi/extra-usage.json`. */
function blockFile(): string {
  return join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "pi/extra-usage.json");
}

/**
 * Reads the block. Does not delete an expired block's file, as another
 * process can write a new block at the same time.
 *
 * Args:
 *     nowMs: The current time, in ms since the Unix epoch.
 *
 * Returns:
 *     The block, or undefined when there is none or it ended at or before `nowMs`.
 */
export function readBlock(nowMs: number): Block | undefined {
  let block: Block | undefined;
  try {
    block = JSON.parse(readFileSync(blockFile(), "utf8"));
  } catch {
    return undefined;
  }
  return typeof block?.untilMs === "number" && block.untilMs > nowMs ? block : undefined;
}

/**
 * Reads whether the user allowed Extra Usage for the whole block.
 *
 * Args:
 *     block: The block.
 *
 * Returns:
 *     True when the allowance lasts until the end of the block.
 */
export function isAllowed(block: Block): boolean {
  return (block.allowedUntilMs ?? 0) >= block.untilMs;
}

/**
 * Starts or extends the block. Keeps the later of the two ends, so a 5h
 * window's block does not shorten a 7d window's block. Keeps the allowance
 * unchanged: if the end moves later, the block becomes active again when the
 * allowance ends. Does not write when the end does not move later. Two
 * processes that write at the same time can lose the change of one of them.
 *
 * Args:
 *     untilMs: The end of the block, in ms since the Unix epoch.
 */
export async function writeBlock(untilMs: number): Promise<void> {
  const current = readBlock(Date.now());
  if (current && untilMs <= current.untilMs) return;
  await writeAtomic(blockFile(), JSON.stringify({ ...current, untilMs }));
}

/** Allows Extra Usage until the end of the current block. Does nothing without a block. */
export async function allowBlock(): Promise<void> {
  const current = readBlock(Date.now());
  if (current) await writeAtomic(blockFile(), JSON.stringify({ ...current, allowedUntilMs: current.untilMs }));
}

/** Removes the block. */
export async function clearBlock(): Promise<void> {
  await rm(blockFile(), { force: true });
}
