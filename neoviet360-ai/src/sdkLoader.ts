/**
 * Lazy ESM/CJS loader for Vercel AI SDK (`ai` v7) and `@ai-sdk/google` v4.
 *
 * Uses static string literals inside `require(...)` so Vercel's `@vercel/nft`
 * file tracer automatically bundles both ESM-only packages, while catching
 * `ERR_REQUIRE_ESM` and falling back to native `import()` on Node <22.12.
 */

type AiSdkModule = typeof import("ai");
type GoogleProviderModule = typeof import("@ai-sdk/google");

const dynamicImport = new Function("specifier", "return import(specifier)") as <T>(
  specifier: string
) => Promise<T>;

let cachedAi: AiSdkModule | null = null;
let cachedGoogle: GoogleProviderModule | null = null;

export async function loadVercelAiSdk(): Promise<AiSdkModule> {
  if (cachedAi) return cachedAi;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedAi = require("ai") as AiSdkModule;
    return cachedAi;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "ERR_REQUIRE_ESM") {
      cachedAi = await dynamicImport<AiSdkModule>("ai");
      return cachedAi;
    }
    throw err;
  }
}

export async function loadGoogleAiProvider(): Promise<GoogleProviderModule> {
  if (cachedGoogle) return cachedGoogle;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedGoogle = require("@ai-sdk/google") as GoogleProviderModule;
    return cachedGoogle;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "ERR_REQUIRE_ESM") {
      cachedGoogle = await dynamicImport<GoogleProviderModule>("@ai-sdk/google");
      return cachedGoogle;
    }
    throw err;
  }
}
