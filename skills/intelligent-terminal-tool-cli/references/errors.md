# Error Handling

Read this when a Intelligent Terminal CLI call fails or returns a blocked state.

## Rules

- Treat Intelligent Terminal CLI errors as authoritative. Do not argue with them or try alternate launch methods.
- If Intelligent Terminal returns `COMMAND_ALREADY_RUNNING`, wait for the in-flight command to finish instead of retrying in parallel.
- Intelligent Terminal enforces scope, approvals, blocklists, and timeouts. Do not try to bypass those checks with wrappers or alternate shells.
- If a direct command fails and the failure suggests the task genuinely needs branching or parsing logic, then consider a small script. Otherwise keep commands simple.
