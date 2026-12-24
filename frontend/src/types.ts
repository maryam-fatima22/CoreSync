// Types mirror the backend's Pydantic models and JSON responses.

export type Replacement = "LRU" | "FIFO" | "RANDOM";
export type ProtocolName = "MSI" | "MESI";
export type SchedulerName = "static" | "dynamic" | "sjf" | "ljf";
export const SCHED_NAME: Record<SchedulerName, string> = { static: "Static", dynamic: "Dynamic", sjf: "Shortest Job First", ljf: "Longest Job First" };

export interface CacheConfig {
  size_bytes: number;
  line_size: number;
  associativity: number;
  latency: number;
  replacement: Replacement;
}

export interface ProcessorConfig {
  num_cores: number;
  l1: CacheConfig;
  l2: CacheConfig;
  memory_latency: number;
  memory_occupancy: number;
  bus_delay: number;
  atomic_latency: number;
  protocol: ProtocolName;
  scheduler: SchedulerName;
  seed: number;
}

export interface Instruction {
  op: "COMPUTE" | "READ" | "WRITE" | "LOCK" | "UNLOCK" | "ATOMIC_ADD" | "BARRIER";
  addr?: number | null;
  value?: number | null;
  cycles?: number | null;
  add?: number;
  barrier?: number | null;
}

export interface Task {
  id: number;
  name: string;
  instructions: Instruction[];
  depends_on: number[];
}

export interface Workload {
  name: string;
  category: string;
  description: string;
  tasks: Task[];
  initial_memory: Record<string, number>;
  watch: number[];
}

export interface GeneratorParams {
  category: string;
  num_tasks: number;
  instructions_per_task: number;
  read_ratio: number;
  memory_ratio: number;
  shared_fraction: number;
  base_address: number;
  private_bytes: number;
  shared_bytes: number;
  compute_cycles: number;
  dependencies: "none" | "chain" | "fork_join";
  padded: boolean;
  line_size: number;
  seed: number;
}

export interface SimEvent {
  id: number;
  cycle: number;
  type: string;
  details: string;
  core: number | null;
  task: number | null;
  instruction: string | null;
  address: number | null;
  level: string | null;
  prev_state: string | null;
  new_state: string | null;
  bus_message: string | null;
  source: string | null;
  destination: string | null;
  latency: number | null;
  result: unknown;
  category: string;
}

export interface CoreState {
  id: number;
  status: "busy" | "waiting" | "idle" | "done";
  reason: string;
  activity: string;
  task: number | null;
  task_name: string | null;
  pc: number;
  task_length: number;
  instruction: string | null;
  acc: number;
  instructions_completed: number;
  tasks_completed: number[];
  cache_activity: string;
  l1: { hits: number; misses: number; occupancy: number; hit_rate: number };
  cycles: Record<string, number>;
}

export interface PerCoreMetrics {
  core: number;
  busy_cycles: number;
  compute_cycles: number;
  cache_cycles: number;
  stall_cycles: number;
  waiting_cycles: number;
  bus_wait_cycles: number;
  lock_wait_cycles: number;
  barrier_wait_cycles: number;
  dependency_wait_cycles: number;
  idle_cycles: number;
  utilization: number;
  instructions: number;
  tasks: number[];
  l1_hits: number;
  l1_misses: number;
  l1_hit_rate: number;
}

export interface Metrics {
  total_cycles: number;
  execution_time_ns: number;
  num_cores: number;
  instructions: number;
  ipc: number;
  speedup: number | null;
  parallel_efficiency: number | null;
  baseline_cycles: number | null;
  cpu_utilization: number;
  busy_cycles: number;
  compute_cycles: number;
  cache_cycles: number;
  memory_stall_cycles: number;
  waiting_cycles: number;
  bus_wait_cycles: number;
  lock_wait_cycles: number;
  barrier_wait_cycles: number;
  dependency_wait_cycles: number;
  idle_cycles: number;
  l1_hits: number;
  l1_misses: number;
  l1_hit_rate: number;
  l1_miss_rate: number;
  l2_hits: number;
  l2_misses: number;
  l2_hit_rate: number;
  l2_miss_rate: number;
  cache_hit_rate: number;
  cache_miss_rate: number;
  memory_accesses: number;
  reads: number;
  writes: number;
  atomics: number;
  lock_ops: number;
  main_memory_reads: number;
  main_memory_writes: number;
  bus_transactions: number;
  bus_rd: number;
  bus_rdx: number;
  bus_upgr: number;
  coherence_messages: number;
  invalidations: number;
  back_invalidations: number;
  flushes: number;
  writebacks: number;
  writebacks_l1_to_l2: number;
  writebacks_l2_to_mem: number;
  c2c_transfers: number;
  memory_contention_cycles: number;
  dram_wait_cycles: number;
  avg_bus_wait: number;
  bus_utilization: number;
  max_bus_queue: number;
  load_imbalance: number;
  lock_acquisitions: number;
  lock_contentions: number;
  per_core: PerCoreMetrics[];
}

