import type { RunnableConfig } from '@langchain/core/runnables';
import {
  BaseCheckpointSaver,
  type ChannelVersions,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointTuple,
  type PendingWrite,
} from '@langchain/langgraph-checkpoint';

export interface RedisLikeClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  lpush(key: string, ...values: string[]): Promise<number>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  ping(): Promise<string>;
}

export class RedisCheckpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedisCheckpointError';
  }
}

interface StoredCheckpointPayload {
  checkpoint: Checkpoint;
  metadata: CheckpointMetadata;
  parentCheckpointId?: string;
}

/**
 * LangGraph.js BaseCheckpointSaver backed by Redis (ioredis-compatible).
 * Isolates concurrent conversations by thread_id and preserves checkpoint history.
 */
export class RedisCheckpointSaver extends BaseCheckpointSaver {
  private readonly redis: RedisLikeClient;
  private readonly keyPrefix: string;

  constructor(redis: RedisLikeClient, keyPrefix = 'chronix:ckpt') {
    super();
    this.redis = redis;
    this.keyPrefix = keyPrefix;
  }

  private itemKey(threadId: string, ns: string, checkpointId: string): string {
    return `${this.keyPrefix}:${threadId}:${ns}:item:${checkpointId}`;
  }

  private historyKey(threadId: string, ns: string): string {
    return `${this.keyPrefix}:${threadId}:${ns}:history`;
  }

  private writesKey(threadId: string, ns: string, checkpointId: string): string {
    return `${this.keyPrefix}:${threadId}:${ns}:writes:${checkpointId}`;
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return undefined;
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? '';
    let checkpointId = config.configurable?.checkpoint_id as string | undefined;

    try {
      if (!checkpointId) {
        const latest = await this.redis.lrange(this.historyKey(threadId, ns), 0, 0);
        checkpointId = latest[0];
      }
      if (!checkpointId) return undefined;

      const raw = await this.redis.get(this.itemKey(threadId, ns, checkpointId));
      if (!raw) return undefined;

      const parsed = JSON.parse(raw) as StoredCheckpointPayload;
      const writesRaw = await this.redis.lrange(
        this.writesKey(threadId, ns, checkpointId),
        0,
        -1,
      );
      const pendingWrites = writesRaw
        .map((w) => JSON.parse(w) as [string, string, unknown])
        .reverse();

      return {
        config: {
          configurable: {
            thread_id: threadId,
            checkpoint_ns: ns,
            checkpoint_id: checkpointId,
          },
        },
        checkpoint: parsed.checkpoint,
        metadata: parsed.metadata,
        ...(parsed.parentCheckpointId
          ? {
              parentConfig: {
                configurable: {
                  thread_id: threadId,
                  checkpoint_ns: ns,
                  checkpoint_id: parsed.parentCheckpointId,
                },
              },
            }
          : {}),
        pendingWrites,
      };
    } catch (err) {
      throw new RedisCheckpointError(
        `Redis checkpoint read failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }

  async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return;
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? '';
    const limit = options?.limit ?? 20;

    let ids: string[];
    try {
      ids = await this.redis.lrange(this.historyKey(threadId, ns), 0, limit - 1);
    } catch (err) {
      throw new RedisCheckpointError(
        `Redis checkpoint list failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }

    for (const id of ids) {
      const tuple = await this.getTuple({
        configurable: {
          thread_id: threadId,
          checkpoint_ns: ns,
          checkpoint_id: id,
        },
      });
      if (tuple) yield tuple;
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions,
  ): Promise<RunnableConfig> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) {
      throw new RedisCheckpointError('thread_id is required to save checkpoint');
    }
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? '';
    const parentId = config.configurable?.checkpoint_id as string | undefined;

    const payload: StoredCheckpointPayload = {
      checkpoint,
      metadata,
      ...(parentId ? { parentCheckpointId: parentId } : {}),
    };

    try {
      await this.redis.set(
        this.itemKey(threadId, ns, checkpoint.id),
        JSON.stringify(payload),
      );
      await this.redis.lpush(this.historyKey(threadId, ns), checkpoint.id);
    } catch (err) {
      throw new RedisCheckpointError(
        `Redis checkpoint save failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: ns,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
  ): Promise<void> {
    const threadId = config.configurable?.thread_id as string | undefined;
    const checkpointId = config.configurable?.checkpoint_id as string | undefined;
    if (!threadId || !checkpointId) return;
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? '';

    try {
      const key = this.writesKey(threadId, ns, checkpointId);
      for (const [channel, value] of writes) {
        await this.redis.lpush(key, JSON.stringify([taskId, channel, value]));
      }
    } catch (err) {
      throw new RedisCheckpointError(
        `Redis checkpoint write failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    try {
      const ids = await this.redis.lrange(this.historyKey(threadId, ''), 0, -1);
      const keys = [this.historyKey(threadId, '')];
      for (const id of ids) {
        keys.push(this.itemKey(threadId, '', id));
        keys.push(this.writesKey(threadId, '', id));
      }
      if (keys.length > 0) {
        await this.redis.del(...keys);
      }
    } catch (err) {
      throw new RedisCheckpointError(
        `Redis thread delete failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }
}
