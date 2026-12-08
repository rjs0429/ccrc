// The serialize addon's types import @xterm/xterm, whose types load the DOM library. The broker runs the addon on
// @xterm/headless, and tsconfig.json resolves that import here.
export * from "@xterm/headless";
