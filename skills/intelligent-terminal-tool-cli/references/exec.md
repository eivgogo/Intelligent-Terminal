# Exec Reference

Use this reference for remote command execution tasks.

## Shortest Path

`exec` calls are internal agent transport calls. Always include both `--session <session-id>` and `--chat-session <chat-session-id>`.
After `--`, pass exactly one shell-ready command string. Preserve any quoting inside that one argument instead of splitting it into multiple tokens.

1. If the host prompt already gives a connected default target session, prefer it directly:
   - `<intelligent-terminal-cli-prefix> session --session <default-session-id> --json --chat-session <chat-session-id>`
   - `<intelligent-terminal-cli-prefix> exec --session <default-session-id> --json --chat-session <chat-session-id> -- <command>`
2. Otherwise:
   - `<intelligent-terminal-cli-prefix> env --json --chat-session <chat-session-id>`
   - Choose a `connected` session.
   - `<intelligent-terminal-cli-prefix> session --session <session-id> --json --chat-session <chat-session-id>`
   - `<intelligent-terminal-cli-prefix> exec --session <session-id> --json --chat-session <chat-session-id> -- <command>`

## Rules

- Use `exec` only for command-style tasks expected to finish within about 60 seconds, such as hostname, IP address, CPU info, memory info, disk usage, pwd, whoami, uname, or process checks.
- Use long-running jobs for builds, scans, migrations, watch mode, `tail -f`, `ping`, log-following, or anything likely to exceed that budget or stream output for an extended period.
- Long-running flow:
  - `<intelligent-terminal-cli-prefix> job-start --session <session-id> --chat-session <chat-session-id> --json -- <command>`
  - wait before polling unless the output clearly justifies checking sooner
  - `<intelligent-terminal-cli-prefix> job-poll --job <job-id> --chat-session <chat-session-id> --offset <offset> --json`
  - if the user asks to stop it: `<intelligent-terminal-cli-prefix> job-stop --job <job-id> --chat-session <chat-session-id> --json`
- Prefer one straightforward command over temporary scripts or multi-step shell orchestration.
- Avoid shell command substitution such as `$()` and backticks, because Intelligent Terminal safety policy may block them.
- Avoid wrapping simple commands in `sh -c`, `bash -c`, or similar shell launchers unless truly necessary.
- Only write a script when the task genuinely needs branching, loops, or structured parsing that cannot fit cleanly in one direct command.
