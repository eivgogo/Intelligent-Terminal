# Hello Intelligent Terminal

This package is the runnable internal example for the plugin API. With
`INTELLIGENT_TERMINAL_PLUGIN_DEV=1`, package and install it to exercise native settings,
command-palette contributions, lazy command and Provider activation,
localization, terminal completion/decoration Providers, and the runtime SDK.

From the repository root:

```bash
npm run build:plugin-packages
npm exec -- intelligent-terminal-plugin validate examples/plugins/hello-intelligent-terminal
npm exec -- intelligent-terminal-plugin compatibility examples/plugins/hello-intelligent-terminal --intelligent-terminal 0.0.0
npm exec -- intelligent-terminal-plugin pack examples/plugins/hello-intelligent-terminal --out /tmp/hello-intelligent-terminal.ncpkg
```

After installation, change **Greeting** under **Settings → Plugins**, then run
**Examples: Say Hello** from the command palette. The setting is read through
the host settings broker and the command handler is registered inside the
sandboxed plugin runtime. Type `netc` at a shell prompt to exercise the bounded
completion Provider, and print `Hello from Intelligent Terminal` to exercise the declarative
decoration Provider. Neither Provider receives raw xterm objects or sensitive
terminal input/output streams.