export interface SimState {
  status: "ready" | "running" | "completed" | "deadlock" | "error";
  error: string | null;
  cycle: number;
  end_cycle: number | null;
  next_event_cycle: number | null;
  protocol: ProtocolName;
  scheduler: SchedulerName;
  num_cores: number;
  cores: CoreState[];
  bus: { busy: boolean; owner: number | null; op: string | null; addr: number | null; busy_until: number; queue: { core: number; since: number }[] };
  l2: { hits: number; misses: number; occupancy: number };
  memory: { reads: number; writes: number };
  sync: {
    locks: { addr: number; owner: number; since: number; waiters: number[] }[];
    barriers: { id: number; participants: number; waiting: number[]; generation: number }[];
    lock_acquisitions: number;
    lock_contentions: number;
    barrier_releases: number;
    violations: string[];
  };
  tasks_total: number;
  tasks_completed: number;
  last_event_id: number;
  metrics: Metrics;
  workload_name: string;
  running: boolean;
  speed: number;
  warnings: string[];
}

export interface CacheLineSnap {
  set: number;
  way: number;
  valid: boolean;
  tag: number | null;
  base: number | null;
  state: string;
  dirty: boolean;
  data: number[];
  last_used: number;
  inserted: number;
}

export interface CacheSnap {
  name: string;
  config: CacheConfig;
  num_sets: number;
  ways: number;
  words_per_line: number;
  hits: number;
  misses: number;
  evictions: number;
  hit_rate: number;
  occupancy: number;
  lines: CacheLineSnap[];
}

export interface Transition {
  from: string;
  to: string;
  trigger: string;
  kind: "processor" | "snoop";
  bus: string | null;
  note: string;
}

export interface SweepRow extends Partial<Omit<Metrics, "per_core">> {
  value: string | number;
  label: string;
  status: string;
  error: string | null;
  per_core: { core: number; utilization: number; busy: number; waiting: number; idle: number }[];
  tasks?: TaskSpan[];
}

export interface Experiment {
  id: string;
  name: string;
  notes: string;
  created: string;
  config: ProcessorConfig;
  protocol: ProtocolName;
  scheduler: SchedulerName;
  num_cores: number;
  workload_name: string;
  status: string;
  metrics: Partial<Metrics> & { per_core: PerCoreMetrics[] };
}

export interface ProbeHop { level: "L1" | "BUS" | "PEER" | "L2" | "MEM" | "SIDE"; result: string; latency: number | null; wait?: number; detail: string; source?: string }
export interface ProbeStep {
  step: number; core: number; op: "read" | "write"; address: number; value: number | null;
  start_cycle: number; end_cycle: number; latency: number; result: number | null;
  before: Record<string, string>; after: Record<string, string>; path: ProbeHop[]; bus_ops: string[];
}
export interface ProbeLine {
  address: number; base: number; l1: { core: number; state: string; value: number | null }[];
  l2: { present: boolean; dirty: boolean; value: number | null }; memory_value: number; coherent_value: number;
}
export interface ProbeState {
  protocol: ProtocolName; num_cores: number; cycle: number; history: ProbeStep[];
  metrics: Omit<Metrics, "per_core">; dirty: { cache: string; base: number }[]; config: ProcessorConfig; line?: ProbeLine;
}
export interface ProbeResult extends ProbeStep { events: SimEvent[]; state: ProbeState }
export interface TaskSpan { task: number; core: number; start: number; end: number | null; instructions: number }
