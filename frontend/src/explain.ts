// Learning Mode: turns a real backend event into plain language.
// It only rephrases fields the simulator recorded; it never invents activity.
import { hex } from "./api";
import type { SimEvent } from "./types";

export interface Explanation { headline: string; body: string; why: string; tags: string[] }

const STATE_NAME: Record<string, string> = { M: "Modified", E: "Exclusive", S: "Shared", I: "Invalid", V: "Valid" };
const sn = (s: string | null) => (s ? `${STATE_NAME[s] ?? s} (${s})` : "");

export function explain(e: SimEvent): Explanation {
  const c = e.core !== null ? `Core ${e.core}` : "The system";
  const a = hex(e.address);
  switch (e.type) {
    case "L1_HIT":
      return { headline: `${c} found ${a} in its own cache.`, body: `The line was already in L1-${e.core} as ${sn(e.prev_state)}, so the access finished in ${e.latency ?? 1} cycle without using the bus.`,
        why: "Data close to the core is fast. Reusing it is called locality.", tags: ["L1 hit", `${e.latency ?? 1} cycle`] };
    case "L1_MISS":
      return e.prev_state && e.prev_state !== "I"
        ? { headline: `${c} must get permission before writing ${a}.`, body: `L1-${e.core} has the line only as Shared. Other cores may hold copies, so it must send ${e.bus_message} on the bus before it can write.`,
            why: "A core may write only when no one else holds a copy. That is the single-writer rule.", tags: ["upgrade miss", e.bus_message ?? ""] }
        : { headline: `${c} doesn't have ${a} and must ask the bus.`, body: `L1-${e.core} has no valid copy, so the core sends ${e.bus_message} and waits.`,
            why: "Every miss becomes a bus transaction that the other caches snoop.", tags: ["L1 miss", e.bus_message ?? ""] };
    case "BUS_REQUEST":
      return { headline: `${c} is queuing for the shared bus.`, body: "Only one transaction may use the bus at a time, so this core waits its turn.",
        why: "A shared bus is a contended resource. More cores means longer queues.", tags: ["contention"] };
    case "BUS_TRANSACTION":
      return { headline: `${c} wins the bus: ${e.bus_message} ${a}.`, body: e.details.split("|").slice(1).join(" ").trim() || e.details,
        why: e.bus_message === "BusRd" ? "BusRd asks for a readable copy. A Modified owner must share its data."
          : e.bus_message === "BusRdX" ? "BusRdX asks for exclusive ownership, which invalidates every other copy."
          : "BusUpgr turns a Shared copy into Modified by invalidating the others. No data moves.", tags: [e.bus_message ?? "bus", e.latency ? `waited ${e.latency}` : "no wait"] };
    case "SNOOP":
      return { headline: `L1-${e.core} overheard the bus and changed ${a}.`, body: `Its copy went from ${sn(e.prev_state)} to ${sn(e.new_state)} because of a ${e.bus_message} from ${e.source}.`,
        why: "Every cache watches (snoops) every bus message to keep copies consistent.", tags: [`${e.prev_state} → ${e.new_state}`] };
    case "INVALIDATION":
      return { headline: `L1-${e.core} lost its copy of ${a}.`, body: `Another core (${e.source}) is about to write, so this ${sn(e.prev_state)} copy became Invalid.`,
        why: "Invalidating stale copies is how MSI and MESI prevent cores from reading old data.", tags: ["invalidation", `${e.prev_state} → I`] };
    case "STATE_TRANSITION":
      return { headline: `L1-${e.core}'s copy of ${a} became ${STATE_NAME[e.new_state ?? ""] ?? e.new_state}.`, body: e.details,
        why: e.new_state === "E" ? "Exclusive means no one else has it, so a later write needs no bus traffic (MESI only)."
          : e.new_state === "M" ? "Modified means this core owns the only, newest copy." : e.new_state === "S" ? "Shared means other cores may also read it." : "",
        tags: [`${e.prev_state} → ${e.new_state}`] };
    case "C2C_TRANSFER":
      return { headline: `${e.source} handed ${a} straight to ${e.destination}.`, body: `The data travelled cache-to-cache in ${e.latency} cycles instead of coming from L2 or memory.`,
        why: "An owner cache can answer faster than the shared L2.", tags: ["cache-to-cache"] };
    case "WRITEBACK":
      return { headline: `Dirty data for ${a} was written back.`, body: e.details, why: "Modified data must never be lost. It is saved before a copy is dropped or shared.", tags: ["writeback"] };
    case "L2_HIT":
      return { headline: `The shared L2 had ${a}.`, body: `L2 supplied the line in ${e.latency} cycles.`, why: "L2 is bigger but slower than L1, and it is shared by all cores.", tags: ["L2 hit"] };
    case "L2_MISS":
      return { headline: `${a} wasn't in L2 either.`, body: "The request has to go all the way to main memory.", why: "Memory is about 100 cycles away. This is the memory wall.", tags: ["L2 miss"] };
    case "MEM_READ":
      return { headline: `Main memory delivered block ${a}.`, body: e.details, why: "Each memory read occupies the single DRAM channel, so memory bandwidth is limited too.", tags: ["DRAM", `${e.latency} cycles`] };
    case "MEM_WRITE":
      return { headline: `L2 wrote dirty block ${a} back to memory.`, body: e.details, why: "Write-back caches only update memory when a dirty block leaves the cache.", tags: ["DRAM write"] };
    case "EVICTION":
      return { headline: `A line was evicted to make room.`, body: e.details, why: "Caches are small. The replacement policy chooses which line to throw out.", tags: ["eviction"] };
    case "BACK_INVALIDATION":
      return { headline: `L2 forced L1-${e.core} to drop ${a}.`, body: e.details, why: "L2 is inclusive: anything in an L1 must also be in L2.", tags: ["inclusion"] };
    case "LOCK_ACQUIRE":
      return { headline: `${c} got the lock.`, body: "Its test-and-set read 0, so it may now enter the critical section.", why: "Only the lock holder may touch the protected data.", tags: ["mutex"] };
    case "LOCK_BLOCKED":
      return { headline: `${c} must wait for the lock.`, body: e.details, why: "Mutual exclusion: a second core cannot enter while another holds the lock.", tags: ["waiting"] };
    case "LOCK_RELEASE":
      return { headline: `${c} released the lock.`, body: e.details, why: "Releasing lets the next waiting core retry.", tags: ["mutex"] };
    case "ATOMIC":
      return { headline: `${c} did an atomic add on ${a}.`, body: e.details, why: "The read and the write happen as one step, so no other core can sneak in between.", tags: ["atomic"] };
    case "BARRIER_ARRIVE":
    case "BARRIER_RELEASE":
      return { headline: e.details, body: "Tasks wait at a barrier until every participant arrives.", why: "Barriers line up the phases of a parallel program.", tags: ["barrier"] };
    case "COMPUTE":
      return { headline: `${c} is computing.`, body: e.details, why: "Pure computation needs no memory, so this is where cores make progress.", tags: ["compute"] };
    case "TASK_START":
    case "TASK_ASSIGN":
    case "TASK_COMPLETE":
      return { headline: e.details, body: "The scheduler decides which core runs which task.", why: "Good scheduling keeps every core busy.", tags: ["scheduler"] };
    case "SIM_COMPLETE":
      return { headline: "The workload finished.", body: e.details, why: "Open the Performance Analyzer to see where the time went.", tags: ["done"] };
    case "DEADLOCK":
      return { headline: "The simulation is stuck.", body: e.details, why: "Every remaining core is waiting for something that will never happen.", tags: ["deadlock"] };
    default:
      return { headline: e.details, body: "", why: "", tags: [e.type] };
  }
}

/** Which events are worth explaining (skip routine issue/complete noise). */
export const INTERESTING = new Set(["L1_MISS", "BUS_TRANSACTION", "INVALIDATION", "SNOOP", "C2C_TRANSFER", "WRITEBACK", "L2_MISS", "MEM_READ",
  "LOCK_BLOCKED", "LOCK_ACQUIRE", "ATOMIC", "BACK_INVALIDATION", "SIM_COMPLETE", "DEADLOCK", "STATE_TRANSITION", "BARRIER_RELEASE"]);
