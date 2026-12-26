import {
  CommandEnvelope,
  CoreResponse,
  EngineMode,
  HabitStats,
  SearchHit,
  SyncDelta,
  WorkspaceState,
} from '../types/contract';
import type { WorkerReply } from './coreWorker';

type WorkerRequestBody =
  | { op: 'init' }
  | { op: 'dispatch'; state: WorkspaceState; cmd: CommandEnvelope }
  | { op: 'merge'; state: WorkspaceState; delta: SyncDelta }
  | { op: 'search'; state: WorkspaceState; query: string }
  | { op: 'habit_stats'; state: WorkspaceState; today_key: string };

type Pending = {
  resolve: (value: { engine: EngineMode; result: unknown }) => void;
  reject: (err: Error) => void;
};

export class CoreWorkerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  public engine: EngineMode = 'ts-mirror';

  constructor() {
    this.worker = new Worker(new URL('./coreWorker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const msg = event.data;
      this.engine = msg.engine;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        p.resolve({ engine: msg.engine, result: msg.result });
      } else {
        p.reject(new Error(msg.error));
      }
    };
    this.worker.onerror = (err) => {
      for (const [, p] of this.pending) {
        p.reject(new Error(err.message || 'Core worker error'));
      }
      this.pending.clear();
    };
  }

  private send<T>(req: WorkerRequestBody): Promise<{ engine: EngineMode; result: T }> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as Pending['resolve'],
        reject,
      });
      this.worker.postMessage({ ...req, id });
    });
  }

  async init(): Promise<EngineMode> {
    const { engine } = await this.send<{ mode: EngineMode }>({ op: 'init' });
    this.engine = engine;
    return engine;
  }

  async dispatch(state: WorkspaceState, cmd: CommandEnvelope): Promise<CoreResponse> {
    const { result } = await this.send<CoreResponse>({ op: 'dispatch', state, cmd });
    return result;
  }

  async merge(state: WorkspaceState, delta: SyncDelta): Promise<CoreResponse> {
    const { result } = await this.send<CoreResponse>({ op: 'merge', state, delta });
    return result;
  }

  async search(state: WorkspaceState, query: string): Promise<SearchHit[]> {
    const { result } = await this.send<SearchHit[]>({ op: 'search', state, query });
    return result;
  }

  async habitStats(state: WorkspaceState, today_key: string): Promise<HabitStats[]> {
    const { result } = await this.send<HabitStats[]>({ op: 'habit_stats', state, today_key });
    return result;
  }

  dispose(): void {
    this.worker.terminate();
  }
}
