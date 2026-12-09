import type { PostgresDatabaseSync } from "@fintech/core";

/**
 * Requirement 18 & Acceptance Test 6 ("The Grep Test").
 *
 * Proves that no full card number (PAN) exists outside the vault's ciphertext. Sources scanned:
 * 1. every base table in the Gateway schema,
 * 2. the vault table (PANs must only appear encrypted),
 * 3. the engine's structured logs,
 * 4. optional raw process output (stdout/stderr) captured with `captureProcessOutput`.
 *
 * Matching tolerates the separators people and loggers insert (`4111 1111-1111…`), so a PAN
 * that was merely formatted on its way into a log still counts as a leak.
 */

export interface PciGrepParams {
  gatewayDb: PostgresDatabaseSync;
  vaultDb: PostgresDatabaseSync;
  structuredLogs: unknown[];
  rawPansUsed: string[];
  processOutput?: string;
}

/**
 * Builds a regex that finds `pan` with optional space/dash separators between digits and
 * no extra digits on either side.
 */
export function panPattern(pan: string): RegExp {
  const digits = pan.replace(/\D/g, "").split("");
  return new RegExp(`(?<!\\d)${digits.join("[\\s-]?")}(?!\\d)`);
}

/**
 * Runs the grep test and lists every leak found; `passed` is true only when the list is empty.
 */
export function runPciGrepTest(params: PciGrepParams): {
  passed: boolean;
  leaksFound: string[];
} {
  const leaksFound: string[] = [];
  const patterns = params.rawPansUsed.map((p) => ({
    pan: p.replace(/\D/g, ""),
    re: panPattern(p),
  }));
  const scan = (haystack: string, describe: (pan: string) => string): void => {
    for (const { pan, re } of patterns) if (re.test(haystack)) leaksFound.push(describe(pan));
  };

  const gatewayTables = params.gatewayDb
    .prepare(
      `SELECT table_name AS name FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`
    )
    .all() as Array<{ name: string }>;
  for (const { name } of gatewayTables) {
    const rows = params.gatewayDb.prepare(`SELECT * FROM ${name}`).all();
    scan(JSON.stringify(rows), (pan) => `Gateway DB table "${name}" leaked raw PAN ${pan}`);
  }

  const vaultRows = params.vaultDb.prepare(`SELECT * FROM vault_tokens`).all();
  scan(JSON.stringify(vaultRows), (pan) => `Vault DB stored unencrypted plaintext PAN ${pan}`);

  scan(JSON.stringify(params.structuredLogs), (pan) => `Structured logs leaked raw PAN ${pan}`);

  if (params.processOutput !== undefined) {
    scan(params.processOutput, (pan) => `Process stdout/stderr leaked raw PAN ${pan}`);
  }

  return { passed: leaksFound.length === 0, leaksFound };
}

/**
 * Tees everything written to `process.stdout` / `process.stderr` (including `console.*`)
 * into a buffer until `stop()` is called, which restores the streams and returns the text.
 */
export function captureProcessOutput(): { stop: () => string } {
  const chunks: string[] = [];
  const streams = [process.stdout, process.stderr] as const;
  const originals = streams.map((s) => s.write);
  streams.forEach((stream, i) => {
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString());
      return (originals[i] as (...a: unknown[]) => boolean).call(stream, chunk, ...rest);
    }) as typeof stream.write;
  });
  return {
    stop: () => {
      streams.forEach((stream, i) => {
        stream.write = originals[i];
      });
      return chunks.join("");
    },
  };
}
