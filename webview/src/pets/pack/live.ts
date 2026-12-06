// What the agents are doing, for the picture pets' states: port of PackSignals in the app's
// ui/components/pet/pack/PackLive.kt plus SpritePetArt's state reduction (dsh-Go's): how many chats run (working tiers
// 1 / 2 / 3+), how many of them run subagents (juggling), whether any is past thinking into tools (working), whether
// one compacts its context (sweeping). From the host's attention feed (the chats the pet's glance knows); listeners
// hear about changes, so a resting pet wakes up for them. Battery Saver / thermal / "Remove animations" (PackPower)
// have no browser counterpart and are left out.
import { createEffect, createRoot } from 'solid-js';
import { PackStates } from '@shared/petPack';
import type { PetSim } from '../sim';
import { titledChats } from '../../components/PetGlance';

export const PackSignals = {
  running: 0,
  subagents: 0,
  tools: false,
  compacting: false,
};

const listeners = new Set<() => void>();
export const listenSignals = (l: () => void) => listeners.add(l);
export const unlistenSignals = (l: () => void) => listeners.delete(l);

createRoot(() =>
  createEffect(() => {
    let run = 0;
    let sub = 0;
    let tool = false;
    let compact = false;
    for (const { chat: c } of titledChats()) {
      if (c.state !== 'working') continue;
      run++;
      const step = c.step;
      if (!step) continue;
      if (step.kind === 'agent') sub++;
      else if (/compact/i.test(step.text)) compact = true;
      else if (step.kind !== 'plan') tool = true;
    }
    const p = PackSignals;
    if (run === p.running && sub === p.subagents && tool === p.tools && compact === p.compacting) return;
    p.running = run;
    p.subagents = sub;
    p.tools = tool;
    p.compacting = compact;
    listeners.forEach((l) => l());
  }),
);

/** The state the agents and the pet itself ask for now (before one-offs, holds and forced states). */
export function levelState(s: PetSim): string {
  if (s.sleeping) return PackStates.SLEEPING;
  if (s.waitingBadge > 0) return PackStates.NOTIFICATION;
  if (s.agentWorking) {
    if (PackSignals.compacting) return PackStates.SWEEPING;
    if (PackSignals.subagents > 0) return PackStates.JUGGLING;
    if (PackSignals.tools || PackSignals.running > 1) return PackStates.WORKING;
    return PackStates.THINKING;
  }
  return PackStates.IDLE;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** How busy [state] is: working by running chats (1–3), juggling by subagents (1–2). */
export function levelTier(state: string): number {
  if (state === PackStates.WORKING) return clamp(PackSignals.running, 1, 3);
  if (state === PackStates.JUGGLING) return clamp(PackSignals.subagents, 1, 2);
  return 1;
}
