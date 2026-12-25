import type { SimulatorService } from "./service.js";

export interface DemoSimulatorLoopOptions {
  matchId?: string;
  intervalMs?: number;
  idleTimeoutMs?: number;
  getActiveClients?: () => number;
  autoStart?: boolean;
}

/**
 * Parses SIM_IDLE_TIMEOUT_MS safely. Missing, empty, invalid, or <= 0 values
 * return 0 so the demo simulator never pauses by default (e.g. Supabase Free / VPS).
 * Pass a positive integer (e.g. 180000) only when opting back into Neon Free idle gating.
 */
export function parseIdleTimeoutMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export class DemoSimulatorLoop {
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly idleTimeoutMs: number;
  private readonly getActiveClients?: () => number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private pausedForIdle = false;
  private lastActivityAt = Date.now();

  constructor(
    private readonly service: SimulatorService,
    options?: DemoSimulatorLoopOptions,
  ) {
    this.matchId = options?.matchId ?? "demo";
    this.intervalMs =
      options?.intervalMs ?? Number(process.env.SIM_INTERVAL_MS || 2500);
    this.idleTimeoutMs =
      options?.idleTimeoutMs ?? parseIdleTimeoutMs(process.env.SIM_IDLE_TIMEOUT_MS);
    this.getActiveClients = options?.getActiveClients;
  }

  isRunning(): boolean {
    return this.running;
  }

  isPausedForIdle(): boolean {
    return this.pausedForIdle;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.pausedForIdle = false;
    this.lastActivityAt = Date.now();
    this.scheduleNext(this.intervalMs);
  }

  stop(): void {
    this.running = false;
    this.pausedForIdle = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Marks user/client activity (WS connect, REST match/ball/tournament read, or admin simulate).
   * If the loop was paused for idle to let Neon scale to zero, wakes it immediately.
   * Deliberately NOT called by GET /api/health.
   */
  touchActivity(): void {
    this.lastActivityAt = Date.now();
    if (this.running && this.pausedForIdle) {
      this.pausedForIdle = false;
      this.scheduleNext(0);
    }
  }

  private shouldPauseForIdle(): boolean {
    if (this.idleTimeoutMs <= 0) return false;
    if (this.getActiveClients && this.getActiveClients() > 0) {
      this.lastActivityAt = Date.now();
      return false;
    }
    return Date.now() - this.lastActivityAt >= this.idleTimeoutMs;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (!this.running || this.ticking) return;

    if (this.shouldPauseForIdle()) {
      this.pausedForIdle = true;
      this.timer = null;
      return;
    }

    this.ticking = true;
    const start = Date.now();
    try {
      await this.service.stepMatch(this.matchId, "random");
    } catch (err) {
      console.error(`Demo simulator tick failed for ${this.matchId}:`, err);
    } finally {
      this.ticking = false;
      if (this.running) {
        if (this.shouldPauseForIdle()) {
          this.pausedForIdle = true;
          this.timer = null;
        } else {
          const elapsed = Date.now() - start;
          const nextDelay = Math.max(0, this.intervalMs - elapsed);
          this.scheduleNext(nextDelay);
        }
      }
    }
  }
}
