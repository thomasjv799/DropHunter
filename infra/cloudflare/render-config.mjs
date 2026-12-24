// Writes wrangler.deploy.json: wrangler.json plus this deployment's domain and image.
// Reads non-secret values from the environment. Secrets are uploaded separately.
import { readFileSync, writeFileSync } from "node:fs";

const { DOMAIN, IMAGE, SSO_MODE } = process.env;
if (!DOMAIN || !IMAGE) throw new Error("DOMAIN and IMAGE are required");

const file = (name) => new URL(name, import.meta.url);
const config = JSON.parse(readFileSync(file("wrangler.json"), "utf8"));

config.routes = [{ pattern: DOMAIN, custom_domain: true }];
// A variable, not a secret: Wrangler removes variables that are no longer listed but
// keeps secrets, and turning SSO_MODE off must really turn it off.
if (SSO_MODE) config.vars = { SSO_MODE };
const [container] = config.containers;
container.image = IMAGE;
delete container.image_build_context;

writeFileSync(file("wrangler.deploy.json"), `${JSON.stringify(config, null, 2)}\n`);
