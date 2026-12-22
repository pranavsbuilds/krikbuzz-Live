import type { SimulatorService } from "./service.js";

export interface DemoSimulatorLoopOptions {
  matchId?: string;
  intervalMs?: number;
  autoStart?: boolean;
}

export class DemoSimulatorLoop {
  private readonly matchId: string;
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;

  constructor(
    private readonly service: SimulatorService,
    options?: DemoSimulatorLoopOptions,
  ) {
    this.matchId = options?.matchId ?? "demo";
    this.intervalMs =
      options?.intervalMs ?? Number(process.env.SIM_INTERVAL_MS || 2500);
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(this.intervalMs);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (!this.running || this.ticking) return;
    this.ticking = true;
    const start = Date.now();
    try {
      await this.service.stepMatch(this.matchId, "random");
    } catch (err) {
      console.error(`Demo simulator tick failed for ${this.matchId}:`, err);
    } finally {
      this.ticking = false;
      if (this.running) {
        const elapsed = Date.now() - start;
        const nextDelay = Math.max(0, this.intervalMs - elapsed);
        this.scheduleNext(nextDelay);
      }
    }
  }
}
