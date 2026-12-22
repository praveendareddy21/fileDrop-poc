import { randomUUID } from 'node:crypto';
import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { EXCHANGE, RK_REPROCESS, RK_UPLOADED, declareTopology, type JobMessage } from '@filedrop/shared';

interface Logger {
  info(o: unknown, m?: string): void;
  warn(o: unknown, m?: string): void;
  error(o: unknown, m?: string): void;
}

export function makeJob(documentId: string, type: typeof RK_UPLOADED | typeof RK_REPROCESS): JobMessage {
  return {
    messageId: randomUUID(),
    type,
    documentId,
    attempt: 1,
    occurredAt: new Date().toISOString(),
  };
}

/**
 * Publishes job messages on a confirm channel and reconnects in the background.
 * The API keeps serving uploads while RabbitMQ is down: `publish` just returns false.
 */
export class Publisher {
  private conn?: ChannelModel;
  private ch?: ConfirmChannel;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  connected = false;

  constructor(
    private readonly url: string,
    private readonly log: Logger,
  ) {}

  async start(): Promise<void> {
    try {
      await this.connect();
    } catch (err) {
      this.log.warn({ err }, 'RabbitMQ not reachable yet, will retry');
      this.scheduleReconnect();
    }
  }

  private async connect(): Promise<void> {
    const conn = await amqp.connect(this.url);
    conn.on('error', (err) => this.log.error({ err }, 'RabbitMQ connection error'));
    conn.on('close', () => {
      this.connected = false;
      this.ch = undefined;
      this.log.warn({}, 'RabbitMQ connection closed');
      this.scheduleReconnect();
    });
    const ch = await conn.createConfirmChannel();
    ch.on('error', (err) => this.log.error({ err }, 'RabbitMQ channel error'));
    ch.on('close', () => {
      // A closed channel on a live connection is unrecoverable here: reconnect from scratch.
      this.connected = false;
      this.ch = undefined;
      conn.close().catch(() => undefined);
    });
    await declareTopology(ch);
    this.conn = conn;
    this.ch = ch;
    this.connected = true;
    this.log.info({}, 'RabbitMQ connected, topology declared');
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      try {
        await this.connect();
      } catch (err) {
        this.log.warn({ err }, 'RabbitMQ reconnect failed');
        this.scheduleReconnect();
      }
    }, 3000);
  }

  /** Resolves true only once the broker has confirmed the message. */
  publish(job: JobMessage): Promise<boolean> {
    const ch = this.ch;
    if (!ch) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(false), 5000);
      try {
        ch.publish(
          EXCHANGE,
          job.type,
          Buffer.from(JSON.stringify(job)),
          { persistent: true, contentType: 'application/json', messageId: job.messageId },
          (err) => {
            clearTimeout(timeout);
            resolve(!err);
          },
        );
      } catch {
        clearTimeout(timeout);
        resolve(false);
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.ch?.close().catch(() => undefined);
    await this.conn?.close().catch(() => undefined);
  }
}
