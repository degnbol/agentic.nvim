import * as registry from "./registry.ts";

/**
 * End an agent: unregister it, so no message or report reaches it, then
 * dispose the runtimes of the agents it spawned.
 * @param id The agent's id.
 * @param spawned The runtimes of the agents it spawned.
 */
export async function endAgent(id: string, spawned: Iterable<{ dispose(): Promise<void> }>): Promise<void> {
  registry.unregister(id);
  await Promise.all([...spawned].map((runtime) => runtime.dispose()));
}
