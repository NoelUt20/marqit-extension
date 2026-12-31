The official Anthropic SDK (`@anthropic-ai/sdk` 1.25.0), bundled for the browser, because a Chrome extension may not load code from the web. Loaded only when AI is switched on.

To update: `npm i @anthropic-ai/sdk esbuild`, put `export { default as Anthropic } from "@anthropic-ai/sdk";` in `e.js`, then
`npx esbuild e.js --bundle --format=esm --minify --platform=browser --target=es2022 --outfile=sdk.min.mjs`
