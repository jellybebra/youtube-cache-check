// Only scan the initial state on a new navigation, not during subsequent updates.
globalThis.journalAccess?.scan()
