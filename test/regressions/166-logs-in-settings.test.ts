/**
 * The logs were only reachable by clicking the "Up to date" status line at the
 * bottom of the inbox, which didn't look like a button and said nothing about
 * logs (⌘. worked only in dev builds). They now live in Settings › About (View
 * logs, Copy logs), in ⌘K as "View logs", and on ⌘. in every build.
 * Settings and the status line are covered in test/ui/settings-modal and
 * test/ui/sync-status-indicator.
 */
const { sendBridgeMessage } = vi.hoisted(() => ({ sendBridgeMessage: vi.fn() }));
vi.mock('@/lib/bridge', () => ({ sendBridgeMessage }));

import { buildCommands } from '@/components/command-palette/commands';
import { fetchAllLogs, formatLogs } from '@/lib/logs';
import { debugLog, clearDebugLogs } from '@/lib/debug-log';
import { useUIStore } from '@/store/ui-store';
import { readFileSync } from 'node:fs';

beforeEach(() => {
  clearDebugLogs();
  sendBridgeMessage.mockReset();
  useUIStore.setState({ logsOpen: false });
});

it('⌘K has a View logs command that opens the panel', () => {
  const viewLogs = vi.fn(() => useUIStore.getState().openLogs());
  const noop = () => {};
  const actions = new Proxy(
    { currentTheme: 'light', isDemoActive: false, aiSuggestionsEnabled: true, inboxLabels: undefined, inboxSectionLabel: undefined, selectedInOther: false, viewLogs } as any,
    { get: (t, k) => (k in t ? t[k] : noop) },
  );
  const cmd = buildCommands(actions).find((c) => c.label === 'View logs');
  expect(cmd?.shortcut).toBe('⌘.');
  cmd!.action();
  expect(useUIStore.getState().logsOpen).toBe(true);
});

it('merges the background log with this page’s own, oldest first', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  debugLog('info', 'page line');
  const pageTs = Date.now();
  sendBridgeMessage.mockResolvedValue({
    success: true,
    data: [
      { ts: pageTs - 1000, level: 'warn', message: 'background earlier' },
      { ts: pageTs + 1000, level: 'error', message: 'background later' },
    ],
  });
  const logs = await fetchAllLogs();
  expect(sendBridgeMessage).toHaveBeenCalledWith({ type: 'GET_DEBUG_LOGS' });
  expect(logs.map((l) => l.message)).toEqual(['background earlier', 'page line', 'background later']);
});

it('still returns this page’s log when the background does not answer', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  debugLog('info', 'page only');
  sendBridgeMessage.mockRejectedValue(new Error('no receiver'));
  expect((await fetchAllLogs()).map((l) => l.message)).toEqual(['page only']);
});

it('formats one line per entry with a UTC time and the level', () => {
  expect(
    formatLogs([
      { ts: Date.UTC(2026, 11, 10, 14, 5, 9, 42), level: 'warn', message: 'Slow response' },
      { ts: Date.UTC(2026, 11, 10, 14, 5, 10, 0), level: 'info', message: 'Done' },
    ]),
  ).toBe('[14:05:09.042] WARN Slow response\n[14:05:10.000] INFO Done');
  expect(formatLogs([])).toBe('');
});

it('⌘. opens the logs in every build, not only dev', () => {
  // App's handler is a plain keydown listener; guard against the dev-only
  // condition coming back.
  const src = readFileSync('entrypoints/app/App.tsx', 'utf8');
  const handler = src.slice(src.indexOf('// Logs panel:'), src.indexOf("window.addEventListener('keydown', handler)", src.indexOf('// Logs panel:')));
  expect(handler).toContain("e.key === '.'");
  expect(handler).not.toContain('import.meta.env.DEV');
  expect(handler).toContain('openLogs()');
});
