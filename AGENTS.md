# Deal Sniper development

**Shelved 2026-12-30.** Keep the scanner and all development paused until explicitly reopened. See the [closeout notes](docs/development-handoff.md). Instructions below are retained for reference.

Use the same development checkout on Ginnungagap from either client Mac. In ChatGPT Work attach to Ginnungagap and open ~/Projects/dealbot. Confirm the host, current branch, git status and git worktree list before editing. Avoid concurrent writers. No Cursor or Grok session is required.

Keep the separate runtime checkout independent. Do not run live scans, enable scheduling, send Telegram messages, or deploy as part of development checks. Prefer isolated offline tests. Keep credentials, profiles, generated history, logs and runtime configuration out of commits.

Resume from docs/development-handoff.md. Update that note at significant milestones. Verify the remote branch and tree after each backup. Do not assume that the local master or a remote tracking ref is current.
