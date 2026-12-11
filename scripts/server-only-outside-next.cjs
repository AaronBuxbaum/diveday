const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");

const emptyMarker = pathToFileURL(require.resolve("next/dist/compiled/server-only/empty.js")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only")
      return { url: emptyMarker, format: "commonjs", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
