import { definePlugin } from "@intelligent-terminal/plugin-sdk";

export default definePlugin({
  activate(context) {
    context.logger.info("Hello Intelligent Terminal example activated", {
      pluginId: context.pluginId,
    });
    context.subscriptions.add(context.commands.registerCommand(
      "com.intelligent-terminal.hello.sayHello",
      async () => {
        const greeting = await context.settings.get<string>("com.intelligent-terminal.hello.greeting");
        context.logger.info(greeting ?? "Hello from Intelligent Terminal");
        return { greeting: greeting ?? "Hello from Intelligent Terminal" };
      },
    ));
    context.subscriptions.add(context.providers.register(
      "com.intelligent-terminal.hello.completion",
      "terminal.completion",
      ({ payload }) => {
        const { input } = payload;
        return input && "intelligent-terminal-hello".startsWith(input)
          ? { items: [{ text: "intelligent-terminal-hello", score: 5_000 }] }
          : { items: [] };
      },
    ));
    context.subscriptions.add(context.providers.register(
      "com.intelligent-terminal.hello.decoration",
      "terminal.decoration",
      () => ({
        rules: [{
          id: "greeting",
          label: "Intelligent Terminal greeting",
          patterns: ["\\bHello from Intelligent Terminal\\b"],
          color: "#34D399",
        }],
      }),
    ));
    context.subscriptions.add(context.providers.register(
      "com.intelligent-terminal.hello.theme",
      "terminal.theme",
      () => ({ colors: { cursor: "#34D399" } }),
    ));
  },
});
