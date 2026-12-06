import crypto from "node:crypto";
import net from "node:net";
import type { PostgresDatabaseSync } from "./pg-sync/database.ts";

/**
 * Slice 5 — Pluggable Payment Event Stream (`SqliteOutboxEventStream` + `RedisStreamsAdapter`)
 * (Cross-Track Skill #3: Event Streaming with zero external npm dependencies)
 *
 * - Default adapter (`SqliteOutboxEventStream`): runs with zero external infra on Render Free Tier.
 * - Optional Redis adapter (`RedisStreamsAdapter`): speaks native RESP2 `XADD` over `node:net`
 *   when `REDIS_URL` is configured (e.g. via `docker-compose.yml` or Kubernetes).
 */

export interface StreamEventEnvelope {
  id: string;
  stream: string;
  eventType: string;
  payload: Record<string, unknown>;
  publishedAt: string;
}

export interface PaymentEventStream {
  publish(
    stream: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<StreamEventEnvelope>;
  readPending(
    stream: string,
    consumerGroup: string,
    limit?: number
  ): Promise<StreamEventEnvelope[]>;
  ack(eventId: string, consumerGroup: string): Promise<void>;
}

/**
 * SQLite-backed durable outbox event stream with consumer-group acknowledgment.
 */
export class SqliteOutboxEventStream implements PaymentEventStream {
  private readonly db: PostgresDatabaseSync;

  constructor(db: PostgresDatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS event_stream_log (
        id TEXT PRIMARY KEY,
        stream TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        published_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS event_stream_acks (
        event_id TEXT NOT NULL,
        consumer_group TEXT NOT NULL,
        acked_at TEXT NOT NULL,
        PRIMARY KEY (event_id, consumer_group)
      );

      CREATE INDEX IF NOT EXISTS idx_event_stream_topic
        ON event_stream_log (stream, published_at);
    `);
  }

  public async publish(
    stream: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<StreamEventEnvelope> {
    const env: StreamEventEnvelope = {
      id: `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
      stream,
      eventType,
      payload,
      publishedAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO event_stream_log (id, stream, event_type, payload_json, published_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(env.id, env.stream, env.eventType, JSON.stringify(env.payload), env.publishedAt);
    return env;
  }

  public async readPending(
    stream: string,
    consumerGroup: string,
    limit = 50
  ): Promise<StreamEventEnvelope[]> {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.stream, e.event_type, e.payload_json, e.published_at
         FROM event_stream_log e
         LEFT JOIN event_stream_acks a
           ON a.event_id = e.id AND a.consumer_group = ?
         WHERE e.stream = ? AND a.event_id IS NULL
         ORDER BY e.published_at ASC
         LIMIT ?`
      )
      .all(consumerGroup, stream, limit) as Array<{
      id: string;
      stream: string;
      event_type: string;
      payload_json: string;
      published_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      stream: r.stream,
      eventType: r.event_type,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      publishedAt: r.published_at,
    }));
  }

  public async ack(eventId: string, consumerGroup: string): Promise<void> {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO event_stream_acks (event_id, consumer_group, acked_at)
         VALUES (?, ?, ?)`
      )
      .run(eventId, consumerGroup, new Date().toISOString());
  }
}

/**
 * Encodes a Redis RESP2 command array (`*N\r\n$len\r\narg\r\n...`).
 */
export function encodeResp2Command(args: string[]): string {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    parts.push(`$${Buffer.byteLength(arg, "utf8")}\r\n${arg}\r\n`);
  }
  return parts.join("");
}

/**
 * Zero-dependency Redis Streams publisher (`XADD`) over `node:net`, paired with a local
 * SQLite fallback for offline/Render Free Tier resilience.
 */
export class RedisStreamsAdapter implements PaymentEventStream {
  private readonly host: string;
  private readonly port: number;
  private readonly fallback: SqliteOutboxEventStream;

  constructor(params: { redisUrl: string; fallbackDb: PostgresDatabaseSync }) {
    const parsed = new URL(params.redisUrl);
    this.host = parsed.hostname || "127.0.0.1";
    this.port = Number(parsed.port || 6379);
    this.fallback = new SqliteOutboxEventStream(params.fallbackDb);
  }

  private sendXadd(stream: string, env: StreamEventEnvelope): Promise<void> {
    const cmd = encodeResp2Command([
      "XADD",
      stream,
      "*",
      "id",
      env.id,
      "eventType",
      env.eventType,
      "payload",
      JSON.stringify(env.payload),
      "publishedAt",
      env.publishedAt,
    ]);
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(
        { host: this.host, port: this.port, timeout: 1_500 },
        () => {
          sock.write(cmd);
        }
      );
      sock.once("data", () => {
        sock.end();
        resolve();
      });
      sock.once("error", reject);
      sock.once("timeout", () => {
        sock.destroy();
        reject(new Error("Redis XADD timeout"));
      });
    });
  }

  public async publish(
    stream: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<StreamEventEnvelope> {
    const env = await this.fallback.publish(stream, eventType, payload);
    try {
      await this.sendXadd(stream, env);
    } catch {
      // Durable SQLite outbox retains the event if Redis is temporarily unreachable.
    }
    return env;
  }

  public async readPending(
    stream: string,
    consumerGroup: string,
    limit = 50
  ): Promise<StreamEventEnvelope[]> {
    return this.fallback.readPending(stream, consumerGroup, limit);
  }

  public async ack(eventId: string, consumerGroup: string): Promise<void> {
    return this.fallback.ack(eventId, consumerGroup);
  }
}
