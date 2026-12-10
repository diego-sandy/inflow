import { sendBridgeMessage } from '@/lib/bridge';
import { getDebugLogs, mergeLogs, type LogEntry } from '@/lib/debug-log';

/**
 * Both halves of inflow's recent log as one timeline: the background's (sync,
 * LinkedIn calls) and this page's own (AI calls run here). If the background
 * doesn't answer, this page's half is still returned.
 */
export async function fetchAllLogs(): Promise<LogEntry[]> {
  let background: LogEntry[] = [];
  try {
    const res = await sendBridgeMessage({ type: 'GET_DEBUG_LOGS' });
    if (res?.success && Array.isArray(res.data)) background = res.data as LogEntry[];
  } catch {}
  return mergeLogs(background, getDebugLogs());
}

/** One line per entry: `[HH:MM:SS.mmm] LEVEL message`. */
export function formatLogs(logs: LogEntry[]): string {
  return logs
    .map((e) => `[${new Date(e.ts).toISOString().slice(11, 23)}] ${e.level.toUpperCase()} ${e.message}`)
    .join('\n');
}
