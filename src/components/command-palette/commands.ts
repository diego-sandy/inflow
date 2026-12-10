import { type InboxLabels, DEFAULT_INBOX_LABELS } from '@/lib/inbox-labels';

export interface Command {
  id: string;
  label: string;
  shortcut: string;
  action: () => void;
}

export function buildCommands(actions: {
  /** User's custom Focused/Other tab names, for the tab-related commands. */
  inboxLabels?: InboxLabels;
  /** User's custom name for the Inbox section (e.g. "Messages"). */
  inboxSectionLabel?: string;
  archiveSelected: () => void;
  /** Moves the selection to Other — or back to Focused when it's already there. */
  moveToOtherSelected: () => void;
  selectedInOther?: boolean;
  moveToSpamSelected: () => void;
  markReadSelected: () => void;
  markUnreadSelected: () => void;
  openSelected: () => void;
  reply: () => void;
  compose: () => void;
  goBack: () => void;
  showShortcuts: () => void;
  triggerSync: () => void;
  setThemeLight: () => void;
  setThemeDark: () => void;
  setThemeSystem: () => void;
  setThemePurple: () => void;
  currentTheme: 'light' | 'dark' | 'system' | 'purple';
  goToFocused: () => void;
  goToOther: () => void;
  goToArchived: () => void;
  goToSpam: () => void;
  undo: () => void;
  openSettings: () => void;
  openWhatsNew: () => void;
  openAISetup: () => void;
  openClaudePermissions: () => void;
  openConnectRequest: () => void;
  runSetup: () => void;
  toggleDemoMode: () => void;
  isDemoActive: boolean;
  toggleAISuggestions: () => void;
  aiSuggestionsEnabled: boolean;
  reportBug: () => void;
  viewLogs: () => void;
  joinWhatsApp: () => void;
  checkForUpdate: () => void;
  openConnections: () => void;
  openInsights: () => void;
  goToInbox: () => void;
}): Command[] {
  const labels = actions.inboxLabels ?? DEFAULT_INBOX_LABELS;
  const inbox = actions.inboxSectionLabel?.trim() || 'Inbox';
  return [
    { id: 'archive', label: 'Archive conversation', shortcut: 'E', action: actions.archiveSelected },
    {
      id: 'move-to-other',
      label: actions.selectedInOther ? `Move to ${labels.focused}` : `Move to ${labels.other}`,
      shortcut: 'O',
      action: actions.moveToOtherSelected,
    },
    { id: 'move-to-spam', label: 'Mark as spam', shortcut: '!', action: actions.moveToSpamSelected },
    { id: 'mark-read', label: 'Mark as read', shortcut: '', action: actions.markReadSelected },
    { id: 'mark-unread', label: 'Mark as unread', shortcut: 'U', action: actions.markUnreadSelected },
    { id: 'open', label: 'Open conversation', shortcut: 'Enter', action: actions.openSelected },
    { id: 'reply', label: 'Reply', shortcut: 'R', action: actions.reply },
    { id: 'compose', label: 'Compose new message', shortcut: 'C', action: actions.compose },
    { id: 'undo', label: 'Undo last action', shortcut: 'Z', action: actions.undo },
    { id: 'back', label: `Go back to ${inbox}`, shortcut: 'Esc', action: actions.goBack },
    { id: 'go-focused', label: `Go to ${labels.focused} inbox`, shortcut: '1', action: actions.goToFocused },
    { id: 'go-other', label: `Go to ${labels.other} inbox`, shortcut: '2', action: actions.goToOther },
    { id: 'go-archived', label: 'Go to Archived', shortcut: '3', action: actions.goToArchived },
    { id: 'go-spam', label: 'Go to Spam', shortcut: '4', action: actions.goToSpam },
    { id: 'go-inbox', label: `Go to ${inbox}`, shortcut: 'G I', action: actions.goToInbox },
    { id: 'connections', label: 'Go to Connections', shortcut: 'G C', action: actions.openConnections },
    { id: 'insights', label: 'Go to Insights', shortcut: '', action: actions.openInsights },
    { id: 'shortcuts', label: 'Show keyboard shortcuts', shortcut: '?', action: actions.showShortcuts },
    { id: 'settings', label: 'Open settings', shortcut: '⌘,', action: actions.openSettings },
    { id: 'sync', label: 'Sync now', shortcut: '', action: actions.triggerSync },
    { id: 'check-update', label: 'Check for updates', shortcut: '', action: actions.checkForUpdate },
    { id: 'whats-new', label: "What's new", shortcut: '', action: actions.openWhatsNew },
    ...(actions.currentTheme !== 'light' ? [{ id: 'theme-light', label: 'Switch to Light theme', shortcut: '', action: actions.setThemeLight }] : []),
    ...(actions.currentTheme !== 'dark' ? [{ id: 'theme-dark', label: 'Switch to Dark theme', shortcut: '', action: actions.setThemeDark }] : []),
    ...(actions.currentTheme !== 'system' ? [{ id: 'theme-system', label: 'Switch to System theme', shortcut: '', action: actions.setThemeSystem }] : []),
    ...(actions.currentTheme !== 'purple' ? [{ id: 'theme-purple', label: 'Switch to Purple theme', shortcut: '', action: actions.setThemePurple }] : []),
    { id: 'ai-setup', label: 'Set up AI features', shortcut: '', action: actions.openAISetup },
    { id: 'claude-permissions', label: 'Claude permissions', shortcut: '', action: actions.openClaudePermissions },
    { id: 'connect-request', label: 'Send a connection request', shortcut: '', action: actions.openConnectRequest },
    { id: 'run-setup', label: 'Run setup again', shortcut: '', action: actions.runSetup },
    {
      id: 'ai-suggestions',
      label: actions.aiSuggestionsEnabled ? 'Disable AI reply suggestions' : 'Enable AI reply suggestions',
      shortcut: '',
      action: actions.toggleAISuggestions,
    },
    { id: 'view-logs', label: 'View logs', shortcut: '⌘.', action: actions.viewLogs },
    { id: 'report-bug', label: 'Report a bug', shortcut: '', action: actions.reportBug },
    { id: 'join-whatsapp', label: 'Join WhatsApp Group', shortcut: '', action: actions.joinWhatsApp },
    {
      id: 'demo-mode',
      label: actions.isDemoActive ? 'Exit demo mode' : 'Enter demo mode',
      shortcut: '',
      action: actions.toggleDemoMode,
    },
  ];
}
