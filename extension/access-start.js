// Only scan the initial state on a new navigation, not when resuming a paused tab.
globalThis.journalAccess?.scan()
