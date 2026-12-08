import type { ChronixOrchestrator } from '../../orchestration/orchestrator.js';
import type { DurableJob, DurableJobQueue } from '../queue/durableJobQueue.js';

export class AgentWorker {
  readonly workerId: string;
  private readonly queue: DurableJobQueue;
  private readonly orchestrator: ChronixOrchestrator;

  constructor(
    workerId: string,
    queue: DurableJobQueue,
    orchestrator: ChronixOrchestrator,
  ) {
    this.workerId = workerId;
    this.queue = queue;
    this.orchestrator = orchestrator;
  }

  async processNextOnce(): Promise<{ processed: boolean; job?: DurableJob }> {
    const job = this.queue.claimNext(this.workerId);
    if (!job) {
      return { processed: false };
    }

    try {
      const userRequest = String(job.payload.userRequest ?? '');
      const workspaceId =
        typeof job.payload.workspaceId === 'string'
          ? job.payload.workspaceId
          : null;
      const traceId = String(job.payload.traceId ?? job.run_id);

      const { completion } = this.orchestrator.startRun({
        conversationId: job.conversation_id,
        userRequest,
        workspaceId,
        traceId,
      });

      const finalRun = await completion;
      if (finalRun.status === 'cancelled') {
        this.queue.markCancelled(job.job_id);
      } else if (finalRun.status === 'failed') {
        this.queue.failOrRetry(
          job.job_id,
          finalRun.error ?? 'Run failed',
          false,
        );
      } else {
        this.queue.complete(job.job_id, this.workerId);
      }

      return { processed: true, job: this.queue.getJob(job.job_id) ?? job };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Worker execution error';
      this.queue.failOrRetry(job.job_id, msg, true);
      return { processed: true, job: this.queue.getJob(job.job_id) ?? job };
    }
  }
}
