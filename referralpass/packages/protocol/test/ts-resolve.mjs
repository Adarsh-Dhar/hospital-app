// Resolve hook for running the protocol's TypeScript sources directly under
// Node: the sources use bundler-style extensionless relative imports
// ("./index"), which Node's ESM resolver rejects. Appends ".ts" when the
// specifier has no extension and a matching .ts file exists.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !path.extname(specifier)) {
      const base = context.parentURL ? fileURLToPath(new URL(".", context.parentURL)) : process.cwd();
      const candidate = pathToFileURL(path.join(base, `${specifier}.ts`)).href;
      if (existsSync(fileURLToPath(candidate))) return next(candidate, context);
    }
    throw e;
  }
}
