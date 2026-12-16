## Local development and consolidation

- Use the existing primary checkout for this project. Its machine-specific location is recorded in the ignored `AGENTS.local.md`.
- Continue the existing suitable branch. Keep one primary feature branch per project where practical.
- Create an isolated worktree only for a concrete need. Record its purpose, integration route and removal condition before creating it.
- At the end of each phase, review the changes, synchronize with the current upstream when available, integrate accepted work and close unused worktrees after checking their status and unique commits.
- Reuse the installed GPU, model and inference environments. Check current configuration and resource availability before starting a model.
- Keep private paths, recordings, transcripts, credentials and patient information out of commits sent to GitHub. Use synthetic fixtures in shared tests.
- Preserve uncommitted work and unpushed commits before changing branches. Never force-reset, force-clean or force-delete a worktree.
- Keep unaccepted features opt-in and report the tests and remaining limits before publishing.
